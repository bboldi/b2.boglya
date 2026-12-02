import type { AppSpec } from '@boglya/app-spec';
import type { Page } from '@playwright/test';
import { briefFor } from '../../server/test/brief.ts';
import { createApp, records, signIn, test, expect } from './v2-fixture.ts';

const script = '<script id="boundary-script">window.__boundaryRan=true</script>';
const image = '<img src=x onerror="window.__boundaryRan=true">';
const url = 'javascript:alert("boundary")';
const markdown = '[read this](javascript:alert(1))';
const rtl = 'before\u202Eafter\u202C';
const longText = `${script} ${image} ${url} {{app.setting}} ${markdown} ${rtl} ${'L'.repeat(4800)} end`;
const name = `Runtime ${script}`;
const description = `Description ${image} ${markdown} ${rtl}`;
const fieldLabel = 'Notes {{app.setting}}';
const choiceLabel = `Stage ${image}`;
const settingLabel = `Setting ${url}`;
const briefText = `First activity ${script} ${markdown} ${rtl}`;

const spec: AppSpec = {
  dslVersion: '2', name, description, icon: 'unknown-boundary-icon',
  settings: [{ key: 'setting', type: 'text', label: settingLabel, default: url }],
  entities: [{ key: 'item', label: 'Item', titleField: 'name', fields: [
    { key: 'name', type: 'text', label: `Title ${script}`, required: true },
    { key: 'note', type: 'longText', maxLength: 6000, label: fieldLabel, description: `Field help ${image}` },
    { key: 'stage', type: 'choice', label: 'Stage', options: [{ key: 'open', label: choiceLabel }] },
    { key: 'reference', type: 'text', label: 'Reference' },
  ] }],
  views: [
    { key: 'list', label: `List ${script}`, blocks: [{ type: 'list', entity: 'item', fields: ['reference', 'stage'], create: true }] },
    { key: 'table', label: `Table ${markdown}`, blocks: [{ type: 'table', entity: 'item', fields: ['reference', 'stage'], create: true }] },
    { key: 'board', label: `Board ${rtl}`, blocks: [{ type: 'board', entity: 'item', groupBy: 'stage', fields: ['reference'], create: true }] },
  ],
};

async function expectInert(page: Page, dialogs: string[]) {
  await expect(page.locator('img[onerror], img[src="x"], #boundary-script, script:not([src]), a[href^="javascript:"]')).toHaveCount(0);
  expect(await page.evaluate(() => '__boundaryRan' in window)).toBe(false);
  expect(dialogs).toEqual([]);
}

test('App Spec, Brief, App Setting and Record strings stay literal throughout the Runtime', async ({ world, context, page }) => {
  // The shared fixture also checks for CSP reports across every navigation.
  const dialogs: string[] = [];
  page.on('dialog', dialog => { dialogs.push(dialog.message()); void dialog.dismiss(); });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const brief = briefFor(spec);
  brief.activities[0]!.text = briefText;
  const app = await createApp(world.owner, { spec, brief });
  const path = `${world.url}/a/${app.slug}`;
  await signIn(context, world.owner);

  await page.goto(`${path}/v/list`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
  const icon = page.locator('header .app-icon');
  await expect(icon).toHaveAttribute('data-icon', 'letter');
  await expect(icon.locator('.app-icon-letter')).toHaveAttribute('data-letter', 'R');
  await expect(icon.locator('svg')).toHaveCount(0);
  await expect(page.getByText(description, { exact: true })).toBeVisible();
  await expect(page.getByText(briefText, { exact: true })).toBeVisible();
  await expectInert(page, dialogs);

  const [id] = await records(world.owner, app.appId, 'item', [{ name: image, note: longText, stage: 'open', reference: url }]);
  for (const view of spec.views!) {
    await page.goto(`${path}/v/${view.key}`);
    await expect(page.getByRole('link', { name: view.label, exact: true })).toBeVisible();
    const scope = view.key === 'table' ? page.getByRole('table') : page;
    const row = scope.locator(`[data-record-id="${id}"]`);
    await expect(row.getByRole('link', { name: image, exact: true })).toBeVisible();
    await expect(row).toContainText(url);
    if (view.key === 'board') await expect(page.locator('.board').getByRole('heading', { name: choiceLabel, exact: true })).toBeVisible();
    else await expect(row).toContainText(choiceLabel);
    await expectInert(page, dialogs);
  }

  await page.goto(`${path}/r/${id}`);
  await expect(page.getByRole('heading', { name: image, exact: true })).toBeVisible();
  await expect(page.getByText(fieldLabel, { exact: true })).toBeVisible();
  await expect(page.getByText(longText, { exact: true })).toBeVisible();
  await expectInert(page, dialogs);

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByLabel(fieldLabel, { exact: true })).toHaveValue(longText);
  await expect(page.getByLabel(`Title ${script}`, { exact: true })).toHaveValue(image);
  await expect(page.getByText(`Field help ${image}`, { exact: true })).toBeVisible();
  await expect(page.locator('option[value="open"]')).toHaveText(choiceLabel);
  await expectInert(page, dialogs);

  await page.goto(`${path}/settings`);
  const own = page.getByRole('group', { name: 'App Settings', exact: true });
  await expect(own.getByLabel(settingLabel, { exact: true })).toHaveValue(url);
  await expect(page.getByLabel('Description', { exact: true })).toHaveValue(description);
  await expectInert(page, dialogs);
});
