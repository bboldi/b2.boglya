import { describe, expect, it } from 'vitest';
import { setMember, describeApp } from '../src/domain/apps.ts';
import { createRecords, deleteRecords, getRecord, presentUnconverted, restoreRecords, updateRecord } from '../src/domain/records.ts';
import { queryRecords } from '../src/domain/query.ts';
import type { Actor } from '../src/domain/policy.ts';
import { create as createApp, update as updateSpec } from './fixtures.ts';
import { testDb } from './helpers.ts';

const NOW = '2026-01-01T00:00:00.000Z';
const actor = (personId: string): Actor => ({ via: 'web', personId, isOperator: false, isBuilder: true }) as Actor;
const habits = () => ({
  dslVersion: '2', name: 'Habits',
  entities: [
    { key: 'habit', label: 'Habit', titleField: 'name', allowPrivate: true, fields: [{ key: 'name', label: 'Name', type: 'text', required: true }] },
    { key: 'log', label: 'Log', titleField: 'entry', fields: [{ key: 'entry', label: 'Entry', type: 'text', default: 'Done' }, { key: 'habit', label: 'Habit', type: 'relation', target: 'habit' }, { key: 'need', label: 'Need', type: 'relation', target: 'habit', required: true }] },
    { key: 'other', label: 'Other', titleField: 'name', fields: [{ key: 'name', label: 'Name', type: 'text' }] },
  ],
  views: [{ key: 'logs', label: 'Logs', blocks: [{ type: 'table', entity: 'log', fields: ['habit'], create: true, refine: false }] }],
});
async function world() {
  const db = await testDb();
  for (const id of ['pat', 'eve']) db.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isBuilder) VALUES (?,?,?,1,?,?,1)').run(id, id, `${id}@x.io`, NOW, NOW);
  const pat = actor('pat'), eve = actor('eve');
  const { appId } = createApp(db, pat, habits());
  setMember(db, pat, appId, 'eve', 'editor');
  const [run] = createRecords(db, pat, appId, 'habit', [{ values: { name: 'Run' } }]);
  const [secret] = createRecords(db, pat, appId, 'habit', [{ values: { name: 'Secret' }, visibility: 'private' }]);
  const [other] = createRecords(db, pat, appId, 'other', [{ values: { name: 'X' } }]);
  return { db, pat, eve, appId, run: run!.id, secret: secret!.id, other: other!.id };
}
const q = (w: Awaited<ReturnType<typeof world>>, who: Actor, filter: unknown) => queryRecords(w.db, who, w.appId, { entity: 'log', filter: filter as never }).records.map((r) => r.id);

describe('Relations', () => {
  it('stores an id, resolves {id,title} for readers and {hidden:true} for others, and accepts {id} input', async () => {
    const w = await world();
    const [log] = createRecords(w.db, w.pat, w.appId, 'log', [{ values: { habit: { id: w.run }, need: w.secret } }]);
    expect(log!.values.habit).toEqual({ id: w.run, title: 'Run' });
    expect(getRecord(w.db, w.pat, w.appId, log!.id).values.need).toEqual({ id: w.secret, title: 'Secret' });
    const seen = getRecord(w.db, w.eve, w.appId, log!.id);
    expect(seen.values.need).toEqual({ hidden: true }); expect(JSON.stringify(seen)).not.toContain(w.secret); expect(JSON.stringify(seen)).not.toContain('Secret');
    expect(seen.flags.grandfathered).not.toContain('need');
  });
  it('rejects missing, wrong-Entity, trashed and unreadable targets with one message', async () => {
    const w = await world();
    deleteRecords(w.db, w.pat, w.appId, [createRecords(w.db, w.pat, w.appId, 'habit', [{ values: { name: 'Gone' } }])[0]!.id]);
    const trashed = (w.db.prepare("SELECT id FROM record WHERE deleted_at IS NOT NULL").get() as { id: string }).id;
    const messages = [w.other, trashed, 'r_aaaaaaaaaaaaaaaa', w.secret].map((id) => {
      try { createRecords(w.db, w.eve, w.appId, 'log', [{ values: { need: id } }]); return 'ok'; } catch (e) { return (e as Error).message; }
    });
    expect(new Set(messages)).toEqual(new Set(['"need": not a Record of "habit" you can see']));
  });
  it('filters never match unreadable ids; empty means absent or not live; hidden links count as set', async () => {
    const w = await world();
    const [a, b] = createRecords(w.db, w.pat, w.appId, 'log', [{ values: { habit: w.secret, need: w.run } }, { values: { need: w.run } }]);
    expect(q(w, w.eve, { field: 'habit', op: 'eq', value: w.secret })).toEqual([]);
    expect(q(w, w.eve, { field: 'habit', op: 'in', value: [w.secret, w.run] })).toEqual([]);
    expect(q(w, w.eve, { not: { field: 'habit', op: 'eq', value: w.secret } }).sort()).toEqual([a!.id, b!.id].sort());
    expect(q(w, w.eve, { field: 'habit', op: 'isNotEmpty' })).toEqual([a!.id]);
    expect(q(w, w.pat, { field: 'habit', op: 'eq', value: w.secret })).toEqual([a!.id]);
    expect(() => q(w, w.eve, { field: 'habit', op: 'eq' })).toThrow(/needs a value/);
    expect(() => queryRecords(w.db, w.pat, w.appId, { entity: 'log', sort: [{ field: 'habit' }] })).toThrow(/Relation/);
  });
  it('a trashed target reads as empty and re-links on restore; an explicit change in between wins', async () => {
    const w = await world();
    const [keep, changed] = createRecords(w.db, w.pat, w.appId, 'log', [{ values: { habit: w.run, need: w.run } }, { values: { habit: w.run, need: w.run } }]);
    deleteRecords(w.db, w.pat, w.appId, [w.run]);
    const k = getRecord(w.db, w.pat, w.appId, keep!.id);
    expect(k.values).not.toHaveProperty('habit'); expect(k.flags.grandfathered).toContain('need');
    expect(q(w, w.pat, { field: 'habit', op: 'isEmpty' }).sort()).toEqual([keep!.id, changed!.id].sort());
    updateRecord(w.db, w.pat, w.appId, changed!.id, { habit: null });
    restoreRecords(w.db, w.pat, w.appId, [w.run]);
    expect(getRecord(w.db, w.pat, w.appId, keep!.id).values.habit).toEqual({ id: w.run, title: 'Run' });
    expect(getRecord(w.db, w.pat, w.appId, changed!.id).values).not.toHaveProperty('habit');
  });
  it('Spec rules: no Relation sort in Blocks, no retargeting; renaming the target Entity keeps links', async () => {
    const w = await world();
    const bad = habits(); (bad.views[0]!.blocks[0] as any).sort = [{ field: 'habit' }];
    expect(() => createApp(w.db, w.pat, { ...bad, name: 'Bad' })).toThrow();
    const d = describeApp(w.db, w.pat, w.appId);
    const retarget = structuredClone(d.spec) as any; retarget.entities[1].fields.find((f: any) => f.key === 'habit').target = 'other';
    expect(() => updateSpec(w.db, w.pat, w.appId, d.seq, retarget)).toThrow(/cannot point to another Entity/);
    const [log] = createRecords(w.db, w.pat, w.appId, 'log', [{ values: { habit: w.run, need: w.run } }]);
    const renamed = structuredClone(d.spec) as any; renamed.entities[0].key = 'routine';
    for (const f of renamed.entities[1].fields) if (f.type === 'relation') f.target = 'routine';
    updateSpec(w.db, w.pat, w.appId, d.seq, renamed);
    expect(getRecord(w.db, w.pat, w.appId, log!.id).values.habit).toEqual({ id: w.run, title: 'Run' });
  });

  it('conversion diagnostics are resolved per caller and never carry raw ids of hidden targets', async () => {
    const w = await world();
    const [a, b] = createRecords(w.db, w.pat, w.appId, 'log', [{ values: { habit: w.run, need: w.run } }, { values: { habit: w.secret, need: w.run } }]);
    const d = describeApp(w.db, w.pat, w.appId);
    const next = structuredClone(d.spec) as any; const f = next.entities[1].fields.find((x: any) => x.key === 'habit'); f.type = 'text'; delete f.target;
    const r = updateSpec(w.db, w.pat, w.appId, d.seq, next);
    expect(r.unconverted.map((u) => u.ref?.id).sort()).toEqual([w.run, w.secret].sort());
    const byPat = presentUnconverted(w.db, w.pat, w.appId, r.unconverted);
    expect(byPat.find((u) => u.recordId === a!.id)!.value).toEqual({ id: w.run, title: 'Run' });
    expect(byPat.find((u) => u.recordId === b!.id)!.value).toEqual({ id: w.secret, title: 'Secret' });
    const byEve = presentUnconverted(w.db, w.eve, w.appId, r.unconverted);
    expect(byEve.find((u) => u.recordId === b!.id)!.value).toEqual({ hidden: true });
    expect(JSON.stringify(byEve)).not.toContain(w.secret); expect(JSON.stringify(byEve)).not.toContain('"ref"');
  });
  it('relation filters stay fast on 2000 Records without new indexes', async () => {
    const w = await world();
    for (let i = 0; i < 20; i++) createRecords(w.db, w.pat, w.appId, 'log', Array.from({ length: 100 }, (_, j) => ({ values: { habit: (i + j) % 2 ? w.run : w.secret, need: w.run } })));
    const t0 = performance.now();
    const page = queryRecords(w.db, w.eve, w.appId, { entity: 'log', filter: { field: 'habit', op: 'isNotEmpty' }, limit: 200 });
    queryRecords(w.db, w.pat, w.appId, { entity: 'log', filter: { field: 'habit', op: 'eq', value: w.run }, limit: 200 });
    const ms = performance.now() - t0;
    expect(page.records).toHaveLength(200);
    expect(ms).toBeLessThan(1500);
  });
});
