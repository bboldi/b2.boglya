import { RECIPES } from '@boglya/app-spec';
import { createApp, expect, signIn, test } from './v2-fixture.ts';
import type { RecordRow } from '../../server/test/acceptance/helpers.ts';

for (const width of [390, 1280]) test(`recurring task keeps its identity, advances and undoes at ${width}px`, async ({ world, page, context }) => {
  await page.setViewportSize({ width, height: 900 });
  const recipe = structuredClone(RECIPES.find(r => r.recipe === 'recurring-task')!) as { spec: any; brief: any };
  recipe.spec.timezone = 'Europe/Belgrade';
  const app = await createApp(world.owner, { spec: recipe.spec, brief: recipe.brief });
  await signIn(context, world.owner);
  await page.goto(`${world.url}/a/${app.slug}/v/tasks`);
  await page.locator('.empty-state').getByRole('link', { name: 'Add Task', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Water plants');
  await page.getByLabel('Due date', { exact: true }).fill('2090-01-31');
  await page.getByLabel('Recurrence', { exact: true }).selectOption('yes');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const row = page.locator('[data-record-id]').filter({ has: page.getByRole('link', { name: 'Water plants', exact: true }) });
  const id = await row.getAttribute('data-record-id');
  await row.getByRole('checkbox', { name: 'Done: Water plants', exact: true }).click();
  await expect(page.getByTestId('announcer')).toContainText('Moved to Feb 1, 2090');
  await expect(row).toHaveAttribute('data-record-id', id!);
  await expect(row.getByRole('checkbox', { name: 'Done: Water plants', exact: true })).not.toBeChecked();
  const read = () => world.owner.json<RecordRow>(`/api/apps/${app.appId}/records/${id}`);
  expect((await read()).values).toMatchObject({ due: '2090-02-01', done: false });
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByTestId('announcer')).toHaveText('Undone');
  expect((await read()).values).toMatchObject({ due: '2090-01-31', done: false });
});
