import { afterEach, expect, it } from 'vitest';
import { member, shopping, world, type RecordRow, type World } from './helpers.ts';
let w: World;
afterEach(async () => { await w?.close(); });

it('PRD 14: simultaneous different-Field writes survive and retried create returns one Record', async () => {
  w = await world();
  const agent = await w.owner.agent(), app = await shopping(agent);
  const args = { appId: app.appId, entity: 'item', items: [{ values: { name: 'Milk' } }], idempotencyKey: 'same-create' };
  const [first, retry] = await Promise.all([agent.call<{ records: RecordRow[] }>('records_create', args), agent.call<{ records: RecordRow[] }>('records_create', args)]);
  expect(first.records).toEqual(retry.records);
  const record = first.records[0]!;
  await Promise.all([
    w.owner.json(`/api/apps/${app.appId}/records/${record.id}`, 'PATCH', { values: { name: 'Oat milk' }, ifValues: { name: 'Milk' } }),
    agent.call('records_update', { appId: app.appId, recordId: record.id, values: { quantity: 3 }, ifValues: { quantity: record.values.quantity ?? null } }),
  ]);
  expect((await agent.call<RecordRow>('records_get', { appId: app.appId, recordId: record.id })).values).toMatchObject({ name: 'Oat milk', quantity: 3 });
  expect((await agent.call<{ records: RecordRow[] }>('records_query', { appId: app.appId, entity: 'item' })).records).toHaveLength(1);
  expect((await agent.call<{ records: RecordRow[] }>('records_create', args)).records[0]!.id).toBe(record.id);
}, 30000);

it('simultaneous HTTP and MCP saves of one stale Field produce one success and one CONFLICT', async () => {
  w = await world();
  const agent = await w.owner.agent(), app = await shopping(agent);
  const other = await w.invite('other');
  await member(w.owner, app.appId, other, 'contributor');
  const { records: [record] } = await agent.call<{ records: RecordRow[] }>('records_create', { appId: app.appId, entity: 'item', items: [{ values: { name: 'Milk' } }], idempotencyKey: 'stale-milk' });
  const path = `/api/apps/${app.appId}/records/${record!.id}`;
  const [http, mcp] = await Promise.all([
    other.request(path, 'PATCH', { values: { name: 'Oat milk' }, ifValues: { name: 'Milk' } }),
    agent.result('records_update', { appId: app.appId, recordId: record!.id, values: { name: 'Soy milk' }, ifValues: { name: 'Milk' } }),
  ]);
  expect([http.status === 200, !mcp.isError].filter(Boolean)).toHaveLength(1);
  if (http.status === 200) expect(JSON.parse(mcp.content[0]!.text)).toMatchObject({ code: 'CONFLICT', details: { currentValues: { name: 'Oat milk' } } });
  else {
    expect(http.status).toBe(409);
    expect(await http.json()).toMatchObject({ error: { code: 'CONFLICT', details: { currentValues: { name: 'Soy milk' } } } });
  }
  const history = await agent.call<{ events: { kind: string }[] }>('record_history', { appId: app.appId, recordId: record!.id });
  expect(history.events.filter(event => event.kind === 'update')).toHaveLength(1);
}, 30000);

// The client's pooled keep-alive socket learns about the closed server asynchronously; let it, so the retry opens a new one.
const restart = async () => { await w.stop(); await w.start(); await new Promise(resolve => setTimeout(resolve, 100)); };

it('HTTP creation and Action identities survive a lost response and a server restart', async () => {
  w = await world();
  const agent = await w.owner.agent(), app = await shopping(agent, false, spec => {
    spec.entities[0]!.actions!.push({ key: 'copy', label: 'Copy', steps: [{ create: 'item', values: { name: { field: 'name' } } }] });
  });
  const base = `/api/apps/${app.appId}`, create = { entity: 'item', items: [{ values: { name: 'Milk' } }] };
  expect((await w.owner.request(`${base}/records`, 'POST', create, { 'Idempotency-Key': 'lost-create' })).status).toBe(201);
  await restart();
  const replay = await w.owner.request(`${base}/records`, 'POST', create, { 'Idempotency-Key': 'lost-create' });
  expect(replay.status).toBe(201);
  const [record] = await replay.json() as RecordRow[];
  expect((await agent.call<{ records: RecordRow[] }>('records_query', { appId: app.appId, entity: 'item' })).records).toHaveLength(1);
  const action = { entity: 'item', action: 'copy', recordId: record!.id };
  expect((await w.owner.request(`${base}/actions/run`, 'POST', action, { 'Idempotency-Key': 'lost-action' })).status).toBe(200);
  await restart();
  const retried = await w.owner.request(`${base}/actions/run`, 'POST', action, { 'Idempotency-Key': 'lost-action' });
  expect(retried.status).toBe(200);
  expect(await retried.json()).toMatchObject({ created: [{ values: { name: 'Milk' } }], receipt: { id: expect.any(String) } });
  expect((await agent.call<{ records: RecordRow[] }>('records_query', { appId: app.appId, entity: 'item' })).records).toHaveLength(2);
}, 30000);
