import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, Page, TestInfo } from '@playwright/test';
import type { McpCall } from '../../server/src/observation.ts';
import { allItems, create, member, readMcpResult, shopping, type Agent, type App, type BrowserSession, type RecordRow } from '../../server/test/acceptance/helpers.ts';
import { test as base, expect, signIn } from './acceptance-fixture.ts';

const convergenceLimitMs = 5_000;
const stamp = () => ({ at: new Date().toISOString(), tick: performance.now() });
type Step = {
  name: string; startedAt: string; finishedAt?: string; outcome?: 'passed' | 'failed';
  tool?: string; responseAt?: string; httpStatus?: number; after?: string; convergenceMs?: number;
  serverCallId?: string; mcpError?: string;
};
type Evidence = { workflow: string; outcome: TestInfo['status']; steps: Step[]; mcpCalls: McpCall[] };

class Workflow {
  readonly steps: Step[] = [];
  readonly mcpCalls: McpCall[] = [];

  async step<T>(name: string, run: (step: Step) => Promise<T>): Promise<T> {
    const step: Step = { name, startedAt: stamp().at };
    this.steps.push(step);
    return base.step(name, async () => {
      try { const value = await run(step); step.outcome = 'passed'; return value; }
      catch (error) { step.outcome = 'failed'; throw error; }
      finally { step.finishedAt = stamp().at; }
    });
  }

  mcp<T = unknown>(name: string, agent: Agent, tool: string, args: object, { errorCode, verify }: { errorCode?: string; verify?: (value: T) => void } = {}) {
    return this.step(name, async step => {
      step.tool = tool;
      const index = this.mcpCalls.length;
      const response = await agent.request(tool, args);
      step.httpStatus = response.status;
      const result = await readMcpResult(response), received = stamp();
      step.responseAt = received.at;
      if (result.isError) step.mcpError = (JSON.parse(result.content[0]!.text) as { code: string }).code;
      const observed = this.mcpCalls.slice(index);
      expect(observed).toHaveLength(1);
      expect(observed[0]).toMatchObject({ tool, outcome: errorCode ? 'tool_error' : 'ok', errorCode: errorCode ?? null });
      step.serverCallId = observed[0]!.callId;
      expect(result.isError ?? false).toBe(!!errorCode);
      expect(step.mcpError).toBe(errorCode);
      const value = result.structuredContent as T;
      verify?.(value);
      return { value, name, ...received };
    });
  }

  converges(name: string, response: { name: string; tick: number }, check: (timeout: number) => Promise<unknown>) {
    return this.step(name, async step => {
      step.after = response.name;
      await check(Math.max(1, convergenceLimitMs - (performance.now() - response.tick)));
      const elapsed = performance.now() - response.tick;
      step.convergenceMs = Math.round(elapsed);
      expect(elapsed).toBeLessThanOrEqual(convergenceLimitMs);
    });
  }
}

const test = base.extend<{ workflow: Workflow }>({
  workflow: async ({}, use, info) => {
    const workflow = new Workflow();
    await use(workflow);
    const dir = join(info.project.outputDir, 'cross-surface');
    const evidence: Evidence = { workflow: info.title, outcome: info.status, steps: workflow.steps, mcpCalls: workflow.mcpCalls };
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${evidence.workflow}.json`), `${JSON.stringify(evidence, null, 2)}\n`);
    const traces = readdirSync(dir).filter(file => file.endsWith('.json')).sort()
      .map(file => JSON.parse(readFileSync(join(dir, file), 'utf8')) as Evidence);
    writeFileSync(join(dir, 'summary.md'), [
      '# Cross-surface workflows', '',
      `Playwright polls the open Runtime for each DOM check, with a ${convergenceLimitMs} ms bound. Measurements start at the named response.`,
      'The MCP read and denial rows confirm the DOM after the response. The web write and Governance rows measure the changes that drive the DOM.', '',
      '| Workflow | Outcome | Response | DOM check | Convergence (ms) |', '| --- | --- | --- | --- | ---: |',
      ...traces.flatMap(trace => {
        const prefix = `| [${trace.workflow}](${trace.workflow}.json) | ${trace.outcome} |`;
        const checks = trace.steps.filter(step => step.after);
        return checks.length ? checks.map(step => `${prefix} ${step.after} | ${step.name} | ${step.convergenceMs ?? '—'} |`) : [`${prefix} — | — | — |`];
      }), '',
    ].join('\n'));
  },
  mcpObserver: async ({ workflow }, use) => { await use(call => { workflow.mcpCalls.push(call); }); },
});

test.use({ viewport: { width: 1280, height: 900 } });
test.setTimeout(60_000);

const path = (app: App) => `/a/${app.slug}`;
const viewLink = (page: Page, app: App, name: string) => page.getByRole('navigation', { name: app.spec.name, exact: true }).getByRole('link', { name, exact: true });
const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true });
const recordLink = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
const bought = (page: Page, name: string) => page.getByRole('checkbox', { name: `Bought: ${name}`, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function openRuntime(workflow: Workflow, page: Page, context: BrowserContext, app: App, person: BrowserSession, owner = person) {
  return workflow.step('Open the Runtime and confirm live delivery', async () => {
    await signIn(context, person);
    const events = `${owner.url}/api/apps/${app.appId}/events`;
    const request = page.waitForRequest(events);
    const live = page.waitForResponse(events);
    await page.goto(`${owner.url}${path(app)}`);
    await expect(heading(page, 'List')).toBeVisible();
    await request;
    // The server sends its SSE headers with the first event, as exercised in live.spec.ts.
    const record = await create(owner, app.appId, 'Milk');
    expect((await live).status()).toBe(200);
    await expect(recordLink(page, 'Milk')).toBeVisible();
    await expect(page.locator('.connection-status')).toHaveCount(0);
    await page.evaluate(() => { document.documentElement.dataset.crossSurface = 'same-document'; });
    return record;
  });
}

const sameDocument = (page: Page) => expect(page.locator('html')).toHaveAttribute('data-cross-surface', 'same-document');

function addPacking(app: App) {
  const spec = structuredClone(app.spec), brief = structuredClone(app.brief), item = spec.entities[0]!;
  item.fields.push({ key: 'packing_note', label: 'Packing note', type: 'text' });
  item.form = { fields: ['name', 'quantity', 'store', 'price', 'packing_note'] };
  item.actions!.push({ key: 'pack', label: 'Mark packed', steps: [{ update: 'item', values: { packing_note: { value: 'Packed' } } }] });
  spec.views!.push({ key: 'packing', label: 'Packing', blocks: [{ type: 'list', entity: 'item', supporting: ['packing_note'],
    trailing: { control: 'button', on: { press: 'pack' } } }] });
  brief.activities.push({ text: 'Mark an item packed', view: 'packing', action: 'pack' });
  return { appId: app.appId, baseSeq: app.seq, spec, brief };
}

test('01-agent-to-web', async ({ world, context, page, workflow }) => {
  const agent = await world.owner.agent(), app = await shopping(agent), { appId } = app;
  const milk = await openRuntime(workflow, page, context, app, world.owner);
  const created = await workflow.mcp<{ records: RecordRow[] }>('Agent creates Bread', agent, 'records_create',
    { appId, entity: 'item', items: [{ values: { name: 'Bread' } }], idempotencyKey: 'cross-surface-create' });
  await workflow.converges('Bread appears', created, timeout => expect(recordLink(page, 'Bread')).toBeVisible({ timeout }));

  const updated = await workflow.mcp('Agent renames Milk', agent, 'records_update',
    { appId, recordId: milk.id, values: { name: 'Oat milk' }, ifValues: { name: 'Milk' } });
  await workflow.converges('The Runtime shows Oat milk in place of Milk', updated, timeout => Promise.all([
    expect(recordLink(page, 'Oat milk')).toBeVisible({ timeout }), expect(recordLink(page, 'Milk')).toHaveCount(0, { timeout }),
  ]));

  const bulk = await workflow.mcp('Agent marks both Records bought', agent, 'records_update_many',
    { appId, items: [milk, created.value.records[0]!].map(record => ({ recordId: record.id, values: { bought: true } })) });
  await workflow.converges('Both Records are checked', bulk, timeout => Promise.all([
    expect(bought(page, 'Oat milk')).toBeChecked({ timeout }), expect(bought(page, 'Bread')).toBeChecked({ timeout }),
  ]));
  await sameDocument(page);
});

test('02-web-to-agent', async ({ world, context, page, workflow }) => {
  const agent = await world.owner.agent(), app = await shopping(agent), { appId } = app;
  const milk = await openRuntime(workflow, page, context, app, world.owner);
  await expect(bought(page, 'Milk')).not.toBeChecked();
  const name = 'Person checks Bought';
  const written = await workflow.step(name, async step => {
    const patch = page.waitForResponse(response => response.url().endsWith(`/api/apps/${appId}/records/${milk.id}`) && response.request().method() === 'PATCH').then(async response => {
      expect(await response.finished()).toBeNull();
      return { received: stamp(), status: response.status() };
    });
    const [{ received, status }] = await Promise.all([patch, bought(page, 'Milk').click()]);
    step.responseAt = received.at; step.httpStatus = status;
    expect(step.httpStatus).toBe(200);
    return { name, ...received };
  });
  const checked = (timeout: number) => expect(bought(page, 'Milk')).toBeChecked({ timeout });
  await workflow.converges('The Runtime shows Bought', written, checked);
  const read = await workflow.mcp<RecordRow>('Agent reads Milk', agent, 'records_get', { appId, recordId: milk.id },
    { verify: record => expect(record.values.bought).toBe(true) });
  await workflow.converges('Bought is still checked', read, checked);
  await sameDocument(page);
});

test('03-extend-and-use', async ({ world, context, page, workflow }) => {
  const agent = await world.owner.agent(), app = await shopping(agent), { appId } = app;
  const milk = await openRuntime(workflow, page, context, app, world.owner);
  const packing = viewLink(page, app, 'Packing'), row = page.getByRole('listitem').filter({ has: recordLink(page, 'Milk') });
  await expect(packing).toHaveCount(0);
  const updated = await workflow.mcp('Agent adds the Packing View, Packing note Field and Mark packed Action', agent, 'app_update_spec', addPacking(app));
  await workflow.converges('Packing appears in navigation', updated, timeout => expect(packing).toBeVisible({ timeout }));
  await workflow.step('Person navigates to Packing and saves the new Field in the form', async () => {
    await packing.click();
    await expect(heading(page, 'Packing')).toBeVisible();
    await recordLink(page, 'Milk').click();
    await button(page, 'Edit').click();
    await page.getByLabel('Packing note', { exact: true }).fill('Keep cool');
    await button(page, 'Save').click();
    await expect(button(page, 'Edit')).toBeVisible();
    await page.getByRole('link', { name: 'Back to App', exact: true }).click();
    await expect(heading(page, 'Packing')).toBeVisible();
    await expect(row).toContainText('Keep cool');
  });
  await workflow.mcp<RecordRow>('Agent reads the new Field value', agent, 'records_get', { appId, recordId: milk.id },
    { verify: record => expect(record.values.packing_note).toBe('Keep cool') });
  await workflow.step('Person runs Mark packed and sees its effect', async () => {
    await button(page, 'Mark packed: Milk').click();
    await expect(row).toContainText('Packed', { ignoreCase: false });
  });
  await workflow.mcp<RecordRow>('Agent reads the Action result', agent, 'records_get', { appId, recordId: milk.id },
    { verify: record => expect(record.values.packing_note).toBe('Packed') });
  await sameDocument(page);
});

test('04-restore-open-view', async ({ world, context, page, workflow }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const agent = await world.owner.agent(), app = await shopping(agent, false, allItems), { appId } = app;
  const milk = await openRuntime(workflow, page, context, app, world.owner);
  const list = viewLink(page, app, 'List'), packing = viewLink(page, app, 'Packing'), markPacked = button(page, 'Mark packed: Milk');
  const packingUrl = `${world.url}${path(app)}/v/packing`;
  const notFound = 'This page could not be found.';
  const added = await workflow.mcp<{ seq: number }>('Agent adds Packing', agent, 'app_update_spec', addPacking(app));
  await workflow.converges('Packing appears in navigation', added, timeout => expect(packing).toBeVisible({ timeout }));
  await workflow.step('Person opens the View about to be removed', async () => {
    await packing.click();
    await recordLink(page, 'Milk').click();
    await button(page, 'Edit').click();
    await expect(page.getByLabel('Packing note', { exact: true })).toBeEditable();
    await button(page, 'Cancel').click();
    await page.getByRole('link', { name: 'Back to App', exact: true }).click();
    await expect(page).toHaveURL(packingUrl);
    await expect(markPacked).toBeVisible();
  });
  const restored = await workflow.mcp<{ summary: { removed: string[] } }>('Agent restores the previous App Spec Version', agent, 'app_spec_restore',
    { appId, seq: app.seq, baseSeq: added.value.seq }, { verify: result => {
      expect(result.summary.removed).toEqual(expect.arrayContaining(['view:packing', 'item.packing_note', 'action:item.pack']));
    } });
  // TODO(research) Consider redirecting to the first remaining View once the production behaviour freeze ends.
  await workflow.converges(`The Runtime removes Packing from navigation and shows “${notFound}” in the content area`, restored, timeout => Promise.all([
    expect(page).toHaveURL(packingUrl, { timeout }), expect(list).toBeVisible({ timeout }),
    expect(page.locator('.runtime .app-content').getByRole('heading', { name: notFound, exact: true })).toBeVisible({ timeout }),
    expect(packing).toHaveCount(0, { timeout }), expect(markPacked).toHaveCount(0, { timeout }),
    expect(page.getByRole('alert')).toHaveCount(0, { timeout }),
  ]));
  await workflow.step('The person clicks List in navigation and sees Milk. Packing note and Mark packed are gone', async step => {
    step.after = restored.name;
    await list.click();
    await expect(page).toHaveURL(`${world.url}${path(app)}/v/list`);
    await expect(heading(page, 'List')).toBeVisible();
    await expect(recordLink(page, 'Milk')).toBeVisible();
    await expect(heading(page, notFound)).toHaveCount(0);
    await expect(markPacked).toHaveCount(0);
    await viewLink(page, app, 'All items').click();
    await expect(heading(page, 'All items')).toBeVisible();
    await recordLink(page, 'Milk').click();
    await button(page, 'Edit').click();
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Milk');
    await expect(page.getByLabel('Packing note', { exact: true })).toHaveCount(0);
    await button(page, 'Cancel').click();
    await page.getByRole('link', { name: 'Back to App', exact: true }).click();
    await expect(heading(page, 'All items')).toBeVisible();
    await list.click();
    await expect(heading(page, 'List')).toBeVisible();
  });
  await workflow.mcp<RecordRow>('Agent can still read Milk', agent, 'records_get', { appId, recordId: milk.id }, { verify: record => {
    expect(record.values).toMatchObject({ name: 'Milk' });
    expect(record.values).not.toHaveProperty('packing_note');
  } });
  await sameDocument(page);
  expect(pageErrors, 'Uncaught Runtime errors').toEqual([]);
});

test('05-access-change', async ({ world, context, page, workflow }) => {
  const app = await shopping(await world.owner.agent()), { appId } = app;
  const person = await world.invite('shopper');
  await member(world.owner, appId, person, 'contributor');
  const agent = await person.agent('read+write');
  const milk = await openRuntime(workflow, page, context, app, person, world.owner);
  await expect(bought(page, 'Milk')).toBeEnabled();
  await expect(button(page, 'Clear bought items')).toBeVisible();
  const write = { appId, recordId: milk.id, values: { bought: true } };
  const allowed = await workflow.mcp('Contributor’s Agent marks Milk bought', agent, 'records_update', write);
  await workflow.converges('The Contributor can still operate Bought', allowed, timeout => expect(bought(page, 'Milk')).toBeChecked({ timeout }));

  const name = 'Owner demotes the Contributor to Viewer through Governance';
  const demoted = await workflow.step(name, async step => {
    await member(world.owner, appId, person, 'viewer');
    const received = stamp();
    step.responseAt = received.at; step.httpStatus = 204;
    return { name, ...received };
  });
  const readOnly = (timeout: number) => Promise.all([
    expect(page.getByRole('img', { name: 'Bought: Milk: Yes', exact: true })).toBeVisible({ timeout }),
    expect(bought(page, 'Milk')).toHaveCount(0, { timeout }), expect(button(page, 'Clear bought items')).toHaveCount(0, { timeout }),
    expect(page.getByRole('textbox', { name: 'Quick add', exact: true })).toHaveCount(0, { timeout }),
  ]);
  await workflow.converges('The Viewer sees Milk with read-only Controls', demoted, readOnly);
  const denied = await workflow.mcp('Viewer’s Agent cannot change Bought', agent, 'records_update',
    { ...write, values: { bought: false } }, { errorCode: 'FORBIDDEN' });
  await workflow.converges('Bought stays read-only after the denied write', denied, readOnly);
  await workflow.mcp<RecordRow>('Viewer’s Agent can still read Milk', agent, 'records_get', { appId, recordId: milk.id },
    { verify: record => expect(record.values.bought).toBe(true) });
  await sameDocument(page);
});
