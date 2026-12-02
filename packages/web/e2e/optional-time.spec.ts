import type { AppSpec } from '@boglya/app-spec';
import { createApp, expect, signIn, test } from './v2-fixture.ts';
import { briefFor } from '../../server/test/brief.ts';
import type { RecordRow } from '../../server/test/acceptance/helpers.ts';

test('creates an all-day task from a list and then adds a local time', async ({ world, page, context }) => {
  const spec: AppSpec = { dslVersion: '2', name: 'All-day tasks', timezone: 'Europe/Budapest', entities: [{ key: 'task', label: 'Task', titleField: 'title', fields: [
    { key: 'title', label: 'Title', type: 'text', required: true },
    { key: 'due', label: 'Due', type: 'dateTime', time: 'optional' },
  ] }], views: [{ key: 'tasks', label: 'Tasks', blocks: [{ type: 'list', entity: 'task', create: { label: 'Add task', values: {} }, fields: ['due'] }] }] };
  const app = await createApp(world.owner, { spec, brief: briefFor(spec) });
  await signIn(context, world.owner);
  await page.goto(`${world.url}/a/${app.slug}/v/tasks`);
  await page.locator('.empty-state').getByRole('link', { name: 'Add task', exact: true }).click();
  await page.getByLabel('Title', { exact: true }).fill('Pay the bill');
  await page.getByLabel('Due date', { exact: true }).fill('2026-10-25');
  await expect(page.getByLabel('Due time (Europe/Budapest)', { exact: true })).toHaveValue('');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const row = page.locator('[data-record-id]').filter({ has: page.getByRole('link', { name: 'Pay the bill', exact: true }) });
  await expect(row.locator('time')).toHaveText('Oct 25, 2026');
  const id = await row.getAttribute('data-record-id');
  expect((await world.owner.json<RecordRow>(`/api/apps/${app.appId}/records/${id}`)).values.due).toBe('2026-10-25');
  await row.getByRole('link', { name: 'Pay the bill', exact: true }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByLabel('Due time (Europe/Budapest)', { exact: true }).fill('10:30');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.goto(`${world.url}/a/${app.slug}/v/tasks`);
  await expect(row.locator('time')).toContainText('10:30');
  expect((await world.owner.json<RecordRow>(`/api/apps/${app.appId}/records/${id}`)).values.due).toBe('2026-10-25T09:30:00Z');
});
