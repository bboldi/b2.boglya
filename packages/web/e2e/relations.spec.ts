import AxeBuilder from '@axe-core/playwright';
import { test, expect, signIn } from './acceptance-fixture.ts';
import { appFrom, create, shopping } from '../../server/test/acceptance/helpers.ts';

test('habit flow: create, open, Add Log with fixed Relation, save and read related list', async ({ world, page, context }) => {
  const app = await appFrom(await world.owner.agent(), {
    dslVersion: '2', name: 'Habits', entities: [
      { key: 'habit', label: 'Habit', titleField: 'name', allowPrivate: true, fields: [{ key: 'name', label: 'Name', type: 'text', required: true }, { key: 'active', label: 'Active', type: 'boolean', default: true }] },
      { key: 'log', label: 'Log', titleField: 'entry', allowPrivate: false, fields: [{ key: 'entry', label: 'Entry', type: 'text', required: true, default: 'Done' }, { key: 'habit', label: 'Habit', type: 'relation', target: 'habit', required: true }, { key: 'day', label: 'Day', type: 'date', required: true, defaultToday: true }, { key: 'done', label: 'Done', type: 'boolean', default: true }] },
    ], views: [
      { key: 'habits', label: 'Habits', blocks: [{ type: 'list', entity: 'habit', create: true, trailing: { control: 'switch', field: 'active' } }] },
      { key: 'logs', label: 'Logs', blocks: [{ type: 'table', entity: 'log', fields: ['habit', 'day'], leading: { control: 'check', field: 'done' }, refine: false }] },
    ],
  });
  await signIn(context, world.owner);
  await page.goto(`${world.url}/a/${app.slug}`);
  await page.locator('.empty-state').getByRole('link', { name: 'Add Habit', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Morning walk');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('link', { name: 'Morning walk', exact: true }).click();
  const parentUrl = page.url();
  const related = page.getByRole('region', { name: 'Log — Habit' });
  await expect(related.getByText('Nothing here yet.')).toBeVisible();
  await related.getByRole('link', { name: 'Add Log' }).click();
  await expect(page.locator('output')).toHaveText('Morning walk');
  await expect(page.getByRole('combobox', { name: 'Habit', exact: true })).toHaveCount(0);
  const saved = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/records'));
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON().items[0].values.habit).toBe(new URL(parentUrl).pathname.split('/').at(-1));
  await expect(page).toHaveURL(parentUrl);
  await expect(related.getByRole('link', { name: 'Done', exact: true })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.getByRole('link', { name: 'Logs', exact: true }).click();
  const targetLink = page.getByRole('cell').getByRole('link', { name: 'Morning walk', exact: true });
  await expect(targetLink).toHaveAttribute('href', `${new URL(parentUrl).pathname}?from=logs`);
  expect(await page.locator('a a').count()).toBe(0);
  await page.getByRole('table').getByRole('link', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Habit', exact: true })).toHaveValue(new URL(parentUrl).pathname.split('/').at(-1)!);
  await expect(page.getByRole('button', { name: 'Clear Habit' })).toBeDisabled();
});

// dslVersion 1 moved Records to Trash in a batch from a View menu ("Bought = Yes"); the Template does it with an Action behind a button.
test('Shopping List: the keyboard runs "Clear bought items", Undo is offered, and Trash can restore', async ({ world, page, context }) => {
  const app = await shopping(await world.owner.agent());
  const milk = await create(world.owner, app.appId, 'Milk');
  await create(world.owner, app.appId, 'Bread');
  await world.owner.json(`/api/apps/${app.appId}/records/${milk.id}`, 'PATCH', { values: { bought: true } });
  await signIn(context, world.owner);
  await page.goto(`${world.url}/a/${app.slug}`);
  await expect(page.getByRole('link', { name: 'Milk', exact: true })).toBeVisible();
  const clear = page.getByRole('button', { name: 'Clear bought items', exact: true });
  await clear.focus();
  await expect(clear).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('link', { name: 'Milk', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Bread', exact: true })).toBeVisible();
  const feedback = page.getByRole('region', { name: 'Action feedback' });
  await expect(feedback.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations.filter(violation => violation.impact === 'serious' || violation.impact === 'critical')).toEqual([]);
  await page.goto(`${world.url}/a/${app.slug}/trash`);
  await page.getByRole('button', { name: 'Restore Milk' }).click();
  await expect(page.getByText('Trash is empty.', { exact: true })).toBeVisible();
  await page.goto(`${world.url}/a/${app.slug}`);
  await expect(page.getByRole('link', { name: 'Milk', exact: true })).toBeVisible();
});
