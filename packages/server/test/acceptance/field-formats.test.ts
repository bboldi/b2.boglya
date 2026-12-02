import { afterAll, beforeAll, expect, it } from 'vitest';
import type { AppSpec } from '@boglya/app-spec';
import { formatMessage, type ValueFormat } from '@boglya/app-spec';
import { briefFor } from '../brief.ts';
import { member, world, type Agent, type App, type BrowserSession, type RecordRow, type World } from './helpers.ts';

const spec: AppSpec = { dslVersion: '2', name: 'Contact formats', entities: [{ key: 'item', label: 'Item', titleField: 'name', fields: [
  { key: 'name', label: 'Name', type: 'text', required: true },
  { key: 'email', label: 'Email', type: 'text', format: 'email' },
  { key: 'phone', label: 'Phone', type: 'text', format: 'phone' },
  { key: 'url', label: 'Website', type: 'text', format: 'url' },
  { key: 'rating', label: 'Rating', type: 'number', display: 'rating', integer: true, min: 1, max: 5 },
  { key: 'draft', label: 'Draft', type: 'text' },
  { key: 'score', label: 'Score', type: 'number' },
], actions: [
  { key: 'copy_email', label: 'Copy email', steps: [{ update: 'item', values: { name: { value: 'Changed' } } }, { update: 'item', values: { email: { field: 'draft' } } }] },
  { key: 'copy_rating', label: 'Copy rating', steps: [{ update: 'item', values: { rating: { field: 'score' } } }] },
] }], views: [{ key: 'all', label: 'All', blocks: [{ type: 'list', entity: 'item', create: true, supporting: [{ control: 'rating', field: 'rating' }] }] }] };
let w: World, app: App, agent: Agent, viewer: BrowserSession;
beforeAll(async () => {
  w = await world(); agent = await w.owner.agent(); viewer = await w.invite('viewer');
  const { appId } = await agent.call<{ appId: string }>('app_create', { spec, brief: briefFor(spec) });
  app = await agent.call<App>('apps_describe', { appId });
  await member(w.owner, appId, viewer, 'viewer');
}, 30_000);
afterAll(async () => { await w?.close(); });
const records = () => `/api/apps/${app.appId}/records`;
const valid = { name: 'Anna', email: 'anna+books@example.hu', phone: '+36 (30) 123-4567', url: 'https://example.com/books?x=1', rating: 3 };
const create = async (values = valid) => (await w.owner.json<RecordRow[]>(records(), 'POST', { entity: 'item', items: [{ values }] }, 201))[0]!;

it('round-trips text contacts and integer ratings through HTTP and MCP', async () => {
  const http = await create();
  const mcp = await agent.call<{ records: RecordRow[] }>('records_create', { appId: app.appId, entity: 'item', items: [{ values: valid }], idempotencyKey: 'contact-create' });
  expect(http.values).toEqual(valid); expect(mcp.records[0]!.values).toEqual(valid);
  const updated = await agent.call<RecordRow>('records_update', { appId: app.appId, recordId: http.id, values: { rating: 5, email: null } });
  expect(updated.values.rating).toBe(5); expect(updated.values).not.toHaveProperty('email');
  for (const [person, editable] of [[w.owner, true], [viewer, false]] as const) {
    const block = await person.json<{ rows: { id: string; editable: boolean; supporting: { state: unknown }[] }[] }>(`/api/apps/${app.appId}/blocks/query`, 'POST', { view: 'all', block: '/blocks/0' });
    expect(block.rows.find(row => row.id === http.id)).toMatchObject({ editable, supporting: [{ state: 5 }] });
  }
});

it.each(['en', 'hu'] as const)('rejects the same invalid values on create and update in HTTP and MCP with clear %s errors', async locale => {
  await w.owner.json('/api/me', 'PATCH', { locale });
  const record = await create();
  for (const [field, value] of [['email', 'bad'], ['phone', '+--()'], ['url', 'javascript:alert(1)'], ['rating', 0], ['rating', 6], ['rating', 2.5]] as const) {
    const message = `"${field}": ${formatMessage(field as ValueFormat, locale)}`;
    for (const [path, method, body] of [[records(), 'POST', { entity: 'item', items: [{ values: { ...valid, [field]: value } }] }], [`${records()}/${record.id}`, 'PATCH', { values: { [field]: value } }]] as const) {
      const result = await w.owner.json<{ error: unknown }>(path, method, body, 422);
      expect(result.error).toMatchObject({ code: 'VALIDATION_ERROR', message, details: { field, format: field } });
    }
    for (const [tool, args] of [
      ['records_create', { entity: 'item', items: [{ values: { ...valid, [field]: value } }], idempotencyKey: `${locale}-${field}-${value}` }],
      ['records_update', { recordId: record.id, values: { [field]: value } }],
    ] as const) expect(await agent.error(tool, { appId: app.appId, ...args }, 'VALIDATION_ERROR')).toMatchObject({ message, details: { field, format: field } });
  }
  expect((await w.owner.json<RecordRow>(`${records()}/${record.id}`)).values).toEqual(valid);
});

it('validates Action results and rolls back earlier steps when contact or rating values fail', async () => {
  const record = await create();
  await agent.call('records_update', { appId: app.appId, recordId: record.id, values: { draft: 'invalid email', score: 7 } });
  for (const action of ['copy_email', 'copy_rating']) await agent.error('action_run', { appId: app.appId, entity: 'item', recordId: record.id, action, idempotencyKey: action }, 'VALIDATION_ERROR');
  expect((await w.owner.json<RecordRow>(`${records()}/${record.id}`)).values).toMatchObject(valid);
});

it('replays one rating write, respects conditional Undo and enforces Viewer writes', async () => {
  const record = await create(), path = `${records()}/${record.id}`, body = { values: { rating: 4 } }, headers = { 'Idempotency-Key': 'rate-once' };
  const first = await w.owner.request(path, 'PATCH', body, headers), written = await first.json();
  expect(first.status).toBe(200); expect(written.values.rating).toBe(4); expect(written.undo).toBeTruthy();
  expect(await (await w.owner.request(path, 'PATCH', body, headers)).json()).toEqual(written);
  await w.owner.json(`${path}/undo`, 'POST', written.undo);
  expect((await w.owner.json<RecordRow>(path)).values.rating).toBe(3);
  const edited = await w.owner.json<{ undo: unknown }>(path, 'PATCH', body);
  await w.owner.json(path, 'PATCH', { values: { rating: 5 } });
  await w.owner.json(`${path}/undo`, 'POST', edited.undo, 409);
  await viewer.json(path, 'PATCH', { values: { rating: 1 } }, 403);
  const viewerAgent = await viewer.agent('read+write');
  await viewerAgent.error('records_update', { appId: app.appId, recordId: record.id, values: { rating: 1 } }, 'FORBIDDEN');
  expect((await viewer.json<RecordRow>(path)).values.rating).toBe(5);
  // A counter bound to the same numeric Field still validates the resulting score, not its negative delta.
  await w.owner.json(path, 'PATCH', { op: 'increment', field: 'rating', by: -1 });
  expect((await viewer.json<RecordRow>(path)).values.rating).toBe(4);
});

it('grandfathers existing invalid text when a format is added, but validates every replacement', async () => {
  const plain = structuredClone(spec); plain.name = 'Legacy contacts';
  plain.views![0]!.blocks = [{ type: 'list', entity: 'item', create: true }];
  plain.entities[0]!.fields[1] = { key: 'email', label: 'Email', type: 'text' };
  plain.entities[0]!.fields[4] = { key: 'rating', label: 'Rating', type: 'number', integer: true, min: 0, max: 10 };
  const { appId } = await agent.call<{ appId: string }>('app_create', { spec: plain, brief: briefFor(plain) });
  const { records: [record] } = await agent.call<{ records: RecordRow[] }>('records_create', { appId, entity: 'item', items: [{ values: { name: 'Legacy', email: 'javascript:old', rating: 7 } }], idempotencyKey: 'legacy' });
  plain.entities[0]!.fields[1] = { key: 'email', label: 'Email', type: 'text', format: 'email' };
  plain.entities[0]!.fields[4] = structuredClone(spec.entities[0]!.fields[4]!);
  await agent.call('app_update_spec', { appId, baseSeq: 1, spec: plain, brief: briefFor(plain) });
  const path = `/api/apps/${appId}/records/${record!.id}`;
  expect(await w.owner.json(path, 'PATCH', { values: { name: 'Renamed' } })).toMatchObject({ values: { email: 'javascript:old' }, flags: { grandfathered: ['email', 'rating'] } });
  await w.owner.json(path, 'PATCH', { values: { email: 'still invalid' } }, 422);
  expect(await w.owner.json(path, 'PATCH', { values: { email: 'new@example.com', rating: 4 } })).toMatchObject({ flags: { grandfathered: [] } });
});
