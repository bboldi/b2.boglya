import AxeBuilder from '@axe-core/playwright';
import type { BrowserContext, Page } from '@playwright/test';
import { test, expect, signIn } from './phase-c-fixture.ts';

/**
 * Runs the page as if it were an installed PWA. Playwright's emulateMedia has no display-mode option, and this Chromium
 * ignores display-mode in CDP Emulation.setEmulatedMedia (checked first below), so the query is answered by a script that
 * runs before the page's own. Everything else (the launch marker, sessionStorage, the HTML) is real.
 */
const standalone = (page: Page) => page.addInitScript(() => {
  const real = window.matchMedia.bind(window);
  window.matchMedia = query => real(query.replace(/\s+/g, '') === '(display-mode:standalone)' ? 'all' : query);
});
/** Headless Chromium may find an App installable and fire beforeinstallprompt; this keeps the page from seeing it, as on Safari. */
const withoutInstallEvent = (context: BrowserContext) => context.addInitScript(() => {
  window.addEventListener('beforeinstallprompt', event => { event.stopImmediatePropagation(); }, { capture: true });
});

test('an App page links its own manifest and icon; Home keeps the Boglya manifest', async ({ world, sample: { app }, context, page }) => {
  await signIn(context, world.owner);
  await page.goto(`${world.url}/home/`);
  await expect(page.getByRole('heading', { name: 'Your circle', level: 1 })).toBeVisible();
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/apple-touch-icon.png');
  await expect(page.locator('link[rel="icon"][type="image/svg+xml"]')).toHaveAttribute('href', '/icon.svg');
  await expect(page.locator('.brand img')).toHaveAttribute('src', '/icon.svg');
  const cdp = await context.newCDPSession(page);
  const boglya = await cdp.send('Page.getAppManifest', {});
  expect(boglya.errors).toEqual([]);
  const boglyaManifest = JSON.parse(boglya.data!);
  expect(boglyaManifest.background_color).toBe('#0c0f0d');
  expect(boglyaManifest.icons.map((icon: { sizes: string; purpose: string }) => `${icon.sizes} ${icon.purpose}`)).toEqual(['192x192 any', '512x512 any', '192x192 maskable', '512x512 maskable', '512x512 monochrome']);
  for (const icon of boglyaManifest.icons) {
    const response = await page.request.get(`${world.url}${icon.src}`);
    expect(response.status()).toBe(200); expect(response.headers()['content-type']).toBe('image/png');
  }

  await page.goto(`${world.url}/a/${app.slug}/`);
  await expect(page.getByRole('heading', { name: app.spec.name, level: 1 })).toBeVisible();
  const manifest = page.locator('link[rel="manifest"]');
  await expect(manifest).toHaveAttribute('href', `/a/${app.slug}/manifest.webmanifest`);
  await expect(manifest).toHaveAttribute('crossorigin', 'use-credentials');
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', new RegExp(`^/a/${app.slug}/icon-180\\.png\\?v=`));
  await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute('content', app.spec.name);

  // The browser itself fetches and parses the manifest with the session (crossorigin="use-credentials").
  const fetched = await cdp.send('Page.getAppManifest', {});
  expect(fetched.url).toBe(`${world.url}/a/${app.slug}/manifest.webmanifest`);
  expect(fetched.errors).toEqual([]);
  const parsed = JSON.parse(fetched.data!);
  expect(parsed).toMatchObject({ id: `/a/${app.slug}/?app=${app.appId}`, start_url: `/a/${app.slug}/?pwa=app`, scope: `/a/${app.slug}/`, name: app.spec.name, display: 'standalone', background_color: '#0c0f0d' });
  expect(parsed).not.toHaveProperty('theme_color');
  expect(parsed.icons.map((icon: { sizes: string; purpose: string }) => `${icon.sizes} ${icon.purpose}`)).toEqual(['192x192 any', '512x512 any', '192x192 maskable', '512x512 maskable']);
  const icon = await page.request.get(`${world.url}${parsed.icons[1].src}`);
  expect(icon.status()).toBe(200); expect(icon.headers()['content-type']).toBe('image/png');
  expect([...(await icon.body()).subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

  // Someone who is not a member gets the default shell and no manifest.
  const bob = await world.invite('bob');
  const other = await context.browser()!.newContext();
  try {
    await signIn(other, bob);
    const response = await other.request.get(`${world.url}/a/${app.slug}/manifest.webmanifest`);
    expect(response.status()).toBe(404);
    expect(await (await other.request.get(`${world.url}/a/${app.slug}/`)).text()).toContain('<link rel="manifest" href="/manifest.webmanifest"');
  } finally { await other.close(); }
});

test('Install this App: loads the App page first, then explains the steps in an accessible dialog', async ({ world, sample: { app }, context, page }) => {
  await withoutInstallEvent(context);
  await signIn(context, world.owner);
  // Recovery for an already-loaded shell with the wrong manifest (for example one opened before a deployment).
  // Normal navigation from Home now loads the App's own document; pwa-scope.spec.ts verifies that path.
  await page.goto(`${world.url}/a/${app.slug}/`);
  await expect(page.getByRole('heading', { name: app.spec.name, level: 1 })).toBeVisible();
  await page.locator('link[rel="manifest"]').evaluate(link => link.setAttribute('href', '/manifest.webmanifest'));
  await page.getByRole('link', { name: 'Settings' }).first().click();
  const panel = page.getByRole('region', { name: 'Install this App' });
  await expect(panel.getByRole('button', { name: 'Install this App' })).toHaveAttribute('data-install-state', 'reload');
  await panel.getByRole('button', { name: 'Install this App' }).click();
  // The App page loads with its manifest, and the steps open by themselves (no install event, as on iOS Safari or Firefox).
  const dialog = page.getByRole('dialog', { name: `Install ${app.spec.name}` });
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(`${world.url}/a/${app.slug}/settings`);
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', `/a/${app.slug}/manifest.webmanifest`);
  await expect(dialog).toContainText('Install app or Add to Home screen');
  const results = await new AxeBuilder({ page }).include('dialog').analyze();
  expect(results.violations.filter(item => item.impact === 'serious' || item.impact === 'critical')).toEqual([]);
  await page.screenshot({ path: test.info().outputPath('install-dialog.png') });
  await dialog.getByRole('button', { name: 'Close' }).last().click();
  await expect(dialog).toBeHidden();
  await expect(panel.getByRole('button', { name: 'Install this App' })).toHaveAttribute('data-install-state', 'instructions');
});

test('Install this App on an iPhone shows Share › Add to Home Screen', async ({ world, sample: { app }, browser }) => {
  const context = await browser.newContext({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    await withoutInstallEvent(context); await signIn(context, world.owner);
    const page = await context.newPage();
    await page.goto(`${world.url}/a/${app.slug}/settings`);
    await page.getByRole('button', { name: 'Install this App' }).click();
    await expect(page.getByRole('dialog', { name: `Install ${app.spec.name}` })).toContainText('In Safari, tap Share, then Add to Home Screen.');
  } finally { await context.close(); }
});

test('App mode: launched from its icon, the App keeps to its own pages', async ({ world, sample: { app }, context, page }) => {
  await signIn(context, world.owner);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'display-mode', value: 'standalone' }] });
  await page.goto(`${world.url}/home/`);
  expect(await page.evaluate(() => matchMedia('(display-mode: standalone)').matches), 'CDP display-mode emulation is now supported: use it instead of the script').toBe(false);
  await cdp.detach();
  await standalone(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${world.url}/a/${app.slug}/?pwa=app`);
  await expect(page.getByRole('heading', { name: app.spec.name, level: 1 })).toBeVisible();
  expect(await page.evaluate(() => matchMedia('(display-mode: standalone)').matches)).toBe(true);
  // The marker is consumed; App mode stays for this window.
  await expect(page).toHaveURL(`${world.url}/a/${app.slug}/`);
  await expect(page.getByRole('link', { name: 'Apps', exact: true })).toHaveCount(0);
  const nav = page.getByRole('navigation', { name: 'Your circle navigation' });
  await expect(nav.getByRole('link')).toHaveCount(2);
  for (const name of ['Connections', 'Account']) {
    const link = nav.getByRole('link', { name: new RegExp(`^${name} \\(opens in the browser\\)$`) });
    await expect(link).toHaveAttribute('target', '_blank'); await expect(link).toBeVisible();
  }
  await expect(page.getByRole('link', { name: 'Boglya' })).toHaveCount(0);
  // In-App navigation works, and App mode survives it and a reload.
  await page.getByRole('link', { name: 'Settings' }).first().click();
  await expect(page).toHaveURL(`${world.url}/a/${app.slug}/settings`);
  await expect(page.getByRole('heading', { name: 'Install this App' })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Apps', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'All items' }).first().click();
  await expect(page.getByRole('link', { name: 'Milk' })).toBeVisible();
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter(item => item.impact === 'serious' || item.impact === 'critical')).toEqual([]);

  // The main Boglya PWA (also standalone) opened on the same App page has no marker: the usual navigation.
  const boglya = await context.newPage();
  await standalone(boglya);
  await boglya.goto(`${world.url}/a/${app.slug}/`);
  await expect(boglya.getByRole('link', { name: 'Apps', exact: true })).toBeVisible();
  await expect(boglya.getByRole('heading', { name: 'Install this App' })).toHaveCount(0);
  await boglya.goto(`${world.url}/a/${app.slug}/settings`);
  await expect(boglya.getByRole('heading', { name: 'Install this App' })).toBeVisible();
});

test("Install this App in the App's menu opens the same flow", async ({ world, sample: { app }, context, page }) => {
  await withoutInstallEvent(context);
  await signIn(context, world.owner);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${world.url}/a/${app.slug}/`);
  const menu = page.getByRole('navigation', { name: app.spec.name });
  await menu.getByRole('button', { name: 'Install this App' }).click();
  const dialog = page.getByRole('dialog', { name: `Install ${app.spec.name}` });
  await expect(dialog).toContainText('Install app or Add to Home screen');
  await dialog.getByRole('button', { name: 'Close' }).last().click();
  await expect(dialog).toBeHidden();
  await expect(menu.getByRole('button', { name: 'Install this App' })).toBeFocused();
});

test('the install suggestion appears on the third day, passes axe, keeps clear of the add button, and "Not now" hides it', async ({ world, sample: { app }, browser }) => {
  const context = await browser.newContext({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  try {
    await withoutInstallEvent(context); await signIn(context, world.owner);
    const page = await context.newPage();
    const name = `Install ${app.spec.name} on this device for one-tap access`, key = `boglya.installSuggestion:${app.appId}`;
    // The first day on this device: nothing yet.
    await page.goto(`${world.url}/a/${app.slug}/`);
    await expect(page.getByRole('heading', { name: app.spec.name, level: 1 })).toBeVisible();
    await expect(page.getByRole('region', { name })).toHaveCount(0);
    // Two earlier days on record (as if opened yesterday and the day before): today is the third.
    await page.evaluate(storageKey => {
      const day = (back: number) => { const d = new Date(); d.setDate(d.getDate() - back); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
      localStorage.setItem(storageKey, JSON.stringify({ days: [day(2), day(1)], dismissals: 0 }));
    }, key);
    await page.reload();
    const card = page.getByRole('region', { name });
    await expect(card).toBeVisible();
    await expect(card.getByRole('button', { name: 'Install' })).toBeVisible();
    const results = await new AxeBuilder({ page }).include('.install-suggestion').analyze();
    expect(results.violations).toEqual([]);
    const fab = await page.locator('.fab').boundingBox(), box = (await card.boundingBox())!;
    expect(fab).not.toBeNull();
    expect(box.y + box.height <= fab!.y || fab!.y + fab!.height <= box.y || box.x + box.width <= fab!.x || fab!.x + fab!.width <= box.x).toBe(true);
    await page.screenshot({ path: test.info().outputPath('install-suggestion.png') });
    await card.getByRole('button', { name: 'Not now' }).click();
    await expect(card).toHaveCount(0);
    await expect(page.locator('[data-view-heading]')).toBeFocused();
    await page.reload();
    await expect(page.getByRole('heading', { name: app.spec.name, level: 1 })).toBeVisible();
    await expect(page.getByRole('region', { name })).toHaveCount(0);
    expect(await page.evaluate(storageKey => JSON.parse(localStorage.getItem(storageKey)!).dismissals, key)).toBe(1);
  } finally { await context.close(); }
});
