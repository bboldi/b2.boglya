import AxeBuilder from '@axe-core/playwright';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { createApp, expect, records, signIn, test } from './v2-fixture.ts';

// A person's own "Filter and sort" on a dslVersion 2 Block with `refine`: the Block's own condition is where they start, the choice lives
// in the URL, and a row that leaves the Block says so. REFINE_SHOTS=<dir> also saves viewport screenshots.
const shots = process.env.REFINE_SHOTS;
const by = (text: string) => ({ text, by: 'agent' });
const recipe = () => ({
  spec: {
    dslVersion: '2', name: 'Tasks', icon: 'list-checks', accentColor: 'teal',
    entities: [{
      key: 'task', label: 'Task', titleField: 'title', allowPrivate: false,
      fields: [
        { key: 'title', label: 'Title', type: 'text', required: true },
        { key: 'done', label: 'Done', type: 'boolean', default: false },
        { key: 'stage', label: 'Stage', type: 'choice', default: 'todo', options: [{ key: 'todo', label: 'To do' }, { key: 'doing', label: 'Doing', color: 'blue' }] },
        { key: 'due', label: 'Due', type: 'date' },
        { key: 'times', label: 'Times', type: 'number', integer: true, min: 0, max: 9, default: 0 },
      ],
      actions: [{ key: 'finish', label: 'Finish', steps: [{ update: 'task', values: { done: { value: true } } }] }],
    }],
    views: [{ key: 'tasks', label: 'Tasks', blocks: [
      { type: 'table', entity: 'task', refine: true, create: true, sort: [{ field: 'title' }], fields: ['stage', 'due'],
        filter: { and: [{ field: 'done', op: 'eq', value: false }, { field: 'times', op: 'lt', value: 9 }] },
        leading: { control: 'check', field: 'done' }, trailing: { control: 'button', on: { press: 'finish' } } },
    ] }],
  },
  brief: {
    mode: 'auto',
    answers: { people: by('One person.'), daily: by('Look through the tasks and tick them off.'), done: by('A task is done when it is ticked.'), numbers: by('None.'), sharing: by('Everything is shared.'), elsewhere: by('On a laptop and a phone.') },
    activities: [{ text: 'Tick a task', view: 'tasks', field: 'done' }, { text: 'Add a task', view: 'tasks', create: 'task' }],
  },
});
const TASKS = [{ title: 'Write report', stage: 'doing' }, { title: 'Call bank' }, { title: 'Archive mail', stage: 'doing', done: true }, { title: 'Buy stamps' }, { title: 'Zip the photos', done: true }];

async function check(page: Page, name: string) {
  await expect(page.locator('.spinner')).toHaveCount(0);
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} fits viewport`).toBe(true);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter(violation => violation.impact === 'serious' || violation.impact === 'critical').map(violation => `${violation.id}: ${violation.nodes.map(node => node.target.join(' ')).join(' | ')}`), `${name}: no serious/critical axe violations`).toEqual([]);
}

test('a table Block with refine: filter by a choice Field and sort, "All" on the Block\'s own condition, Reset, reload, a visit to a Record, and a row that leaves', async ({ world, context, page }) => {
  test.setTimeout(120_000); page.setDefaultTimeout(8_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: 'light' });
  const app = await createApp(world.owner, recipe());
  await records(world.owner, app.appId, 'task', TASKS);
  await signIn(context, world.owner);
  await page.goto(`${world.url}/a/${app.slug}`);
  const titles = () => page.locator('tbody tr[data-record-id] .record-title'), bar = page.getByRole('region', { name: 'Action feedback' }), announcer = page.getByTestId('announcer');
  const chips = page.getByRole('group', { name: 'Active filters and sorting' }), own = chips.getByRole('button', { name: 'Done: No. Remove filter: Done' });
  const reset = chips.getByRole('button', { name: 'Reset filter and sort', exact: true }), sheet = page.getByRole('dialog', { name: 'Filter and sort' });
  const refined = /[?&]refine\.0=done-\*\.stage-doing\.\*title-desc(&|$)/;

  // The Block as the App Spec declares it: its own yes/no condition is a chip, the condition the sheet cannot show is listed, nothing is in the URL.
  await expect(titles()).toHaveText(['Buy stamps', 'Call bank', 'Write report']);
  await expect(own).toBeVisible();
  await expect(chips.locator('.saved-filter')).toHaveText('Saved View conditions View');
  await expect(reset).toHaveCount(0);
  expect(new URL(page.url()).search).toBe('');

  // The sheet shows the Block's own condition as chosen. A choice Field, an order, and "All" on the Block's condition.
  await page.getByRole('button', { name: 'Filter and sort', exact: true }).click();
  await expect(sheet.getByLabel('Done', { exact: true })).toHaveValue('no');
  await expect(sheet.getByLabel('Done', { exact: true }).locator('option')).toHaveText(['All', 'Yes', 'No']);
  await expect(sheet.getByLabel('Sort by', { exact: true }).locator('option')).toHaveText(['View order', 'Title', 'Done', 'Stage', 'Due', 'Times', 'Created', 'Last changed']);
  await expect(sheet.getByRole('note')).toContainText('Saved View conditions');
  await sheet.getByLabel('Stage', { exact: true }).selectOption({ label: 'Doing' });
  await sheet.getByLabel('Sort by', { exact: true }).selectOption({ label: 'Title' });
  await sheet.getByLabel('Direction for Title', { exact: true }).selectOption({ label: 'Descending' });
  await check(page, 'sheet-1280');
  await sheet.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(titles()).toHaveText(['Write report']);
  await expect(page).toHaveURL(/[?&]refine\.0=stage-doing\.\*title-desc(&|$)/);
  await own.click(); // removing the chip of the Block's own condition equals "All"
  await expect(titles()).toHaveText(['Write report', 'Archive mail']);
  await expect(page).toHaveURL(refined);
  await expect(own).toHaveCount(0);
  await expect(chips.getByRole('button', { name: 'Stage: Doing. Remove filter: Stage' })).toBeVisible();
  await expect(chips.getByRole('button', { name: 'Sort by: Title ↓' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Filter and sort (1 filters, 1 sorts)', exact: true })).toBeVisible();
  await check(page, 'chips-1280');

  // With "All" a change of Done keeps the row, so the feedback is the ordinary one.
  await page.getByRole('checkbox', { name: 'Done: Write report', exact: true }).click();
  await expect(announcer).toHaveText('Saved');
  await expect(titles()).toHaveText(['Write report', 'Archive mail']);
  await bar.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Done: Write report', exact: true })).not.toBeChecked();

  // The refinement survives a reload and a visit to a Record, through the browser's back and through the Record's own back link.
  await page.reload();
  await expect(titles()).toHaveText(['Write report', 'Archive mail']);
  await expect(own).toHaveCount(0);
  await page.getByRole('button', { name: 'Filter and sort (1 filters, 1 sorts)', exact: true }).click();
  await expect(sheet.getByLabel('Done', { exact: true }).locator('option:checked')).toHaveText('All');
  await expect(sheet.getByLabel('Stage', { exact: true })).toHaveValue('doing');
  await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('link', { name: 'Archive mail', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Archive mail', exact: true })).toBeVisible();
  await page.goBack();
  await expect(titles()).toHaveText(['Write report', 'Archive mail']);
  await page.getByRole('link', { name: 'Archive mail', exact: true }).click();
  await page.getByRole('link', { name: 'Back to App', exact: true }).click();
  await expect(page).toHaveURL(refined);
  await expect(titles()).toHaveText(['Write report', 'Archive mail']);

  // Reset returns to the Block's own filter and order, not to an empty filter.
  await reset.click();
  await expect(titles()).toHaveText(['Buy stamps', 'Call bank', 'Write report']);
  await expect(own).toBeVisible();
  expect(new URL(page.url()).search).toBe('');

  // A Control bound to a Field takes the row out of the Block: the bar says so and Undo is reachable by keyboard.
  const blockQuery = `**/api/apps/${app.appId}/blocks/query`;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(blockQuery, async route => { await held; await route.continue(); });
  const reread = page.waitForRequest(request => request.url().endsWith(`/api/apps/${app.appId}/blocks/query`));
  const callBank = page.getByRole('checkbox', { name: 'Done: Call bank', exact: true });
  try {
    await callBank.click();
    await reread;
    // The write is complete, but the Block still has its old rows. Feedback waits for the Block's response.
    await expect(callBank).toBeDisabled();
    await expect(titles()).toHaveText(['Buy stamps', 'Call bank', 'Write report']);
  } finally { release(); }
  await expect(bar).toContainText('Call bank no longer matches this view');
  await expect(announcer).toHaveText('Call bank no longer matches this view');
  await expect(titles()).toHaveText(['Buy stamps', 'Write report']);
  await page.unroute(blockQuery);
  const undo = bar.getByRole('button', { name: 'Undo', exact: true });
  for (let presses = 0; presses < 30 && !await undo.evaluate(element => element === document.activeElement); presses++) await page.keyboard.press('Tab');
  await expect(undo).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(titles()).toHaveText(['Buy stamps', 'Call bank', 'Write report']);
  await expect(page.getByRole('checkbox', { name: 'Done: Call bank', exact: true })).not.toBeChecked();
  await expect(announcer).toHaveText('Undone');
  // So does an Action that writes the Field; its Undo is the Action's receipt.
  await page.getByRole('button', { name: 'Finish: Buy stamps', exact: true }).click();
  await expect(bar).toContainText('Buy stamps no longer matches this view');
  await expect(titles()).toHaveText(['Call bank', 'Write report']);
  await bar.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(titles()).toHaveText(['Buy stamps', 'Call bank', 'Write report']);
  await expect(announcer).toHaveText('Undone');

  // A linked refinement applies as it is; when nothing matches, the Block says so.
  await page.goto(`${world.url}/a/${app.slug}/v/tasks?refine.0=done-yes.due-today`);
  await expect(titles()).toHaveCount(0);
  await expect(page.getByText('Nothing matches this view.')).toBeVisible();
  await expect(chips.getByRole('button', { name: 'Done: Yes. Remove filter: Done' })).toBeVisible();
  // A link that the sheet could not have produced is no refinement.
  await page.goto(`${world.url}/a/${app.slug}/v/tasks?refine.0=done-maybe`);
  await expect(titles()).toHaveText(['Buy stamps', 'Call bank', 'Write report']);
  await expect(own).toBeVisible();

  // A phone: the sheet and the chips fit.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${world.url}/a/${app.slug}/v/tasks?refine.0=done-*.stage-doing.*title-desc`);
  await expect(titles()).toHaveText(['Write report', 'Archive mail']);
  await check(page, 'chips-390');
  await page.getByRole('button', { name: 'Filter and sort (1 filters, 1 sorts)', exact: true }).click();
  await expect(sheet.getByLabel('Stage', { exact: true })).toHaveValue('doing');
  await check(page, 'sheet-390');
  await sheet.getByRole('button', { name: 'Reset filter and sort', exact: true }).click();
  await sheet.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(titles()).toHaveText(['Buy stamps', 'Call bank', 'Write report']);
});
