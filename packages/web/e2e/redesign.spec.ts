import AxeBuilder from '@axe-core/playwright';
import { test, expect, signIn } from './phase-c-fixture.ts';
import { appFrom } from '../../server/test/acceptance/helpers.ts';

test('mobile editing preserves the draft across resize and protects browser Back', async ({ world, sample: { app }, context, page }) => {
  await signIn(context, world.owner);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${world.url}/a/${app.slug}/v/all_items`);
  await page.getByRole('table').getByRole('link', { name: 'Milk', exact: true }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const input = page.getByLabel('Quantity', { exact: true });
  await input.fill('7');
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(input).toHaveValue('7');
  await page.goBack();
  await expect(page.getByRole('dialog', { name: 'Unsaved changes' })).toBeVisible();
  await page.getByRole('button', { name: 'Stay here' }).click();
  await expect(input).toHaveValue('7');
  await page.goBack();
  await page.getByRole('button', { name: 'Discard and leave' }).click();
  await expect(page.getByRole('heading', { name: 'All items' })).toBeVisible();
  await expect(page.getByLabel('Quantity', { exact: true })).toHaveCount(0);
});

test('filter drafts cancel without querying; open sheet satisfies CSP and accessibility', async ({ world, sample: { app }, context, page }) => {
  await signIn(context, world.owner);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${world.url}/a/${app.slug}/v/all_items`);
  await expect(page.getByRole('link', { name: 'Milk', exact: true })).toBeVisible();
  const requests: unknown[] = [];
  page.on('request', request => { if (request.url().endsWith('/blocks/query')) { const body = request.postDataJSON(); if (body.filter || body.sort || body.drop) requests.push(body); } });
  await page.getByRole('button', { name: 'Filter and sort', exact: true }).click();
  await page.getByLabel('Store', { exact: true }).selectOption('lidl');
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter(item => item.impact === 'serious' || item.impact === 'critical')).toEqual([]);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(requests).toEqual([]);
  await expect(page.getByRole('link', { name: 'Milk', exact: true })).toBeVisible();
});

test('agenda and appearance preference remain accessible', async ({ world, context, page }) => {
  const agent = await world.owner.agent();
  const app = await appFrom(agent, {
    dslVersion: '2', name: 'Family dates', timezone: 'Europe/Budapest', accentColor: 'purple', icon: 'calendar',
    entities: [{ key: 'event', label: 'Event', titleField: 'name', allowPrivate: false, fields: [{ key: 'name', label: 'Name', type: 'text' }, { key: 'day', label: 'Day', type: 'date' }] }],
    views: [{ key: 'agenda', label: 'Agenda', blocks: [{ type: 'calendar', entity: 'event', dateField: 'day', create: true }] }],
  });
  await signIn(context, world.owner);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${world.url}/home/account`);
  await page.getByLabel('Appearance', { exact: true }).selectOption('dark');
  await page.goto(`${world.url}/a/${app.slug}`);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'boglya-dark');
  await expect(page.getByRole('group', { name: 'Week', exact: true })).toBeVisible();
  await expect(page.locator('.empty-state').getByRole('link', { name: 'Add Event', exact: true })).toBeVisible();
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter(item => item.impact === 'serious' || item.impact === 'critical')).toEqual([]);
  await page.screenshot({ path: test.info().outputPath('agenda-dark-mobile.png'), fullPage: true });
});

test('all App accent colors keep primary controls readable in both themes', async ({ world, sample: { app }, context, page }) => {
  test.setTimeout(60000);
  await signIn(context, world.owner);
  for (const accentColor of ['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink']) {
    const current = await world.owner.json<{ seq: number; spec: Record<string, unknown> }>(`/api/apps/${app.appId}`);
    await world.owner.json(`/api/apps/${app.appId}`, 'PUT', { baseSeq: current.seq, spec: { ...current.spec, accentColor } });
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.goto(`${world.url}/a/${app.slug}`);
      await expect(page.getByRole('link', { name: 'Milk', exact: true })).toBeVisible();
      const result = await new AxeBuilder({ page }).include('.runtime').withRules(['color-contrast']).analyze();
      expect(result.violations, `${accentColor} ${colorScheme}`).toEqual([]);
    }
  }
});
