import { afterEach, expect, it } from 'vitest';
import { create, member, shopping, until, world, type RecordRow, type Role, type World } from './helpers.ts';
let w: World;
afterEach(async () => { await w?.close(); });

it('PRD 14: Private Records stay invisible in queries, errors and live events; only their creator exposes them', async () => {
  w = await world();
  const ownerAgent = await w.owner.agent(), app = await shopping(ownerAgent, true), path = `/api/apps/${app.appId}`;
  const creator = await w.invite('creator');
  await member(w.owner, app.appId, creator, 'contributor');
  const creatorAgent = await creator.agent('read+write');
  const others = [];
  for (const role of ['editor', 'contributor', 'viewer'] as Role[]) {
    const person = await w.invite(role); await member(w.owner, app.appId, person, role);
    others.push({ person, agent: await person.agent(), stream: await w.events(person, app.appId) });
  }
  const privateRecord = await create(creator, app.appId, 'Secret household purchase', 'private');
  await creatorAgent.call('records_update', { appId: app.appId, recordId: privateRecord.id, values: { quantity: 7 } });
  const sentinel = await create(w.owner, app.appId, 'Shared sentinel');
  for (const { person, agent, stream } of others) {
    await until(() => stream.text.includes(sentinel.id));
    expect(stream.text).not.toContain(privateRecord.id);
    expect(stream.text).not.toContain('Secret household purchase');
    expect((await person.json<{ records: RecordRow[] }>(`${path}/records?entity=item`)).records.map(r => r.id)).toEqual([sentinel.id]);
    expect((await agent.call<{ records: RecordRow[] }>('records_query', { appId: app.appId, entity: 'item' })).records.map(r => r.id)).toEqual([sentinel.id]);
    const hidden = await person.request(`${path}/records/${privateRecord.id}`), missing = await person.request(`${path}/records/r_forged`);
    expect(hidden.status).toBe(404); expect(await hidden.json()).toEqual(await missing.json());
    await agent.error('records_get', { appId: app.appId, recordId: privateRecord.id }, 'NOT_FOUND');
    await agent.error('records_update', { appId: app.appId, recordId: privateRecord.id, values: { name: 'leak' } }, 'NOT_FOUND');
    await agent.error('records_delete', { appId: app.appId, recordIds: [privateRecord.id] }, 'NOT_FOUND');
    expect((await person.request(`${path}/records/${privateRecord.id}`, 'DELETE')).status).toBe(404);
  }
  expect(await ownerAgent.call('records_get', { appId: app.appId, recordId: privateRecord.id })).toMatchObject({ visibility: 'private', values: { quantity: 7 } });
  expect(await w.owner.json(`${path}/records/${privateRecord.id}`)).toMatchObject({ visibility: 'private', values: { quantity: 7 } });
  expect((await w.owner.request(`${path}/records/${privateRecord.id}`, 'PATCH', { values: { name: 'Owner edit' } })).status).toBe(403);
  expect((await w.owner.request(`${path}/records/${privateRecord.id}/visibility`, 'POST', { visibility: 'shared' })).status).toBe(403);
  expect((await w.owner.request(`${path}/records/${privateRecord.id}`, 'DELETE')).status).toBe(403);
  await ownerAgent.error('records_delete', { appId: app.appId, recordIds: [privateRecord.id] }, 'FORBIDDEN');
  await creatorAgent.call('records_delete', { appId: app.appId, recordIds: [privateRecord.id] });
  expect((await w.owner.request(`${path}/records/${privateRecord.id}/restore`, 'POST', {})).status).toBe(403);
  await ownerAgent.error('records_restore', { appId: app.appId, recordIds: [privateRecord.id] }, 'FORBIDDEN');
  for (const { person, agent } of others) {
    expect(await person.json(`${path}/trash`)).toEqual([]);
    expect((await person.request(`${path}/records/${privateRecord.id}/restore`, 'POST', {})).status).toBe(404);
    await agent.error('records_restore', { appId: app.appId, recordIds: [privateRecord.id] }, 'NOT_FOUND');
  }
  await creatorAgent.call('records_restore', { appId: app.appId, recordIds: [privateRecord.id] });
  await creator.json(`${path}/records/${privateRecord.id}`, 'DELETE', undefined, 204);
  await creator.json(`${path}/records/${privateRecord.id}/restore`, 'POST', {});
  await ownerAgent.error('records_update', { appId: app.appId, recordId: privateRecord.id, values: { name: 'Owner edit' } }, 'FORBIDDEN');
  await ownerAgent.error('records_set_visibility', { appId: app.appId, recordId: privateRecord.id, visibility: 'shared' }, 'FORBIDDEN');
  const disabled = structuredClone(app.spec); disabled.entities[0]!.allowPrivate = false;
  await w.owner.json(path, 'PUT', { baseSeq: 1, spec: disabled });
  expect(await creator.json(`${path}/records/${privateRecord.id}`)).toMatchObject({ visibility: 'private' });
  for (const { person } of others) expect((await person.request(`${path}/records/${privateRecord.id}`)).status).toBe(404);
  // A creator who loses write permission can still read their Private Record.
  await member(w.owner, app.appId, creator, 'viewer');
  expect(await creator.json(`${path}/records/${privateRecord.id}`)).toMatchObject({ visibility: 'private' });
  expect(await creatorAgent.call('records_get', { appId: app.appId, recordId: privateRecord.id })).toMatchObject({ visibility: 'private' });
  expect((await creator.request(`${path}/records/${privateRecord.id}`, 'PATCH', { values: { quantity: 8 } })).status).toBe(403);
  await creatorAgent.error('records_update', { appId: app.appId, recordId: privateRecord.id, values: { quantity: 8 } }, 'FORBIDDEN');
  expect((await creator.request(`${path}/records/${privateRecord.id}/visibility`, 'POST', { visibility: 'shared' })).status).toBe(403);
  await creatorAgent.error('records_set_visibility', { appId: app.appId, recordId: privateRecord.id, visibility: 'shared' }, 'FORBIDDEN');
  expect((await creator.request(`${path}/records/${privateRecord.id}`, 'DELETE')).status).toBe(403);
  await creatorAgent.error('records_delete', { appId: app.appId, recordIds: [privateRecord.id] }, 'FORBIDDEN');
  await member(w.owner, app.appId, creator, 'contributor');
  await creatorAgent.call('records_delete', { appId: app.appId, recordIds: [privateRecord.id] });
  await member(w.owner, app.appId, creator, 'viewer');
  expect((await creator.request(`${path}/records/${privateRecord.id}/restore`, 'POST', {})).status).toBe(403);
  await creatorAgent.error('records_restore', { appId: app.appId, recordIds: [privateRecord.id] }, 'FORBIDDEN');
  await member(w.owner, app.appId, creator, 'contributor');
  await creatorAgent.call('records_restore', { appId: app.appId, recordIds: [privateRecord.id] });
  const finalSentinel = await create(w.owner, app.appId, 'Still shared');
  for (const { stream } of others) {
    await until(() => stream.text.includes(finalSentinel.id));
    expect(stream.text).not.toContain(privateRecord.id);
  }
  await creatorAgent.call('records_set_visibility', { appId: app.appId, recordId: privateRecord.id, visibility: 'shared' });
  for (const { person, stream } of others) {
    await until(() => stream.text.includes(privateRecord.id));
    expect(await person.json(`${path}/records/${privateRecord.id}`)).toMatchObject({ visibility: 'shared' });
  }
}, 30000);
