import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { addDays, createApp, expect, records, signIn, test, today } from './v2-fixture.ts';

// The rest of the slice 2 catalog in one App: row layout, structure Blocks with conditional presentation, every selector, selection,
// stand-alone Controls, an Action instruction, board, table, cards, calendar and the theme tokens.
const by = (text: string) => ({ text, by: 'agent' });
const empty = (name: string) => ({ fn: 'isEmpty', args: [{ var: `view.${name}` }] });
const recipe = () => ({
  spec: {
    dslVersion: '2', name: 'Tasks', icon: 'list-checks', accentColor: 'purple', theme: { density: 'compact', shape: 'soft', mode: 'dark', rows: 'divided' },
    entities: [{
      key: 'task', label: 'Task', titleField: 'title', allowPrivate: false,
      fields: [
        { key: 'title', label: 'Title', type: 'text', required: true },
        { key: 'done', label: 'Done', type: 'boolean', default: false },
        { key: 'due', label: 'Due', type: 'date' },
        { key: 'stage', label: 'Stage', type: 'choice', default: 'todo', options: [{ key: 'todo', label: 'To do' }, { key: 'doing', label: 'Doing', color: 'blue' }, { key: 'finished', label: 'Finished', color: 'green' }] },
        { key: 'times', label: 'Times', type: 'number', integer: true, min: 0, max: 9, default: 0 },
        { key: 'owner', label: 'Owner', type: 'person', defaultCurrentPerson: true },
      ],
      detail: { groups: [{ label: 'What', fields: ['title', { field: 'stage', emphasis: [{ when: { field: 'done' }, use: 'success' }] }] }, { label: 'When', fields: ['due', { field: 'times', visibleWhen: { field: 'done' } }, 'done'] }] },
      form: { groups: [{ label: 'What', fields: ['title', 'stage'] }, { label: 'When', fields: ['due', 'owner'] }] },
      actions: [
        { key: 'finish', label: 'Finish', steps: [{ update: 'task', values: { done: { value: true }, stage: { value: 'finished' } } }] },
        { key: 'go_board', label: 'Open the board', steps: [{ navigate: 'board' }] },
      ],
    }],
    views: [
      { key: 'overview', label: 'Overview',
        variables: [{ name: 'week', type: 'period', unit: 'week' }, { name: 'stage', type: 'option', entity: 'task', field: 'stage' }, { name: 'q', type: 'text' }, { name: 'task', type: 'record', entity: 'task' }],
        blocks: [
          { type: 'heading', text: 'This week', emphasis: 'emphasised' },
          { type: 'text', text: 'Every task due in the chosen week.', visibleWhen: empty('q') },
          { type: 'list', entity: 'task', width: 'half', label: 'Due', select: 'task',
            filter: { and: [{ field: 'due', op: 'eq', value: { var: 'view.week' } }, { field: 'stage', op: 'eq', value: { var: 'view.stage' } }, { field: 'title', op: 'contains', value: { var: 'view.q' } }] },
            leading: { control: 'check', field: 'done' }, supporting: [{ field: 'stage', emphasis: [{ when: { field: 'done' }, use: 'subdued' }] }], trailing: { control: 'counter', field: 'times' },
            rowEmphasis: [{ when: { fn: 'gte', args: [{ field: 'times' }, { value: 3 }] }, use: 'warning' }] },
          { type: 'section', width: 'half', label: 'Selected', blocks: [
            { type: 'text', text: 'Pick a task on the left.', visibleWhen: empty('task') },
            { type: 'control', control: 'progress', entity: 'task', record: 'task', label: 'Times', shape: 'ring', state: { field: 'times' }, target: { value: 5 } },
            { type: 'control', control: 'button', entity: 'task', record: 'task', icon: 'flag', on: { press: 'finish' } },
          ] },
          { type: 'control', control: 'button', entity: 'task', width: 'third', on: { press: 'go_board' } },
        ] },
      { key: 'board', label: 'Board', blocks: [{ type: 'board', entity: 'task', groupBy: 'stage', fields: ['due'], create: true }] },
      { key: 'more', label: 'More', variables: [{ name: 'who', type: 'person' }, { name: 'day', type: 'day', selector: 'picker' }], blocks: [
        { type: 'table', entity: 'task', label: 'Mine', filter: { field: 'owner', op: 'eq', value: { var: 'view.who' } }, sort: [{ field: 'title' }], fields: ['stage', 'due', 'times'], leading: { control: 'check', field: 'done' } },
        { type: 'cards', entity: 'task', width: 'half', label: 'That day', filter: { field: 'due', op: 'eq', value: { var: 'view.day' } }, fields: ['stage', 'due'], trailing: { control: 'switch', field: 'done' } },
        { type: 'calendar', entity: 'task', width: 'half', label: 'By day', dateField: 'due', supporting: ['stage'] },
      ] },
    ],
  },
  brief: {
    mode: 'auto',
    answers: { people: by('One person.'), daily: by('Look at the week and tick tasks off.'), done: by('A task is done when it is ticked.'), numbers: by('None.'), sharing: by('Everything is shared.'), elsewhere: by('On a laptop.') },
    activities: [{ text: 'Tick a task', view: 'overview', field: 'done' }, { text: 'Add a task', view: 'board', create: 'task' }],
  },
});
async function axe(page: Page, name: string) {
  if (process.env.V2_SHOTS) await page.screenshot({ path: `${process.env.V2_SHOTS}/blocks-${name.replaceAll(" ", "-")}.png`, fullPage: true });
  const wide = await page.evaluate(() => [...document.querySelectorAll("*")].filter(element => { if (element.getBoundingClientRect().right <= window.innerWidth + 1) return false; for (let parent = element.parentElement; parent; parent = parent.parentElement) if (getComputedStyle(parent).overflowX !== "visible") return false; return true; }).slice(0, 6).map(element => `${element.tagName}.${element.className}`));
  expect.soft(wide, `${name}: nothing wider than the viewport`).toEqual([]);
  await expect(page.locator('.spinner')).toHaveCount(0);
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  expect.soft(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} fits viewport`).toBe(true);
  const results = await new AxeBuilder({ page }).analyze();
  expect.soft(results.violations.filter(violation => violation.impact === 'serious' || violation.impact === 'critical').map(violation => `${violation.id}: ${violation.nodes.map(node => node.target.join(' ')).join(' | ')}`), `${name}: no serious/critical axe violations`).toEqual([]);
}

test('Blocks, selectors, selection, stand-alone Controls, board, table, cards, calendar and theme tokens', async ({ world, context, page }) => {
  test.setTimeout(120_000); page.setDefaultTimeout(8_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: 'light' });
  const app = await createApp(world.owner, recipe()), day = today();
  const [report, bank, old] = await records(world.owner, app.appId, 'task', [{ title: 'Write report', due: day, times: 2 }, { title: 'Call bank', due: day, stage: 'doing' }, { title: 'Old thing', due: addDays(day, -30) }]);
  await signIn(context, world.owner);
  await page.goto(`${world.url}/a/${app.slug}`);
  const row = (id: string) => page.locator(`[data-record-id="${id}"]`);
  await expect(row(report!)).toBeVisible();
  await expect(row(bank!)).toBeVisible();
  await expect(row(old!)).toHaveCount(0);
  // Theme tokens are classes of a closed set; the App's preferred mode applies while the person's appearance follows the system.
  await expect(page.locator('.runtime')).toHaveClass(/density-compact shape-soft mode-dark rows-divided/);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('dark');
  // Structure Blocks, a fixed emphasis, and a row of two halves on a wide screen.
  await expect(page.getByRole('heading', { name: 'This week', exact: true })).toHaveClass(/em-emphasised/);
  await expect(page.getByText('Every task due in the chosen week.', { exact: true })).toBeVisible();
  const list = await page.getByRole('region', { name: 'Due', exact: true }).boundingBox(), section = await page.getByRole('region', { name: 'Selected', exact: true }).boundingBox();
  expect(Math.abs(list!.y - section!.y)).toBeLessThan(2);
  expect(section!.x).toBeGreaterThan(list!.x + list!.width);
  await axe(page, 'overview');
  // period stepper
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(page).toHaveURL(/[?&]week=\d{4}-\d{2}-\d{2}/);
  await expect(row(report!)).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Due', exact: true }).getByText('Nothing here yet.')).toBeVisible();
  await page.getByRole('button', { name: 'This week', exact: true }).click();
  await expect(page).not.toHaveURL(/week=/);
  await expect(row(report!)).toBeVisible();
  // option chips
  await page.getByRole('button', { name: 'Doing', exact: true }).click();
  await expect(page).toHaveURL(/[?&]stage=doing/);
  await expect(row(report!)).toHaveCount(0);
  await expect(row(bank!)).toBeVisible();
  await page.getByRole('button', { name: 'Doing', exact: true }).click();
  await expect(row(report!)).toBeVisible();
  // search text, and a Block whose visibleWhen reads the variable
  await page.getByRole('searchbox', { name: 'Search' }).fill('report');
  await expect(page).toHaveURL(/[?&]q=report/);
  await expect(row(bank!)).toHaveCount(0);
  await expect(page.getByText('Every task due in the chosen week.', { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('searchbox', { name: 'Search' })).toHaveValue('report');
  await expect(row(report!)).toBeVisible();
  await expect(row(bank!)).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Search' }).fill('');
  await expect(row(bank!)).toBeVisible();
  // counter bound to a Field, with row emphasis decided by the server
  const times = page.getByRole('group', { name: 'Times: Write report', exact: true });
  await expect(times).toContainText('2');
  await times.getByRole('button', { name: 'One more: Times: Write report' }).click();
  await expect(times).toContainText('3');
  await expect(row(report!)).toHaveClass(/em-warning/);
  await times.getByRole('button', { name: 'One less: Times: Write report' }).click();
  await expect(times).toContainText('2');
  await expect(row(report!)).not.toHaveClass(/em-warning/);
  // selecting a row sets the record variable; the stand-alone Controls work on that Record
  const selected = page.getByRole('region', { name: 'Selected', exact: true });
  await expect(selected.getByText('Pick a task on the left.')).toBeVisible();
  await expect(selected.getByRole('button', { name: 'Finish' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Write report', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`[?&]task=${report}`));
  await expect(page.getByRole('button', { name: 'Write report', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(selected.getByText('Pick a task on the left.')).toHaveCount(0);
  await expect(selected.getByRole('progressbar', { name: 'Times' })).toHaveAttribute('aria-valuetext', '2 / 5');
  await axe(page, 'overview with a selection');
  await selected.getByRole('button', { name: 'Finish', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Done: Write report', exact: true })).toBeChecked();
  await expect(page.getByRole('region', { name: 'Action feedback' })).toContainText('Finish');
  await page.getByRole('region', { name: 'Action feedback' }).getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Done: Write report', exact: true })).not.toBeChecked();
  // an Action's navigate instruction is followed
  await page.getByRole('button', { name: 'Open the board', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/a/${app.slug}/v/board$`));
  // board: the select moves a card (keyboard and touch), and so does dragging
  const column = (name: string) => page.getByRole('region', { name: new RegExp(`^${name} \\(\\d+\\)$`) });
  await expect(column('To do').locator('.record-card')).toHaveCount(2);
  await page.getByLabel('Stage: Call bank', { exact: true }).selectOption('finished');
  await expect(column('Finished').locator('.record-card')).toHaveCount(1);
  await expect(column('Doing').locator('.record-card')).toHaveCount(0);
  await row(old!).dragTo(column('Doing'));
  await expect(column('Doing').locator('.record-card')).toHaveCount(1);
  await expect(column('To do').locator('.record-card')).toHaveCount(1);
  await axe(page, 'board');
  // table, cards and calendar; the person and day variables start with the server's values
  await page.goto(`${world.url}/a/${app.slug}/v/more`);
  await expect(page.getByLabel('Person', { exact: true })).toHaveValue(world.owner.personId);
  await expect(page.getByRole('table').getByRole('row')).toHaveCount(4);
  await expect(page.getByRole('columnheader').nth(1)).toHaveText('Title');
  const cards = page.getByRole('region', { name: 'That day', exact: true }), calendar = page.getByRole('region', { name: 'By day', exact: true });
  await expect(cards.locator('.record-card')).toHaveCount(2);
  await expect(calendar.locator('.record-row')).toHaveCount(2);
  await calendar.getByRole('group', { name: 'Week', exact: true }).getByRole('button').nth(2).click();
  await expect(calendar.getByText('Nothing on this day.')).toBeVisible();
  await page.getByRole('button', { name: 'Previous day', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`[?&]day=${addDays(day, -1)}`));
  await expect(cards.getByText('Nothing here yet.')).toBeVisible();
  await axe(page, 'more');
  // detail and form follow the Entity: groups, a Field hidden by visibleWhen, emphasis from the server
  await page.getByRole('table').getByRole('link', { name: 'Call bank', exact: true }).click();
  await expect(page.getByRole('region', { name: 'What', exact: true })).toBeVisible();
  await expect(page.locator('.detail-row', { hasText: 'Times' })).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Done', exact: true }).click();
  await expect(page.locator('.detail-row', { hasText: 'Times' })).toBeVisible();
  await expect(page.locator('.detail-row', { hasText: 'Stage' })).toHaveClass(/em-success/);
  await axe(page, 'detail');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'When', exact: true })).toBeVisible();
  await expect(page.getByLabel('Times', { exact: true })).toHaveCount(0);
  // a phone: rows stack, nothing overflows
  await page.setViewportSize({ width: 390, height: 844 });
  for (const view of ['overview', 'board', 'more']) { await page.goto(`${world.url}/a/${app.slug}/v/${view}`); await expect(page.locator('[data-record-id]').first()).toBeVisible(); await axe(page, `${view} at 390`); }
});
