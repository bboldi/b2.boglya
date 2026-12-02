import AxeBuilder from '@axe-core/playwright';
import { join } from 'node:path';
import { test, expect, signIn } from './acceptance-fixture.ts';
import { appFrom, member } from '../../server/test/acceptance/helpers.ts';

// Slice 1 (blocks-protocol.md): every remaining screen in the pilot's visual language. PILOT_SHOTS=<dir> also saves viewport screenshots.
const shots = process.env.PILOT_SHOTS, prefix = process.env.PILOT_PREFIX ?? '';
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
// What dslVersion 1 called a deadline: a row is subdued when done, danger when its day has passed and it is not done.
const overdue = [{ when: { field: 'done' }, use: 'subdued' }, { when: { fn: 'and', args: [{ fn: 'not', args: [{ field: 'done' }] }, { fn: 'lt', args: [{ field: 'due' }, { var: 'today' }] }] }, use: 'danger' }];
const spec = {
  dslVersion: '2', name: 'Household tasks', description: 'Chores, errands and who does them.', icon: 'list-checks', accentColor: 'blue', timezone: 'UTC',
  entities: [
    { key: 'task', label: 'Task', titleField: 'name', allowPrivate: true, fields: [
      { key: 'name', label: 'Name', type: 'text', required: true },
      { key: 'done', label: 'Done', type: 'boolean', default: false },
      { key: 'area', label: 'Area', type: 'choice', options: [{ key: 'kitchen', label: 'Kitchen', color: 'orange' }, { key: 'garden', label: 'Garden', color: 'green' }, { key: 'errands', label: 'Errands', color: 'purple' }] },
      { key: 'due', label: 'Due', type: 'date' },
      { key: 'minutes', label: 'Minutes', type: 'number', integer: true, min: 0, unit: 'min' },
      { key: 'urgent', label: 'Urgent', type: 'boolean', default: false },
      { key: 'notes', label: 'Notes', type: 'longText' },
    ] },
    { key: 'log', label: 'Log', titleField: 'entry', allowPrivate: false, fields: [
      { key: 'entry', label: 'Entry', type: 'text', required: true, default: 'Done' },
      { key: 'task', label: 'Task', type: 'relation', target: 'task', required: true },
      { key: 'day', label: 'Day', type: 'date', required: true, defaultToday: true },
    ] },
  ],
  views: [
    { key: 'todo', label: 'To do', blocks: [{ type: 'list', entity: 'task', leading: { control: 'check', field: 'done' }, supporting: ['area', 'due'], rowEmphasis: overdue, create: true, quickAdd: true, refine: true }] },
    { key: 'all', label: 'All tasks', blocks: [{ type: 'table', entity: 'task', leading: { control: 'check', field: 'done' }, fields: ['area', 'due', 'minutes', 'urgent'], rowEmphasis: overdue, refine: true }] },
    { key: 'agenda', label: 'Agenda', blocks: [{ type: 'calendar', entity: 'task', dateField: 'due', leading: { control: 'check', field: 'done' }, supporting: ['area'], create: true }] },
  ],
};
const tasks = [
  { name: 'Water the tomatoes', area: 'garden', due: day(0), minutes: 10, done: false, urgent: false, notes: 'Use the rain barrel first.\nThe hose leaks at the tap.' },
  { name: 'Take out the recycling', area: 'kitchen', due: day(0), minutes: 5, done: true, urgent: false },
  { name: 'Pick up the parcel from the post office before it is sent back', area: 'errands', due: day(-2), minutes: 30, done: false, urgent: true },
  { name: 'Descale the kettle', area: 'kitchen', due: day(1), minutes: 20, done: false, urgent: false },
  { name: 'Mow the lawn', area: 'garden', due: day(3), minutes: 45, done: false, urgent: false },
  { name: 'Book the chimney sweep', due: day(6), done: false, urgent: false },
];

for (const [width, height] of [[390, 844], [1280, 800]] as const) for (const colorScheme of ['light', 'dark'] as const) {
  test(`Slice 1 screens at ${width}px, ${colorScheme}; fit, axe and zero CSP violations`, async ({ world, context, page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme });
    async function capture(name: string) {
      await expect(page.locator('.spinner')).toHaveCount(0);
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), `${name} fits viewport`).toBeLessThanOrEqual(width);
      const results = await new AxeBuilder({ page }).analyze();
      await test.info().attach(`${name}-axe`, { body: JSON.stringify(results, null, 2), contentType: 'application/json' });
      expect.soft(results.violations.filter(violation => violation.impact === 'serious' || violation.impact === 'critical'), `${name}: no serious/critical axe violations`).toEqual([]);
      if (shots) await page.screenshot({ path: join(shots, `${prefix}${name}-${width}-${colorScheme}.png`) });
    }
    await page.goto(`${world.url}/home/login`);
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    await capture('login');

    const agent = await world.owner.agent();
    const app = await appFrom(agent, spec), { appId } = app;
    for (const [name, icon, accentColor] of [['Shopping', 'shopping-cart', 'green'], ['Habit tracker', 'target', 'teal'], ['Recipes', 'chef-hat', 'orange'], ['Family dates', 'calendar', 'purple'], ['Reading list', 'book-open', 'pink']]) {
      await appFrom(agent, { dslVersion: '2', name, icon, accentColor, entities: [{ key: 'entry', label: 'Entry', titleField: 'name', allowPrivate: false, fields: [{ key: 'name', label: 'Name', type: 'text' }] }], views: [{ key: 'all', label: 'All', blocks: [{ type: 'list', entity: 'entry', create: true }] }] });
    }
    const person = await world.invite('Bea');
    await member(world.owner, appId, person, 'editor');
    const ids: string[] = [];
    for (const values of tasks) ids.push((await world.owner.json<{ id: string }[]>(`/api/apps/${appId}/records`, 'POST', { entity: 'task', items: [{ values, visibility: 'shared' }] }, 201))[0]!.id);
    for (const offset of [0, -1, -2, -4, -5, -8]) await world.owner.json(`/api/apps/${appId}/records`, 'POST', { entity: 'log', items: [{ values: { entry: 'Done', task: ids[0], day: day(offset) }, visibility: 'shared' }] }, 201);
    await world.owner.json(`/api/apps/${appId}/records/${ids[5]}`, 'DELETE', undefined, 204);
    await signIn(context, world.owner);

    await page.goto(`${world.url}/home/`);
    await expect(page.locator('.app-grid-link')).toHaveCount(6);
    await capture('home');

    await page.goto(`${world.url}/a/${app.slug}/v/todo`);
    await expect(page.getByRole('link', { name: 'Water the tomatoes', exact: true })).toBeVisible();
    await capture('list');
    await page.getByRole('button', { name: 'Filter and sort', exact: true }).click();
    await page.getByLabel('Area', { exact: true }).selectOption('garden');
    await page.getByLabel('Sort by', { exact: true }).selectOption('due');
    await expect(page.getByRole('dialog', { name: 'Filter and sort' })).toBeVisible();
    await capture('filter-sheet');
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Descale the kettle', exact: true })).toHaveCount(0);
    await capture('list-filtered');

    await page.goto(`${world.url}/a/${app.slug}/r/${ids[0]}?from=todo`);
    await expect(page.getByRole('heading', { name: 'Water the tomatoes', exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Log — Task' }).getByRole('link', { name: 'Done', exact: true })).toHaveCount(6);
    await capture('detail');
    await expect(page.getByRole('link', { name: 'Back to App', exact: true })).toHaveAttribute('href', `/a/${app.slug}/v/todo`);

    await page.goto(`${world.url}/a/${app.slug}/v/all`);
    await expect(page.getByRole('link', { name: 'Water the tomatoes', exact: true })).toBeVisible();
    await capture('table');

    await page.goto(`${world.url}/a/${app.slug}/v/agenda`);
    await expect(page.getByRole('group', { name: 'Week', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Water the tomatoes', exact: true })).toBeVisible();
    await capture('agenda');

    await page.goto(`${world.url}/a/${app.slug}/new/task?from=todo`);
    await expect(page.getByRole('checkbox', { name: 'Urgent', exact: true })).not.toBeChecked();
    await page.getByRole('checkbox', { name: 'Urgent', exact: true }).click();
    await expect(page.getByRole('checkbox', { name: 'Urgent', exact: true })).toBeChecked();
    await capture('form-switch');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'Discard and leave' }).click();

    await page.goto(`${world.url}/a/${app.slug}/trash`);
    await expect(page.getByRole('button', { name: 'Restore Book the chimney sweep' })).toBeVisible();
    await capture('trash');
    await page.goto(`${world.url}/a/${app.slug}/settings`);
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
    await capture('settings');
    await page.goto(`${world.url}/a/${app.slug}/members`);
    await expect(page.getByRole('button', { name: 'Change Bea' })).toBeVisible();
    await capture('members');
    await page.goto(`${world.url}/home/account`);
    await expect(page.getByRole('heading', { name: 'Account', exact: true })).toBeVisible();
    await capture('account');
    await page.goto(`${world.url}/home/connections`);
    await expect(page.getByRole('heading', { name: 'Connections', exact: true })).toBeVisible();
    await capture('connections');
    await page.goto(`${world.url}/home/admin`);
    await expect(page.getByRole('heading', { name: 'Admin', exact: true })).toBeVisible();
    await capture('admin');
  });
}
