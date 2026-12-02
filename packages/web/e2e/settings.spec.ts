import type { BrowserContext, Page } from '@playwright/test';
import { test, expect } from './csp-fixture.ts';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { hashPassword } from 'better-auth/crypto';
import { startServer } from '../../server/src/main.ts';
import { openDb } from '../../server/src/db/open.ts';
let server: Awaited<ReturnType<typeof startServer>>, dataDir: string, baseUrl: string;
const secret = 'settings-e2e-secret-that-is-at-least-32-characters';
const password = 'correct horse battery staple';
const callback = 'http://127.0.0.1:58137/callback';
test.beforeAll(async () => {
  const reservation = createServer(); await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve)); const port = (reservation.address() as { port: number }).port; await new Promise<void>(resolve => reservation.close(() => resolve()));
  dataDir = mkdtempSync(join(tmpdir(), 'boglya-settings-'));
  server = await startServer({ publicUrl: new URL(`http://localhost:${port}`), port, dataDir, authSecret: secret, dcrEnabled: true, trashDays: 9, ipHeader: 'x-forwarded-for' });
  baseUrl = server.url.replace('127.0.0.1', 'localhost');
  const db = openDb(join(dataDir, 'boglya.sqlite'));
  try {
    const now = new Date().toISOString(), hash = await hashPassword(password);
    for (const person of ['operator', 'member']) {
      db.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt,isOperator,isBuilder) VALUES (?,?,?,1,?,?,?,0)').run(person, person, `${person}@example.org`, now, now, person === 'operator' ? 1 : 0);
      db.prepare('INSERT INTO account (id,accountId,providerId,userId,password,createdAt,updatedAt) VALUES (?,?,\'credential\',?,?,?,?)').run(person, person, person, hash, now, now);
      db.prepare('INSERT INTO session (id,token,userId,expiresAt,createdAt,updatedAt) VALUES (?,?,?,?,?,?)').run(person, `session-${person}`, person, new Date(Date.now() + 3600000).toISOString(), now, now);
    }
  } finally { db.close(); }
});
test.afterAll(async () => { await server?.close(); if (dataDir) rmSync(dataDir, { recursive: true, force: true }); });
async function signIn(context: BrowserContext, person: string) {
  const token = `session-${person}`, value = encodeURIComponent(`${token}.${createHmac('sha256', secret).update(token).digest('base64')}`);
  await context.addCookies([{ name: 'better-auth.session_token', value, url: baseUrl }]);
}
async function authorize(context: BrowserContext, page: Page, name: string) {
  const result = await context.request.post(`${baseUrl}/api/auth/oauth2/register`, { headers: { origin: baseUrl }, data: { client_name: name, redirect_uris: ['http://127.0.0.1:1/callback'], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], scope: 'boglya:read boglya:write boglya:build offline_access' } });
  expect(result.status()).toBe(201); const client = await result.json(), verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: callback, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state: 'browser-smoke', scope: 'boglya:read boglya:write boglya:build offline_access', resource: `${baseUrl}/mcp` });
  await page.route(`${callback}*`, route => route.fulfill({ status: 200, contentType: 'text/plain', body: 'Agent callback' }));
  await page.goto(`${baseUrl}/api/auth/oauth2/authorize?${query}`);
}
test('consent resumes after login, grants Build to a non-Builder, and revokes the connection', async ({ context, page }) => {
  await authorize(context, page, 'Browser Agent');
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  await page.getByLabel('Email', { exact: true }).fill('member@example.org'); await page.getByLabel('Password', { exact: true }).fill(password); await page.getByRole('button', { name: 'Sign in with password' }).click();
  await expect(page.getByText('Browser Agent', { exact: true })).toBeVisible(); await expect(page.getByText('127.0.0.1:58137', { exact: true })).toBeVisible();
  await expect(page.getByText(/every App you can use now or in the future/)).toBeVisible(); await page.getByLabel(/^Build/).check();
  await page.screenshot({ path: test.info().outputPath('consent.png'), fullPage: true });
  await page.getByRole('button', { name: 'Allow access' }).click(); await expect(page).toHaveURL(/callback\?.*code=/);
  await page.goto(`${baseUrl}/home/connections`); await expect(page.getByText('Browser Agent', { exact: true })).toBeVisible(); await page.getByRole('button', { name: 'Revoke access: Browser Agent' }).click();
  await page.getByRole('button', { name: 'Confirm revocation' }).click(); await expect(page.getByText('No connected Agents.')).toBeVisible();
  await page.goto(`${baseUrl}/home/admin`); await expect(page.getByRole('heading', { name: 'This page could not be found.' })).toBeVisible(); await expect(page.getByRole('link', { name: 'Admin', exact: true })).toHaveCount(0);
});
test('consent denial returns to the Agent and an expired request exposes no metadata', async ({ context, page }) => {
  await signIn(context, 'member'); await authorize(context, page, 'Denied Agent'); await page.getByRole('button', { name: 'Deny', exact: true }).click(); await expect(page).toHaveURL(/error=access_denied/);
  await page.goto(`${baseUrl}/home/consent?client_name=Unverified+Agent&sig=invalid`); await expect(page.getByRole('alert')).toContainText('invalid or expired'); await expect(page.getByText('Unverified Agent')).toHaveCount(0);
});
test('account manages a virtual passkey and changes password through real auth', async ({ context, page }) => {
  await signIn(context, 'member'); const cdp = await context.newCDPSession(page); await cdp.send('WebAuthn.enable'); await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await authorize(context, page, 'Account Agent'); await page.getByRole('button', { name: 'Allow access' }).click(); await expect(page).toHaveURL(/callback\?.*code=/);
  await page.goto(`${baseUrl}/home/account`); await page.getByRole('button', { name: 'Add a passkey' }).click(); await page.locator('summary').filter({ hasText: /^Manage/ }).click(); await expect(page.getByLabel('Passkey name')).toBeVisible(); await page.getByLabel('Passkey name').fill('Browser key'); await page.getByRole('button', { name: /^Rename/ }).click(); await expect(page.getByRole('button', { name: 'Remove Browser key' })).toBeVisible(); await page.getByRole('button', { name: 'Remove Browser key' }).click(); await expect(page.getByText('No passkeys yet.')).toBeVisible();
  await page.getByLabel('Current password').fill(password); await page.getByLabel('New password', { exact: true }).fill('new correct horse battery staple'); await page.getByRole('button', { name: 'Change password' }).click(); await expect(page.getByRole('status').filter({ hasText: 'Password changed.' })).toBeVisible();
  const connections = await (await context.request.get(`${baseUrl}/api/connections`)).json(); expect(connections.some((connection: { clientName: string }) => connection.clientName === 'Account Agent')).toBe(true);
  await page.getByLabel('Account language').selectOption('hu'); await expect(page.getByRole('heading', { name: 'Fiók', exact: true })).toBeVisible(); await page.reload(); await expect(page.getByRole('heading', { name: 'Fiók', exact: true })).toBeVisible(); await page.getByLabel('A fiók nyelve').selectOption('en');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click(); await page.getByLabel('Email', { exact: true }).fill('member@example.org'); await page.getByLabel('Password', { exact: true }).fill('new correct horse battery staple'); await page.getByRole('button', { name: 'Sign in with password' }).click(); await expect(page.getByRole('heading', { name: 'Your circle' })).toBeVisible();
});
test('Operator saves effective settings and creates private invitation and recovery links', async ({ context, page }) => {
  await signIn(context, 'operator'); await page.goto(`${baseUrl}/home/admin`); await expect(page.getByLabel('Trash retention in days')).toHaveValue('9'); await page.getByLabel('App quota per Builder').fill('12'); await page.getByRole('button', { name: 'Save settings' }).click(); await expect(page.getByText('Settings saved.')).toBeVisible(); await page.reload(); await expect(page.getByLabel('App quota per Builder')).toHaveValue('12');
  await page.getByRole('button', { name: 'Create invitation' }).click(); await expect(page.getByLabel('Invitation link')).toHaveValue(/\/invites\//); await expect(page.getByText(/Send this private link through a trusted channel/)).toBeVisible();
  await page.getByRole('button', { name: 'Recovery link for member' }).click(); await expect(page.getByLabel('Recovery link for member', { exact: true })).toHaveValue(/\/recover\//);
  await page.setViewportSize({ width: 390, height: 844 }); expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390); await page.screenshot({ path: test.info().outputPath('admin-mobile.png'), fullPage: true });
});
