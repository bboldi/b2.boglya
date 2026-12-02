import AxeBuilder from '@axe-core/playwright';
import { test, expect, signIn } from './acceptance-fixture.ts';
import { allItems, create, shopping } from '../../server/test/acceptance/helpers.ts';

for (const screen of ['Login', 'Home', 'Table', 'RecordForm', 'Consent'] as const) {
  test(`PRD 14: ${screen} has no serious/critical axe violations and zero CSP violations`, async ({ world, context, page }) => {
    let path = '/home/login';
    if (screen !== 'Login') {
      await signIn(context, world.owner);
      if (screen === 'Home') path = '/home/';
      else if (screen === 'Consent') {
        const flow = await world.owner.consentRequest('Accessibility Agent');
        path = `${flow.consentUrl.pathname}${flow.consentUrl.search}`;
      } else {
        const agent = await world.owner.agent(), app = await shopping(agent, true, allItems);
        await create(world.owner, app.appId, 'Milk');
        path = `/a/${app.slug}/${screen === 'Table' ? 'v/all_items' : 'new/item'}`;
      }
    }
    const response = await page.goto(`${world.url}${path}`);
    expect(response!.headers()['content-security-policy']).toContain("script-src 'self'");
    if (screen === 'Login') await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    if (screen === 'Home') await expect(page.getByRole('heading', { name: 'Your circle' })).toBeVisible();
    if (screen === 'Table') await expect(page.getByRole('link', { name: 'Milk', exact: true })).toBeVisible();
    if (screen === 'RecordForm') await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
    if (screen === 'Consent') await expect(page.getByRole('button', { name: 'Allow access' })).toBeVisible();
    const results = await new AxeBuilder({ page }).analyze();
    await test.info().attach('axe-results', { body: JSON.stringify(results, null, 2), contentType: 'application/json' });
    expect(results.violations.filter(violation => violation.impact === 'serious' || violation.impact === 'critical')).toEqual([]);
  });
}
