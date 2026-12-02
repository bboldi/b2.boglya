import { test, expect, signIn } from './phase-c-fixture.ts';

test('an Owner changes an App Setting on the Settings screen; Fields that refer to it follow, and a Viewer only reads it', async ({ world, sample: { app, record }, context, page, browser }) => {
  await world.owner.json(`/api/apps/${app.appId}/records/${record.id}`, 'PATCH', { values: { price: '2.50' } });
  await signIn(context, world.owner);
  await page.goto(`${world.url}/a/${app.slug}/settings`);
  // The App's own Settings come first; today's settings follow under "General".
  const own = page.getByRole('group', { name: 'App Settings', exact: true });
  await expect(own.getByRole('combobox', { name: 'Currency' })).toHaveValue('EUR');
  await expect(own.getByText(/without converting/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'General' })).toBeVisible();
  await own.getByRole('combobox', { name: 'Currency' }).fill('HUF');
  await own.getByRole('button', { name: 'Save' }).click();
  await expect(own.getByText('Saved.')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('group', { name: 'App Settings', exact: true }).getByRole('combobox', { name: 'Currency' })).toHaveValue('HUF');
  await page.goto(`${world.url}/a/${app.slug}/r/${record.id}`);
  // HUF reads as Ft in the reader's language.
  await expect(page.getByText('Ft 2.50')).toBeVisible();

  const viewer = await world.invite('viewer');
  await world.owner.json(`/api/apps/${app.appId}/members/${viewer.personId}`, 'PUT', { role: 'viewer' }, 204);
  const viewerContext = await browser.newContext(), viewerPage = await viewerContext.newPage();
  await signIn(viewerContext, viewer);
  await viewerPage.goto(`${world.url}/a/${app.slug}/settings`);
  const read = viewerPage.getByRole('group', { name: 'App Settings', exact: true });
  await expect(read.getByText('HUF')).toBeVisible();
  await expect(read.getByRole('button', { name: 'Save' })).toHaveCount(0);
  expect((await viewer.request(`/api/apps/${app.appId}/settings`, 'PATCH', { values: { currency: 'USD' }, baseRevision: 2, baseSeq: app.seq })).status).toBe(403);
  await viewerContext.close();
});
