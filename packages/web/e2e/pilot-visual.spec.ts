import AxeBuilder from '@axe-core/playwright';
import { join } from 'node:path';
import { test, expect, signIn } from './acceptance-fixture.ts';
import { appFrom } from '../../server/test/acceptance/helpers.ts';

// UI pilot (blocks-protocol.md, slice 1): the list View and the Record form of a habit tracker. PILOT_SHOTS=<dir> also saves viewport screenshots.
const shots = process.env.PILOT_SHOTS, prefix = process.env.PILOT_PREFIX ?? '';
const spec = {
  dslVersion: '2', name: 'Habit tracker', icon: 'target', accentColor: 'teal',
  entities: [{ key: 'habit', label: 'Habit', titleField: 'name', allowPrivate: false, fields: [
    { key: 'name', label: 'Name', type: 'text', required: true },
    { key: 'category', label: 'Category', type: 'choice', options: [{ key: 'health', label: 'Health', color: 'green' }, { key: 'mind', label: 'Mind', color: 'purple' }, { key: 'home', label: 'Home', color: 'orange' }, { key: 'social', label: 'Social', color: 'blue' }] },
    { key: 'weekly_target', label: 'Weekly target', type: 'number', integer: true, min: 1, max: 7, unit: '× / week', description: 'How many times a week you want to do it.' },
    { key: 'active', label: 'Active', type: 'boolean', default: true },
    { key: 'notes', label: 'Notes', type: 'longText' },
  ] }],
  views: [{ key: 'habits', label: 'Habits', blocks: [{ type: 'list', entity: 'habit', supporting: ['category', 'weekly_target'], trailing: { control: 'switch', field: 'active' }, create: true }] }],
};
const habits = [
  { name: 'Morning run', category: 'health', weekly_target: 3, active: true },
  { name: 'Read 20 pages', category: 'mind', weekly_target: 5, active: true },
  { name: 'Water the plants', category: 'home', weekly_target: 2, active: false },
  { name: 'Call grandma', category: 'social', weekly_target: 1, active: true },
  { name: 'Meditate for ten minutes before the day starts', category: 'mind', weekly_target: 7, active: true, notes: 'Use the timer.' },
  { name: 'Stretching', category: 'health', weekly_target: 4, active: false },
  { name: 'Tidy the desk', weekly_target: 1, active: true },
];

for (const [width, height] of [[390, 844], [1280, 800]] as const) for (const colorScheme of ['light', 'dark'] as const) {
  test(`UI pilot: habit list and form at ${width}px, ${colorScheme}; fits, axe and zero CSP violations`, async ({ world, context, page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme });
    await signIn(context, world.owner);
    const app = await appFrom(await world.owner.agent(), spec), { appId } = app;
    for (const values of habits) await world.owner.json(`/api/apps/${appId}/records`, 'POST', { entity: 'habit', items: [{ values, visibility: 'shared' }] }, 201);
    async function capture(name: string) {
      await expect(page.locator('.spinner')).toHaveCount(0);
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), `${name} fits viewport`).toBeLessThanOrEqual(width);
      const results = await new AxeBuilder({ page }).analyze();
      await test.info().attach(`${name}-axe`, { body: JSON.stringify(results, null, 2), contentType: 'application/json' });
      expect.soft(results.violations.filter(violation => violation.impact === 'serious' || violation.impact === 'critical'), `${name}: no serious/critical axe violations`).toEqual([]);
      if (shots) await page.screenshot({ path: join(shots, `${prefix}${name}-${width}-${colorScheme}.png`) });
    }
    await page.goto(`${world.url}/a/${app.slug}`);
    await expect(page.getByRole('link', { name: 'Morning run', exact: true })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: 'Active: Morning run' })).toBeChecked();
    await capture('list');
    await page.goto(`${world.url}/a/${app.slug}/new/habit?from=habits`);
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
    await page.getByLabel('Name', { exact: true }).fill('Evening walk');
    await page.getByLabel('Category', { exact: true }).selectOption('health');
    await capture('form');
  });
}
