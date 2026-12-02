import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AppSpec, StoredSpec } from '@boglya/app-spec';
import { afterEach, expect, it } from 'vitest';
import { bus, type LiveEvent } from '../../src/live/bus.ts';
import { appFrom, member, world, type App, type RecordRow, type World } from './helpers.ts';

type AppDetails = Omit<App, 'spec'> & { spec: StoredSpec; settings: { revision: number; values: Record<string, unknown> } };
type RecordDetails = RecordRow & { flags: { grandfathered: string[] } };
type Values = Record<string, unknown>;

let w: World, db: DatabaseSync | undefined;
afterEach(async () => { db?.close(); db = undefined; await w?.close(); });

const spec = (): AppSpec => ({
  dslVersion: '2', name: 'Deliveries', entities: [
    { key: 'delivery', label: 'Delivery', titleField: 'name', allowPrivate: true, fields: [
      { key: 'name', label: 'Name', type: 'text' }, { key: 'amount', label: 'Amount', type: 'number' },
      { key: 'note', label: 'Note', type: 'text' }, { key: 'stage', label: 'Stage', type: 'choice', options: [
        { key: 'open', label: 'Open' }, { key: 'closed', label: 'Closed' },
      ] }, { key: 'destination', label: 'Destination', type: 'relation', target: 'place' },
    ] },
    { key: 'place', label: 'Place', titleField: 'name', fields: [{ key: 'name', label: 'Name', type: 'text' }] },
  ], views: [{ key: 'all', label: 'All deliveries', blocks: [{ type: 'list', entity: 'delivery', create: true }] }],
});

async function openApp(input = spec()) {
  w = await world();
  const agent = await w.owner.agent(), { appId } = await appFrom(agent, input), path = `/api/apps/${appId}`;
  const raw = db = new DatabaseSync(join(w.dataDir, 'boglya.sqlite'), { readOnly: true });
  const describe = () => agent.call<AppDetails>('apps_describe', { appId });
  const versions = async () => (await agent.call<{ versions: { seq: number }[] }>('app_spec_versions', { appId })).versions.map(v => v.seq);
  const update = (baseSeq: number, spec: AppSpec) => agent.call('app_update_spec', { appId, baseSeq, spec });
  const restore = (seq: number, baseSeq: number) => agent.call('app_spec_restore', { appId, seq, baseSeq });
  return { agent, appId, path, raw, describe, versions, update, restore };
}

const fieldIds = (spec: StoredSpec) => Object.fromEntries(spec.entities[0]!.fields.map(f => [f.key, f.id]));
const optionIds = (spec: StoredSpec) => spec.entities[0]!.fields.find(f => f.type === 'choice')?.options.map(o => o.id);
const rawRecord = (db: DatabaseSync, appId: string, recordId: string) => db.prepare(
  'SELECT id, entity_id, data, visibility, created_by, deleted_at FROM record WHERE app_id = ? AND id = ?',
).get(appId, recordId) as { id: string; entity_id: string; data: string; visibility: string; created_by: string; deleted_at: string | null };

async function deliveries(input = spec()) {
  const app = await openApp(input), { agent, appId, path, raw } = app, original = (await app.describe()).spec;
  const viewer = await w.invite('viewer'); await member(w.owner, appId, viewer, 'viewer');
  const create = async (entity: string, values: Values, visibility: 'private' | 'shared' = 'shared') =>
    (await w.owner.json<RecordRow[]>(`${path}/records`, 'POST', { entity, items: [{ values, visibility }] }, 201))[0]!;
  const place = await create('place', { name: 'Depot' });
  const item = await create('delivery', { name: 'Parcel', amount: 8, note: 'Original note', stage: 'closed', destination: place.id }, 'private');
  const ids = fieldIds(original), options = optionIds(original)!, link = { id: place.id, title: 'Depot' };
  const stored = { [ids.name!]: 'Parcel', [ids.amount!]: 8, [ids.note!]: 'Original note', [ids.stage!]: options[1], [ids.destination!]: place.id };
  const active = { name: 'Parcel', amount: 8, note: 'Original note', stage: 'closed' };
  const edit = (values: Values) => agent.call('records_update', { appId, recordId: item.id, values });

  async function check({ slots = stored, values = active, fields = ids, choices = options, relation = link, grandfathered = [], trashed = false }: {
    slots?: Values; values?: Values; fields?: ReturnType<typeof fieldIds>; choices?: string[];
    relation?: typeof link | null; grandfathered?: string[]; trashed?: boolean;
  } = {}) {
    const row = rawRecord(raw, appId, item.id), { spec } = await app.describe();
    const page = await agent.call<{ records: RecordDetails[] }>('records_query', { appId, entity: 'delivery' });
    const record = trashed
      ? (await w.owner.json<RecordDetails[]>(`${path}/trash`)).find(r => r.id === item.id)
      : await agent.call<RecordDetails>('records_get', { appId, recordId: item.id });

    // Stored values and identities are independent of the active App Spec and its presentation.
    expect(JSON.parse(row.data)).toEqual(slots);
    expect(row.id).toBe(item.id);
    expect(row.entity_id).toBe(original.entities[0]!.id);
    expect(spec.entities[0]!.id).toBe(original.entities[0]!.id);
    expect(fieldIds(spec)).toEqual(fields);
    expect(optionIds(spec)).toEqual(choices);
    expect(record?.id).toBe(item.id);
    expect(page.records.map(r => r.id)).toEqual(trashed ? [] : [item.id]);

    // Assert active non-Relation values and Relation resolution independently in get/query or Trash.
    for (const result of [record!, ...page.records]) {
      const { destination, ...scalar } = result.values;
      expect(scalar).toEqual(values);
      expect(result.flags.grandfathered).toEqual(grandfathered);
      if (relation) expect(destination).toEqual(relation);
      else expect(result.values).not.toHaveProperty('destination');
    }

    expect(row.visibility).toBe('private');
    expect(row.created_by).toBe(w.owner.personId);
    expect(record!.visibility).toBe('private');
    expect(record!.createdBy).toBe(w.owner.personId);
    expect((await viewer.request(`${path}/records/${item.id}`)).status).toBe(404);
    expect((await viewer.json<{ records: RecordRow[] }>(`${path}/records?entity=delivery`)).records).toEqual([]);
    if (trashed) {
      expect(row.deleted_at).toEqual(expect.any(String));
      await agent.error('records_get', { appId, recordId: item.id }, 'NOT_FOUND');
      const trash = await viewer.json<RecordRow[]>(`${path}/trash`);
      expect(trash.map(r => r.id)).not.toContain(item.id);
    } else expect(row.deleted_at).toBeNull();
  }
  return { ...app, original, ids, options, stored, active, item, place, edit, check };
}

it('keeps both Field slots when a converted value is edited, then restores backward and forward', async () => {
  const a = await deliveries(); await a.check();
  const next: AppSpec = structuredClone(a.original);
  next.entities[0]!.fields[1] = { id: a.ids.amount, key: 'amount', label: 'Amount', type: 'text' };
  await a.update(1, next);
  const id = fieldIds((await a.describe()).spec).amount!;
  expect(id).not.toBe(a.ids.amount);
  const fields = { ...a.ids, amount: id };
  await a.check({ fields, slots: { ...a.stored, [id]: '8' }, values: { ...a.active, amount: '8' } });
  await a.edit({ amount: 'eight boxes' });
  const slots = { ...a.stored, [id]: 'eight boxes' }, values = { ...a.active, amount: 'eight boxes' };
  await a.check({ fields, slots, values });
  await a.restore(1, 2);
  await a.check({ slots });
  await a.restore(2, 3);
  await a.check({ fields, slots, values });
}, 30000);

it('reuses a removed Field Key with a new identity and keeps writes to both Field slots', async () => {
  const a = await deliveries(); await a.check();
  const removed = structuredClone(a.original), { note: _noteId, ...remainingIds } = a.ids, { note: _note, ...remainingValues } = a.active;
  removed.entities[0]!.fields = removed.entities[0]!.fields.filter(f => f.key !== 'note');
  await a.update(1, removed);
  await a.check({ fields: remainingIds, values: remainingValues });
  const reused: AppSpec = structuredClone(removed);
  reused.entities[0]!.fields.push({ key: 'note', label: 'New note', type: 'text' });
  await a.update(2, reused);
  const id = fieldIds((await a.describe()).spec).note!;
  expect(id).not.toBe(a.ids.note);
  const fields = { ...a.ids, note: id };
  await a.check({ fields, values: remainingValues });
  await a.edit({ note: 'Replacement note' });
  const slots = { ...a.stored, [id]: 'Replacement note' }, values = { ...a.active, note: 'Replacement note' };
  await a.check({ fields, slots, values });
  await a.restore(1, 3);
  await a.check({ slots });
  await a.restore(3, 4);
  await a.check({ fields, slots, values });
}, 30000);

it('retains the removed choice option ID and presents its label until restored', async () => {
  const a = await deliveries(); await a.check();
  const next = structuredClone(a.original), stage = next.entities[0]!.fields.find(f => f.type === 'choice')!;
  stage.options = stage.options.filter(o => o.key !== 'closed');
  await a.update(1, next);
  await a.check({ choices: [a.options[0]!], values: { ...a.active, stage: { removedOption: 'Closed' } }, grandfathered: ['stage'] });
  await a.restore(1, 2);
  await a.check();
}, 30000);

it('keeps a Record that violates a tightened constraint and clears the grandfathered flag on restore', async () => {
  const a = await deliveries(); await a.check();
  const next = structuredClone(a.original), amount = next.entities[0]!.fields.find(f => f.type === 'number')!;
  amount.max = 4;
  await a.update(1, next);
  await a.check({ grandfathered: ['amount'] });
  await a.agent.error('records_update', { appId: a.appId, recordId: a.item.id, values: { amount: 8 } }, 'VALIDATION_ERROR');
  await a.restore(1, 2);
  await a.check();
}, 30000);

it('restores a removed Relation and its target Entity under their original identities', async () => {
  const a = await deliveries(); await a.check();
  const next = structuredClone(a.original), { destination: _id, ...fields } = a.ids;
  next.entities[0]!.fields = next.entities[0]!.fields.filter(f => f.type !== 'relation');
  next.entities.pop();
  await a.update(1, next);
  await a.check({ fields, relation: null });
  await a.agent.error('records_get', { appId: a.appId, recordId: a.place.id }, 'NOT_FOUND');
  const target = rawRecord(a.raw, a.appId, a.place.id);
  expect(target.id).toBe(a.place.id);
  expect(target.entity_id).toBe(a.original.entities[1]!.id);
  expect(JSON.parse(target.data)).toEqual({ [a.original.entities[1]!.fields[0]!.id]: 'Depot' });
  await a.restore(1, 2);
  await a.check();
  expect((await a.describe()).spec.entities[1]!.id).toBe(target.entity_id);
  expect((await a.agent.call<RecordRow>('records_get', { appId: a.appId, recordId: a.place.id })).id).toBe(target.id);
}, 30000);

it('preserves a Private Record in Trash through a Spec change and restore, and re-links its restored target', async () => {
  const a = await deliveries(); await a.check();
  const move = (tool: 'records_delete' | 'records_restore', id: string) => a.agent.call(tool, { appId: a.appId, recordIds: [id] });
  await move('records_delete', a.item.id);
  await a.check({ trashed: true });
  await move('records_delete', a.place.id);
  await a.check({ trashed: true, relation: null });
  const next: AppSpec = structuredClone(a.original);
  next.entities[0]!.fields[1] = { id: a.ids.amount, key: 'amount', label: 'Amount', type: 'text' };
  const stage = next.entities[0]!.fields.find(f => f.type === 'choice')!;
  stage.options = stage.options.filter(o => o.key !== 'closed');
  await a.update(1, next);
  const id = fieldIds((await a.describe()).spec).amount!, slots = { ...a.stored, [id]: '8' };
  expect(id).not.toBe(a.ids.amount);
  await a.check({ trashed: true, fields: { ...a.ids, amount: id }, choices: [a.options[0]!], slots,
    values: { ...a.active, amount: '8', stage: { removedOption: 'Closed' } }, grandfathered: ['stage'], relation: null });
  await a.restore(1, 2);
  await a.check({ trashed: true, slots, relation: null });
  await move('records_restore', a.item.id);
  await a.check({ slots, relation: null });
  await move('records_restore', a.place.id);
  await a.check({ slots });
}, 30000);

it('rejects whole-spec and patch App Setting type changes atomically and preserves distinct values across restores', async () => {
  const a = await deliveries({ ...spec(), settings: [{ key: 'goal', label: 'Goal', type: 'integer', default: 1 }] });
  const settingRow = () => a.raw.prepare('SELECT revision, data FROM app_setting_values WHERE app_id = ?').get(a.appId) as { revision: number; data: string };
  const history = () => w.owner.json(`${a.path}/settings/history`);
  const recordEvents = () => a.raw.prepare('SELECT seq FROM record_event WHERE app_id = ? ORDER BY seq').all(a.appId);
  const writeSettings = async (values: Values) => {
    const current = await a.describe();
    return a.agent.call('app_settings_update', { appId: a.appId, baseSeq: current.seq, baseRevision: current.settings.revision, values });
  };
  await writeSettings({ goal: 42 });
  await a.check();
  const first = await a.describe(), id = first.spec.settings![0]!.id;
  expect(first.settings.values).toEqual({ goal: 42 });
  const raw = settingRow(), before = await history(), recordHistory = recordEvents();
  expect(JSON.parse(raw.data)).toEqual({ [id]: { type: 'integer', value: 42 } });
  const text = { key: 'goal', label: 'Goal text', type: 'text', default: 'new value' } as const;
  const incompatible: AppSpec = { ...structuredClone(first.spec), settings: [text] };
  incompatible.entities[0]!.fields[1] = { id: a.ids.amount, key: 'amount', label: 'Amount', type: 'text' };
  const input = { appId: a.appId, baseSeq: 1 };
  const events: LiveEvent[] = [], unsubscribe = bus.on(event => { if ('appId' in event && event.appId === a.appId) events.push(event); });
  try {
    for (const change of [
      { spec: incompatible, idempotencyKey: 'whole' },
      { patch: [
        { op: 'replace', path: '/entities/0/fields/1/type', value: 'text' },
        { op: 'replace', path: '/settings/0', value: { ...text, id } },
      ], idempotencyKey: 'patch' },
    ]) {
      const error = await a.agent.error('app_update_spec', { ...input, ...change }, 'VALIDATION_ERROR');
      expect(error).toMatchObject({ details: { issues: [{ path: '/settings/0/type', message: expect.stringMatching(/distinct App Setting with a new Key/) }] } });
      expect(await a.versions()).toEqual([1]);
      expect((await a.describe()).settings).toEqual(first.settings);
      expect(settingRow()).toEqual(raw);
      expect(await history()).toEqual(before);
      expect(recordEvents()).toEqual(recordHistory);
      await a.check();
      expect(events).toEqual([]);
    }
  } finally { unsubscribe(); }

  await a.update(1, { ...first.spec, settings: [...first.spec.settings!, { ...text, key: 'goal_text' }] });
  const second = await a.describe(), textId = second.spec.settings![1]!.id;
  expect(second.spec.settings!.map(s => s.id)).toEqual([id, textId]);
  expect(textId).not.toBe(id);
  expect(second.settings.values).toEqual({ goal: 42, goal_text: 'new value' });
  await a.check();
  await writeSettings({ goal_text: 'forty-two' });
  const saved = settingRow(), savedHistory = await history();
  expect(JSON.parse(saved.data)).toEqual({ [id]: { type: 'integer', value: 42 }, [textId]: { type: 'text', value: 'forty-two' } });
  await a.restore(1, 2);
  const older = await a.describe();
  expect(older.spec.settings!.map(s => s.id)).toEqual([id]);
  expect(older.settings.values).toEqual({ goal: 42 });
  expect(settingRow()).toEqual(saved);
  expect(await history()).toEqual(savedHistory);
  await a.check();
  await a.restore(2, 3);
  const newer = await a.describe();
  expect(newer.spec.settings!.map(s => s.id)).toEqual([id, textId]);
  expect(newer.settings.values).toEqual({ goal: 42, goal_text: 'forty-two' });
  expect(settingRow()).toEqual(saved);
  expect(await history()).toEqual(savedHistory);
  expect(await a.versions()).toEqual([4, 3, 2, 1]);
  await a.check();
}, 30000);
