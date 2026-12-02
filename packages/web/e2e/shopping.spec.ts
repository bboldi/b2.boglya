import { test, expect } from './csp-fixture.ts';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { startServer } from '../../server/src/main.ts';
import { openDb } from '../../server/src/db/open.ts';
import { createApp } from '../../server/src/domain/apps.ts';
import { briefFor } from '../../server/test/brief.ts';
let server: Awaited<ReturnType<typeof startServer>>;
let dataDir: string;
let slug: string;
let numericSlug: string;
const secret = 'shopping-e2e-secret-that-is-at-least-32-characters';
test.beforeAll(async () => {
  const reservation = createServer();
  await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve));
  const port = (reservation.address() as { port: number }).port;
  await new Promise<void>(resolve => reservation.close(() => resolve()));
  dataDir = mkdtempSync(join(tmpdir(), 'boglya-shopping-'));
  server = await startServer({ publicUrl: new URL(`http://127.0.0.1:${port}`), port, dataDir, authSecret: secret, dcrEnabled: false, trashDays: 30, ipHeader: 'x-forwarded-for' });
  const db = openDb(join(dataDir, 'boglya.sqlite'));
  try {
    const now = new Date().toISOString();
    db.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt,isBuilder) VALUES (?,?,?,1,?,?,1)').run('shopper', 'Shopper', 'shopper@example.org', now, now);
    db.prepare('INSERT INTO session (id,token,userId,expiresAt,createdAt,updatedAt) VALUES (?,?,?,?,?,?)').run('shopper', 'shopping-session', 'shopper', new Date(Date.now() + 3600000).toISOString(), now, now);
    const shopper = { personId: 'shopper', via: 'web', isOperator: false, isBuilder: true } as const;
    const template = JSON.parse(readFileSync(new URL('../../app-spec/templates/shopping-list.json', import.meta.url), 'utf8'));
    ({ slug } = createApp(db, shopper, template.spec, { brief: template.brief }));
    const measurements = {
      dslVersion: '2', name: 'Measurements', entities: [{ key: 'sample', label: 'Sample', titleField: 'name', allowPrivate: false, fields: [{ key: 'name', label: 'Name', type: 'text', required: true }, { key: 'amount', label: 'Amount', type: 'number' }] }],
      views: [{ key: 'all', label: 'All', blocks: [{ type: 'table', entity: 'sample', fields: ['amount'], create: true, refine: false }] }],
    };
    ({ slug: numericSlug } = createApp(db, shopper, measurements, { brief: briefFor(measurements) }));
  } finally { db.close(); }
});
test.afterAll(async () => { await server?.close(); if (dataDir) rmSync(dataDir, { recursive: true, force: true }); });
test('Shopping List: create from the form, live arrival, a store chip keeps the items for any store, bought, detail, Trash', async ({ context, page }) => {
  const value = encodeURIComponent(`shopping-session.${createHmac('sha256', secret).update('shopping-session').digest('base64')}`);
  await context.addCookies([{ name: 'better-auth.session_token', value, url: server.url }]);
  await page.goto(`${server.url}/a/${slug}`);
  await expect(page.getByRole('heading', { name: 'List', exact: true })).toBeVisible();
  const other = await context.newPage();
  await other.goto(`${server.url}/a/${slug}/new/item`);
  await other.getByLabel('Name', { exact: true }).fill('Milk');
  await other.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Milk', exact: true })).toBeVisible();
  await other.goto(`${server.url}/a/${slug}/new/item`);
  await other.getByLabel('Name', { exact: true }).fill('Soap');
  await other.getByLabel('Store', { exact: true }).selectOption('aldi');
  await other.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Soap', exact: true })).toBeVisible();
  // The Lidl chip: Milk has no store, so it can be bought at Lidl too; Soap is for Aldi.
  await page.getByRole('button', { name: 'Lidl', exact: true }).click();
  await expect(page).toHaveURL(/[?&]store=lidl/);
  await expect(page.getByRole('link', { name: 'Soap', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Milk', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Lidl', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Soap', exact: true })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Bought: Milk' }).click();
  await expect(page.getByRole('checkbox', { name: 'Bought: Milk' })).toBeChecked();
  await other.goto(`${server.url}/a/${slug}`);
  await other.getByRole('link', { name: 'Milk', exact: true }).click();
  await other.getByRole('button', { name: 'Edit', exact: true }).click();
  await other.getByLabel('Price', { exact: true }).fill('999999999999999.99');
  await other.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(other.getByText('€999,999,999,999,999.99', { exact: true })).toBeVisible();
  await other.getByRole('button', { name: 'Move to trash', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Milk', exact: true })).toHaveCount(0);
  await other.goto(`${server.url}/a/${slug}/trash`);
  await other.getByRole('button', { name: 'Restore Milk', exact: true }).click();
  await expect(other.getByText('Trash is empty.', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Milk', exact: true })).toBeVisible();
  await other.goto(`${server.url}/a/${slug}`);
  await expect(other.getByRole('link', { name: 'Milk', exact: true })).toBeVisible();
  await other.screenshot({ path: test.info().outputPath('list.png'), fullPage: true });
  await other.setViewportSize({ width: 390, height: 844 });
  await other.getByRole('link', { name: 'Milk', exact: true }).click();
  await other.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(other.getByLabel('Price', { exact: true })).toHaveValue('999999999999999.99');
  expect(await other.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await other.screenshot({ path: test.info().outputPath('form-mobile.png'), fullPage: true });
  await other.close();
});

for (const draft of ['1.05', '0.05', '-0.5', '12.01']) {
  test(`number typing preserves ${draft} and saves the intended number`, async ({ context, page }) => {
    const value = encodeURIComponent(`shopping-session.${createHmac('sha256', secret).update('shopping-session').digest('base64')}`);
    await context.addCookies([{ name: 'better-auth.session_token', value, url: server.url }]);
    await page.goto(`${server.url}/a/${numericSlug}/new/sample`);
    await page.getByLabel('Name', { exact: true }).fill(`Sample ${draft}`);
    await page.getByLabel('Amount', { exact: true }).pressSequentially(draft);
    await expect(page.getByLabel('Amount', { exact: true })).toHaveValue(draft);
    const saved = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/records'));
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const response = await saved;
    expect(response.status()).toBe(201);
    expect(response.request().postDataJSON().items[0].values.amount).toBe(Number(draft));
    const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: `Sample ${draft}`, exact: true }) });
    await expect(row.getByRole('cell').nth(1).getByText(String(Number(draft)), { exact: true })).toBeVisible();
  });
}
