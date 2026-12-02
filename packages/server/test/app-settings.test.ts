import { afterEach, expect, it, vi } from 'vitest';
import { appHooks, describeApp, listVersions, restoreVersion, setMember } from '../src/domain/apps.ts';
import { appSettingsHistory, readAppSettings, settingHooks, updateAppSettings } from '../src/domain/app-settings.ts';
import { createRecords, getRecord } from '../src/domain/records.ts';
import { queryBlock } from '../src/domain/blocks.ts';
import { presentRun, runAction } from '../src/domain/actions.ts';
import { purgeApp } from '../src/domain/purge.ts';
import { actorOf, agentOf, code, create, update } from './fixtures.ts';
import { testDb } from './helpers.ts';

const close: (() => void)[] = [];
const hooks = { ...settingHooks };
afterEach(() => { for (const f of close.splice(0)) f(); Object.assign(settingHooks, hooks); vi.restoreAllMocks(); });
const draft = (): any => ({
  dslVersion: '2', name: 'Pocket money', settings: [
    { key: 'rate', label: 'Rate', type: 'decimal', scale: 2, default: '1.25' },
    { key: 'currency', label: 'Currency', type: 'text', suggestions: ['EUR', 'HUF'], default: 'EUR' },
    { key: 'limit', label: 'Limit', type: 'integer', default: 2 },
    { key: 'treasurer', label: 'Treasurer', type: 'person', required: true },
    { key: 'stage', label: 'Stage', type: 'choice', options: [{ key: 'open', label: 'Open' }], default: 'open' },
  ],
  entities: [
    { key: 'kid', label: 'Kid', allowPrivate: false, titleField: 'name', fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'money', label: 'Money', type: 'rollup', resultType: 'decimal', scale: 2, expression: { fn: 'mul', args: [{ agg: 'sum', from: 'entry', via: 'kid', field: 'points' }, { var: 'app.rate' }] } },
      { key: 'matches', label: 'Matches', type: 'rollup', resultType: 'number', expression: { agg: 'count', from: 'entry', via: 'kid', where: { field: 'points', op: 'gte', value: { var: 'app.limit' } } } },
    ], actions: [{ key: 'earn', label: 'Earn', steps: [{ create: 'entry', values: { kid: { this: '$id' }, points: { var: 'app.limit' }, rate: { var: 'app.rate' } } }] }] },
    { key: 'entry', label: 'Entry', allowPrivate: true, titleField: 'day', fields: [
      { key: 'day', label: 'Day', type: 'date', defaultToday: true },
      { key: 'kid', label: 'Kid', type: 'relation', target: 'kid' },
      { key: 'points', label: 'Points', type: 'number', default: { var: 'app.limit' } },
      { key: 'rate', label: 'Rate when earned', type: 'decimal', scale: 2, default: { var: 'app.rate' }, currency: { var: 'app.currency' } },
    ] },
  ], views: [{ key: 'all', label: 'All', blocks: [
    { type: 'list', entity: 'kid', create: true, supporting: [{ control: 'progress', state: { field: 'money' }, target: { var: 'app.rate' } }], trailing: { control: 'button', on: { press: 'earn' } } },
    { type: 'list', entity: 'entry', filter: { field: 'points', op: 'gte', value: { var: 'app.limit' } } },
    { type: 'metric', label: 'Matched', entity: 'entry', filter: { field: 'points', op: 'gte', value: { var: 'app.limit' } }, value: { agg: 'count' } },
  ] }],
});
async function world(spec = draft()) {
  const db = await testDb(); close.push(() => db.close());
  for (const p of ['owner', 'editor', 'contributor', 'viewer', 'outsider']) db.prepare('INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt,isOperator,isBuilder) VALUES(?,?,?,1,?,?,0,1)').run(p, p, `${p}@x.io`, '2026-01-01', '2026-01-01');
  const owner = actorOf('owner'), { appId } = create(db, owner, spec);
  for (const role of ['editor', 'contributor', 'viewer'] as const) setMember(db, owner, appId, role, role);
  const read = () => describeApp(db, owner, appId);
  const patch = (values: Record<string, unknown>, actor = owner) => {
    const app = read(); return updateAppSettings(db, actor, appId, { values, baseRevision: app.settings.revision, baseSeq: app.seq });
  };
  return { db, owner, appId, read, patch };
}

it('initializes typed defaults as App data, never as Record or App Spec Version edits; no-op writes add no history', async () => {
  const w = await world(), first = w.read();
  expect(first.settings.values).toEqual({ rate: '1.25', currency: 'EUR', limit: 2, stage: 'open' });
  expect(first.spec.settings![4]!.type).toBe('choice');
  const emit = vi.fn(); settingHooks.onChanged = emit;
  const before = appSettingsHistory(w.db, w.owner, w.appId);
  expect(before[0]).toMatchObject({ actorName: 'owner', kind: 'initialize' });
  w.patch({ rate: '1.25' }); expect(appSettingsHistory(w.db, w.owner, w.appId)).toHaveLength(before.length);
  w.db.prepare('INSERT INTO agent_connection(id,person_id,client_id,client_name,grant,created_at) VALUES(?,?,?,?,?,?)').run('c_editor', 'editor', 'test', 'Test Agent', 'read+write', new Date().toISOString());
  w.patch({ rate: '2.50', treasurer: 'editor' }, agentOf('editor'));
  expect(w.read()).toMatchObject({ seq: 1, settings: { values: { rate: '2.50', treasurer: 'editor' } } });
  expect(emit).toHaveBeenCalledOnce();
  const event = appSettingsHistory(w.db, w.owner, w.appId)[0]!;
  const id = first.spec.settings![0]!.id;
  expect(event).toMatchObject({ kind: 'update', actorName: 'editor', via: 'Test Agent', before: { [id]: '1.25' }, after: { [id]: '2.50' } });
  expect(w.db.prepare('SELECT count(*) AS n FROM record_event').get()).toEqual({ n: 0 });
});

it('Owner/Editor plus read-write grant can write; every member reads; invisible Apps and history reveal nothing', async () => {
  const w = await world();
  for (const who of ['owner', 'editor']) for (const actor of [actorOf(who), agentOf(who), agentOf(who, 'build')]) w.patch({ limit: 3 }, actor);
  for (const actor of [agentOf('owner', 'read'), actorOf('contributor'), agentOf('contributor', 'build'), actorOf('viewer')]) expect(() => w.patch({ limit: 4 }, actor)).toThrow(code('FORBIDDEN'));
  for (const who of ['contributor', 'viewer']) {
    expect(describeApp(w.db, actorOf(who), w.appId).settings.values.limit).toBe(3);
    expect(appSettingsHistory(w.db, actorOf(who), w.appId).length).toBeGreaterThan(0);
  }
  expect(() => w.patch({}, actorOf('outsider'))).toThrow(code('NOT_FOUND'));
  expect(() => appSettingsHistory(w.db, actorOf('outsider'), w.appId)).toThrow(code('NOT_FOUND'));
  setMember(w.db, w.owner, w.appId, 'editor', 'viewer');
  expect(() => w.patch({ limit: 4 }, agentOf('editor'))).toThrow(code('FORBIDDEN'));
});

it('patches validate atomically, allow required empty values, and reject stale revisions or Spec versions', async () => {
  const w = await world(), first = w.read(), emit = vi.fn(); settingHooks.onChanged = emit;
  for (const values of [{ limit: 1.2 }, { rate: 1.25 }, { rate: '1.251' }, { treasurer: 'outsider' }, { unknown: 2 }, { stage: 'closed' }, { currency: 'euro' }, { limit: 4, rate: 'wrong' }]) expect(() => w.patch(values)).toThrow(code('VALIDATION_ERROR'));
  expect(w.read().settings).toEqual(first.settings); expect(emit).not.toHaveBeenCalled();
  w.patch({ treasurer: 'editor' }); w.patch({ treasurer: null });
  expect(w.read().settings.values).not.toHaveProperty('treasurer');
  expect(() => updateAppSettings(w.db, w.owner, w.appId, { values: { limit: 5 }, baseRevision: first.settings.revision, baseSeq: 1 })).toThrow(code('CONFLICT'));
  const fresh = w.read(); update(w.db, w.owner, w.appId, 1, { ...fresh.spec, description: 'Changed' });
  expect(() => updateAppSettings(w.db, w.owner, w.appId, { values: {}, baseRevision: fresh.settings.revision, baseSeq: 1 })).toThrow(code('CONFLICT'));
});

it('renames keep values and options; an in-place type change is rejected; restore preserves later values', async () => {
  const w = await world(); w.patch({ rate: '9.00', stage: 'open' });
  const spec = structuredClone(w.read().spec) as any;
  spec.settings[4].key = 'status'; spec.settings[4].options[0].key = 'active'; spec.settings[4].default = 'active';
  update(w.db, w.owner, w.appId, 1, spec);
  expect(w.read().settings.values).toMatchObject({ rate: '9.00', status: 'active' });
  const changed = structuredClone(w.read().spec) as any;
  changed.settings[4] = { id: spec.settings[4].id, key: 'status', label: 'Status', type: 'integer', default: 7 };
  expect(() => update(w.db, w.owner, w.appId, 2, changed)).toThrow(expect.objectContaining({
    code: 'VALIDATION_ERROR', details: { issues: [{ path: '/settings/4/type', message: expect.stringMatching(/distinct App Setting with a new Key/) }] },
  }));
  expect(w.read().settings.values.status).toBe('active');
  w.patch({ rate: '3.00' });
  const raw = w.db.prepare('SELECT * FROM app_setting_values').all(), history = appSettingsHistory(w.db, w.owner, w.appId);
  restoreVersion(w.db, w.owner, w.appId, 1, 2);
  expect(w.read().settings.values).toMatchObject({ rate: '3.00', stage: 'open' });
  expect(w.read().settings.values).not.toHaveProperty('status');
  expect(w.db.prepare('SELECT * FROM app_setting_values').all()).toEqual(raw);
  expect(appSettingsHistory(w.db, w.owner, w.appId)).toEqual(history);
});

it('rejects a restore across a legacy App Setting type change even after the App Setting is removed', async () => {
  const input = draft(); input.settings.push({ key: 'goal', label: 'Goal', type: 'integer', default: 42 });
  const w = await world(input), current = w.read().spec, old = current.settings![5]!;
  const legacy = { ...current, settings: [...current.settings!.slice(0, 5), { ...old, type: 'text', default: 'forty-two' }] };
  // Simulate the previous release's reset, which reused the App Setting ID in the new App Spec Version.
  update(w.db, w.owner, w.appId, 1, current);
  w.db.prepare('UPDATE app_spec_version SET spec = ? WHERE app_id = ? AND seq = 2').run(JSON.stringify(legacy), w.appId);
  w.db.prepare(`UPDATE app_setting_values SET data = json_set(data, ?, json(?)) WHERE app_id = ?`)
    .run(`$.${old.id}`, JSON.stringify({ type: 'text', value: 'forty-two' }), w.appId);
  expect(w.read().settings.values.goal).toBe('forty-two');
  const raw = w.db.prepare('SELECT * FROM app_setting_values').all(), history = appSettingsHistory(w.db, w.owner, w.appId);
  const emitSpec = vi.spyOn(appHooks, 'onSpecChanged'), emitSetting = vi.spyOn(settingHooks, 'onChanged');
  const rejectsRestore = (baseSeq: number, versions: number[]) => {
    expect(() => restoreVersion(w.db, w.owner, w.appId, 1, baseSeq)).toThrow(expect.objectContaining({
      code: 'VALIDATION_ERROR', details: { issues: [{ path: '/settings/5/type', message: expect.stringMatching(/distinct App Setting with a new Key/) }] },
    }));
    expect(w.read().seq).toBe(baseSeq);
    expect(listVersions(w.db, w.owner, w.appId).map(v => v.seq)).toEqual(versions);
    expect(emitSpec).not.toHaveBeenCalled();
    expect(emitSetting).not.toHaveBeenCalled();
  };
  rejectsRestore(2, [2, 1]);
  expect(w.read().settings.values.goal).toBe('forty-two');
  update(w.db, w.owner, w.appId, 2, { ...current, settings: current.settings!.slice(0, 5) });
  expect(w.read().settings.values).not.toHaveProperty('goal');
  emitSpec.mockClear();
  rejectsRestore(3, [3, 2, 1]);
  restoreVersion(w.db, w.owner, w.appId, 2, 3);
  expect(w.read().settings.values.goal).toBe('forty-two');
  expect(w.db.prepare('SELECT * FROM app_setting_values').all()).toEqual(raw);
  expect(appSettingsHistory(w.db, w.owner, w.appId)).toEqual(history);
});

it('current Settings recompute old Rollups, row Controls, filters and number Blocks while copies stay historical', async () => {
  const w = await world(), con = actorOf('contributor'), viewer = actorOf('viewer');
  const [kid] = createRecords(w.db, con, w.appId, 'kid', [{ values: { name: 'Ada' } }]);
  const run = presentRun(w.db, con, w.appId, runAction(w.db, con, w.appId, { entity: 'kid', action: 'earn', recordId: kid!.id }));
  const old = run.created[0]!;
  expect(old.values).toMatchObject({ points: 2, rate: '1.25' });
  expect(getRecord(w.db, viewer, w.appId, kid!.id).values).toMatchObject({ money: '2.50', matches: 1 });
  w.patch({ rate: '2.00', limit: 3 });
  expect(getRecord(w.db, viewer, w.appId, kid!.id).values).toMatchObject({ money: '4.00', matches: 0 });
  expect(getRecord(w.db, viewer, w.appId, old.id).values.rate).toBe('1.25');
  const [newEntry] = createRecords(w.db, con, w.appId, 'entry', [{ values: { kid: kid!.id } }]);
  expect(newEntry!.values).toMatchObject({ rate: '2.00', points: 3 });
  for (const actor of [con, viewer]) {
    const rows = queryBlock(w.db, actor, w.appId, { view: 'all', block: '/blocks/0' });
    expect(rows.rows![0]!.supporting![0]).toMatchObject({ state: '10', target: '2' });
    expect(queryBlock(w.db, actor, w.appId, { view: 'all', block: '/blocks/1' }).records!.map(r => r.id)).toEqual([newEntry!.id]);
    expect(queryBlock(w.db, actor, w.appId, { view: 'all', block: '/blocks/2' }).metric).toMatchObject({ value: 1 });
  }
  w.patch({ limit: null });
  expect(queryBlock(w.db, viewer, w.appId, { view: 'all', block: '/blocks/1' }).records).toEqual([]);
  expect(readAppSettings(w.db, w.appId, w.read().spec).values).not.toHaveProperty('limit');
});

it('purging an App deletes its Setting values and history with the App', async () => {
  const w = await world(); w.patch({ rate: '2.00' }); purgeApp(w.db, w.appId);
  expect(w.db.prepare('SELECT * FROM app_setting_values').all()).toEqual([]);
  expect(w.db.prepare('SELECT * FROM app_setting_event').all()).toEqual([]);
});

it('validates every Setting type and reconciles Reminders whose suppression reads a Setting', async () => {
  const spec = draft();
  spec.settings.push({ key: 'paused', label: 'Paused', type: 'boolean', default: false }, { key: 'day', label: 'Start day', type: 'date', default: '2026-11-13' }, { key: 'note', label: 'Note', type: 'text', maxLength: 4, suggestions: ['Home'] });
  spec.entities[1].fields.push({ key: 'paused', label: 'Paused', type: 'boolean', default: true }, { key: 'due', label: 'Due', type: 'date', remind: { before: 'P0D', unless: { field: 'paused', op: 'eq', value: { var: 'app.paused' } } } });
  const w = await world(spec);
  expect(w.read().settings.values).toMatchObject({ paused: false, day: '2026-11-13' });
  for (const values of [{ paused: 'false' }, { day: '2026-02-30' }, { note: 3 }, { note: 'Too long' }]) expect(() => w.patch(values)).toThrow(code('VALIDATION_ERROR'));
  const [entry] = createRecords(w.db, w.owner, w.appId, 'entry', [{ values: { due: '2099-01-01' } }]);
  expect(w.db.prepare('SELECT active FROM reminder_occurrence WHERE record_id = ?').get(entry!.id)).toEqual({ active: 1 });
  w.patch({ paused: true, note: 'Home', day: '2026-12-01' });
  expect(w.db.prepare('SELECT active FROM reminder_occurrence WHERE record_id = ?').get(entry!.id)).toEqual({ active: 0 });
  w.patch({ paused: false });
  expect(w.db.prepare('SELECT active FROM reminder_occurrence WHERE record_id = ?').get(entry!.id)).toEqual({ active: 1 });
});

it('does not allow a new currency reference to turn existing text data into an invalid currency label', async () => {
  const spec = draft(); spec.settings.push({ key: 'label', label: 'Label', type: 'text' });
  const w = await world(spec); w.patch({ label: 'pocket money' });
  const next = structuredClone(w.read().spec) as any;
  next.entities[1].fields.find((f: any) => f.key === 'rate').currency = { var: 'app.label' };
  expect(() => update(w.db, w.owner, w.appId, 1, next)).toThrow(code('VALIDATION_ERROR'));
  expect(w.read().seq).toBe(1);
});
