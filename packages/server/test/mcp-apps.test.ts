import { ALL_FEATURES, BUILTIN_TEMPLATES, FEATURE_LABELS, PLATFORM_ICONS, SLICE4_FEATURES } from '@boglya/app-spec';
import { request as nodeRequest } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { startServer } from '../src/main.ts';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db/open.ts';
import { oauthFlow } from './oauth-helpers.ts';
import type { Grant, Role } from '../src/domain/policy.ts';
import { actorOf, addDays, briefFor, richHabit } from './fixtures.ts';
import { EVALUATION_LIMITS } from '../src/domain/evaluationBudget.ts';
import { restoreApp, trashApp } from '../src/domain/appTrash.ts';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/server/validators/ajv';
import type { JsonSchemaType } from '@modelcontextprotocol/server';

const cfg = loadConfig({ PUBLIC_URL: 'http://localhost:3000', DCR_ENABLED: 'true', BETTER_AUTH_SECRET: 'test-secret-0123456789-0123456789-abc' });
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });

/** The production server with MCP, as in mcp.test.ts. */
async function world() {
  const dataDir = mkdtempSync(join(tmpdir(), 'boglya-mcp-apps-'));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const server = await startServer({ ...cfg, dataDir, port: 0 });
  const db = openDb(join(dataDir, 'boglya.sqlite'));
  cleanups.push(() => db.close(), () => server.close());
  const request: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    if (init?.body instanceof URLSearchParams) headers.set('content-type', 'application/x-www-form-urlencoded');
    if (!headers.has('host')) headers.set('host', cfg.publicUrl.host);
    return new Promise<Response>((resolve, reject) => {
      const req = nodeRequest(`${server.url}${url.pathname}${url.search}`, { method: init?.method, headers: Object.fromEntries(headers), signal: init?.signal ?? undefined }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(res.headers)) if (value !== undefined) responseHeaders.set(key, Array.isArray(value) ? value.join(', ') : value);
          resolve(new Response([204, 205, 304].includes(res.statusCode!) ? null : Buffer.concat(chunks), { status: res.statusCode, headers: responseHeaders }));
        });
        res.on('error', reject);
      });
      req.on('error', reject);
      req.end(init?.body?.toString());
    });
  };
  const flow = oauthFlow(db, cfg, (url, init) => request(url, init));
  const agent = async (grant: Grant = 'build') => {
    const clientId = await flow.client(), tokens = await flow.mint(clientId, grant);
    const client = new Client({ name: 'MCP test', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${cfg.publicUrl.origin}/mcp`), { fetch: request, requestInit: { headers: { authorization: `Bearer ${tokens.access_token}` } } });
    cleanups.push(() => client.close());
    await client.connect(transport);
    return { client, tokens };
  };
  /** A second person with their own Agent, made an App Member directly (sharing is web-only). */
  const member = async (personId: string, appId: string, role: Role, grant: Grant = 'read+write') => {
    flow.usePerson(personId);
    db.prepare('INSERT INTO app_member (app_id, person_id, role) VALUES (?,?,?)').run(appId, personId, role);
    return agent(grant);
  };
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: (db.prepare('SELECT timezone FROM app LIMIT 1').get() as { timezone: string }).timezone }).format(new Date());
  return { db, request, flow, agent, member, today, cfg };
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const response = await client.callTool({ name, arguments: args });
  expect(response.isError, JSON.stringify(response.content)).not.toBe(true);
  const content = response.structuredContent as Record<string, any>;
  expect(content.link).toMatch(/^http:\/\/localhost:3000\//);
  return content;
}
async function error(client: Client, name: string, args: Record<string, unknown>, code: string) {
  const response = await client.callTool({ name, arguments: args });
  expect(response.isError, JSON.stringify(response.structuredContent)).toBe(true);
  const e = JSON.parse((response.content as { text: string }[])[0]!.text) as { code: string; message: string; details: any };
  expect(e.code).toBe(code);
  return e;
}
const resource = async (client: Client, uri: string) => ((await client.readResource({ uri })).contents[0] as { text: string }).text;

/** What the guide tells an Agent to do with a Recipe: leave out the parts this deployment does not run yet. */
function adapt(recipe: any) {
  const { spec, brief } = structuredClone(recipe);
  spec.entities[0].fields = spec.entities[0].fields.filter((f: any) => f.key !== 'streak');
  spec.views[0].blocks = spec.views[0].blocks.filter((b: any) => b.type !== 'metric');
  spec.views[0].blocks[0].supporting = spec.views[0].blocks[0].supporting.filter((p: any) => p !== 'streak');
  return { spec, brief };
}

describe('Building and using an App over MCP', () => {
  it('publishes and enforces exactly one of spec or patch, plus the patch operation and result schemas', async () => {
    const w = await world(), { client } = await w.agent();
    const tool = (await client.listTools()).tools.find((t) => t.name === 'app_update_spec')!;
    const validate = new AjvJsonSchemaValidator().getValidator(tool.inputSchema as JsonSchemaType);
    const base = { appId: 'a_example', baseSeq: 1 };
    const patch = [{ op: 'test', path: '/name', value: 'Tasks' }];
    expect(tool.inputSchema.oneOf).toEqual([{ required: ['spec'] }, { required: ['patch'] }]);
    expect(validate({ ...base, spec: {} }).valid).toBe(true);
    expect(validate({ ...base, patch }).valid).toBe(true);
    for (const args of [base, { ...base, spec: {}, patch }, { ...base, patch: [] },
      { ...base, patch: [{ op: 'move', path: '/name', from: '/description' }] },
      { ...base, patch: [{ op: 'replace', path: '/name' }] },
    ]) {
      expect(validate(args).valid, JSON.stringify(args)).toBe(false);
      expect((await client.callTool({ name: 'app_update_spec', arguments: args })).isError).toBe(true);
    }
    expect(tool.outputSchema!.properties).toHaveProperty('patchResult');
    expect(tool.outputSchema!.required).not.toContain('patchResult');
  });

  it('patches atomically, echoes destinations, replays one version after later edits and rechecks access', async () => {
    const w = await world(), { client } = await w.agent();
    const { spec, brief } = richHabit();
    const { appId } = await call(client, 'app_create', { spec, brief });
    const before = await call(client, 'apps_describe', { appId });
    const editor = await w.member('editor', appId, 'editor', 'build');
    const args = { appId, baseSeq: 1, patch: [
      { op: 'test', path: '/views/0/key', value: before.spec.views[0].key },
      { op: 'replace', path: '/views/0/label', value: 'Work' },
      { op: 'add', path: '/views/0/blocks/-', value: { type: 'table', entity: 'habit', refine: true } },
      { op: 'replace', path: '/views/0/label', value: 'Work' },
    ], idempotencyKey: 'rename-and-table' };
    const out = await call(editor.client, 'app_update_spec', args);
    expect(out).toMatchObject({ seq: 2, summary: { added: [], removed: [], renamed: [], typeChanged: [] },
      patchResult: { appliedPaths: ['/views/0/label', `/views/0/blocks/${before.spec.views[0].blocks.length}`], testsPassed: 1 } });
    const after = await call(client, 'apps_describe', { appId });
    expect(after.spec.entities).toEqual(before.spec.entities);
    expect(after.spec.views.map((v: any) => v.id)).toEqual(before.spec.views.map((v: any) => v.id));
    expect(after.members.map((m: any) => [m.personId, m.role]).sort()).toEqual([['editor', 'editor'], ['person', 'owner']]);
    expect(await call(editor.client, 'app_update_spec', args)).toEqual(out);
    const full = await call(client, 'app_update_spec', { appId, baseSeq: 2, spec: { ...after.spec, description: 'A later change' } });
    expect(full.seq).toBe(3); expect(full).not.toHaveProperty('patchResult');
    expect(await call(editor.client, 'app_update_spec', args)).toEqual(out);
    expect((await call(client, 'app_spec_versions', { appId })).versions).toHaveLength(3);
    await error(editor.client, 'app_update_spec', { ...args, patch: [...args.patch, { op: 'test', path: '/name', value: spec.name }] }, 'VALIDATION_ERROR');
    await error(client, 'app_update_spec', { ...args, idempotencyKey: 'stale' }, 'CONFLICT');
    const bad = { appId, baseSeq: 3, idempotencyKey: 'failed-test', patch: [
      { op: 'replace', path: '/name', value: 'Must roll back' },
      { op: 'test', path: '/views/0/label', value: 'wrong private expected value' },
    ] };
    expect(await error(client, 'app_update_spec', bad, 'CONFLICT')).toEqual({ code: 'CONFLICT', message: 'App Spec patch test failed', details: { operationIndex: 1, path: '/views/0/label' } });
    expect(w.db.prepare("SELECT count(*) AS n FROM idempotency WHERE key = 'failed-test'").get()).toEqual({ n: 0 });
    expect((await call(client, 'apps_describe', { appId })).spec.name).toBe(spec.name);
    const passed = await call(client, 'app_update_spec', { ...bad, patch: [{ op: 'test', path: '/name', value: spec.name }] });
    expect(passed).toMatchObject({ seq: 4, patchResult: { appliedPaths: [], testsPassed: 1 } });
    expect((await call(client, 'app_spec_versions', { appId })).versions).toHaveLength(4);

    // Lowered limits constrain new patches, but must not stop a successful request's replay.
    w.db.prepare('INSERT INTO setting (key, value) VALUES (?, ?)').run('limits', JSON.stringify({ specBytes: 64 }));
    expect(await call(editor.client, 'app_update_spec', args)).toEqual(out);
    w.db.prepare("DELETE FROM setting WHERE key='limits'").run();

    w.db.prepare("UPDATE app_member SET role='viewer' WHERE app_id=? AND person_id='editor'").run(appId);
    await error(editor.client, 'app_update_spec', args, 'FORBIDDEN');
    w.db.prepare("DELETE FROM app_member WHERE app_id=? AND person_id='editor'").run(appId);
    await error(editor.client, 'app_update_spec', args, 'NOT_FOUND');
    await error(client, 'app_update_spec', { ...args, appId: 'a_forged' }, 'NOT_FOUND');
    const reader = await w.agent('read+write');
    await expect(reader.client.callTool({ name: 'app_update_spec', arguments: args })).rejects.toThrow(/Insufficient scope/);
    expect((await call(client, 'app_spec_versions', { appId })).versions).toHaveLength(4);
  });

  it('keeps semantic validation and Brief replacement on patches and returns safe pointer errors', async () => {
    const w = await world(), { client } = await w.agent();
    const { spec, brief } = richHabit();
    const { appId } = await call(client, 'app_create', { spec, brief });
    const run = (patch: unknown[], extra = {}) => ({ appId, baseSeq: 1, patch, ...extra });
    for (const patch of [
      [{ op: 'replace', path: '/entities/0/titleField', value: 'missing' }],
      [{ op: 'remove', path: '/views/0/blocks/0/leading/on/uncheck' }],
      [{ op: 'replace', path: '/name', value: 'Rollback' }, { op: 'remove', path: '/missing' }],
      [{ op: 'add', path: '/__proto__/polluted', value: true }],
      [{ op: 'replace', path: '#/name', value: 'Wrong' }],
      [{ op: 'move', path: '/name', from: '/description' }],
      [{ op: 'replace', path: '/name' }],
      [{ op: 'remove', path: '/description', value: 'extra' }],
      [],
      Array.from({ length: 51 }, () => ({ op: 'test', path: '/name', value: spec.name })),
    ]) await error(client, 'app_update_spec', run(patch), 'VALIDATION_ERROR');
    const before = await call(client, 'apps_describe', { appId });
    expect(before.seq).toBe(1); expect(before.spec.name).toBe(spec.name);
    const next = structuredClone(brief); next.answers.daily.text = 'Use the renamed View.';
    expect(await call(client, 'app_update_spec', run([{ op: 'replace', path: '/views/0/label', value: 'Work' }], { brief: next }))).toMatchObject({ seq: 2 });
    expect((await call(client, 'apps_describe', { appId })).brief).toEqual(next);
  });

  it('reads and queries Computed Fields and reports Entity assertions through MCP', async () => {
    const w = await world(), { client } = await w.agent();
    const { spec, brief } = richHabit();
    spec.entities[0].fields.push({ key: 'twice', label: 'Twice', type: 'computed', resultType: 'number', expression: { fn: 'mul', args: [{ field: 'target' }, { value: 2 }] } });
    spec.entities[0].assert = [{ when: { fn: 'gte', args: [{ field: 'target' }, { value: 2 }] }, message: 'Choose at least two.' }];
    const { appId } = await call(client, 'app_create', { spec, brief });
    const made = await call(client, 'records_create', { appId, entity: 'habit', idempotencyKey: 'computed-create', items: [{ values: { name: 'Run', target: 3 } }] });
    const id = made.records[0].id;
    expect((await call(client, 'records_get', { appId, recordId: id })).values.twice).toBe(6);
    expect((await call(client, 'records_query', { appId, entity: 'habit', filter: { field: 'twice', op: 'eq', value: 6 }, aggregate: { agg: 'sum', field: 'twice' } })).value).toBe(6);
    const failed = await error(client, 'records_update', { appId, recordId: id, values: { target: 1 } }, 'VALIDATION_ERROR');
    expect(failed.details.assertions).toEqual([{ index: 0, fields: ['target'], message: 'Choose at least two.' }]);
  });
  it('serves the guide, the schemas, the Block catalog and the Recipes; the tools take the Brief', async () => {
    const w = await world(), { client } = await w.agent();
    const { tools } = await client.listTools();
    const run = tools.find((t) => t.name === 'action_run')!;
    expect(Object.keys(run.inputSchema.properties!).sort()).toEqual(['action', 'appId', 'context', 'entity', 'idempotencyKey', 'ifValues', 'recordId']);
    expect(run.inputSchema.required).toEqual(['appId', 'entity', 'action']);
    expect(Object.keys(run.outputSchema!.properties!).sort()).toEqual(['changes', 'created', 'instruction', 'link', 'presentation', 'recurrence', 'subject', 'trashed', 'updated']);
    for (const name of ['spec_validate', 'app_create', 'app_update_spec']) expect(Object.keys(tools.find((t) => t.name === name)!.inputSchema.properties!), name).toContain('brief');
    expect(Object.keys(tools.find((t) => t.name === 'apps_describe')!.inputSchema.properties!).sort()).toEqual(['appId', 'expand']);
    const update = tools.find(t => t.name === 'records_update')!;
    expect(update.inputSchema.properties).toHaveProperty('ifValues');
    expect(update.inputSchema.required).not.toContain('ifValues');
    expect(update.description).toContain('ifValues');
    expect(Object.keys(tools.find((t) => t.name === 'records_query')!.inputSchema.properties!).sort()).toEqual(['aggregate', 'appId', 'asOf', 'cursor', 'entity', 'fields', 'filter', 'groupBy', 'limit', 'sort']);
    expect(tools.find(t => t.name === 'records_query')!.outputSchema!.properties).toHaveProperty('omitted');
    expect(Object.keys(tools.find((t) => t.name === 'spec_validate')!.outputSchema!.properties!)).toEqual(expect.arrayContaining(['issues', 'advice', 'questions', 'briefIssues']));
    // No tool description speaks of a version, a flag or a milestone gate.
    for (const t of tools) expect(t.description, t.name).not.toMatch(/dslVersion|M1|deadline/);

    const guide = await resource(client, 'boglya://guide');
    for (const part of ['"dslVersion": "2"', 'Questioning the person', 'recommended answer', 'Auto grill', 'The Brief', 'Recipes', 'Controls and Actions', 'action_run', 'ifValues', '## Reminders', '"unless"', 'boglya://schema/app-spec.json']) expect(guide).toContain(part);
    for (const gone of ['guide/v1', 'app-spec.v2', 'quickToggle', '"deadline"', 'dslVersion 1']) expect(guide).not.toContain(gone);
    for (const rule of ['allowPrivate explicitly', 'one privacy question', 'never derive creation values from filters', 'only when the person asks for a demo', 'Every matching label appears']) expect(guide).toContain(rule);
    for (const name of PLATFORM_ICONS) expect(guide).toContain(name);
    expect(guide.split('\n').length).toBeLessThan(200); // a guard against a guide that grows without anyone noticing; includes recovery, explicit context, privacy, first-action, App Settings, upcoming work, truthful-number, Computed Field, assertion and Recurrence guidance
    expect((await client.getPrompt({ name: 'boglya_guide' })).messages[0]?.content).toMatchObject({ type: 'text', text: guide });
    expect(guide).not.toContain('{{DEPLOYMENT_UNAVAILABLE_FEATURES}}');
    const unavailable = [...ALL_FEATURES].filter(f => !SLICE4_FEATURES.has(f)).map(f => FEATURE_LABELS[f]);
    const availability = guide.split('## What this deployment does not run yet\n')[1]!.split('\n')[0];
    expect(unavailable).toEqual(['File Fields']);
    expect(availability).toBe(`${unavailable.join('; ')}. spec_validate names each use.`);
    const schema = JSON.parse(await resource(client, 'boglya://schema/app-spec.json'));
    expect(schema.properties.dslVersion).toEqual({ const: '2' });
    expect(schema.$defs.remind.properties).toHaveProperty('unless');
    expect(schema.$defs.fieldRefObject.properties.editable.type).toBe('boolean');
    expect(schema.$defs.filterVarRef.properties.offset).toEqual({ const: -1 });
    expect(schema.$defs.varRef.properties).not.toHaveProperty('offset');
    expect(JSON.parse(await resource(client, 'boglya://schema/brief.json')).required).toContain('answers');

    const catalog = JSON.parse(await resource(client, 'boglya://blocks'));
    expect(catalog.blocks.map((b: any) => [b.name, b.available])).toEqual([['list', true], ['cards', true], ['table', true], ['board', true], ['calendar', true],
      ['heading', true], ['text', true], ['section', true], ['control', true], ['metric', true], ['chart', true], ['heatmap', true]]);
    expect(catalog.controls.every((c: any) => c.available && c.whenToUse && c.example.control === c.name)).toBe(true);
    expect(catalog.note).toContain('editable: true');
    expect(guide).toContain('editable: true');
    expect(catalog.blocks.find((b: any) => b.name === 'metric').properties.compare).toContain('offset');
    expect(guide).toContain('"offset":-1');
    const recipes = JSON.parse(await resource(client, 'boglya://recipes'));
    expect(Object.keys(recipes.briefQuestions)).toEqual(['people', 'daily', 'done', 'numbers', 'sharing', 'elsewhere']);
    expect(recipes.recipes.map((r: any) => [r.recipe, r.available])).toEqual([['done-once', true], ['tracked-daily', true], ['counted-daily', true], ['n-times-a-period', true], ['amounts-by-period', true], ['status-flow', true], ['copy-setting-on-create', true], ['recurring-task', true]]);
    const tracked = JSON.parse(await resource(client, 'boglya://recipes/tracked-daily'));
    expect(tracked.unavailable ?? []).toEqual([]);
    expect(tracked.spec.dslVersion).toBe('2');
    const amounts = JSON.parse(await resource(client, 'boglya://recipes/amounts-by-period'));
    for (const metric of amounts.spec.views[0].blocks.filter((b: any) => b.type === 'metric'))
      expect(metric.compare.filter.value).toEqual({ var: 'view.month', offset: -1 });
    expect(amounts.spec.views[0].blocks.find((b: any) => b.type === 'table').trailing).toEqual({ field: 'amount', editable: true });
    expect(amounts.brief.activities).toContainEqual(expect.objectContaining({ field: 'amount' }));
  });

  it('returns independent feedback and decided questions on semantic failure, without Brief traceability or saves', async () => {
    const w = await world(), { client } = await w.agent();
    const { spec, brief } = richHabit();
    const { appId } = await call(client, 'app_create', { spec, brief });
    const current = await call(client, 'apps_describe', { appId });
    const invalid = structuredClone(spec);
    invalid.entities[0].titleField = 'missing';
    delete invalid.entities[0].allowPrivate;
    invalid.views[1].blocks[0].type = 'table';
    delete invalid.views[1].blocks[0].refine;
    for (const decided of [false, true]) {
      const given = structuredClone(brief);
      given.decisions = decided ? [{ question: 'private-option', answer: 'Keep all shared', by: 'person' }] : [];
      // This malformed activity must not trigger full Brief-to-Spec checks for an invalid App Spec.
      given.activities = null;
      const result = await call(client, 'spec_validate', { spec: invalid, brief: given });
      expect(result).toMatchObject({ ok: false, issues: [{ path: '/entities/0/titleField' }],
        advice: expect.arrayContaining([expect.objectContaining({ path: '/views/1/blocks/0' })]),
        questions: expect.arrayContaining([expect.objectContaining({ key: 'private-option', path: '/entities', decided })]),
      });
      expect(result).not.toHaveProperty('spec');
      expect(result).not.toHaveProperty('briefIssues');
    }
    const bare = await call(client, 'spec_validate', { spec: invalid });
    expect(bare.questions).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'private-option', decided: false })]));
    await error(client, 'app_create', { spec: invalid, brief }, 'VALIDATION_ERROR');
    await error(client, 'app_update_spec', { appId, baseSeq: current.seq, spec: invalid }, 'VALIDATION_ERROR');
    expect((await call(client, 'apps_describe', { appId })).seq).toBe(current.seq);
    expect(w.db.prepare('SELECT COUNT(*) AS n FROM app').get()).toMatchObject({ n: 1 });
    const malformed = await call(client, 'spec_validate', { spec: { ...invalid, views: [] }, brief });
    for (const key of ['spec', 'advice', 'questions', 'briefIssues']) expect(malformed).not.toHaveProperty(key);
    const computed = structuredClone(spec);
    computed.entities[0].fields.push({ key: 'caption', label: 'Caption', type: 'computed', resultType: 'text', expression: { field: 'name' } });
    expect(await call(client, 'spec_validate', { spec: computed, brief })).toMatchObject({ ok: true, briefIssues: [] });
    computed.entities[0].fields.push({ key: 'attachment', label: 'Attachment', type: 'file' });
    expect(await call(client, 'spec_validate', { spec: computed })).toMatchObject({ ok: false,
      issues: [{ path: `/entities/0/fields/${computed.entities[0].fields.length - 1}`, message: 'file is not available in this version' }],
    });
  });

  it('the guide\'s habit tracker works as written: Brief gate, create, check, state, uncheck, backfill, two people', async () => {
    const w = await world(), { client } = await w.agent();
    const guide = await resource(client, 'boglya://guide');
    expect(guide).toContain('action_run with entity "habit", action "log_day", recordId "r_abc", context {"day": "2026-11-12"}');
    const { spec, brief } = adapt(JSON.parse(await resource(client, 'boglya://recipes/tracked-daily')));

    // spec_validate: the Spec is valid, the Brief fits, and nothing is left to ask.
    expect(await call(client, 'spec_validate', { spec, brief })).toMatchObject({ ok: true, advice: [], questions: [], briefIssues: [] });
    const open = structuredClone(spec); delete open.entities[1].allowPrivate;
    const asked = await call(client, 'spec_validate', { spec: open, brief });
    expect(asked.questions).toMatchObject([{ key: 'private-option', path: '/entities', decided: false, suggestions: [{ answer: 'no' }, { answer: 'choose' }] }]);
    expect(asked.briefIssues).toMatchObject([{ path: '/decisions' }]);
    expect(await call(client, 'spec_validate', { spec: { ...spec, views: [] } })).toMatchObject({ ok: false, issues: [{ path: '/views' }] });

    // app_create: no Brief, an incomplete Brief and an undecided open question are each rejected with what to do.
    const none = await error(client, 'app_create', { spec }, 'VALIDATION_ERROR');
    expect(none.message).toMatch(/needs a Brief.*Ask the person the questions in details\.questions/);
    expect(Object.keys(none.details.questions.fixed)).toHaveLength(6);
    const partial = structuredClone(brief); delete partial.answers.sharing;
    expect((await error(client, 'app_create', { spec, brief: partial }, 'VALIDATION_ERROR')).details.briefIssues).toMatchObject([{ path: '/answers' }]);
    expect((await error(client, 'app_create', { spec: open, brief }, 'VALIDATION_ERROR')).message).toMatch(/Open question "private-option"/);
    expect((await call(client, 'apps_list')).apps).toEqual([]);

    const app = await call(client, 'app_create', { spec, brief, idempotencyKey: 'habits' });
    expect(app).toMatchObject({ seq: 1, slug: 'habit-tracker', link: 'http://localhost:3000/a/habit-tracker' });
    expect((await call(client, 'app_create', { spec, brief, idempotencyKey: 'habits' })).appId).toBe(app.appId);
    const { appId } = app, today = w.today(), yesterday = addDays(today, -1);

    // apps_describe: the Brief always; with expand the defaults and a sentence per Control.
    const plain = await call(client, 'apps_describe', { appId });
    expect(plain.brief).toEqual(brief);
    expect(plain.controls).toBeUndefined();
    const full = await call(client, 'apps_describe', { appId, expand: true });
    expect(full.controls.map((c: any) => c.view)).toEqual(['today', 'today', 'habits']);
    expect(full.controls[0].line).toContain('check runs "Done" (log_day), which creates a Completion');
    expect(full.expanded.derived).toEqual(['/entities/0/detail', '/entities/1/detail', '/entities/1/form']);
    expect(full.spec.entities[0].actions[0].needs).toEqual([{ name: 'day', type: 'day' }]);

    // The worked example of the guide.
    const habit = (await call(client, 'records_create', { appId, entity: 'habit', items: [{ values: { name: 'Run' } }], idempotencyKey: 'h1' })).records[0];
    expect(habit.values).toMatchObject({ name: 'Run', target: 7, active: true, week_count: 0 });
    const done = await call(client, 'action_run', { appId, entity: 'habit', action: 'log_day', recordId: habit.id, context: { day: today } });
    expect(done).toMatchObject({ subject: { id: habit.id, values: { week_count: 1 } }, created: [{ entity: 'entry', values: { day: today, habit: { id: habit.id, title: 'Run' } } }], updated: [], trashed: [], instruction: null,
      link: `http://localhost:3000/a/habit-tracker/r/${habit.id}` });
    expect(done).not.toHaveProperty('receipt');
    const weekCount = async (c: Client) => (await call(c, 'records_get', { appId, recordId: habit.id })).values.week_count;
    const ticked = async (c: Client, day: string) => (await call(c, 'records_query', { appId, entity: 'entry', filter: { and: [
      { field: 'habit', op: 'eq', value: habit.id }, { field: 'day', op: 'eq', value: day }, { field: '$createdBy', op: 'eq', value: { currentPerson: true } }] } })).records.length > 0;
    expect([await weekCount(client), await ticked(client, today)]).toEqual([1, true]);
    expect((await call(client, 'records_query', { appId, entity: 'habit' })).records[0].values.week_count).toBe(1);

    // A second member has their own tick.
    const other = await w.member('other', appId, 'contributor');
    expect([await weekCount(other.client), await ticked(other.client, today)]).toEqual([0, false]);
    await call(other.client, 'action_run', { appId, entity: 'habit', action: 'log_day', recordId: habit.id, context: { day: today } });
    expect([await weekCount(other.client), await weekCount(client)]).toEqual([1, 1]);

    // Uncheck: only the caller's completion goes to Trash.
    const off = await call(client, 'action_run', { appId, entity: 'habit', action: 'unlog_day', recordId: habit.id, context: { day: today } });
    expect(off).toMatchObject({ subject: { id: habit.id, values: { week_count: 0 } }, created: [], trashed: [done.created[0].id] });
    expect([await weekCount(client), await ticked(client, today), await weekCount(other.client), await ticked(other.client, today)]).toEqual([0, false, 1, true]);
    // Backfill: a day in the context.
    await call(client, 'action_run', { appId, entity: 'habit', action: 'log_day', recordId: habit.id, context: { day: yesterday } });
    expect([await ticked(client, yesterday), await ticked(client, today), await ticked(other.client, yesterday)]).toEqual([true, false, false]);

    // Record History: the person, the Agent client and the Action.
    expect(w.db.prepare('SELECT e.kind, e.actor_id, e.action_key, c.client_name FROM record_event e JOIN agent_connection c ON c.id = e.connection_id WHERE e.record_id = ? ORDER BY e.seq').all(done.created[0].id)).toEqual([
      { kind: 'create', actor_id: 'person', action_key: 'log_day', client_name: 'Test Agent' }, { kind: 'delete', actor_id: 'person', action_key: 'unlog_day', client_name: 'Test Agent' }]);
    // No undo over MCP: an Agent run leaves no receipt.
    expect(w.db.prepare('SELECT count(*) AS n FROM action_run').get()).toEqual({ n: 0 });
    // Rollup Fields are queryable and remain read-only.
    expect((await call(client, 'records_query', { appId, entity: 'habit', sort: [{ field: 'week_count' }] })).records[0].id).toBe(habit.id);
    expect((await error(client, 'records_update', { appId, recordId: habit.id, values: { week_count: 3 } }, 'VALIDATION_ERROR')).message).toMatch(/read-only/);
  });

  it('an idempotent retry of action_run runs once and replays under the current access', async () => {
    const w = await world(), { client } = await w.agent();
    const { spec, brief } = adapt(JSON.parse(await resource(client, 'boglya://recipes/tracked-daily')));
    const { appId } = await call(client, 'app_create', { spec, brief });
    const habit = (await call(client, 'records_create', { appId, entity: 'habit', items: [{ values: { name: 'Run' } }], idempotencyKey: 'h' })).records[0];
    const args = { appId, entity: 'habit', action: 'log_day', recordId: habit.id, context: { day: w.today() }, idempotencyKey: 'tick-1' };
    const first = await call(client, 'action_run', args);
    const again = await call(client, 'action_run', args);
    expect(again).toEqual(first);
    expect((await call(client, 'records_query', { appId, entity: 'entry' })).records).toHaveLength(1);
    expect((await call(client, 'records_get', { appId, recordId: habit.id })).values.week_count).toBe(1);
    // The same key with other arguments is refused; without a key the Action runs again.
    expect((await error(client, 'action_run', { ...args, context: { day: addDays(w.today(), -1) } }, 'VALIDATION_ERROR')).message).toMatch(/Idempotency key was already used/);
    await call(client, 'action_run', { ...args, idempotencyKey: undefined });
    expect((await call(client, 'records_query', { appId, entity: 'entry' })).records).toHaveLength(2);
    // After the uncheck the created Record is in Trash: the replay does not show it and does not create it again.
    await call(client, 'action_run', { ...args, action: 'unlog_day', idempotencyKey: 'untick-1' });
    expect(await call(client, 'action_run', args)).toMatchObject({ created: [], trashed: [] });
    expect((await call(client, 'records_query', { appId, entity: 'entry' })).records).toHaveLength(0);
    // A replay checks current access first.
    w.db.prepare('DELETE FROM app_member WHERE app_id = ?').run(appId);
    await error(client, 'action_run', args, 'NOT_FOUND');
  });

  it('action_run is all or nothing and grants nothing: Viewer, read-only Agent Grant, hidden Records, Private Records in counts', async () => {
    const w = await world(), { client } = await w.agent();
    const { spec, brief } = richHabit();
    const { appId } = await call(client, 'app_create', { spec, brief });
    const today = w.today();
    const habit = (await call(client, 'records_create', { appId, entity: 'habit', items: [{ values: { name: 'Run' } }], idempotencyKey: 'h' })).records[0];
    const run = (c: Client, action: string, context?: object, recordId: string | undefined = habit.id) => ({ appId, entity: 'habit', action, recordId, context });
    const entries = async (c: Client = client) => (await call(c, 'records_query', { appId, entity: 'entry' })).records.length;

    // Atomicity: the second step of log_and_raise fails (7 + 5 is above the maximum), so its first step is not kept.
    const failed = await error(client, 'action_run', run(client, 'log_and_raise', { day: today }), 'VALIDATION_ERROR');
    expect(failed.message).toBe('Action "log_and_raise", step 2: "target": 12 is above the maximum 7');
    expect(await entries()).toBe(0);
    // Errors say what to send.
    expect((await error(client, 'action_run', run(client, 'log_day'), 'VALIDATION_ERROR')).message).toMatch(/needs a value for "day": a day written YYYY-MM-DD/);
    expect((await error(client, 'action_run', run(client, 'nope'), 'VALIDATION_ERROR')).message).toMatch(/is not an Action of "habit" \(Actions: log_day/);
    await error(client, 'action_run', run(client, 'log_day', { day: today }, 'r_missing'), 'NOT_FOUND');
    // An Action with no data step returns its instruction and a link.
    expect(await call(client, 'action_run', run(client, 'look'))).toMatchObject({ created: [], updated: [], trashed: [], instruction: { open: 'detail', recordId: habit.id } });

    // A Viewer with a read+write Agent Grant: the role decides.
    const viewer = await w.member('vi', appId, 'viewer');
    expect((await error(viewer.client, 'action_run', run(viewer.client, 'log_day', { day: today }), 'FORBIDDEN')).message).toBe('Not allowed: record.create');
    expect((await call(viewer.client, 'action_run', run(viewer.client, 'look'))).instruction).toEqual({ open: 'detail', recordId: habit.id });
    // A Contributor with a read Agent Grant: refused before dispatch, as every write tool is.
    const reader = await w.member('ro', appId, 'contributor', 'read');
    const refused = await w.request(`${w.cfg.publicUrl.origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25', authorization: `Bearer ${reader.tokens.access_token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'action_run', arguments: run(reader.client, 'log_day', { day: today }) } }) });
    expect(refused.status).toBe(403);
    expect(refused.headers.get('www-authenticate')).toContain('insufficient_scope');
    // Someone who is not a member: the App does not exist for them.
    w.flow.usePerson('stranger');
    const stranger = await w.agent('read+write');
    await error(stranger.client, 'action_run', run(stranger.client, 'log_day', { day: today }), 'NOT_FOUND');
    expect(await entries()).toBe(0);

    // The Owner keeps a Private completion. A Contributor's counts never include it, and their Actions never touch it.
    const secret = (await call(client, 'records_create', { appId, entity: 'entry', items: [{ values: { habit: habit.id, day: today }, visibility: 'private' }], idempotencyKey: 's' })).records[0];
    const con = await w.member('con', appId, 'contributor');
    const total = async (c: Client) => { const v = (await call(c, 'records_get', { appId, recordId: habit.id })).values; const q = (await call(c, 'records_query', { appId, entity: 'habit' })).records[0].values; expect(q.total).toBe(v.total); return [v.total, v.reached, await entries(c)]; };
    expect(await total(client)).toEqual([1, false, 1]);
    expect(await total(con.client)).toEqual([0, false, 0]);
    expect(await total(viewer.client)).toEqual([0, false, 0]);
    await error(con.client, 'records_get', { appId, recordId: secret.id }, 'NOT_FOUND');
    expect(await call(con.client, 'action_run', run(con.client, 'clear_all'))).toMatchObject({ created: [], trashed: [expect.any(String)] });
    expect(await total(client)).toEqual([1, false, 1]);
    // The Owner makes it shared: now it counts for everyone.
    await call(client, 'records_set_visibility', { appId, recordId: secret.id, visibility: 'shared' });
    expect(await total(con.client)).toEqual([1, false, 1]);
  });

  it('app_update_spec keeps the Brief and stops on a contradiction or a new open question', async () => {
    const w = await world(), { client } = await w.agent();
    const { spec, brief } = adapt(JSON.parse(await resource(client, 'boglya://recipes/tracked-daily')));
    const { appId } = await call(client, 'app_create', { spec, brief });
    const stored = (await call(client, 'apps_describe', { appId })).spec;
    const relabel = structuredClone(stored); relabel.entities[0].label = 'Routine';
    expect(await call(client, 'app_update_spec', { appId, baseSeq: 1, spec: relabel })).toMatchObject({ seq: 2 });
    const oneWay = structuredClone(relabel);
    delete oneWay.views[0].blocks[0].leading.on.uncheck;
    oneWay.entities[0].actions = oneWay.entities[0].actions.filter((a: any) => a.key !== 'unlog_day');
    const stop = await error(client, 'app_update_spec', { appId, baseSeq: 2, spec: oneWay }, 'VALIDATION_ERROR');
    expect(stop.message).toMatch(/does not fit the Brief stored with the App/);
    expect(stop.details.briefIssues.map((i: any) => i.path)).toEqual(['/activities/1/action', '/decisions']);
    const next = structuredClone(brief); next.activities.splice(1, 1); next.decisions = [{ question: 'undo-missing', answer: 'permanent', by: 'agent' }];
    expect(await call(client, 'app_update_spec', { appId, baseSeq: 2, spec: oneWay, brief: next })).toMatchObject({ seq: 3, summary: { removed: ['action:habit.unlog_day'] } });
    expect((await call(client, 'apps_describe', { appId })).brief).toEqual(next);
    expect(await call(client, 'app_spec_restore', { appId, seq: 1, baseSeq: 3 })).toMatchObject({ seq: 4 });
    expect((await call(client, 'apps_describe', { appId })).brief).toEqual(brief);
    // A stale base is still a CONFLICT.
    await error(client, 'app_update_spec', { appId, baseSeq: 1, spec: relabel }, 'CONFLICT');
  });

  it('any other dslVersion is rejected with one plain message by spec_validate, app_create and app_update_spec', async () => {
    const w = await world(), { client } = await w.agent();
    const { spec, brief } = richHabit();
    const { appId } = await call(client, 'app_create', { spec, brief });
    const only = (says: string) => [{ path: '/dslVersion', message: expect.stringMatching(new RegExp(`^dslVersion must be "2", and this App Spec says "${says}"\\. This is the only App Spec version Boglya accepts`)) }];
    // What a dslVersion 1 App Spec looked like: a typed View, a deadline, a quickToggle. Only the version is reported.
    const old = { dslVersion: '1', name: 'Tasks', entities: [{ key: 'task', label: 'Task', titleField: 'title', deadline: { field: 'due', doneWhen: { field: 'done', op: 'eq', value: true } },
      fields: [{ key: 'title', label: 'Title', type: 'text' }, { key: 'due', label: 'Due', type: 'date' }, { key: 'done', label: 'Done', type: 'boolean', quickToggle: true }] }],
      views: [{ key: 'all', label: 'All', type: 'list', entity: 'task' }] };
    const checked = await call(client, 'spec_validate', { spec: old });
    expect(checked.ok).toBe(false);
    expect(checked.issues).toEqual(only('1'));
    expect((await error(client, 'app_create', { spec: old, brief }, 'VALIDATION_ERROR')).details.issues).toEqual(only('1'));
    expect((await error(client, 'app_update_spec', { appId, baseSeq: 1, spec: old }, 'VALIDATION_ERROR')).details.issues).toEqual(only('1'));
    expect((await error(client, 'app_create', { spec: { ...spec, dslVersion: '3' }, brief }, 'VALIDATION_ERROR')).details.issues).toEqual(only('3'));
    expect((await call(client, 'apps_list')).apps).toHaveLength(1);
    expect((await call(client, 'apps_describe', { appId })).seq).toBe(1);
    // records_query has no deadlineState: the strict input rejects it.
    expect((await client.callTool({ name: 'records_query', arguments: { appId, entity: 'habit', deadlineState: 'open' } })).isError).toBe(true);
  });
});

describe('Templates over MCP', () => {
  it('templates_list returns the built-in Templates with their Briefs, and the guide says when to use one', async () => {
    const w = await world(), { client } = await w.agent();
    const tool = (await client.listTools()).tools.find((t) => t.name === 'templates_list')!;
    expect(tool.description).toMatch(/spec and brief unchanged/);
    expect(Object.keys((tool.outputSchema!.properties as any).templates.items.properties).sort()).toEqual(['brief', 'description', 'key', 'name', 'source', 'spec']);
    const { templates } = await call(client, 'templates_list');
    expect(templates.map((t: any) => [t.key, t.source, t.name])).toEqual([
      ['shopping-list', 'builtin', 'Shopping List'], ['family-todo', 'builtin', 'Family Todo'], ['habit-tracker', 'builtin', 'Habit Tracker'], ['chore-calendar', 'builtin', 'Chore Calendar']]);
    for (const [i, t] of templates.entries()) {
      expect(t.spec.dslVersion).toBe('2');
      expect(t.description).toBe(t.spec.description);
      // Exactly what the package holds: the server adds and removes nothing.
      expect({ spec: t.spec, brief: t.brief }).toEqual({ spec: BUILTIN_TEMPLATES[i]!.spec, brief: BUILTIN_TEMPLATES[i]!.brief });
      expect(t.brief.mode).toBe('auto');
    }
    const guide = await resource(client, 'boglya://guide');
    for (const part of ['## Templates', 'templates_list', 'exactly that kind of App', 'ask only the questions that matter', 'auto grill', 'start from a Recipe']) expect(guide).toContain(part);
    for (const t of templates) expect(guide).toContain(t.name);
  });

  for (const { key } of BUILTIN_TEMPLATES) it(`an App is created from the Template ${key} with its App Spec and Brief unchanged, with no further question`, async () => {
    const w = await world(), { client } = await w.agent();
    const t = (await call(client, 'templates_list')).templates.find((x: any) => x.key === key);
    const checked = await call(client, 'spec_validate', { spec: t.spec, brief: t.brief });
    expect(checked).toMatchObject({ ok: true, advice: [], questions: [], briefIssues: [] });
    const made = await call(client, 'app_create', { spec: t.spec, brief: t.brief, idempotencyKey: `from-${key}` });
    expect(made).toMatchObject({ appId: expect.any(String), seq: 1 });
    const app = await call(client, 'apps_describe', { appId: made.appId, expand: true });
    expect(app.brief).toEqual(t.brief);
    expect(app.name).toBe(t.name);
    expect(app.spec.views.map((v: any) => v.key)).toEqual(t.spec.views.map((v: any) => v.key));
    expect(app.spec.entities.map((e: any) => [e.key, e.fields.map((f: any) => f.key), (e.actions ?? []).map((a: any) => a.key)]))
      .toEqual(t.spec.entities.map((e: any) => [e.key, e.fields.map((f: any) => f.key), (e.actions ?? []).map((a: any) => a.key)]));
    // The Template states its Views itself; none is derived. Every Control says what it does.
    expect(app.expanded.derived.filter((p: string) => p.startsWith('/views'))).toEqual([]);
    expect(app.controls.length).toBeGreaterThan(0);
    // The App is independent and empty, and a second App from the same Template is another App.
    for (const e of t.spec.entities) expect((await call(client, 'records_query', { appId: made.appId, entity: e.key })).records).toEqual([]);
    const second = await call(client, 'app_create', { spec: t.spec, brief: t.brief });
    expect(second.appId).not.toBe(made.appId);
    // Without the Brief the gate still stops the same App Spec.
    expect((await error(client, 'app_create', { spec: t.spec }, 'VALIDATION_ERROR')).message).toMatch(/needs a Brief/);
  });

  it('an Agent uses the App made from the Shopping List Template: add, tick, clear', async () => {
    const w = await world(), { client } = await w.agent();
    const t = (await call(client, 'templates_list')).templates[0];
    const { appId } = await call(client, 'app_create', { spec: t.spec, brief: t.brief });
    const { records } = await call(client, 'records_create', { appId, entity: 'item', items: [{ values: { name: 'Milk', store: 'lidl' } }, { values: { name: 'Bread' } }], idempotencyKey: 'items' });
    expect(records.map((r: any) => r.values)).toEqual([{ name: 'Milk', quantity: 1, store: 'lidl', bought: false }, { name: 'Bread', quantity: 1, bought: false }]);
    await call(client, 'records_update', { appId, recordId: records[0].id, values: { bought: true } });
    const run = await call(client, 'action_run', { appId, entity: 'item', action: 'clear_bought' });
    expect(run).toMatchObject({ created: [], updated: [], trashed: [records[0].id], instruction: null });
    expect((await call(client, 'records_query', { appId, entity: 'item' })).records.map((r: any) => r.values.name)).toEqual(['Bread']);
  });
});

describe('the App Trash over MCP', () => {
  it('a trashed App is not found by any tool, no tool deletes, restores or purges an App, and restoring brings it back', async () => {
    const w = await world(), { client } = await w.agent();
    const t = (await call(client, 'templates_list')).templates[0];
    const { appId } = await call(client, 'app_create', { spec: t.spec, brief: t.brief, idempotencyKey: 'made' });
    const { records } = await call(client, 'records_create', { appId, entity: 'item', items: [{ values: { name: 'Milk' } }], idempotencyKey: 'milk' });
    const { tools } = await client.listTools();
    for (const tool of tools) expect(tool.name, tool.name).not.toMatch(/^app_(delete|trash|purge|restore)|empty/);
    trashApp(w.db, actorOf('person'), appId, t.spec.name);

    expect((await call(client, 'apps_list')).apps).toEqual([]);
    await error(client, 'apps_describe', { appId }, 'NOT_FOUND');
    await error(client, 'records_query', { appId, entity: 'item' }, 'NOT_FOUND');
    await error(client, 'records_get', { appId, recordId: records[0].id }, 'NOT_FOUND');
    await error(client, 'records_create', { appId, entity: 'item', items: [{ values: { name: 'Bread' } }], idempotencyKey: 'bread' }, 'NOT_FOUND');
    await error(client, 'records_update', { appId, recordId: records[0].id, values: { bought: true } }, 'NOT_FOUND');
    await error(client, 'records_delete', { appId, recordIds: [records[0].id] }, 'NOT_FOUND');
    await error(client, 'action_run', { appId, entity: 'item', action: 'clear_bought' }, 'NOT_FOUND');
    await error(client, 'app_spec_versions', { appId }, 'NOT_FOUND');
    await error(client, 'app_update_spec', { appId, baseSeq: 1, spec: t.spec, brief: t.brief }, 'NOT_FOUND');
    // A retried app_create names the App it made: that App is in Trash, so the retry does not reveal it.
    await error(client, 'app_create', { spec: t.spec, brief: t.brief, idempotencyKey: 'made' }, 'NOT_FOUND');

    restoreApp(w.db, actorOf('person'), appId);
    expect((await call(client, 'apps_list')).apps.map((a: any) => a.appId)).toEqual([appId]);
    expect((await call(client, 'records_query', { appId, entity: 'item' })).records.map((r: any) => r.values.name)).toEqual(['Milk']);
  });
});

it('describes Setting values and updates only as Owner/Editor with a read-write data grant', async () => {
  const w = await world(), { client } = await w.agent();
  const { spec, brief } = richHabit();
  spec.settings = [{ key: 'rate', label: 'Rate', type: 'decimal', default: '1.25' }];
  const made = await call(client, 'app_create', { spec, brief });
  const described = await call(client, 'apps_describe', { appId: made.appId });
  expect(described.settings.values).toEqual({ rate: '1.25' });
  const input = { appId: made.appId, values: { rate: '2.50' }, baseSeq: described.seq, baseRevision: described.settings.revision };
  const read = await w.agent('read');
  await expect(read.client.callTool({ name: 'app_settings_update', arguments: input })).rejects.toThrow(/Insufficient scope/);
  const writer = await w.agent('read+write');
  expect(await call(writer.client, 'app_settings_update', input)).toMatchObject({ revision: described.settings.revision + 1, values: { rate: '2.50' } });
  expect((await call(client, 'apps_describe', { appId: made.appId })).seq).toBe(described.seq);
  await error(writer.client, 'app_settings_update', input, 'CONFLICT');
  const con = await w.member('con', made.appId, 'contributor', 'build');
  const current = await call(con.client, 'apps_describe', { appId: made.appId });
  expect(current.settings.values.rate).toBe('2.50');
  await error(con.client, 'app_settings_update', { ...input, baseRevision: current.settings.revision }, 'FORBIDDEN');
});

it('MCP uses typed budget errors and treats an unavailable Action presentation as a successful, replayable write', async () => {
  const w = await world(), { client } = await w.agent();
  const { spec, brief } = richHabit();
  const { appId } = await call(client, 'app_create', { spec, brief });
  const { records } = await call(client, 'records_create', { appId, entity: 'habit', items: [{ values: { name: 'Run' } }], idempotencyKey: 'habit' });
  const recordId = records[0].id;
  await call(client, 'records_create', { appId, entity: 'entry', items: Array.from({ length: 20 }, () => ({ values: { habit: recordId, day: w.today() } })), idempotencyKey: 'entries' });
  const defaults = { ...EVALUATION_LIMITS };
  Object.assign(EVALUATION_LIMITS, { records: 10 });
  try {
    for (const [tool, args] of [
      ['records_query', { entity: 'habit' }], ['records_get', { recordId }], ['records_query', { entity: 'entry', aggregate: { agg: 'count' } }],
    ] as const) {
      expect(await error(client, tool, { appId, ...args }, 'EVALUATION_BUDGET_EXCEEDED')).toMatchObject({ message: expect.stringContaining('complete result'), details: null });
    }
    await error(client, 'records_create', { appId, entity: 'habit', items: Array.from({ length: 7 }, () => ({ values: { name: 'Never saved' } })), idempotencyKey: 'too-large' }, 'EVALUATION_BUDGET_EXCEEDED');
    expect(w.db.prepare('SELECT count(*) AS n FROM record WHERE app_id = ?').get(appId)).toEqual({ n: 21 });
    const args = { appId, entity: 'habit', action: 'pause', recordId, idempotencyKey: 'pause' };
    const out = await call(client, 'action_run', args);
    expect(out).toMatchObject({ updated: [], created: [], changes: { updated: [recordId] }, presentation: { available: false, code: 'EVALUATION_BUDGET_EXCEEDED' } });
    Object.assign(EVALUATION_LIMITS, defaults);
    const again = await call(client, 'action_run', args);
    expect(again).toMatchObject({ updated: [{ id: recordId, values: { active: false } }], presentation: { available: true } });
    expect(w.db.prepare("SELECT count(*) AS n FROM record_event WHERE action_key = 'pause'").get()).toEqual({ n: 1 });
  } finally { Object.assign(EVALUATION_LIMITS, defaults); }
});

const projectionSpec = () => ({ dslVersion: '2', name: 'Projected Records', entities: [
  { key: 'parent', label: 'Parent', titleField: 'name', allowPrivate: true, fields: [
    { key: 'name', label: 'Name', type: 'text' }, { key: 'quantity', label: 'Quantity', type: 'number' },
    { key: 'children', label: 'Children', type: 'rollup', resultType: 'number', expression: { agg: 'count', from: 'child', via: 'parent' } },
  ] },
  { key: 'child', label: 'Child', titleField: 'name', fields: [
    { key: 'name', label: 'Name', type: 'text' }, { key: 'parent', label: 'Parent', type: 'relation', target: 'parent' },
  ] },
] });

it('publishes Record projection and rejects aggregate projection while title-only reads skip expensive Rollups', async () => {
  const w = await world(), { client } = await w.agent(), spec = projectionSpec();
  const tool = (await client.listTools()).tools.find(t => t.name === 'records_query')!;
  expect(tool.inputSchema.properties!.fields).toMatchObject({ type: 'array', maxItems: 50, items: { type: 'string' } });
  expect((tool.outputSchema!.properties as Record<string, unknown>).fields).toMatchObject({ type: 'array', items: { type: 'string' } });
  const { appId } = await call(client, 'app_create', { spec, brief: briefFor(spec) });
  const { records } = await call(client, 'records_create', { appId, entity: 'parent', items: [{ values: { name: 'A', quantity: 3 } }], idempotencyKey: 'parent' });
  await call(client, 'records_create', { appId, entity: 'child', items: Array.from({ length: 20 }, () => ({ values: { parent: records[0].id } })), idempotencyKey: 'children' });
  const projected = await call(client, 'records_query', { appId, entity: 'parent', fields: ['quantity'] });
  expect(projected.fields).toEqual(['name', 'quantity']);
  expect(projected.records[0].values).toEqual({ name: 'A', quantity: 3 });
  for (const fields of [['quantity', 'quantity'], ['unknown'], ['$createdBy']]) await error(client, 'records_query', { appId, entity: 'parent', fields }, 'VALIDATION_ERROR');
  for (const groupBy of [undefined, { field: '$createdBy' }]) await error(client, 'records_query', { appId, entity: 'parent', fields: [], aggregate: { agg: 'count' }, ...(groupBy && { groupBy }) }, 'VALIDATION_ERROR');
  const defaults = { ...EVALUATION_LIMITS };
  Object.assign(EVALUATION_LIMITS, { records: 1 });
  try {
    await error(client, 'records_query', { appId, entity: 'parent' }, 'EVALUATION_BUDGET_EXCEEDED');
    expect((await call(client, 'records_query', { appId, entity: 'parent', fields: [] })).records[0].values).toEqual({ name: 'A' });
  } finally { Object.assign(EVALUATION_LIMITS, defaults); }
});

it('presents MCP mutation batches once in receipt order and rolls back writes, events and receipts on presentation failure', async () => {
  const w = await world(), { client } = await w.agent(), spec = projectionSpec();
  const { appId } = await call(client, 'app_create', { spec, brief: briefFor(spec) });
  // Observe aggregate SQL on the production server's connection as well as this test's connection.
  const reads = vi.spyOn(Object.getPrototypeOf(w.db) as typeof w.db, 'prepare');
  const aggregateReads = () => reads.mock.calls.filter(([sql]) => sql.startsWith('SELECT id, count(*) AS n FROM')).length;
  try {
    const request = { appId, entity: 'parent', items: [{ values: { name: 'First', quantity: 1 } }, { values: { name: 'Second', quantity: 2 } }], idempotencyKey: 'parents' };
    const records = (await call(client, 'records_create', request)).records;
    expect(records.map((r: any) => r.values)).toEqual([{ name: 'First', quantity: 1, children: 0 }, { name: 'Second', quantity: 2, children: 0 }]);
    expect(aggregateReads()).toBe(1);
    const ids = records.map((r: any) => r.id);
    reads.mockClear();
    expect((await call(client, 'records_create', request)).records.map((r: any) => r.id)).toEqual(ids);
    expect(aggregateReads()).toBe(1);
    for (const [name, args] of [
      ['records_update', { recordId: ids[0], values: { quantity: 3 } }],
      ['records_update', { recordId: ids[0], op: 'increment', field: 'quantity', by: 1 }],
      ['records_set_visibility', { recordId: ids[0], visibility: 'private' }],
    ] as const) {
      reads.mockClear();
      expect((await call(client, name, { appId, ...args })).values.children).toBe(0);
      expect(aggregateReads()).toBe(1);
    }
    await call(client, 'records_delete', { appId, recordIds: ids });
    const restore = { appId, recordIds: [...ids].reverse(), idempotencyKey: 'restore-order' };
    for (let i = 0; i < 2; i++) {
      reads.mockClear();
      expect((await call(client, 'records_restore', restore)).records.map((r: any) => r.id)).toEqual(restore.recordIds);
      expect(aggregateReads()).toBe(1);
    }
    await call(client, 'records_create', { appId, entity: 'child', items: Array.from({ length: 20 }, () => ({ values: { parent: ids[0] } })), idempotencyKey: 'children' });
    const before = w.db.prepare('SELECT * FROM record WHERE id = ?').get(ids[0]);
    const events = w.db.prepare('SELECT count(*) AS n FROM record_event').get();
    const defaults = { ...EVALUATION_LIMITS };
    Object.assign(EVALUATION_LIMITS, { records: 5 });
    try {
      await error(client, 'records_update', { appId, recordId: ids[0], values: { quantity: 9 }, idempotencyKey: 'failed-presentation' }, 'EVALUATION_BUDGET_EXCEEDED');
      expect(w.db.prepare('SELECT * FROM record WHERE id = ?').get(ids[0])).toEqual(before);
      expect(w.db.prepare('SELECT count(*) AS n FROM record_event').get()).toEqual(events);
      expect(w.db.prepare("SELECT 1 FROM idempotency WHERE key = 'failed-presentation'").get()).toBeUndefined();
      await error(client, 'records_set_visibility', { appId, recordId: ids[0], visibility: 'shared', idempotencyKey: 'failed-visibility' }, 'EVALUATION_BUDGET_EXCEEDED');
      expect(w.db.prepare('SELECT * FROM record WHERE id = ?').get(ids[0])).toEqual(before);
      await call(client, 'records_delete', { appId, recordIds: ids });
      await error(client, 'records_restore', { appId, recordIds: ids, idempotencyKey: 'failed-restore' }, 'EVALUATION_BUDGET_EXCEEDED');
      expect(w.db.prepare('SELECT count(*) AS n FROM record WHERE id IN (?, ?) AND deleted_at IS NOT NULL').get(...ids)).toEqual({ n: 2 });
      expect(w.db.prepare("SELECT 1 FROM idempotency WHERE key IN ('failed-visibility', 'failed-restore')").get()).toBeUndefined();
    } finally { Object.assign(EVALUATION_LIMITS, defaults); }
  } finally { reads.mockRestore(); }
});

it('reauthorizes replay from live/trashed metadata without derived presentation and preserves permission/error order', async () => {
  const w = await world(), { client } = await w.agent(), spec = projectionSpec();
  const { appId } = await call(client, 'app_create', { spec, brief: briefFor(spec) });
  const records = (await call(client, 'records_create', { appId, entity: 'parent', items: [{ values: { name: 'Parent' } }], idempotencyKey: 'parent' })).records;
  const id = records[0].id;
  await call(client, 'records_create', { appId, entity: 'child', items: Array.from({ length: 20 }, () => ({ values: { parent: id } })), idempotencyKey: 'children' });
  const request = { appId, recordIds: [id], idempotencyKey: 'delete' };
  await call(client, 'records_delete', request);
  const defaults = { ...EVALUATION_LIMITS };
  Object.assign(EVALUATION_LIMITS, { records: 1 });
  try {
    // One explicit Record fits; its live Rollup presentation would exceed the allowance.
    expect((await call(client, 'records_delete', request)).recordIds).toEqual([id]);
    w.db.prepare('UPDATE record SET deleted_at = NULL WHERE id = ?').run(id);
    expect((await call(client, 'records_delete', request)).recordIds).toEqual([id]);
    const forged = 'r_forged';
    await error(client, 'records_delete', { ...request, recordIds: [forged] }, 'NOT_FOUND');
    // Revocation wins over the different request hash, as on the existing replay path.
    w.db.prepare("UPDATE app_member SET role = 'viewer' WHERE app_id = ? AND person_id = 'person'").run(appId);
    await error(client, 'records_delete', { ...request, recordIds: [id, forged] }, 'FORBIDDEN');
    w.db.prepare('DELETE FROM app_member WHERE app_id = ?').run(appId);
    await error(client, 'records_delete', request, 'NOT_FOUND');
  } finally { Object.assign(EVALUATION_LIMITS, defaults); }
});

it('MCP recurring completion requires the linked date baseline and publishes normalized rules and replayable effects', async () => {
  const w = await world(), { client } = await w.agent();
  const { spec, brief } = JSON.parse(await resource(client, 'boglya://recipes/recurring-task'));
  spec.entities[0].actions = [{ key: 'complete', label: 'Complete', steps: [{ update: 'task', values: { done: { value: true } } }] }];
  const { appId } = await call(client, 'app_create', { spec, brief, idempotencyKey: 'new' });
  const { records } = await call(client, 'records_create', { appId, entity: 'task', items: [{ values: { name: 'Recurring', due: '2090-01-31', recurrence: { every: 1, unit: 'day' } } }], idempotencyKey: 'create' });
  const recordId = records[0].id;
  expect(records[0].values.recurrence).toEqual({ every: 1, unit: 'day', basis: 'due', anchor: '2090-01-31' });
  await error(client, 'records_update', { appId, recordId, values: { done: true } }, 'VALIDATION_ERROR');
  const patch = { appId, recordId, values: { done: true }, ifValues: { done: false, due: '2090-01-31' }, idempotencyKey: 'complete' };
  const advanced = await call(client, 'records_update', patch);
  expect(advanced.values).toMatchObject({ due: '2090-02-01', done: false });
  expect(advanced.recurrence).toEqual({ field: 'due', previousDate: '2090-01-31', nextDate: '2090-02-01' });
  await error(client, 'records_update', { ...patch, idempotencyKey: 'second-device' }, 'CONFLICT');
  expect((await call(client, 'records_update', patch)).recurrence).toEqual(advanced.recurrence);
  await error(client, 'action_run', { appId, entity: 'task', action: 'complete', recordId }, 'VALIDATION_ERROR');
  const action = { appId, entity: 'task', action: 'complete', recordId, ifValues: { done: false, due: '2090-02-01' }, idempotencyKey: 'action' };
  const run = await call(client, 'action_run', action);
  expect(run.subject.values).toMatchObject({ due: '2090-02-02', done: false });
  expect(run.recurrence).toEqual({ field: 'due', previousDate: '2090-02-01', nextDate: '2090-02-02', recordId });
  expect((await call(client, 'action_run', action)).recurrence).toEqual(run.recurrence);
  const replay = await call(client, 'records_update', patch); expect(replay.values.due).toBe('2090-02-02'); expect(replay.recurrence).toEqual(advanced.recurrence);
  await error(client, 'records_query', { appId, entity: 'task', sort: [{ field: 'recurrence' }] }, 'VALIDATION_ERROR');
  const tools = (await client.listTools()).tools;
  expect(tools.find(t => t.name === 'action_run')!.inputSchema.properties).toHaveProperty('ifValues');
  expect(tools.find(t => t.name === 'records_update')!.outputSchema!.properties).toHaveProperty('recurrence');
});
