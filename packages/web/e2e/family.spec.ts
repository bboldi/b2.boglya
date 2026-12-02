import { mock } from 'node:test';
import type { Page } from '@playwright/test';
import { test as base, expect, signIn } from './acceptance-fixture.ts';
import { appFrom, member, type App, type BrowserSession, type RecordRow } from '../../server/test/acceptance/helpers.ts';
import { familyPantry } from '../../server/test/acceptance/family.ts';
import { NOW, TODAY, TIMEZONE, addDays, corpus, seedApp } from '../../server/test/acceptance/ten-apps/corpus.ts';

type Person = { session: BrowserSession; page: Page };
type Family = { app: App; milk: RecordRow; cupboard: RecordRow; parent: Person; kid: Person; grandparent: Person };
const tomorrow = addDays(TODAY, 1);
const stock = (page: Page) => page.getByRole('region', { name: 'Stock items', exact: true });
const row = (page: Page, id: string) => stock(page).locator(`[data-record-id="${id}"]`);
const metric = (page: Page, name: string) => page.getByRole('region', { name, exact: true }).locator('.metric-value');
const calendar = (page: Page) => page.getByRole('region', { name: 'Expiry calendar', exact: true });
const dayButton = (page: Page, day: string) => calendar(page).getByRole('button', { name: new RegExp(new Intl.DateTimeFormat('en', { timeZone: 'UTC', dateStyle: 'full' }).format(new Date(`${day}T12:00:00Z`))) });
const cupboardRow = (page: Page, id: string) => page.getByRole('region', { name: 'Cupboards', exact: true }).locator(`[data-record-id="${id}"]`);
const fullCupboard = (page: Page, id: string) => page.getByRole('region', { name: 'Full cupboards', exact: true }).locator(`[data-record-id="${id}"]`);

async function open(page: Page, url: string, appId: string) {
  const live = page.waitForResponse(response => response.url().endsWith(`/api/apps/${appId}/events`));
  await page.goto(url);
  expect((await live).status()).toBe(200);
}

const test = base.extend<{ family: Family }>({
  family: async ({ world, context, page, newContext }, use) => {
    // Bootstrap is a separate process; freeze only Date afterwards, keeping HTTP/SSE timers real.
    mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) });
    try {
      await world.owner.json('/api/auth/update-user', 'POST', { name: 'parent' });
      const kidSession = await world.invite('kid'), grandparentSession = await world.invite('grandparent');
      const app = await appFrom(await world.owner.agent(), familyPantry());
      await member(world.owner, app.appId, kidSession, 'contributor');
      await member(world.owner, app.appId, grandparentSession, 'viewer');
      const [cupboard] = await world.owner.json<RecordRow[]>(`/api/apps/${app.appId}/records`, 'POST', { entity: 'cupboard', items: [{ values: { name: 'Family cupboard' } }] }, 201);
      const [milk] = await world.owner.json<RecordRow[]>(`/api/apps/${app.appId}/records`, 'POST', { entity: 'item', items: [{ values: { name: 'Milk', quantity: 3, price: '2.50', expires: TODAY, cupboard: cupboard!.id } }] }, 201);
      const kidContext = await newContext(), grandparentContext = await newContext();
      const parent = { session: world.owner, page }, kid = { session: kidSession, page: await kidContext.newPage() }, grandparent = { session: grandparentSession, page: await grandparentContext.newPage() };
      for (const [browserContext, person] of [[context, parent], [kidContext, kid], [grandparentContext, grandparent]] as const) {
        await signIn(browserContext, person.session);
        // Like world.events: a stale cursor flushes a reload event immediately, proving subscription readiness.
        await browserContext.route('**/api/apps/*/events', route => route.continue({ headers: { ...route.request().headers(), 'last-event-id': '0-0' } }));
        await person.page.clock.setFixedTime(new Date(NOW));
        await open(person.page, `${world.url}/a/${app.slug}/v/stock`, app.appId);
        await expect(row(person.page, milk!.id).locator('.counter-value')).toHaveText('3');
        await expect(metric(person.page, 'Total quantity')).toHaveText('3');
      }
      await use({ app, milk: milk!, cupboard: cupboard!, parent, kid, grandparent });
    } finally { mock.timers.reset(); }
  },
});
test.use({ timezoneId: TIMEZONE });

test('family live updates: a new row, counter, metric and calendar marker reach both other open Views without reload', async ({ world, family: { app, milk, parent, kid, grandparent } }) => {
  const readers = [kid.page, grandparent.page], loads = [0, 0];
  readers.forEach((page, i) => page.on('domcontentloaded', () => { loads[i]!++; }));
  for (const page of readers) await expect(dayButton(page, TODAY).locator('.agenda-today-dot')).toHaveCount(1);
  await stock(parent.page).getByRole('textbox', { name: 'Quick add', exact: true }).fill('Oats');
  await stock(parent.page).getByRole('button', { name: 'Add', exact: true }).click();
  for (const page of readers) {
    await expect(stock(page).getByRole('link', { name: 'Oats', exact: true })).toBeVisible();
    await expect(metric(page, 'Items')).toHaveText('2');
  }
  await parent.page.goto(`${world.url}/a/${app.slug}/r/${milk.id}`);
  await parent.page.getByRole('button', { name: 'Edit', exact: true }).click();
  await parent.page.getByLabel('Item', { exact: true }).fill('Family milk');
  await parent.page.getByLabel('Quantity', { exact: true }).fill('7');
  await parent.page.getByLabel('Expires', { exact: true }).fill(tomorrow);
  await parent.page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(parent.page.getByLabel('Quantity', { exact: true })).toHaveCount(0);
  for (const page of readers) {
    await expect(row(page, milk.id).getByRole('link', { name: 'Family milk', exact: true })).toBeVisible();
    await expect(row(page, milk.id).locator('.counter-value')).toHaveText('7');
    await expect(metric(page, 'Total quantity')).toHaveText('8');
    await expect(dayButton(page, TODAY).locator('.agenda-today-dot')).toHaveCount(0);
    await expect(dayButton(page, tomorrow).locator('.agenda-today-dot')).toHaveCount(1);
  }
  expect(loads).toEqual([0, 0]);
});

test('family counter: simultaneous taps from parent and kid both count', async ({ world, family: { app, milk, parent, kid, grandparent } }) => {
  const endpoint = `/api/apps/${app.appId}/records/${milk.id}`;
  let release!: () => void, arrived!: () => void, pending = 0;
  const held = new Promise<void>(resolve => { release = resolve; });
  const both = new Promise<void>(resolve => { arrived = resolve; });
  for (const person of [parent, kid]) await person.page.route(`**${endpoint}`, async route => {
    if (route.request().method() !== 'PATCH') return route.continue();
    expect(route.request().postDataJSON()).toEqual({ op: 'increment', field: 'quantity', by: 1 });
    if (++pending === 2) arrived();
    await held;
    await route.continue();
  });
  try {
    await Promise.all([parent, kid].map(person => row(person.page, milk.id).getByRole('button', { name: 'One more: Quantity: Milk', exact: true }).click()));
    await both;
  } finally { release(); }
  for (const person of [parent, kid, grandparent]) await expect(row(person.page, milk.id).locator('.counter-value')).toHaveText('5');
  expect((await world.owner.json<RecordRow>(endpoint)).values.quantity).toBe(5);
});

test('family Undo: an intervening change by parent is refused with a message and preserves both taps', async ({ family: { milk, parent, kid, grandparent } }) => {
  await row(kid.page, milk.id).getByRole('button', { name: 'One more: Quantity: Milk', exact: true }).click();
  await expect(kid.page.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  await expect(row(parent.page, milk.id).locator('.counter-value')).toHaveText('4');
  await row(parent.page, milk.id).getByRole('button', { name: 'One more: Quantity: Milk', exact: true }).click();
  await expect(row(kid.page, milk.id).locator('.counter-value')).toHaveText('5');
  const refused = kid.page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith(`/records/${milk.id}/undo`));
  await kid.page.getByRole('button', { name: 'Undo', exact: true }).click();
  expect((await refused).status()).toBe(409);
  await expect(kid.page.getByText('Changed by someone else since; not undone.', { exact: true })).toBeVisible();
  for (const person of [parent, kid, grandparent]) await expect(row(person.page, milk.id).locator('.counter-value')).toHaveText('5');
});

test('family form conflict: kid chooses Use theirs for the name and Keep mine for quantity after parent saves', async ({ world, family: { app, milk, parent, kid, grandparent } }) => {
  const endpoint = `/api/apps/${app.appId}/records/${milk.id}`;
  for (const person of [parent, kid]) {
    await person.page.goto(`${world.url}/a/${app.slug}/r/${milk.id}`);
    await person.page.getByRole('button', { name: 'Edit', exact: true }).click();
  }
  await kid.page.getByLabel('Item', { exact: true }).fill('Kid milk');
  await kid.page.getByLabel('Quantity', { exact: true }).fill('7');
  await parent.page.getByLabel('Item', { exact: true }).fill('Parent milk');
  await parent.page.getByLabel('Quantity', { exact: true }).fill('5');
  await parent.page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(parent.page.getByLabel('Quantity', { exact: true })).toHaveCount(0);
  const nameConflict = kid.page.getByRole('alert').filter({ hasText: 'Item was changed elsewhere to:' });
  const quantityConflict = kid.page.getByRole('alert').filter({ hasText: 'Quantity was changed elsewhere to:' });
  await expect(nameConflict).toContainText('Parent milk');
  await expect(quantityConflict).toContainText('5');
  await expect(kid.page.getByLabel('Quantity', { exact: true })).toHaveValue('7');
  await kid.page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(kid.page.getByText('Choose which value to keep for each detail changed elsewhere.', { exact: true })).toBeVisible();
  expect((await world.owner.json<RecordRow>(endpoint)).values).toMatchObject({ name: 'Parent milk', quantity: 5 });
  await nameConflict.getByRole('button', { name: 'Use theirs', exact: true }).click();
  await quantityConflict.getByRole('button', { name: 'Keep mine', exact: true }).click();
  await kid.page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(kid.page.getByLabel('Quantity', { exact: true })).toHaveCount(0);
  expect((await world.owner.json<RecordRow>(endpoint)).values).toMatchObject({ name: 'Parent milk', quantity: 7 });
  await expect(row(grandparent.page, milk.id).locator('.counter-value')).toHaveText('7');
  await expect(row(grandparent.page, milk.id).getByRole('link', { name: 'Parent milk', exact: true })).toBeVisible();
});

async function writeFrom(page: Page, path: string, method: string, body: object) {
  return page.evaluate(async ({ path, method, body }) => {
    const csrf = document.cookie.split('; ').find(cookie => cookie.startsWith('bg_csrf='))?.slice('bg_csrf='.length) ?? '';
    const response = await fetch(path, { method, headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }, { path, method, body });
}

test('family roles: Viewer has no writes and Contributor cannot edit App Settings or General structure', async ({ world, family: { app, milk, parent, kid, grandparent } }) => {
  const viewer = grandparent.page, contributor = kid.page, base = `/api/apps/${app.appId}`;
  await expect(viewer.locator('.fab')).toHaveCount(0);
  await expect(stock(viewer).getByRole('textbox', { name: 'Quick add', exact: true })).toHaveCount(0);
  await expect(row(viewer, milk.id).locator('.counter-value')).toHaveText('3');
  await expect(row(viewer, milk.id).getByRole('button')).toHaveCount(0);
  expect(await writeFrom(viewer, `${base}/records/${milk.id}`, 'PATCH', { values: { quantity: 99 } })).toMatchObject({ status: 403, body: { error: { code: 'FORBIDDEN' } } });
  expect(await writeFrom(viewer, `${base}/records`, 'POST', { entity: 'item', items: [{ values: { name: 'Forbidden' } }] })).toMatchObject({ status: 403, body: { error: { code: 'FORBIDDEN' } } });
  await viewer.goto(`${world.url}/a/${app.slug}/v/expiring`);
  await expect(viewer.getByRole('link', { name: 'Milk', exact: true })).toBeVisible();
  await expect(viewer.getByRole('checkbox')).toHaveCount(0);
  await viewer.goto(`${world.url}/a/${app.slug}/r/${milk.id}?edit=1`);
  await expect(viewer.getByRole('heading', { name: 'Milk', exact: true })).toBeVisible();
  await expect(viewer.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await expect(viewer.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  for (const person of [parent, kid, grandparent]) await person.page.goto(`${world.url}/a/${app.slug}/settings`);
  await expect(parent.page.getByRole('group', { name: 'Name and appearance', exact: true })).toBeVisible();
  for (const page of [viewer, contributor]) {
    const settings = page.getByRole('group', { name: 'App Settings', exact: true });
    await expect(settings).toContainText('Currency: EUR');
    await expect(settings.getByRole('combobox', { name: 'Currency', exact: true })).toHaveCount(0);
    await expect(settings.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
    await expect(page.getByRole('group', { name: 'Name and appearance', exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'History', exact: true })).toHaveCount(0);
    expect(await writeFrom(page, `${base}/settings`, 'PATCH', { values: { currency: 'HUF' }, baseRevision: 1, baseSeq: app.seq })).toMatchObject({ status: 403, body: { error: { code: 'FORBIDDEN' } } });
    expect(await writeFrom(page, base, 'PUT', { baseSeq: app.seq, spec: { ...app.spec, name: 'Forbidden rename' } })).toMatchObject({ status: 403, body: { error: { code: 'FORBIDDEN' } } });
  }
  await contributor.goto(`${world.url}/a/${app.slug}/history`);
  await expect(contributor.getByText('This page could not be found.', { exact: true })).toBeVisible();
  expect((await world.owner.json<RecordRow>(`${base}/records/${milk.id}`)).values.quantity).toBe(3);
});

test('family privacy: kid’s Private stock is absent from Viewer lists, metrics, calendar, Rollup list and Record History; Owner sees it', async ({ world, family: { app, milk, cupboard, parent, kid, grandparent } }) => {
  for (const person of [parent, kid, grandparent]) {
    await expect(metric(person.page, 'Full cupboard count')).toHaveText('0');
    await expect(fullCupboard(person.page, cupboard.id)).toHaveCount(0);
  }
  await kid.page.locator('.fab').click();
  await kid.page.getByLabel('Item', { exact: true }).fill('Private chocolate');
  await kid.page.getByLabel('Quantity', { exact: true }).fill('40');
  await kid.page.getByLabel('Expires', { exact: true }).fill(tomorrow);
  await kid.page.getByRole('combobox', { name: 'Cupboard', exact: true }).selectOption(cupboard.id);
  await kid.page.getByRole('combobox', { name: 'Visibility', exact: true }).selectOption('private');
  const created = kid.page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith(`/api/apps/${app.appId}/records`));
  await kid.page.getByRole('button', { name: 'Save', exact: true }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const [secret] = await response.json() as RecordRow[];
  await expect(stock(parent.page).getByRole('link', { name: 'Private chocolate', exact: true })).toBeVisible();
  await expect(metric(parent.page, 'Total quantity')).toHaveText('43');
  // A Shared mutation forces a fresh Viewer read after the Private create, so absence cannot be a stale cache.
  await row(parent.page, milk.id).getByRole('button', { name: 'One more: Quantity: Milk', exact: true }).click();
  await open(kid.page, `${world.url}/a/${app.slug}/v/stock`, app.appId);
  for (const person of [parent, kid]) {
    await expect(metric(person.page, 'Items')).toHaveText('2');
    await expect(metric(person.page, 'Total quantity')).toHaveText('44');
    await expect(cupboardRow(person.page, cupboard.id)).toContainText('44');
    await expect(dayButton(person.page, tomorrow).locator('.agenda-today-dot')).toHaveCount(1);
    await expect(metric(person.page, 'Full cupboard count')).toHaveText('1');
    await expect(fullCupboard(person.page, cupboard.id)).toContainText('44');
  }
  const viewer = grandparent.page;
  // The kid's Private stock must not make the cupboard "full" for the Viewer, in the list or the count.
  await expect(metric(viewer, 'Full cupboard count')).toHaveText('0');
  await expect(fullCupboard(viewer, cupboard.id)).toHaveCount(0);
  await expect(row(viewer, milk.id).locator('.counter-value')).toHaveText('4');
  await expect(metric(viewer, 'Items')).toHaveText('1');
  await expect(metric(viewer, 'Total quantity')).toHaveText('4');
  await expect(cupboardRow(viewer, cupboard.id)).toContainText('4');
  await expect(cupboardRow(viewer, cupboard.id)).not.toContainText('44');
  await expect(dayButton(viewer, tomorrow).locator('.agenda-today-dot')).toHaveCount(0);
  await expect(viewer.getByText('Private chocolate', { exact: true })).toHaveCount(0);
  await dayButton(viewer, tomorrow).click();
  await expect(calendar(viewer).getByText('Nothing on this day.', { exact: true })).toBeVisible();
  expect((await grandparent.session.request(`/api/apps/${app.appId}/records/${secret!.id}/history`)).status).toBe(404);
  await viewer.goto(`${world.url}/a/${app.slug}/r/${secret!.id}`);
  await expect(viewer.getByText('This page could not be found.', { exact: true })).toBeVisible();
  await expect(viewer.getByText('Private chocolate', { exact: true })).toHaveCount(0);
  await expect(viewer.locator('summary').filter({ hasText: 'History' })).toHaveCount(0);
  await parent.page.goto(`${world.url}/a/${app.slug}/r/${secret!.id}`);
  await parent.page.locator('summary').filter({ hasText: 'History' }).click();
  await expect(parent.page.getByRole('listitem').filter({ hasText: 'Added' }).getByText('kid', { exact: true })).toBeVisible();
  await expect(parent.page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
});

test('family App Settings: parent’s currency label change reaches kid and grandparent live', async ({ world, family: { app, milk, parent, kid, grandparent } }) => {
  for (const person of [kid, grandparent]) await expect(row(person.page, milk.id)).toContainText('€2.50');
  await parent.page.goto(`${world.url}/a/${app.slug}/settings`);
  const settings = parent.page.getByRole('group', { name: 'App Settings', exact: true });
  await settings.getByRole('combobox', { name: 'Currency', exact: true }).fill('HUF');
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(settings.getByText('Saved.', { exact: true })).toBeVisible();
  for (const person of [kid, grandparent]) {
    await expect(row(person.page, milk.id)).toContainText('Ft 2.50');
    await expect(row(person.page, milk.id)).not.toContainText('€');
  }
});

test('family Record History: parent, kid and kid via an MCP client have distinct actors and before/after values', async ({ world, family: { app, milk, parent, kid, grandparent } }) => {
  await row(parent.page, milk.id).getByRole('button', { name: 'One more: Quantity: Milk', exact: true }).click();
  await expect(row(kid.page, milk.id).locator('.counter-value')).toHaveText('4');
  await row(kid.page, milk.id).getByRole('button', { name: 'One more: Quantity: Milk', exact: true }).click();
  await expect(row(grandparent.page, milk.id).locator('.counter-value')).toHaveText('5');
  const agent = await kid.session.agent('read+write');
  await agent.call('records_update', { appId: app.appId, recordId: milk.id, values: { quantity: 6 } });
  await grandparent.page.goto(`${world.url}/a/${app.slug}/r/${milk.id}`);
  await grandparent.page.locator('summary').filter({ hasText: 'History' }).click();
  const history = grandparent.page.getByRole('listitem');
  await expect(history.filter({ has: grandparent.page.getByText('parent', { exact: true }) }).filter({ hasText: '3 → 4' })).toContainText('Quantity');
  await expect(history.filter({ has: grandparent.page.getByText('kid', { exact: true }) }).filter({ hasText: '4 → 5' })).toContainText('Quantity');
  await expect(history.filter({ hasText: /kid via Acceptance / }).filter({ hasText: '5 → 6' })).toContainText('Quantity');
  await expect(grandparent.page.getByRole('button', { name: /^Restore / })).toHaveCount(0);
});

test('family create context: parent and kid add guests to their independently selected Party Planner events', async ({ world, family: { parent, kid, grandparent } }) => {
  const fixture = corpus.find(fixture => fixture.key === '07-event')!, agent = await world.owner.agent();
  const { appId } = await agent.call<{ appId: string }>('app_create', { spec: fixture.spec, brief: fixture.brief });
  const app = await agent.call<App>('apps_describe', { appId });
  await member(world.owner, appId, kid.session, 'contributor');
  await member(world.owner, appId, grandparent.session, 'viewer');
  const { ids } = await seedApp(world.owner, app, { records: { event: fixture.seeds.records.event! } });
  for (const person of [parent, kid, grandparent]) await open(person.page, `${world.url}/a/${app.slug}/v/events?event=`, appId);
  const birthday = ids.event!['lili-s-7th-birthday']!, garden = ids.event!['garden-party']!;
  // Start explicitly unselected: clicking a selectFirst default would toggle it off.
  for (const [person, id] of [[parent, birthday], [kid, garden], [grandparent, birthday]] as const) {
    const selected = person.page.locator(`[data-record-id="${id}"] .record-title`);
    await selected.click();
    await expect(selected).toHaveAttribute('aria-pressed', 'true');
    await expect(person.page).toHaveURL(new RegExp(`event=${id}`));
  }
  await expect(parent.page.locator('.block-board').getByRole('link', { name: 'Add guest', exact: true })).toHaveAttribute('href', new RegExp(birthday));
  await expect(kid.page.locator('.block-board').getByRole('link', { name: 'Add guest', exact: true })).toHaveAttribute('href', new RegExp(garden));
  await parent.page.locator('.block-board').getByRole('link', { name: 'Add guest', exact: true }).click();
  await kid.page.locator('.block-board').getByRole('link', { name: 'Add guest', exact: true }).click();
  await expect(parent.page.getByText("Adding to: Lili's 7th birthday", { exact: true })).toBeVisible();
  await expect(kid.page.getByText('Adding to: Garden party', { exact: true })).toBeVisible();
  await parent.page.getByLabel('Name', { exact: true }).fill('Parent guest');
  await kid.page.getByLabel('Name', { exact: true }).fill('Kid guest');
  const saves = [parent, kid].map(person => person.page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith(`/api/apps/${appId}/records`)));
  await Promise.all([parent, kid].map(person => person.page.getByRole('button', { name: 'Save', exact: true }).click()));
  for (const response of await Promise.all(saves)) expect(response.status()).toBe(201);
  const { records } = await world.owner.json<{ records: RecordRow[] }>(`/api/apps/${appId}/records/query`, 'POST', { entity: 'guest' });
  expect(records).toHaveLength(2);
  expect(records.find(record => record.values.name === 'Parent guest')).toMatchObject({ createdBy: parent.session.personId, values: { event: { id: birthday, title: "Lili's 7th birthday" } } });
  expect(records.find(record => record.values.name === 'Kid guest')).toMatchObject({ createdBy: kid.session.personId, values: { event: { id: garden, title: 'Garden party' } } });
  await expect(parent.page.locator('.block-board').getByRole('link', { name: 'Parent guest', exact: true })).toBeVisible();
  await expect(parent.page.locator('.block-board').getByRole('link', { name: 'Kid guest', exact: true })).toHaveCount(0);
  await expect(kid.page.locator('.block-board').getByRole('link', { name: 'Kid guest', exact: true })).toBeVisible();
  await expect(kid.page.locator('.block-board').getByRole('link', { name: 'Parent guest', exact: true })).toHaveCount(0);
  await expect(grandparent.page.locator('.block-board').getByRole('link', { name: 'Parent guest', exact: true })).toBeVisible();
  await expect(grandparent.page.locator('.block-board').getByRole('link', { name: 'Kid guest', exact: true })).toHaveCount(0);
});
