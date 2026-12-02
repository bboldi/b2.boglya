import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect, signIn } from './acceptance-fixture.ts';
import { create, shopping } from '../../server/test/acceptance/helpers.ts';

async function axe(page: Page, name: string) {
  const results = await new AxeBuilder({ page }).analyze();
  await test.info().attach(`axe-${name}`, { body: JSON.stringify(results, null, 2), contentType: 'application/json' });
  expect(results.violations.filter(violation => violation.impact === 'serious' || violation.impact === 'critical'), name).toEqual([]);
}

test('App Trash: delete an App by typing its name, restore it, delete it again, then Empty Trash', async ({ world, context, page }) => {
  const agent = await world.owner.agent();
  const app = await shopping(agent), other = await shopping(agent, false, spec => { spec.name = 'Groceries'; });
  await create(world.owner, app.appId, 'Milk');
  const name = app.spec.name;
  await signIn(context, world.owner);

  // Delete App from Settings: the confirm button waits for the exact name.
  await page.goto(`${world.url}/a/${app.slug}/settings`);
  await page.getByRole('button', { name: 'Delete App' }).click();
  const dialog = page.getByRole('dialog', { name: `Delete ${name}?` });
  await expect(dialog).toBeVisible();
  const confirm = dialog.getByRole('button', { name: 'Move to App Trash' });
  await dialog.getByLabel('App name').fill(name.toLowerCase());
  await expect(confirm).toBeDisabled();
  await axe(page, 'delete-dialog');
  await page.screenshot({ path: test.info().outputPath('delete-dialog.png') });
  await dialog.getByLabel('App name').fill(name);
  await confirm.click();
  await expect(page).toHaveURL(`${world.url}/home/`);
  await expect(page.getByRole('region', { name: 'Action feedback' }).getByText(`Moved ${name} to the App Trash.`)).toBeVisible();
  await expect(page.getByRole('link', { name: /^Shopping List/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /^Groceries/ })).toBeVisible();
  // Its Runtime is gone for everyone, including over its old link.
  expect((await world.owner.request(`/api/apps/${app.appId}?expand=true`)).status).toBe(404);

  // The App Trash lists it with its purge date; Restore brings it back with its Records.
  await page.getByRole('link', { name: 'App Trash' }).click();
  await expect(page.getByRole('heading', { name: 'App Trash', level: 1 })).toBeVisible();
  await expect(page.getByText(/^Deleted permanently on /)).toBeVisible();
  await axe(page, 'app-trash');
  await page.screenshot({ path: test.info().outputPath('app-trash.png'), fullPage: true });
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: test.info().outputPath('app-trash-mobile.png'), fullPage: true });
  await page.setViewportSize(viewport);
  await page.getByRole('button', { name: `Restore ${name}` }).click();
  await expect(page.getByText('The App Trash is empty.')).toBeVisible();
  await axe(page, 'app-trash-empty');
  await page.goto(`${world.url}/a/${app.slug}`);
  await expect(page.getByText('Milk', { exact: true })).toBeVisible();

  // Delete it again, and the other App too; Empty Trash says how many go and that it cannot be undone.
  await page.goto(`${world.url}/a/${app.slug}/settings`);
  await page.getByRole('button', { name: 'Delete App' }).click();
  await page.getByRole('dialog').getByLabel('App name').fill(name);
  await page.getByRole('dialog').getByRole('button', { name: 'Move to App Trash' }).click();
  await expect(page).toHaveURL(`${world.url}/home/`);
  await expect(page.getByRole('heading', { name: 'Your circle', level: 1 })).toBeVisible();
  await world.owner.json(`/api/apps/${other.appId}`, 'DELETE', { name: 'Groceries' }, 204);
  await page.goto(`${world.url}/home/app-trash`);
  await expect(page.getByRole('listitem')).toHaveCount(2);
  await page.getByRole('button', { name: 'Empty Trash' }).click();
  const empty = page.getByRole('dialog', { name: 'Empty the App Trash?' });
  await expect(empty.getByText('Permanently delete these 2 Apps and all their items? This cannot be undone.')).toBeVisible();
  await axe(page, 'empty-dialog');
  await empty.getByRole('button', { name: 'Delete permanently' }).click();
  await expect(page.getByText('The App Trash is empty.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Action feedback' }).getByText('Permanently deleted 2 Apps.')).toBeVisible();
  expect(await world.owner.json('/api/apps')).toEqual([]);
  expect(await world.owner.json('/api/app-trash')).toEqual([]);
  await page.goto(`${world.url}/a/${app.slug}`);
  await expect(page.getByRole('heading', { name: 'This page could not be found.' })).toBeVisible();
});

test('a member who is not an Owner sees no Delete App and an empty App Trash', async ({ world, context, page }) => {
  const agent = await world.owner.agent(), app = await shopping(agent);
  const editor = await world.invite('editor');
  await world.owner.json(`/api/apps/${app.appId}/members/${editor.personId}`, 'PUT', { role: 'editor' }, 204);
  await world.owner.json(`/api/apps/${app.appId}`, 'DELETE', { name: app.spec.name }, 204);
  await world.owner.json(`/api/app-trash/${app.appId}/restore`, 'POST', undefined, 204);
  await signIn(context, editor);
  await page.goto(`${world.url}/a/${app.slug}/settings`);
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete App' })).toHaveCount(0);
  expect((await editor.request(`/api/apps/${app.appId}`, 'DELETE', { name: app.spec.name })).status).toBe(403);
  await world.owner.json(`/api/apps/${app.appId}`, 'DELETE', { name: app.spec.name }, 204);
  await page.goto(`${world.url}/home/app-trash`);
  await expect(page.getByText('The App Trash is empty.')).toBeVisible();
  expect((await editor.request(`/api/app-trash/${app.appId}/restore`, 'POST')).status).toBe(404);
});

test('the delete undo offer survives the App-to-Home document load and is not replayed after a reload', async ({ world, context, page }) => {
  const app = await shopping(await world.owner.agent());
  await create(world.owner, app.appId, 'Milk');
  await signIn(context, world.owner);
  await page.goto(`${world.url}/a/${app.slug}/settings`);
  const appDocument = await page.evaluate(() => performance.timeOrigin);
  await page.getByRole('button', { name: 'Delete App' }).click();
  await page.getByRole('dialog').getByLabel('App name').fill(app.spec.name);
  await page.getByRole('dialog').getByRole('button', { name: 'Move to App Trash' }).click();
  await expect(page.getByRole('heading', { name: 'Your circle', level: 1 })).toBeVisible();
  expect(await page.evaluate(() => performance.timeOrigin)).not.toBe(appDocument);
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');
  await page.getByRole('region', { name: 'Action feedback' }).getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page.getByRole('link', { name: new RegExp(`^${app.spec.name}`) })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Your circle', level: 1 })).toBeVisible();
  await expect(page.getByText(`Moved ${app.spec.name} to the App Trash.`, { exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: new RegExp(`^${app.spec.name}`) }).click();
  await expect(page.getByText('Milk', { exact: true })).toBeVisible();
});
