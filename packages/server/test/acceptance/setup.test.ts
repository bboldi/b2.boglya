import { afterEach, expect, it } from 'vitest';
import { BrowserSession, password, world, type World } from './helpers.ts';
let w: World;
afterEach(async () => { await w?.close(); });

it('PRD 14: CLI setup redeems once; CLI recover-operator restores actual login', async () => {
  w = await world();
  expect(await w.owner.json('/api/me')).toMatchObject({ isOperator: 1 });
  expect((await w.owner.request('/api/setup', 'POST', { token: w.setupToken, name: 'Duplicate', email: 'duplicate@example.org', password })).status).toBe(403);
  await expect(w.cli('setup')).rejects.toThrow('Operator already exists');
  const recoveryUrl = await w.cli('recover-operator');
  const guest = new BrowserSession(w.url, w.owner.email);
  await guest.request('/api/me');
  // The printed link is the recovery screen under Boglya's Home; the screen posts its token to the API.
  const { pathname } = new URL(recoveryUrl);
  expect(pathname).toMatch(/^\/home\/recover\/[^/]+$/);
  const path = `/api${pathname.slice('/home'.length)}`;
  await guest.json(path, 'POST', { password: `${password} recovered` }, 204);
  expect((await w.owner.request('/api/me')).status).toBe(401);
  expect((await guest.request('/api/auth/sign-in/email', 'POST', { email: guest.email, password })).status).toBe(401);
  await guest.login(`${password} recovered`);
  expect(await guest.json('/api/me')).toMatchObject({ personId: w.owner.personId, isOperator: 1 });
  expect((await guest.request(path, 'POST', { password })).status).toBe(403);
}, 30000);
