import { test, expect, signIn } from './acceptance-fixture.ts';
import { create, member, shopping } from '../../server/test/acceptance/helpers.ts';

test('PRD 14: an MCP-created Record appears in an already-open browser within two seconds', async ({ world, context, page }) => {
  const agent = await world.owner.agent(), app = await shopping(agent);
  await signIn(context, world.owner);
  const live = page.waitForResponse(response => response.url().endsWith(`/api/apps/${app.appId}/events`));
  await page.goto(`${world.url}/a/${app.slug}`);
  await expect(page.getByRole('heading', { name: 'List', exact: true })).toBeVisible();
  await expect(page.getByText('Nothing here yet.', { exact: true })).toBeVisible();
  await create(world.owner, app.appId, 'Stream ready');
  expect((await live).status()).toBe(200);
  await expect(page.getByRole('link', { name: 'Stream ready', exact: true })).toBeVisible();
  const started = Date.now();
  await agent.call('records_create', { appId: app.appId, entity: 'item', items: [{ values: { name: 'Agent milk' } }], idempotencyKey: 'browser-live' });
  await expect(page.getByRole('link', { name: 'Agent milk', exact: true })).toBeVisible({ timeout: Math.max(1, 2000 - (Date.now() - started)) });
  expect(Date.now() - started).toBeLessThan(2000);
});

test('an MCP burst coalesces Block refreshes without rereading the App description', async ({ world, context, page }) => {
  const agent = await world.owner.agent(), app = await shopping(agent);
  await signIn(context, world.owner);
  const live = page.waitForResponse(response => response.url().endsWith(`/api/apps/${app.appId}/events`));
  await page.goto(`${world.url}/a/${app.slug}`);
  await expect(page.getByText('Nothing here yet.', { exact: true })).toBeVisible();
  await create(world.owner, app.appId, 'Stream ready');
  expect((await live).status()).toBe(200);
  await expect(page.getByRole('link', { name: 'Stream ready', exact: true })).toBeVisible();
  await expect(page.locator('.connection-status')).toHaveCount(0);
  let reads = 0, descriptions = 0;
  page.on('request', request => {
    if (request.url().endsWith('/blocks/query') && request.postDataJSON().block === '/blocks/0') reads++;
    if (request.url().endsWith(`/api/apps/${app.appId}?expand=true`)) descriptions++;
  });
  await agent.call('records_create', { appId: app.appId, entity: 'item',
    items: Array.from({ length: 100 }, (_, n) => ({ values: { name: `Burst ${String(n).padStart(3, '0')}` } })), idempotencyKey: 'live-burst' });
  await expect(page.getByRole('link', { name: 'Burst 049', exact: true })).toBeVisible();
  // Network delivery may span windows; the compact one-cycle contract is covered with fake timers.
  expect(reads).toBeGreaterThan(0); expect(reads).toBeLessThan(10); expect(descriptions).toBe(0);
});

test('visibility revocation and reconnect reauthorize a detail after ordinary live traffic', async ({ world, context, page }) => {
  const agent = await world.owner.agent(), app = await shopping(agent, true);
  const reader = await world.invite('reader');
  await member(world.owner, app.appId, reader, 'viewer');
  const record = await create(world.owner, app.appId, 'Shared milk');
  const endpoint = `/api/apps/${app.appId}/records/${record.id}`;
  await signIn(context, reader);
  const live = page.waitForResponse(response => response.url().endsWith(`/api/apps/${app.appId}/events`));
  await page.goto(`${world.url}/a/${app.slug}/r/${record.id}`);
  await expect(page.getByRole('heading', { name: 'Shared milk', exact: true })).toBeVisible();
  await world.owner.json(endpoint, 'PATCH', { values: { name: 'Updated milk' } });
  expect((await live).status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'Updated milk', exact: true })).toBeVisible();
  await world.owner.json(`${endpoint}/visibility`, 'POST', { visibility: 'private' });
  await expect(page.getByRole('heading', { name: 'This page could not be found.', exact: true })).toBeVisible();
  await expect(page.getByText('Updated milk', { exact: true })).toHaveCount(0);

  await world.owner.json(`${endpoint}/visibility`, 'POST', { visibility: 'shared' });
  await expect(page.getByRole('heading', { name: 'Updated milk', exact: true })).toBeVisible();
  await context.setOffline(true);
  await expect(page.locator('.connection-status')).toBeVisible();
  // Role reload cannot reach the browser while disconnected; open/reconnect must recheck access itself.
  await member(world.owner, app.appId, reader, null);
  await context.setOffline(false);
  await expect(page.getByRole('heading', { name: 'This page could not be found.', exact: true })).toBeVisible();
  await expect(page.getByText('Updated milk', { exact: true })).toHaveCount(0);
});
