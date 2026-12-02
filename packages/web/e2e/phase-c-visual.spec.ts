import AxeBuilder from '@axe-core/playwright';
import { test, expect, signIn } from './phase-c-fixture.ts';
import { appFrom, create } from '../../server/test/acceptance/helpers.ts';
import en from '../src/i18n/en.json' with { type: 'json' };
import hu from '../src/i18n/hu.json' with { type: 'json' };

for (const width of [390, 1280]) for (const colorScheme of ['light', 'dark'] as const) for (const locale of ['en', 'hu'] as const) {
  test(`Phase C visual: ${width}px, ${colorScheme}, ${locale}; table, detail and open form: axe and zero CSP violations`, async ({ world, sample: { app, record }, context, page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme });
    await world.owner.json('/api/me', 'PATCH', { locale });
    await signIn(context, world.owner);
    const text = locale === 'en' ? en : hu;
    const agent = await world.owner.agent();
    for (const accentColor of ['gray', 'red', 'orange', 'yellow', 'teal', 'blue', 'purple', 'pink']) {
      await appFrom(agent, {
        dslVersion: '2', name: accentColor === 'yellow' ? 'Yellow household plans and shared reminders' : `${accentColor} notebook`,
        icon: accentColor === 'yellow' ? 'unknown-fallback' : 'book-open', accentColor,
        entities: [{ key: 'entry', label: 'Entry', titleField: 'name', allowPrivate: false, fields: [{ key: 'name', label: 'Name', type: 'text' }] }],
        views: [{ key: 'all', label: 'All', blocks: [{ type: 'list', entity: 'entry', create: true }] }],
      });
    }
    await create(world.owner, app.appId, 'Wholegrain bread for the weekend breakfast');
    await world.owner.json(`/api/apps/${app.appId}/records/${record.id}`, 'PATCH', { values: { price: '12.50', notes: 'Keep refrigerated.\nBuy enough for the weekend.' } });

    async function capture(name: string) {
      await expect(page.locator('.spinner')).toHaveCount(0);
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), `${name} fits viewport`).toBeLessThanOrEqual(width);
      const results = await new AxeBuilder({ page }).analyze();
      await test.info().attach(`${name}-axe`, { body: JSON.stringify(results, null, 2), contentType: 'application/json' });
      expect.soft(results.violations.filter(violation => violation.impact === 'serious' || violation.impact === 'critical'), `${name}: no serious/critical axe violations`).toEqual([]);
      await page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });
    }
    await page.goto(`${world.url}/home/`);
    await expect(page.locator('.app-grid-link')).toHaveCount(9);
    await capture('home');
    await page.goto(`${world.url}/a/${app.slug}`);
    await expect(page.getByRole('link', { name: 'Milk', exact: true })).toBeVisible();
    await capture('list');
    if (width < 768) await page.getByRole('button', { name: text['nav.views'] }).click();
    await page.getByRole('link', { name: 'All items', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'All items', exact: true })).toBeVisible();
    await expect(page.getByRole('table')).toBeVisible();
    await capture('table');
    await page.getByRole('table').getByRole('link', { name: 'Milk', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Milk', exact: true })).toBeVisible();
    await expect(page.getByText('Buy enough for the weekend.', { exact: false })).toBeVisible();
    await capture('detail');
    await page.getByRole('button', { name: text.edit, exact: true }).click();
    await page.getByLabel('Notes', { exact: true }).fill('A draft note');
    await capture('form');
    await page.getByRole('button', { name: text.cancel, exact: true }).click();
    await page.getByRole('button', { name: text['leave.discard'] }).click();
    await expect(page.getByLabel('Notes', { exact: true })).toHaveCount(0);
    await page.goto(`${world.url}/home/account`);
    await expect(page.getByRole('heading', { name: text.account, exact: true })).toBeVisible();
    await capture('account');
  });
}
