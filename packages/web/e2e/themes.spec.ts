import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect, signIn } from './phase-c-fixture.ts';

const serious = async (page: Page, label: string) => {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter(item => item.impact === 'serious' || item.impact === 'critical'), label).toEqual([]);
};
const rgb = (page: Page, selector: string, property: 'backgroundColor' | 'color') => page.locator(selector).first().evaluate((element, property) => getComputedStyle(element)[property], property);
/** Screenshots for the owner's review go to THEME_SHOTS when it is set, else to the test output. */
const shot = (name: string) => process.env.THEME_SHOTS ? `${process.env.THEME_SHOTS}/${name}.png` : test.info().outputPath(`${name}.png`);

test('a chosen theme stays after a reload; Account and an App pass axe in two themes and both schemes', async ({ world, sample: { app }, context, page }) => {
  test.setTimeout(90000);
  const current = await world.owner.json<{ seq: number; spec: Record<string, unknown> }>(`/api/apps/${app.appId}`);
  await world.owner.json(`/api/apps/${app.appId}`, 'PUT', { baseSeq: current.seq, spec: { ...current.spec, accentColor: 'orange' } });
  await signIn(context, world.owner);
  await page.goto(`${world.url}/home/account`);
  // Pine is the default for a person who has not chosen.
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'pine');
  await expect(page.getByRole('radio', { name: 'Pine', exact: true })).toBeChecked();
  await expect(page.getByRole('group', { name: 'Theme', exact: true }).getByRole('radio')).toHaveCount(6);
  await page.getByRole('radio', { name: 'Plum', exact: true }).check();
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'plum');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'plum');
  await expect(page.getByRole('radio', { name: 'Plum', exact: true })).toBeChecked();
  // The browser chrome follows the chosen theme.
  await expect(page.locator('meta[name="theme-color"][media*="light"]')).toHaveAttribute('content', '#f8f4f8');
  await expect(page.locator('meta[name="theme-color"][media*="dark"]')).toHaveAttribute('content', '#100d11');

  for (const theme of ['pine', 'plum'] as const) {
    await page.goto(`${world.url}/home/account`);
    await page.getByRole('radio', { name: theme === 'pine' ? 'Pine' : 'Plum', exact: true }).check();
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.goto(`${world.url}/home/account`);
      await expect(page.getByRole('radio', { name: theme === 'pine' ? 'Pine' : 'Plum', exact: true })).toBeChecked();
      await serious(page, `Account ${theme} ${colorScheme}`);
      if ((theme === 'pine' && colorScheme === 'light') || (theme === 'plum' && colorScheme === 'dark')) await page.screenshot({ path: shot(`account-${theme}-${colorScheme}`), fullPage: true });
      await page.goto(`${world.url}/home/`);
      await expect(page.getByRole('heading', { name: 'Your circle' })).toBeVisible();
      if ((theme === 'pine' && colorScheme === 'light') || (theme === 'plum' && colorScheme === 'dark')) await page.screenshot({ path: shot(`home-${theme}-${colorScheme}`), fullPage: true });
      await page.goto(`${world.url}/a/${app.slug}`);
      await expect(page.getByRole('link', { name: 'Milk', exact: true })).toBeVisible();
      await serious(page, `App ${theme} ${colorScheme}`);
      // The App accent (orange) colours its icon; the scheme stays the person's theme.
      expect(await rgb(page, 'body', 'backgroundColor'), `${theme} ${colorScheme} surface`).toBe(({ pine: { light: 'rgb(243, 247, 244)', dark: 'rgb(12, 15, 13)' }, plum: { light: 'rgb(248, 244, 248)', dark: 'rgb(16, 13, 17)' } })[theme][colorScheme]);
      expect(await rgb(page, '.runtime .app-icon', 'backgroundColor')).toBe(colorScheme === 'light' ? 'rgb(254, 226, 207)' : 'rgb(84, 44, 13)');
      if ((theme === 'pine' && colorScheme === 'light') || (theme === 'plum' && colorScheme === 'dark')) await page.screenshot({ path: shot(`app-${theme}-${colorScheme}`), fullPage: true });
    }
  }
});

test('an App can have its own theme on this device; Home and the other screens keep the person\'s, and a reload of the App starts in it', async ({ world, sample: { app }, context, page }) => {
  await signIn(context, world.owner);
  await page.goto(`${world.url}/a/${app.slug}/settings`);
  const own = page.getByRole('region', { name: 'Theme in this App' });
  await expect(own.getByRole('radio', { name: 'Same as Boglya (Pine)', exact: true })).toBeChecked();
  await own.getByRole('radio', { name: 'Ocean', exact: true }).check();
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'ocean');
  await serious(page, 'App settings ocean');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'ocean');
  await page.goto(`${world.url}/a/${app.slug}`);
  await expect(page.getByRole('link', { name: 'Milk', exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'ocean');
  await expect(page.locator('meta[name="theme-color"][media*="light"]')).toHaveAttribute('content', '#f3f6fa');
  await page.goto(`${world.url}/home/`);
  await expect(page.getByRole('heading', { name: 'Your circle' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'pine');
  await page.goto(`${world.url}/a/${app.slug}/settings`);
  await page.getByRole('region', { name: 'Theme in this App' }).getByRole('radio', { name: 'Same as Boglya (Pine)', exact: true }).check();
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'pine');
});
