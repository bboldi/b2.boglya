import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { openDb } from '../../src/db/open.ts';
import { bus, type LiveEvent } from '../../src/live/bus.ts';
import { create, member, shopping, world, type RecordRow, type World } from './helpers.ts';

let w: World;
let unsubscribe: (() => void) | undefined;
afterEach(async () => { unsubscribe?.(); await w?.close(); });

function liveRecords(appId: string) {
  const events: Extract<LiveEvent, { kind: 'record' }>[] = [];
  unsubscribe = bus.on(event => { if (event.kind === 'record' && event.appId === appId) events.push(event); });
  return events;
}

type History = { events: { kind: string }[] };
type Batch = { records: RecordRow[] };

it('rejects malformed, duplicate, invisible and stale items atomically with HTTP and MCP error parity', async () => {
  w = await world();
  const owner = await w.owner.agent(), { appId } = await shopping(owner, true);
  const other = await w.invite('editor');
  await member(w.owner, appId, other, 'editor');
  const agent = await other.agent('read+write');
  const first = await create(w.owner, appId, 'Milk'), second = await create(w.owner, appId, 'Tea'), secret = await create(w.owner, appId, 'Secret', 'private');
  const path = `/api/apps/${appId}/records`, events = liveRecords(appId);
  const valid = { recordId: first.id, values: { quantity: 2 } };
  const change = { recordId: second.id, values: { quantity: 3 } };
  const reject = async (items: unknown, status: number, code: string, errorPath: string) => {
    const response = await other.request(path, 'PATCH', { items });
    expect(response.status).toBe(status);
    const { error } = await response.json();
    expect(error).toMatchObject({ code, details: { path: errorPath } });
    expect(await agent.error('records_update_many', { appId, items }, code)).toEqual(error);
    return error;
  };
  await reject([valid, { ...change, values: [] }], 422, 'VALIDATION_ERROR', '/items/1/values');
  await reject([valid, { ...change, values: { quantity: 'invalid' } }], 422, 'VALIDATION_ERROR', '/items/1/values');
  await reject([valid, { ...change, values: { ['__proto__']: 'unknown Field' } }], 422, 'VALIDATION_ERROR', '/items/1/values');
  expect(await reject([valid, { ...change, ifSeq: 1 }], 422, 'VALIDATION_ERROR', '/items/1/ifSeq'))
    .toMatchObject({ message: expect.stringContaining('Unrecognized key') });
  await reject([valid, valid], 422, 'VALIDATION_ERROR', '/items/1/recordId');
  await reject([], 422, 'VALIDATION_ERROR', '/items');
  await reject(Array.from({ length: 101 }, (_, i) => ({ ...change, recordId: `r_${i}` })), 422, 'VALIDATION_ERROR', '/items');
  const invisible = await reject([valid, { ...change, recordId: secret.id }], 404, 'NOT_FOUND', '/items/1/recordId');
  expect(await w.owner.json(`${path}/${first.id}`)).toEqual(first);
  expect(invisible).toEqual(await reject([valid, { ...change, recordId: 'r_missing' }], 404, 'NOT_FOUND', '/items/1/recordId'));
  const single = await other.request(`${path}/${secret.id}`, 'PATCH', { values: change.values });
  expect(single.status).toBe(404);
  const { error: singleError } = await single.json();
  expect(await agent.error('records_update', { appId, recordId: secret.id, values: change.values }, 'NOT_FOUND')).toMatchObject(singleError);
  expect(invisible).toEqual({ ...singleError, details: { path: '/items/1/recordId' } });
  const conflict = await reject([valid, { ...change, ifValues: { name: 'Coffee' } }], 409, 'CONFLICT', '/items/1/ifValues');
  expect(conflict.details).toMatchObject({ fields: ['name'], currentValues: { name: 'Tea' } });
  for (const record of [first, second, secret]) {
    expect(await w.owner.json(`${path}/${record.id}`)).toEqual(record);
    expect((await owner.call<History>('record_history', { appId, recordId: record.id })).events.map(event => event.kind)).toEqual(['create']);
  }
  expect(events).toEqual([]);
});

it.each(['HTTP', 'MCP'] as const)('%s bulk update preserves item order, Record History and live invalidations across replay', async (transport) => {
  w = await world();
  const owner = await w.owner.agent(), { appId } = await shopping(owner, false, spec => {
    const entity = spec.entities[0]!;
    entity.completedBy = 'bought';
    entity.fields.push({ key: 'due', label: 'Due', type: 'date' }, { key: 'repeat', label: 'Repeat', type: 'recurrence', of: 'due' });
  });
  const agent = await w.owner.agent('read+write'), path = `/api/apps/${appId}/records`;
  const first = await create(w.owner, appId, 'Milk');
  const [second] = await w.owner.json<[RecordRow]>(path, 'POST', { entity: 'item', items: [
    { values: { name: 'Tea', due: '2099-06-15', repeat: { every: 1, unit: 'day' } } },
  ] }, 201);
  const events = liveRecords(appId);
  const items = [
    { recordId: second.id, values: { quantity: 4, bought: true }, ifValues: { due: '2099-06-15' } },
    { recordId: first.id, values: { name: 'Oat milk' }, ifValues: { name: 'Milk' } },
  ];
  const update = async (items: object[], key = 'bulk-update') => {
    if (transport === 'MCP') return agent.call<Batch>('records_update_many', { appId, items, idempotencyKey: key });
    const response = await w.owner.request(path, 'PATCH', { items }, { 'Idempotency-Key': key });
    expect(response.status).toBe(200);
    return response.json() as Promise<Batch>;
  };
  const result = await update(items);
  expect(result.records).toMatchObject([
    { id: second.id, values: { quantity: 4, bought: false, due: '2099-06-16' }, recurrence: { field: 'due', previousDate: '2099-06-15', nextDate: '2099-06-16' } },
    { id: first.id, values: { name: 'Oat milk' } },
  ]);
  if (transport === 'HTTP') expect(result.records[0]).toMatchObject({ undo: { revision: expect.any(Number), specSeq: expect.any(Number) } });
  expect(await update(items)).toEqual(result);
  const different = [...items].reverse();
  if (transport === 'MCP') await agent.error('records_update_many', { appId, items: different, idempotencyKey: 'bulk-update' }, 'VALIDATION_ERROR');
  else expect((await w.owner.request(path, 'PATCH', { items: different }, { 'Idempotency-Key': 'bulk-update' })).status).toBe(422);

  for (const [record, changes] of [
    [first, [{ key: 'name', before: 'Milk', after: 'Oat milk' }]],
    [second, [{ key: 'quantity', before: 1, after: 4 }, { key: 'due', before: '2099-06-15', after: '2099-06-16' }]],
  ] as const) {
    const { events } = await owner.call<History>('record_history', { appId, recordId: record.id });
    expect(events.map(event => event.kind)).toEqual(['update', 'create']);
    expect(events[0]).toMatchObject({
      actor: { personId: w.owner.personId, clientName: transport === 'MCP' ? expect.any(String) : null },
      changes,
    });
  }
  expect(events).toEqual([second, first].map(record => ({ kind: 'record', appId, recordId: record.id, createdBy: w.owner.personId, visibilityBefore: 'shared', visibilityAfter: 'shared' })));
  await w.owner.json(`${path}/${first.id}`, 'PATCH', { values: { name: 'Soy milk' } });
  expect((await update(items)).records[1]!.values.name).toBe('Soy milk');
  expect(events).toHaveLength(3);
});

it('reauthorizes all Records in the replay receipt after a role change, a reduced Agent Grant or revocation', async () => {
  w = await world();
  const owner = await w.owner.agent(), { appId } = await shopping(owner, true);
  const editor = await w.invite('editor');
  await member(w.owner, appId, editor, 'editor');
  const agent = await editor.agent('read+write');
  const first = await create(editor, appId, 'Milk'), second = await create(w.owner, appId, 'Tea');
  const path = `/api/apps/${appId}/records`, headers = { 'Idempotency-Key': 'editor-update' };
  const items = [first, second].map(record => ({ recordId: record.id, values: { quantity: 2 } }));
  const args = { appId, items: items.map(item => ({ ...item, values: { quantity: 3 } })), idempotencyKey: 'editor-update' };
  expect((await editor.request(path, 'PATCH', { items }, headers)).status).toBe(200);
  await agent.call<Batch>('records_update_many', args);
  await w.owner.json(`${path}/${second.id}/visibility`, 'POST', { visibility: 'private' });
  const events = liveRecords(appId);
  // The replay must authorize the stored second Record even when the new arguments omit it.
  const response = await editor.request(path, 'PATCH', { items: [items[0]] }, headers);
  expect(response.status).toBe(404);
  const { error } = await response.json();
  expect(error).toMatchObject({ code: 'NOT_FOUND', details: { path: '/items/1/recordId' } });
  expect(await agent.error('records_update_many', { ...args, items: [items[0]] }, 'NOT_FOUND')).toEqual(error);
  await member(w.owner, appId, editor, 'viewer');
  const denied = await editor.request(path, 'PATCH', { items }, headers);
  expect(denied.status).toBe(403);
  expect(await agent.error('records_update_many', args, 'FORBIDDEN')).toEqual((await denied.json()).error);
  await member(w.owner, appId, editor, 'editor');
  const [{ id }] = await editor.json<[{ id: string }]>('/api/connections');
  const db = openDb(join(w.dataDir, 'boglya.sqlite'));
  try { db.prepare("UPDATE agent_connection SET grant='read' WHERE id=?").run(id); } finally { db.close(); }
  expect((await agent.request('records_update_many', args)).status).toBe(403);
  await editor.json(`/api/connections/${id}`, 'DELETE', undefined, 204);
  expect((await agent.request('records_update_many', args)).status).toBe(401);
  expect(events).toEqual([]);
});
