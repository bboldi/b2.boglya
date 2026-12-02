import AxeBuilder from '@axe-core/playwright';
import { addDays, expect, signIn, test, today } from './v2-fixture.ts';
import type { App } from '../../server/test/acceptance/helpers.ts';

// The built-in Templates, created as an Agent would: templates_list, then app_create with the Spec and the Brief unchanged.
async function fromTemplate(owner: Parameters<typeof signIn>[1], key: string) {
  const agent = await owner.agent();
  const { templates } = await agent.call<{ templates: { key: string; spec: object; brief: object }[] }>('templates_list');
  const { spec, brief } = templates.find(template => template.key === key)!;
  const { appId } = await agent.call<{ appId: string }>('app_create', { spec: { ...spec, timezone: 'UTC' }, brief });
  return agent.call<App>('apps_describe', { appId });
}

test('Chore Calendar: a chore added after choosing a day is on that day', async ({ world, context, page }) => {
  const app = await fromTemplate(world.owner, 'chore-calendar'), day = addDays(today(), 1);
  await signIn(context, world.owner);
  await page.goto(`${world.url}/a/${app.slug}`);
  await expect(page.getByText('Nothing on this day.')).toBeVisible();
  const full = new Intl.DateTimeFormat('en', { timeZone: 'UTC', dateStyle: 'full' }).format(new Date(`${day}T12:00:00Z`));
  await page.getByRole('group', { name: 'Week', exact: true }).getByRole('button', { name: new RegExp(`: ${full}$`) }).click();
  await page.locator('.empty-state').getByRole('link', { name: 'Add Chore' }).click();
  await expect(page.locator('form').getByLabel('Day', { exact: true })).toHaveValue(day);
  await page.getByLabel('Chore', { exact: true }).fill('Water the plants');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Water the plants', exact: true })).toBeVisible();
  const chores = await world.owner.json<{ records: { values: { title: string; on: string } }[] }>(`/api/apps/${app.appId}/records/query`, 'POST', { entity: 'chore' });
  expect(chores.records.map(record => record.values)).toEqual([expect.objectContaining({ title: 'Water the plants', on: day })]);
});

test('Habit Tracker: a tick shows in the day\'s metric and the streak, from the Template as written', async ({ world, context, page }) => {
  const app = await fromTemplate(world.owner, 'habit-tracker');
  await (await world.owner.agent()).call('records_create', { appId: app.appId, entity: 'habit', items: [{ values: { name: 'Run', target: 3 } }], idempotencyKey: 'habit-run' });
  await signIn(context, world.owner);
  await page.goto(`${world.url}/a/${app.slug}`);
  const metric = page.getByRole('region', { name: 'Done that day', exact: true });
  await expect(metric.locator('.metric-value')).toHaveText('0');
  await page.getByRole('checkbox').first().click();
  await expect(page.getByRole('checkbox').first()).toBeChecked();
  await expect(metric.locator('.metric-value')).toHaveText('1');
  const habit = await world.owner.json<{ records: { values: { streak: number } }[] }>(`/api/apps/${app.appId}/records/query`, 'POST', { entity: 'habit' });
  expect(habit.records[0]!.values.streak).toBe(1);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter(item => item.impact === 'serious' || item.impact === 'critical')).toEqual([]);
});
