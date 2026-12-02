import { afterEach, expect, it } from 'vitest';
import { create, member, shopping, until, world, type World } from './helpers.ts';
let w: World;
afterEach(async () => { await w?.close(); });

it('PRD 14: HTTP revocation blocks the very next MCP request', async () => {
  w = await world();
  const agent = await w.owner.agent();
  await agent.call('apps_list');
  const connections = await w.owner.json<{ id: string }[]>('/api/connections');
  expect(connections).toHaveLength(1);
  await w.owner.json(`/api/connections/${connections[0]!.id}`, 'DELETE', undefined, 204);
  expect((await agent.request('apps_list')).status).toBe(401);
  expect(await w.owner.json('/api/connections')).toEqual([]);
}, 30000);

it('PRD 14: removing a person closes their open SSE and blocks session and bearer', async () => {
  w = await world();
  const ownerAgent = await w.owner.agent(), app = await shopping(ownerAgent);
  const person = await w.invite('removed');
  await member(w.owner, app.appId, person, 'contributor');
  const agent = await person.agent('read+write');
  const stream = await w.events(person, app.appId);
  const sentinel = await create(w.owner, app.appId, 'Before removal');
  await until(() => stream.text.includes(sentinel.id));
  expect(stream.ended).toBe(false);
  await w.owner.json(`/api/admin/people/${person.personId}`, 'DELETE', undefined, 204);
  await until(() => stream.ended);
  expect((await person.request('/api/me')).status).toBe(401);
  expect((await person.request(`/api/apps/${app.appId}/events`)).status).toBe(401);
  expect((await agent.request('apps_list')).status).toBe(401);
}, 30000);
