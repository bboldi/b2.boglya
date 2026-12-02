import { afterEach, describe, expect, it } from 'vitest';
import { setMember } from '../src/domain/apps.ts';
import { __testHooks, createRecords, deleteRecords, getRecord, listTrash, recordHooks, restoreRecords, setVisibility, updateRecord } from '../src/domain/records.ts';
import { withIdempotency } from '../src/domain/idempotency.ts';
import { patchRecord, recordPatch } from '../src/domain/record-patch.ts';
import type { Actor, Role } from '../src/domain/policy.ts';
import { create as createApp, update as updateSpec } from './fixtures.ts';
import { testDb } from './helpers.ts';

const NOW = '2026-01-01T00:00:00.000Z';
const actorOf = (personId: string, o: Partial<Actor> = {}): Actor => ({ via: 'web', personId, isOperator: false, isBuilder: true, ...o }) as Actor;
const spec = (extra: any[] = [], statusOpts: any[] = [{ key: 'open', label: 'Open' }, { key: 'done', label: 'Done' }]) => ({
  dslVersion: '2', name: 'Tasks',
  entities: [{ key: 'task', label: 'Task', titleField: 'title', allowPrivate: true, fields: [
    { key: 'title', label: 'Title', type: 'text', required: true }, { key: 'n', label: 'N', type: 'number' },
    { key: 'status', label: 'Status', type: 'choice', options: statusOpts },
    { key: 'bought', label: 'Bought', type: 'boolean', default: false },
    { key: 'who', label: 'Who', type: 'person' }, ...extra] }],
  views: [{ key: 'all', label: 'All', blocks: [{ type: 'list', entity: 'task', create: true }] }],
});
async function world(extra: any[] = []) {
  const db = await testDb();
  for (const id of ['pat', 'ed', 'con', 'vi', 'out'])
    db.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isOperator, isBuilder) VALUES (?,?,?,1,?,?,NULL,1)').run(id, id, `${id}@x.io`, NOW, NOW);
  const A = Object.fromEntries(['pat', 'ed', 'con', 'vi', 'out'].map((p) => [p, actorOf(p)])) as Record<string, Actor>;
  const { appId } = createApp(db, A.pat!, spec(extra));
  for (const [p, r] of [['ed', 'editor'], ['con', 'contributor'], ['vi', 'viewer']] as [string, Role][]) setMember(db, A.pat!, appId, p, r);
  return { db, appId, A: A as Record<'pat' | 'ed' | 'con' | 'vi' | 'out', Actor> };
}
const code = (c: string) => expect.objectContaining({ code: c });
const one = (db: any, a: Actor, appId: string, values: any, visibility?: 'shared' | 'private') => createRecords(db, a, appId, 'task', [{ values, visibility }])[0]!;

afterEach(() => { __testHooks.afterUpdate = undefined; __testHooks.beforeUpdate = undefined; });

describe('records', () => {
  it('minimal item gets default; values keyed by key', async () => {
    const { db, appId, A } = await world();
    const r = one(db, A.con, appId, { title: 'Milk', status: 'open' });
    expect(r).toMatchObject({ entity: 'task', visibility: 'shared', createdBy: 'con', values: { title: 'Milk', bought: false, status: 'open' }, flags: { grandfathered: [] } });
    expect(getRecord(db, A.vi, appId, r.id)).toEqual(r);
    expect(() => one(db, A.con, appId, { title: '' })).toThrow(code('VALIDATION_ERROR'));
  });

  it('rejects unknown and hidden keys', async () => {
    const { db, appId, A } = await world();
    const r = one(db, A.pat, appId, { title: 'x', n: 1 });
    expect(() => one(db, A.pat, appId, { title: 'x', nope: 1 })).toThrow(/nope/);
    expect(() => updateRecord(db, A.pat, appId, r.id, { nope: 1 })).toThrow(code('VALIDATION_ERROR'));
    updateSpec(db, A.pat, appId, 1, spec().entities[0]!.fields.length ? { ...spec(), entities: [{ ...spec().entities[0]!, fields: spec().entities[0]!.fields.filter((f: any) => f.key !== 'n') }] } : null);
    expect(() => updateRecord(db, A.pat, appId, r.id, { n: 2 })).toThrow(/"n"/);
    expect(getRecord(db, A.pat, appId, r.id).values).not.toHaveProperty('n');
    expect(() => createRecords(db, A.pat, appId, 'ghost', [{ values: {} }])).toThrow(code('NOT_FOUND'));
  });

  it('removed option: rejected on input, kept on read', async () => {
    const { db, appId, A } = await world();
    const r = one(db, A.pat, appId, { title: 'x', status: 'done' });
    updateSpec(db, A.pat, appId, 1, spec([], [{ key: 'open', label: 'Open' }]));
    expect(() => one(db, A.pat, appId, { title: 'y', status: 'done' })).toThrow(code('VALIDATION_ERROR'));
    const g = getRecord(db, A.pat, appId, r.id);
    expect(g.values.status).toEqual({ removedOption: 'Done' });
    expect(g.flags.grandfathered).toContain('status');
  });

  it('person values must be members', async () => {
    const { db, appId, A } = await world();
    expect(one(db, A.pat, appId, { title: 'x', who: 'ed' }).values.who).toBe('ed');
    expect(() => one(db, A.pat, appId, { title: 'x', who: 'out' })).toThrow(code('VALIDATION_ERROR'));
  });

  it('concurrent updates to different fields both survive', async () => {
    const { db, appId, A } = await world();
    const r = one(db, A.pat, appId, { title: 'x' });
    // A raw write to field B lands between reading the Record and applying the update to field A.
    __testHooks.beforeUpdate = () => { db.prepare("UPDATE record SET data = json_set(data, '$.' || (SELECT json_extract(spec, '$.entities[0].fields[1].id') FROM app_spec_version WHERE app_id = ? AND seq = 1), 7) WHERE id = ?").run(appId, r.id); };
    updateRecord(db, A.pat, appId, r.id, { status: 'done' });
    __testHooks.beforeUpdate = undefined;
    expect(getRecord(db, A.pat, appId, r.id).values).toMatchObject({ title: 'x', n: 7, status: 'done' });
    updateRecord(db, A.pat, appId, r.id, { n: null });
    expect(getRecord(db, A.pat, appId, r.id).values).not.toHaveProperty('n');
    expect(() => updateRecord(db, A.pat, appId, r.id, { title: null })).toThrow(code('VALIDATION_ERROR'));
  });

  it('others\' private records invisible', async () => {
    const { db, appId, A } = await world();
    expect(() => one(db, A.vi, appId, { title: 'x' }, 'private')).toThrow(code('FORBIDDEN'));
    const r = one(db, A.con, appId, { title: 'secret' }, 'private');
    for (const a of [A.ed, A.vi, A.out]) expect(() => getRecord(db, a, appId, r.id)).toThrow(code('NOT_FOUND'));
    expect(() => updateRecord(db, A.ed, appId, r.id, { n: 1 })).toThrow(code('NOT_FOUND'));
    expect(getRecord(db, A.con, appId, r.id).id).toBe(r.id);
    deleteRecords(db, A.con, appId, [r.id]);
    expect(listTrash(db, A.ed, appId)).toEqual([]);
    expect(listTrash(db, A.pat, appId).map((x) => x.id)).toEqual([r.id]);
  });

  it('owner sees but cannot edit', async () => {
    const { db, appId, A } = await world();
    const r = one(db, A.con, appId, { title: 'secret' }, 'private');
    expect(getRecord(db, A.pat, appId, r.id).values.title).toBe('secret');
    expect(() => updateRecord(db, A.pat, appId, r.id, { n: 1 })).toThrow(code('FORBIDDEN'));
    expect(() => deleteRecords(db, A.pat, appId, [r.id])).toThrow(code('FORBIDDEN'));
    expect(() => setVisibility(db, A.pat, appId, r.id, 'shared')).toThrow(code('FORBIDDEN'));
    expect(setVisibility(db, A.con, appId, r.id, 'shared').visibility).toBe('shared');
    expect(() => setVisibility(db, A.ed, appId, r.id, 'private')).toThrow(code('FORBIDDEN'));
  });

  it('viewer cannot write', async () => {
    const { db, appId, A } = await world();
    const r = one(db, A.pat, appId, { title: 'x' });
    expect(() => one(db, A.vi, appId, { title: 'y' })).toThrow(code('FORBIDDEN'));
    expect(() => updateRecord(db, A.vi, appId, r.id, { n: 1 })).toThrow(code('FORBIDDEN'));
    expect(() => deleteRecords(db, A.vi, appId, [r.id])).toThrow(code('FORBIDDEN'));
    expect(() => getRecord(db, A.out, appId, r.id)).toThrow(code('NOT_FOUND'));
  });

  it('update in trash is NOT_FOUND; restore works and checks quota', async () => {
    const { db, appId, A } = await world();
    const r = one(db, A.pat, appId, { title: 'x' });
    deleteRecords(db, A.pat, appId, [r.id]);
    expect(() => updateRecord(db, A.pat, appId, r.id, { n: 1 })).toThrow(code('NOT_FOUND'));
    expect(() => getRecord(db, A.pat, appId, r.id)).toThrow(code('NOT_FOUND'));
    expect(() => deleteRecords(db, A.pat, appId, [r.id])).toThrow(code('NOT_FOUND'));
    expect(listTrash(db, A.vi, appId).map((x) => x.id)).toEqual([r.id]);
    db.prepare("INSERT INTO setting (key, value) VALUES ('recordsPerApp', '1')").run();
    one(db, A.pat, appId, { title: 'y' });
    expect(() => restoreRecords(db, A.pat, appId, [r.id])).toThrow(code('VALIDATION_ERROR'));
    expect(() => one(db, A.pat, appId, { title: 'z' })).toThrow(code('VALIDATION_ERROR'));
    db.prepare("UPDATE setting SET value = '5' WHERE key = 'recordsPerApp'").run();
    expect(restoreRecords(db, A.pat, appId, [r.id])[0]!.id).toBe(r.id);
    expect(getRecord(db, A.pat, appId, r.id).id).toBe(r.id);
    expect(() => createRecords(db, A.pat, appId, 'task', Array.from({ length: 4 }, () => ({ values: { title: 'q' } })))).toThrow(code('VALIDATION_ERROR'));
    expect(() => createRecords(db, A.pat, appId, 'task', Array.from({ length: 101 }, () => ({ values: { title: 'q' } })))).toThrow(code('VALIDATION_ERROR'));
  });

  it('history event in same transaction', async () => {
    const { db, appId, A } = await world();
    const r = one(db, A.pat, appId, { title: 'x' });
    const events = () => db.prepare('SELECT count(*) AS n FROM record_event').get() as { n: number };
    expect(events().n).toBe(1);
    __testHooks.afterUpdate = () => { throw new Error('boom'); };
    expect(() => updateRecord(db, A.pat, appId, r.id, { n: 9 })).toThrow('boom');
    __testHooks.afterUpdate = undefined;
    expect(getRecord(db, A.pat, appId, r.id).values).not.toHaveProperty('n');
    expect(events().n).toBe(1);
    const f = (db.prepare("SELECT json_extract(spec, '$.entities[0].fields[1].id') AS id FROM app_spec_version WHERE app_id = ? AND seq = 1").get(appId) as any).id;
    updateRecord(db, A.pat, appId, r.id, { n: 9, title: 'x' });
    const ev = db.prepare("SELECT * FROM record_event WHERE kind = 'update'").get() as any;
    expect(JSON.parse(ev.before)).toEqual({}); expect(JSON.parse(ev.after)).toEqual({ [f]: 9 });
    expect(ev).toMatchObject({ visibility_then: 'shared', creator: 'pat', actor_id: 'pat' });
  });

  it('required grandfathered', async () => {
    const { db, appId, A } = await world();
    const r = one(db, A.pat, appId, { title: 'x' });
    updateSpec(db, A.pat, appId, 1, spec([{ key: 'must', label: 'Must', type: 'text', required: true }]));
    expect(getRecord(db, A.pat, appId, r.id).flags.grandfathered).toEqual(['must']);
    const u = updateRecord(db, A.pat, appId, r.id, { n: 2 });
    expect(u.flags.grandfathered).toEqual(['must']);
    expect(() => updateRecord(db, A.pat, appId, r.id, { must: '' })).toThrow(code('VALIDATION_ERROR'));
    expect(() => one(db, A.pat, appId, { title: 'y' })).toThrow(/must/);
  });

  it('records.changed fires after commit, failures swallowed', async () => {
    const { db, appId, A } = await world();
    const calls: any[] = [];
    const old = recordHooks.onChanged;
    recordHooks.onChanged = (a, id, info) => { calls.push([a, id, info]); throw new Error('hook'); };
    try {
      const r = one(db, A.con, appId, { title: 'x' });
      setVisibility(db, A.con, appId, r.id, 'private');
      expect(calls[0]).toEqual([appId, r.id, { visibilityBefore: null, visibilityAfter: 'shared', createdBy: 'con' }]);
      expect(calls[1][2]).toEqual({ visibilityBefore: 'shared', visibilityAfter: 'private', createdBy: 'con' });
    } finally { recordHooks.onChanged = old; }
  });
});

describe('records extra', () => {
  it('Record of a removed Entity is NOT_FOUND everywhere, no event', async () => {
    const { db, appId, A } = await world();
    const two = spec();
    updateSpec(db, A.pat, appId, 1, { ...two, entities: [...two.entities, { key: 'note', label: 'Note', titleField: 't', fields: [{ key: 't', label: 'T', type: 'text' }] }] });
    const r = createRecords(db, A.pat, appId, 'note', [{ values: { t: 'a' } }])[0]!;
    updateSpec(db, A.pat, appId, 2, two);
    const n = () => (db.prepare('SELECT count(*) AS n FROM record_event').get() as any).n;
    const before = n();
    expect(() => getRecord(db, A.pat, appId, r.id)).toThrow(code('NOT_FOUND'));
    expect(() => updateRecord(db, A.pat, appId, r.id, { t: 'b' })).toThrow(code('NOT_FOUND'));
    expect(() => setVisibility(db, A.pat, appId, r.id, 'shared')).toThrow(code('NOT_FOUND'));
    expect(() => deleteRecords(db, A.pat, appId, [r.id])).toThrow(code('NOT_FOUND'));
    db.prepare('UPDATE record SET deleted_at = ? WHERE id = ?').run(NOW, r.id);
    expect(() => restoreRecords(db, A.pat, appId, [r.id])).toThrow(code('NOT_FOUND'));
    expect(n()).toBe(before);
  });

  it('agent grants: read cannot create; read+write records connection_id', async () => {
    const { db, appId, A } = await world();
    const agent = (grant: string) => ({ ...A.con, via: 'agent', connectionId: 'c_1', clientName: 'x', grant }) as Actor;
    expect(() => one(db, agent('read'), appId, { title: 'x' })).toThrow(code('FORBIDDEN'));
    const r = one(db, agent('read+write'), appId, { title: 'x' });
    expect(getRecord(db, agent('read'), appId, r.id).id).toBe(r.id);
    expect((db.prepare('SELECT connection_id FROM record_event WHERE record_id = ?').get(r.id) as any).connection_id).toBe('c_1');
  });
});

describe('Record Field preconditions', () => {
  it('rejects a stale same-Field save atomically, with only conflicting values and no History event', async () => {
    const { db, appId, A } = await world();
    const r = one(db, A.pat, appId, { title: 'Milk', n: 1 });
    patchRecord(db, A.con, appId, r.id, { values: { n: 2 }, ifValues: { n: 1 } });
    const history = db.prepare('SELECT * FROM record_event').all();
    expect(() => patchRecord(db, A.ed, appId, r.id, { values: { n: 3, title: 'Lost' }, ifValues: { n: 1, title: 'Milk' } }))
      .toThrow(expect.objectContaining({ code: 'CONFLICT', details: { fields: ['n'], currentValues: { n: 2 } } }));
    expect(db.prepare('SELECT * FROM record_event').all()).toEqual(history);
    expect(getRecord(db, A.pat, appId, r.id).values).toMatchObject({ title: 'Milk', n: 2 });
    // An unrelated change does not invalidate the Field being saved. Preconditions can also guard other Fields.
    expect(patchRecord(db, A.ed, appId, r.id, { values: { title: 'Oat milk' }, ifValues: { title: 'Milk' } }).values).toMatchObject({ title: 'Oat milk', n: 2 });
    expect(() => patchRecord(db, A.ed, appId, r.id, { values: { title: 'Lost' }, ifValues: { n: 1 } })).toThrow(code('CONFLICT'));
    expect(patchRecord(db, A.ed, appId, r.id, { values: { n: 3 } }).values.n).toBe(3);
    db.close();
  });

  it('compares missing, null and empty consistently, including explicit clearing', async () => {
    const { db, appId, A } = await world([{ key: 'tags', label: 'Tags', type: 'multiChoice', options: [{ key: 'a', label: 'A' }] }]);
    const r = one(db, A.pat, appId, { title: 'Milk' });
    for (const empty of [null, '', undefined]) {
      patchRecord(db, A.con, appId, r.id, { values: { n: 1 }, ifValues: { n: empty } });
      patchRecord(db, A.con, appId, r.id, { values: { n: null }, ifValues: { n: 1 } });
      expect(() => patchRecord(db, A.ed, appId, r.id, { values: { n: 2 }, ifValues: { n: 1 } }))
        .toThrow(expect.objectContaining({ code: 'CONFLICT', details: { fields: ['n'], currentValues: { n: null } } }));
    }
    patchRecord(db, A.con, appId, r.id, { values: { tags: ['a'] }, ifValues: { tags: [] } });
    patchRecord(db, A.con, appId, r.id, { values: { tags: null }, ifValues: { tags: ['a'] } });
    expect(getRecord(db, A.pat, appId, r.id).values).not.toHaveProperty('tags');
    db.close();
  });

  it('uses Relation ids, option identities, exact decimals and the stored dateTime form', async () => {
    const { db, appId, A } = await world([
      { key: 'parent', label: 'Parent', type: 'relation', target: 'task' },
      { key: 'amount', label: 'Amount', type: 'decimal', scale: 2 },
      { key: 'when', label: 'When', type: 'dateTime', time: 'optional' },
    ]);
    const parent = one(db, A.pat, appId, { title: 'Parent' });
    const r = one(db, A.pat, appId, { title: 'Milk', parent: parent.id, status: 'open', amount: '999999999999999.99', when: '2026-11-14' });
    updateRecord(db, A.pat, appId, parent.id, { title: 'Renamed' });
    expect(patchRecord(db, A.con, appId, r.id, { values: { n: 1 }, ifValues: { parent: r.values.parent, status: 'open', amount: '999999999999999.99', when: '2026-11-14' } }).values.n).toBe(1);
    expect(() => patchRecord(db, A.con, appId, r.id, { values: { n: 2 }, ifValues: { amount: '999999999999999.98' } })).toThrow(code('CONFLICT'));
    expect(() => patchRecord(db, A.con, appId, r.id, { values: { n: 2 }, ifValues: { when: '2026-11-14T00:00:00Z' } })).toThrow(code('CONFLICT'));
    patchRecord(db, A.con, appId, r.id, { values: { amount: '10.00', when: '2026-11-14T12:00:00.123456Z' } });
    expect(patchRecord(db, A.con, appId, r.id, { values: { n: 2 }, ifValues: { amount: '10', when: '2026-11-14T13:00:00.123456+01:00' } }).values.n).toBe(2);
    expect(() => patchRecord(db, A.con, appId, r.id, { values: { n: 3 }, ifValues: { status: 'Open' } })).toThrow(code('CONFLICT'));
    db.close();
  });

  it('unknown or removed Fields conflict; newer input limits do not invalidate a baseline', async () => {
    const { db, appId, A } = await world();
    const r = one(db, A.pat, appId, { title: 'Milk', n: 1, status: 'open' });
    const changed = spec();
    changed.entities[0]!.fields = changed.entities[0]!.fields.filter((f: any) => f.key !== 'n');
    changed.entities[0]!.fields[0]!.maxLength = 2;
    updateSpec(db, A.pat, appId, 1, changed);
    for (const key of ['n', 'unknown']) expect(() => patchRecord(db, A.con, appId, r.id, { values: { status: 'done' }, ifValues: { [key]: null } }))
      .toThrow(expect.objectContaining({ code: 'CONFLICT', details: { fields: [key], currentValues: {} } }));
    expect(patchRecord(db, A.con, appId, r.id, { values: { status: 'done' }, ifValues: { title: 'Milk' } }).values.status).toBe('done');
    db.close();
  });

  it('authorizes before comparing, and presents hidden Relation values without their identities', async () => {
    const { db, appId, A } = await world([{ key: 'parent', label: 'Parent', type: 'relation', target: 'task' }]);
    const parent = one(db, A.pat, appId, { title: 'Secret parent' });
    const r = one(db, A.pat, appId, { title: 'Milk', parent: parent.id });
    setVisibility(db, A.pat, appId, parent.id, 'private');
    expect(() => patchRecord(db, A.con, appId, r.id, { values: { n: 1 }, ifValues: { parent: null } }))
      .toThrow(expect.objectContaining({ code: 'CONFLICT', details: { fields: ['parent'], currentValues: { parent: { hidden: true } } } }));
    const patch = { values: { title: 'Changed' }, ifValues: { title: 'stale' } };
    for (const [actor, id, error] of [[A.vi, r.id, 'FORBIDDEN'], [A.out, r.id, 'NOT_FOUND'], [A.con, parent.id, 'NOT_FOUND'], [A.con, 'r_0000000000000000', 'NOT_FOUND'], [A.pat, one(db, A.con, appId, { title: 'Private' }, 'private').id, 'FORBIDDEN']] as const) {
      try { patchRecord(db, actor, appId, id, patch); expect.fail('must reject'); }
      catch (err) { expect(err).toMatchObject({ code: error }); expect(err).not.toHaveProperty('details.currentValues'); }
    }
    setMember(db, A.pat, appId, 'con', 'viewer');
    expect(() => patchRecord(db, A.con, appId, r.id, patch)).toThrow(code('FORBIDDEN'));
    db.close();
  });

  it('rejects malformed ifValues and mixing preconditions with deltas', () => {
    for (const ifValues of [null, [], 1, 'bad']) expect(() => recordPatch({ values: {}, ifValues })).toThrow(code('VALIDATION_ERROR'));
    expect(() => recordPatch({ op: 'increment', field: 'n', by: 1, ifValues: { n: 0 } })).toThrow(code('VALIDATION_ERROR'));
  });
});

describe('idempotency', () => {
  const scope = { connectionId: 'c1', tool: 'records_create', key: 'k1' };
  const call = (db: any, a: Actor, appId: string, req: any, s = scope) => {
    let ran = 0;
    const out = withIdempotency(db, s, req, {
      authorize: () => { if (!db.prepare('SELECT 1 FROM app_member WHERE app_id=? AND person_id=?').get(appId, a.personId)) throw Object.assign(new Error('nf'), { code: 'NOT_FOUND' }); },
      run: () => { ran++; return createRecords(db, a, appId, 'task', [{ values: req }]).map((r) => r.id); },
      read: (ids) => ids.map((id) => getRecord(db, a, appId, id)),
    });
    return { out, ran };
  };

  it('idempotent create returns same record', async () => {
    const { db, appId, A } = await world();
    const a = call(db, A.con, appId, { title: 'Milk' });
    const b = call(db, A.con, appId, { title: 'Milk' });
    expect(b.ran).toBe(0);
    expect(b.out).toEqual(a.out);
    expect((db.prepare('SELECT count(*) AS n FROM record').get() as any).n).toBe(1);
    expect((db.prepare('SELECT response FROM idempotency').get() as any).response).not.toContain('Milk');
  });

  it('lost access beats payload mismatch', async () => {
    const { db, appId, A } = await world();
    call(db, A.con, appId, { title: 'Milk' });
    setMember(db, A.pat, appId, 'con', null);
    expect(() => call(db, A.con, appId, { title: 'Eggs' })).toThrow(code('NOT_FOUND'));
  });

  it('same key different payload is VALIDATION_ERROR', async () => {
    const { db, appId, A } = await world();
    call(db, A.con, appId, { title: 'Milk', n: 1 });
    expect(() => call(db, A.con, appId, { n: 1, title: 'Eggs' })).toThrow(code('VALIDATION_ERROR'));
    expect(() => call(db, A.con, appId, { n: 1, title: 'Milk' })).not.toThrow(); // key order is irrelevant
  });

  it('replay after losing app access is NOT_FOUND', async () => {
    const { db, appId, A } = await world();
    call(db, A.con, appId, { title: 'Milk' });
    setMember(db, A.pat, appId, 'con', null);
    expect(() => call(db, A.con, appId, { title: 'Milk' })).toThrow(code('NOT_FOUND'));
  });

  it('failed run leaves no row; expired rows are ignored', async () => {
    const { db, appId, A } = await world();
    expect(() => call(db, A.con, appId, { n: 1 })).toThrow(code('VALIDATION_ERROR'));
    expect((db.prepare('SELECT count(*) AS n FROM idempotency').get() as any).n).toBe(0);
    call(db, A.con, appId, { title: 'Milk' });
    db.prepare("UPDATE idempotency SET created_at = '2020-01-01T00:00:00.000Z'").run();
    expect(call(db, A.con, appId, { title: 'Milk' }).ran).toBe(1);
    expect((db.prepare('SELECT count(*) AS n FROM record').get() as any).n).toBe(2);
  });
});
