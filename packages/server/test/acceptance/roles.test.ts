import { afterEach, expect, it } from 'vitest';
import { create, member, shopping, world, type App, type World } from './helpers.ts';
let w: World;
afterEach(async () => { await w?.close(); });

it.each(['owner', 'editor', 'contributor', 'viewer'] as const)('PRD 14: %s role governs direct HTTP and MCP calls', async role => {
  w = await world();
  const ownerAgent = await w.owner.agent(), app = await shopping(ownerAgent, true);
  const person = await w.invite(`role-${role}`), target = await w.invite('target');
  await member(w.owner, app.appId, person, role);
  const agent = await person.agent(), path = `/api/apps/${app.appId}`;
  const writes = role !== 'viewer', specs = role === 'owner' || role === 'editor';
  expect((await person.json<App>(path)).role).toBe(role);
  expect((await agent.call<App>('apps_describe', { appId: app.appId })).role).toBe(role);
  expect(await person.json('/api/apps')).toEqual(expect.arrayContaining([expect.objectContaining({ appId: app.appId })]));
  expect((await agent.call<{ apps: App[] }>('apps_list')).apps).toEqual(expect.arrayContaining([expect.objectContaining({ appId: app.appId })]));
  const shared = await create(w.owner, app.appId, 'Shared');
  const recPath = `${path}/records/${shared.id}`;
  expect(await person.json(recPath)).toMatchObject({ id: shared.id });
  expect(await agent.call('records_get', { appId: app.appId, recordId: shared.id })).toMatchObject({ id: shared.id });
  expect((await person.request(`${path}/records`, 'POST', { entity: 'item', items: [{ values: { name: 'HTTP create' } }] })).status).toBe(writes ? 201 : 403);
  expect((await person.request(recPath, 'PATCH', { values: { quantity: 2 } })).status).toBe(writes ? 200 : 403);
  const creation = { appId: app.appId, entity: 'item', items: [{ values: { name: 'MCP create' } }], idempotencyKey: 'role-create' };
  if (writes) {
    await agent.call('records_create', creation);
    await agent.call('records_update', { appId: app.appId, recordId: shared.id, values: { quantity: 3 } });
    await agent.call('records_delete', { appId: app.appId, recordIds: [shared.id] });
    await agent.call('records_restore', { appId: app.appId, recordIds: [shared.id] });
    await person.json(recPath, 'DELETE', undefined, 204);
    await person.json(`${recPath}/restore`, 'POST', {});
  } else {
    await agent.error('records_create', creation, 'FORBIDDEN');
    for (const name of ['records_update', 'records_set_visibility']) await agent.error(name, { appId: app.appId, recordId: shared.id, ...(name === 'records_update' ? { values: { quantity: 3 } } : { visibility: 'private' }) }, 'FORBIDDEN');
    await agent.error('records_delete', { appId: app.appId, recordIds: [shared.id] }, 'FORBIDDEN');
    expect((await person.request(recPath, 'DELETE')).status).toBe(403);
    await w.owner.json(recPath, 'DELETE', undefined, 204);
    await agent.error('records_restore', { appId: app.appId, recordIds: [shared.id] }, 'FORBIDDEN');
    expect((await person.request(`${recPath}/restore`, 'POST', {})).status).toBe(403);
    await w.owner.json(`${recPath}/restore`, 'POST', {});
  }
  // Even an Owner cannot change another creator's shared/private visibility.
  expect((await person.request(`${recPath}/visibility`, 'POST', { visibility: 'private' })).status).toBe(403);
  await agent.error('records_set_visibility', { appId: app.appId, recordId: shared.id, visibility: 'private' }, 'FORBIDDEN');
  expect((await person.request(`${path}/versions`)).status).toBe(specs ? 200 : 403);
  expect((await person.request(path, 'PUT', { baseSeq: 1, spec: { ...app.spec, description: 'HTTP edit' } })).status).toBe(specs ? 200 : 403);
  if (specs) {
    await agent.call('app_spec_versions', { appId: app.appId });
    await agent.call('app_update_spec', { appId: app.appId, baseSeq: 2, spec: { ...app.spec, description: 'MCP edit' } });
    await agent.call('app_spec_restore', { appId: app.appId, seq: 1, baseSeq: 3 });
    await person.json(`${path}/restore`, 'POST', { seq: 2, baseSeq: 4 });
  } else {
    await agent.error('app_spec_versions', { appId: app.appId }, 'FORBIDDEN');
    await agent.error('app_update_spec', { appId: app.appId, baseSeq: 1, spec: app.spec }, 'FORBIDDEN');
    await agent.error('app_spec_restore', { appId: app.appId, seq: 1, baseSeq: 1 }, 'FORBIDDEN');
    expect((await person.request(`${path}/restore`, 'POST', { seq: 1, baseSeq: 1 })).status).toBe(403);
  }
  expect((await person.request(`${path}/members/${target.personId}`, 'PUT', { role: 'viewer' })).status).toBe(role === 'owner' ? 204 : 403);
  // Build consent alone never grants Builder or a browser session.
  await agent.error('app_create', { spec: app.spec }, 'FORBIDDEN');
  expect((await fetch(`${w.url}${path}/members/${target.personId}`, { method: 'PUT', headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ role: 'owner' }) })).status).toBe(401);
}, 30000);

it.each(['read', 'read+write', 'build'] as const)('PRD 14: %s Agent grant caps an Owner even on direct forbidden tool requests', async grant => {
  w = await world();
  const build = await w.owner.agent(), app = await shopping(build);
  const agent = await w.owner.agent(grant), record = await create(w.owner, app.appId, 'Milk');
  await agent.call('apps_list');
  await agent.call('records_get', { appId: app.appId, recordId: record.id });
  const createArgs = { appId: app.appId, entity: 'item', items: [{ values: { name: 'Agent item' } }], idempotencyKey: grant };
  if (grant === 'read') {
    for (const [name, args] of [
      ['records_create', createArgs], ['records_update', { appId: app.appId, recordId: record.id, values: { quantity: 2 } }],
      ['records_delete', { appId: app.appId, recordIds: [record.id] }], ['records_restore', { appId: app.appId, recordIds: [record.id] }],
      ['records_set_visibility', { appId: app.appId, recordId: record.id, visibility: 'private' }],
    ] as const) expect((await agent.request(name, args)).status).toBe(403);
  } else await agent.call('records_create', createArgs);
  const tools = [
    ['templates_list', {}], ['spec_validate', { spec: app.spec }], ['app_create', { spec: app.spec }],
    ['app_update_spec', { appId: app.appId, baseSeq: 1, spec: app.spec }], ['app_spec_versions', { appId: app.appId }],
    ['app_spec_restore', { appId: app.appId, seq: 1, baseSeq: 1 }],
  ] as const;
  if (grant !== 'build') for (const [name, args] of tools) expect((await agent.request(name, args)).status).toBe(403);
  else {
    await agent.call('app_update_spec', { appId: app.appId, baseSeq: 1, spec: { ...app.spec, description: 'Allowed' } });
    await agent.call('app_spec_restore', { appId: app.appId, seq: 1, baseSeq: 2 });
    await agent.call('app_spec_versions', { appId: app.appId });
  }
  expect((await w.owner.request('/mcp', 'POST', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'apps_list', arguments: {} } }, { accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' })).status).toBe(401);
  expect((await w.owner.request('/api/apps', 'GET', undefined, { authorization: `Bearer ${agent.token}` })).status).toBe(401);
}, 30000);
