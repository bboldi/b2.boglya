import { test, expect, signIn } from './acceptance-fixture.ts';
import { allItems, create, member, shopping } from '../../server/test/acceptance/helpers.ts';

test('PRD 14: a Contributor never sees another person’s Private Record in lists or a direct URL', async ({ world, context, page }) => {
  const agent = await world.owner.agent(), app = await shopping(agent, true, allItems);
  const contributor = await world.invite('contributor');
  await member(world.owner, app.appId, contributor, 'contributor');
  const secret = await create(world.owner, app.appId, 'Private medicine', 'private');
  await create(world.owner, app.appId, 'Shared milk');
  await signIn(context, contributor);
  await page.goto(`${world.url}/a/${app.slug}`);
  await expect(page.getByRole('link', { name: 'Shared milk', exact: true })).toBeVisible();
  await expect(page.getByText('Private medicine', { exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'All items', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Shared milk', exact: true })).toBeVisible();
  await expect(page.getByText('Private medicine', { exact: true })).toHaveCount(0);
  await page.goto(`${world.url}/a/${app.slug}/r/${secret.id}`);
  await expect(page.getByText('This page could not be found.', { exact: true })).toBeVisible();
  await expect(page.getByText('Private medicine', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
});
