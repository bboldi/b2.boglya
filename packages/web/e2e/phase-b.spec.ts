import AxeBuilder from '@axe-core/playwright';
import { test, expect, signIn } from './acceptance-fixture.ts';
import { create, member, shopping } from '../../server/test/acceptance/helpers.ts';
import en from '../src/i18n/en.json' with { type: 'json' };
import hu from '../src/i18n/hu.json' with { type: 'json' };

for (const width of [390, 1280]) for (const colorScheme of ['light', 'dark'] as const) for (const locale of ['en', 'hu'] as const) {
  test(`Phase B screens: ${width}px, ${colorScheme}, ${locale}; no serious/critical axe violations and zero CSP violations`, async ({ world, context, page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme });
    const text = locale === 'en' ? en : hu;
    const invitation = await world.owner.json<{ token: string }>('/api/admin/invites', 'POST', {}, 201);
    const person = await world.invite('Member');
    const recovery = await world.owner.json<{ token: string }>(`/api/admin/people/${person.personId}/recovery`, 'POST', {}, 201);

    async function inspect(name: string, path: string, heading: string) {
      await page.goto(`${world.url}${path}`);
      if (['login', 'setup', 'invite', 'recover'].includes(name)) await page.locator('#locale').selectOption(locale);
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
      await expect(page.locator('.spinner')).toHaveCount(0);
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), `${name} must fit the viewport`).toBeLessThanOrEqual(width);
      const results = await new AxeBuilder({ page }).analyze();
      await test.info().attach(`${name}-axe`, { body: JSON.stringify(results, null, 2), contentType: 'application/json' });
      expect.soft(results.violations.filter(violation => violation.impact === 'serious' || violation.impact === 'critical'), name).toEqual([]);
      await page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });
    }

    await inspect('login', '/home/login', text['login.title']);
    await inspect('setup', '/home/setup', text['setup.title']);
    await inspect('invite', `/home/invites/${invitation.token}`, text['invite.title']);
    await inspect('recover', `/home/recover/${recovery.token}`, text['recover.title']);

    await world.owner.json('/api/me', 'PATCH', { locale });
    const agent = await world.owner.agent(), app = await shopping(agent, true);
    await member(world.owner, app.appId, person, 'editor');
    await create(world.owner, app.appId, 'Milk');
    const trashed = await create(world.owner, app.appId, 'Bread');
    await world.owner.json(`/api/apps/${app.appId}/records/${trashed.id}`, 'DELETE', undefined, 204);
    await signIn(context, world.owner);
    await inspect('account', '/home/account', text.account);
    await inspect('connections', '/home/connections', text.connections);
    await inspect('admin', '/home/admin', text.admin);
    const flow = await world.owner.consentRequest('Phase B Agent');
    await inspect('consent', `${flow.consentUrl.pathname}${flow.consentUrl.search}`, text['consent.title']);
    await inspect('list', `/a/${app.slug}`, 'List');
    await inspect('form', `/a/${app.slug}/new/item`, text['new.entity'].replace('{entity}', 'Item'));
    await inspect('members', `/a/${app.slug}/members`, text.members);
    await inspect('trash', `/a/${app.slug}/trash`, text.trash);
  });
}
