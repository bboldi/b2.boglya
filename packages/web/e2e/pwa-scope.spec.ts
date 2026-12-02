import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect, signIn } from './phase-c-fixture.ts';
import { shopping } from '../../server/test/acceptance/helpers.ts';

/** The manifest the browser itself found and parsed for the current page. */
async function browserManifest(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const fetched = await cdp.send('Page.getAppManifest', {});
  expect(fetched.errors).toEqual([]);
  return { url: fetched.url, manifest: JSON.parse(fetched.data!) as { id: string; start_url: string; scope: string } };
}
/** Prefix match on absolute URLs, as the Web App Manifest spec defines "within scope". */
const within = (url: string, scope: string) => url.startsWith(scope);
async function noSeriousAxe(page: Page) {
  const results = await new AxeBuilder({ page }).analyze();
  await test.info().attach('axe-results', { body: JSON.stringify(results, null, 2), contentType: 'application/json' });
  expect(results.violations.filter(violation => violation.impact === 'serious' || violation.impact === 'critical')).toEqual([]);
}

test("Boglya's manifest scope does not contain an App's pages, and an App's scope does not contain Boglya's", async ({ world, sample: { app }, context, page }) => {
  await signIn(context, world.owner);
  await page.goto(`${world.url}/home/`);
  await expect(page.getByRole('heading', { name: 'Your circle', level: 1 })).toBeVisible();
  const boglya = await browserManifest(page);
  expect(boglya.url).toBe(`${world.url}/manifest.webmanifest`);
  expect(boglya.manifest).toMatchObject({ id: '/', start_url: '/home/', scope: '/home/' });
  const boglyaScope = new URL(boglya.manifest.scope, boglya.url).href;
  expect(within(page.url(), boglyaScope)).toBe(true);
  for (const path of [`/a/${app.slug}/`, `/a/${app.slug}/v/all_items`, `/a/${app.slug}/?pwa=app`]) expect(within(`${world.url}${path}`, boglyaScope), path).toBe(false);
  // The id stays the origin's root, so a Boglya installed before the move updates in place instead of becoming a second app.
  expect(new URL(boglya.manifest.id, boglya.url).href).toBe(`${world.url}/`);

  await page.goto(`${world.url}/a/${app.slug}/`);
  await expect(page.getByRole('heading', { name: app.spec.name, level: 1 })).toBeVisible();
  const own = await browserManifest(page);
  const appScope = new URL(own.manifest.scope, own.url).href;
  expect(appScope).toBe(`${world.url}/a/${app.slug}/`);
  expect(within(appScope, boglyaScope)).toBe(false);
  expect(within(boglyaScope, appScope)).toBe(false);
  for (const path of ['/home/', '/home/account', '/home/connections']) expect(within(`${world.url}${path}`, appScope), path).toBe(false);
  await noSeriousAxe(page);
});

test('old bookmarks redirect to their place under /home/, keeping the query and the hash', async ({ world, context, page }) => {
  // The server answers an old path with a 302 and the same query.
  for (const [from, to] of [['/', '/home/'], ['/account?tab=1', '/home/account?tab=1'], ['/login?next=%2Fa%2Fx%2Fr%2Fr_1', '/home/login?next=%2Fa%2Fx%2Fr%2Fr_1'], ['/app-trash', '/home/app-trash']]) {
    const response = await page.request.get(`${world.url}${from}`, { maxRedirects: 0, headers: { accept: 'text/html' } });
    expect([response.status(), response.headers().location], from).toEqual([302, to]);
  }
  // In the browser the hash survives the redirect too.
  await signIn(context, world.owner);
  await page.goto(`${world.url}/account#notifications`);
  await expect(page).toHaveURL(`${world.url}/home/account#notifications`);
  await expect(page.getByRole('heading', { name: 'Account', level: 1 })).toBeVisible();
  await page.goto(`${world.url}/`);
  await expect(page).toHaveURL(`${world.url}/home/`);
  await expect(page.getByRole('heading', { name: 'Your circle', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Boglya' })).toHaveAttribute('href', '/home/');
  await noSeriousAxe(page);
});

test('opening an App from Home loads its own document before the browser menu can install it; returning Home restores the Boglya manifest', async ({ world, sample: { app }, context, page }) => {
  const other = await shopping(await world.owner.agent(), false, spec => { spec.name = 'Groceries'; });
  await signIn(context, world.owner);
  await page.goto(`${world.url}/home/`);
  await page.getByRole('link', { name: new RegExp(app.spec.name) }).first().click();
  await expect(page.getByRole('heading', { name: app.spec.name, level: 1 })).toBeVisible();
  expect((await browserManifest(page)).url).toBe(`${world.url}/a/${app.slug}/manifest.webmanifest`);
  const appDocument = await page.evaluate(() => performance.timeOrigin);

  // Navigation within the same App stays in its document and keeps its install identity.
  await page.getByRole('link', { name: 'Settings', exact: true }).first().click();
  await expect(page).toHaveURL(`${world.url}/a/${app.slug}/settings`);
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(appDocument);
  expect((await browserManifest(page)).url).toBe(`${world.url}/a/${app.slug}/manifest.webmanifest`);

  await page.getByRole('link', { name: 'Boglya', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your circle', level: 1 })).toBeVisible();
  expect((await browserManifest(page)).url).toBe(`${world.url}/manifest.webmanifest`);
  expect(await page.evaluate(() => performance.timeOrigin)).not.toBe(appDocument);

  await page.goBack();
  await expect(page).toHaveURL(`${world.url}/a/${app.slug}/settings`);
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  expect((await browserManifest(page)).url).toBe(`${world.url}/a/${app.slug}/manifest.webmanifest`);

  await page.getByRole('link', { name: 'Boglya', exact: true }).click();
  await page.getByRole('link', { name: /^Groceries/ }).click();
  await expect(page.getByRole('heading', { name: 'Groceries', level: 1 })).toBeVisible();
  const otherManifest = await browserManifest(page);
  expect(otherManifest.url).toBe(`${world.url}/a/${other.slug}/manifest.webmanifest`);
  expect(otherManifest.manifest.id).toBe(`/a/${other.slug}/?app=${other.appId}`);
});
