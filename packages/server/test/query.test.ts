import { afterEach, describe, expect, it, vi } from 'vitest';
import { appHooks, describeApp, setMember } from '../src/domain/apps.ts';
import { createRecords, type RecordOut } from '../src/domain/records.ts';
import { compileFilter, queryRecords } from '../src/domain/query.ts';
import { relativeRange } from '../src/domain/relativeDates.ts';
import { scheduleIndexes, wireIndexes } from '../src/domain/indexes.ts';
import type { Actor, Role } from '../src/domain/policy.ts';
import { create as createApp, update as updateSpec } from './fixtures.ts';
import { testDb } from './helpers.ts';

const NOW = '2026-01-01T00:00:00.000Z';
const actorOf = (personId: string): Actor => ({ via: 'web', personId, isOperator: false, isBuilder: true }) as Actor;
const opt = (...keys: string[]) => keys.map((key) => ({ key, label: key }));
/** A View with one list Block of Items; `block` adds its filter and sort. */
const list = (key: string, block: object = {}) => ({ key, label: key, blocks: [{ type: 'list', entity: 'item', create: true, ...block }] });
const spec = (views: any[] = [list('all')]) => ({
  dslVersion: '2', name: 'Shop', timezone: 'Europe/Budapest',
  entities: [{ key: 'item', label: 'Item', titleField: 'name', allowPrivate: true, fields: [
    { key: 'name', label: 'Name', type: 'text', required: true },
    { key: 'store', label: 'Store', type: 'choice', options: opt('lidl', 'aldi', 'any') },
    { key: 'bought', label: 'Bought', type: 'boolean', default: false },
    { key: 'tags', label: 'Tags', type: 'multiChoice', options: opt('red', 'blue') },
    { key: 'price', label: 'Price', type: 'decimal', scale: 2 },
    { key: 'due', label: 'Due', type: 'date' },
    { key: 'n', label: 'N', type: 'number' },
    { key: 'at', label: 'At', type: 'dateTime' }] }],
  views,
});
async function world(views?: any[]) {
  const db = await testDb();
  for (const id of ['pat', 'ed', 'con', 'out'])
    db.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isOperator, isBuilder) VALUES (?,?,?,1,?,?,NULL,1)').run(id, id, `${id}@x.io`, NOW, NOW);
  const A = Object.fromEntries(['pat', 'ed', 'con', 'out'].map((p) => [p, actorOf(p)])) as Record<'pat' | 'ed' | 'con' | 'out', Actor>;
  const { appId } = createApp(db, A.pat, spec(views));
  for (const [p, r] of [['ed', 'editor'], ['con', 'contributor']] as [string, Role][]) setMember(db, A.pat, appId, p, r);
  const add = (a: Actor, values: any, visibility?: 'shared' | 'private') => createRecords(db, a, appId, 'item', [{ values, visibility }])[0]!;
  const q = (a: Actor, input: any) => queryRecords(db, a, appId, { entity: 'item', ...input });
  const names = (r: { records: RecordOut[] }) => r.records.map((x) => x.values.name);
  return { db, appId, A, add, q, names };
}
const code = (c: string) => expect.objectContaining({ code: c });
const tick = () => new Promise((r) => setImmediate(r));

afterEach(() => { vi.useRealTimers(); appHooks.onSpecChanged = () => {}; });

describe('query', () => {
  it('contains is Unicode case-insensitive', async () => {
    const { A, add, q, names } = await world();
    add(A.pat, { name: 'ÁRVÍZTŰRŐ tükörfúrógép' });
    add(A.pat, { name: 'kenyér' });
    expect(names(q(A.pat, { filter: { field: 'name', op: 'contains', value: 'tűrő' } }))).toEqual(['ÁRVÍZTŰRŐ tükörfúrógép']);
    expect(names(q(A.pat, { filter: { field: 'name', op: 'contains', value: 'KENYÉR' } }))).toEqual(['kenyér']);
  });

  it('relative dates use App timezone', async () => {
    const now = new Date('2026-11-04T23:30:00Z'); // 00:30 on 11-05 in Budapest
    expect(relativeRange('today', 'Europe/Budapest', now)).toEqual({ start: '2026-11-04T23:00:00.000Z', end: '2026-11-05T23:00:00.000Z' });
    const { A, add, q, names } = await world();
    add(A.pat, { name: 'fifth', due: '2026-11-05' });
    add(A.pat, { name: 'fourth', due: '2026-11-04' });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    expect(names(q(A.pat, { filter: { field: 'due', op: 'eq', value: { relative: 'today' } } }))).toEqual(['fifth']);
    expect(names(q(A.pat, { filter: { field: 'due', op: 'lt', value: { relative: 'today' } } }))).toEqual(['fourth']);
    expect(names(q(A.pat, { filter: { field: 'due', op: 'ne', value: { relative: 'today' } } }))).toEqual(['fourth']);
  });

  it('relative ordering ops on a multi-day range (date and dateTime)', async () => {
    const { A, add, q, names } = await world();
    // thisMonth in Budapest = [2026-10-31T23:00Z, 2026-11-30T23:00Z)
    add(A.pat, { name: 'before', due: '2026-10-31', at: '2026-10-31T22:59:59Z' });
    add(A.pat, { name: 'first', due: '2026-11-01', at: '2026-10-31T23:00:00Z' });
    add(A.pat, { name: 'last', due: '2026-11-30', at: '2026-11-30T22:59:59Z' });
    add(A.pat, { name: 'after', due: '2026-12-01', at: '2026-11-30T23:00:00Z' });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-04T23:30:00Z'));
    for (const field of ['due', 'at']) {
      const r = (op: string) => names(q(A.pat, { filter: { field, op, value: { relative: 'thisMonth' } }, sort: [{ field }] }));
      expect([field, r('lt')]).toEqual([field, ['before']]);
      expect([field, r('lte')]).toEqual([field, ['before', 'first', 'last']]);
      expect([field, r('gt')]).toEqual([field, ['after']]);
      expect([field, r('gte')]).toEqual([field, ['first', 'last', 'after']]);
      expect([field, r('eq')]).toEqual([field, ['first', 'last']]);
    }
  });

  it('relative day range spans a DST change', () => {
    // Europe/Budapest leaves summer time on 2026-10-25: that day has 25 hours.
    expect(relativeRange('today', 'Europe/Budapest', new Date('2026-10-25T12:00:00Z'))).toEqual({ start: '2026-10-24T22:00:00.000Z', end: '2026-10-25T23:00:00.000Z' });
  });

  it('compares and pages fractional dateTimes alongside legacy whole seconds', async () => {
    const { A, add, q, names } = await world();
    const values = ['2026-11-04T23:00:00Z', '2026-11-04T23:00:00.09Z', '2026-11-04T23:00:00.1Z',
      '2026-11-05T00:00:00.100+01:00', '2026-11-04T23:00:00.1000000000000000001Z', '2026-11-04T23:00:01Z'];
    values.forEach((at, i) => add(A.pat, { name: String(i), at }));
    add(A.pat, { name: 'empty' });
    const sort = [{ field: 'at' }, { field: 'name' }];
    const filter = (op: string, value: unknown) => names(q(A.pat, { filter: { field: 'at', op, value }, sort }));
    expect(filter('eq', '2026-11-05T00:00:00.10+01:00')).toEqual(['2', '3']);
    expect(filter('eq', '2026-11-04T23:00:00.0Z')).toEqual(['0']);
    expect(filter('lt', values[2])).toEqual(['0', '1']);
    expect(filter('lte', values[2])).toEqual(['0', '1', '2', '3']);
    expect(filter('gt', values[2])).toEqual(['4', '5']);
    expect(filter('gte', values[2])).toEqual(['2', '3', '4', '5']);
    expect(filter('ne', values[2])).toEqual(['0', '1', '4', '5', 'empty']);
    expect(filter('in', [values[0], values[3]])).toEqual(['0', '2', '3']);
    for (const direction of ['asc', 'desc']) {
      const order = [{ field: 'at', direction }, { field: 'name' }];
      const expected = direction === 'asc' ? ['0', '1', '2', '3', '4', '5', 'empty'] : ['5', '4', '2', '3', '1', '0', 'empty'];
      expect(names(q(A.pat, { sort: order }))).toEqual(expected);
      const paged: unknown[] = [];
      let cursor: string | undefined;
      do {
        const r = q(A.pat, { sort: order, limit: 1, cursor });
        paged.push(...names(r)); cursor = r.nextCursor ?? undefined;
      } while (cursor);
      expect(paged).toEqual(expected);
    }
  });

  it.each(['$createdAt', '$updatedAt'])('compares %s without truncating filter precision and pages mixed stored precision', async (field) => {
    const { db, A, add, q, names } = await world();
    const values = ['2026-11-04T23:00:00Z', '2026-11-04T23:00:00.000Z', '2026-11-04T23:00:00.090Z',
      '2026-11-04T23:00:00.100Z', '2026-11-04T23:00:00.123Z', '2026-11-04T23:00:01.000Z'];
    values.forEach((at, i) => {
      const r = add(A.pat, { name: String(i) });
      db.prepare('UPDATE record SET created_at = ?, updated_at = ? WHERE id = ?').run(at, at, r.id);
    });
    const sort = [{ field }, { field: 'name' }];
    const filter = (op: string, value: unknown) => names(q(A.pat, { filter: { field, op, value }, sort }));
    expect(filter('eq', '2026-11-05T00:00:00.1231+01:00')).toEqual([]);
    expect(filter('lt', '2026-11-04T23:00:00.1231Z')).toEqual(['0', '1', '2', '3', '4']);
    expect(filter('gt', '2026-11-04T23:00:00.1231Z')).toEqual(['5']);
    expect(filter('eq', '2026-11-04T23:00:00.1000Z')).toEqual(['3']);
    expect(filter('eq', '2026-11-04T23:00:00.0Z')).toEqual(['0', '1']);
    expect(filter('in', ['2026-11-04T23:00:00Z', '2026-11-04T23:00:00.1Z'])).toEqual(['0', '1', '3']);
    for (const direction of ['asc', 'desc']) {
      const order = [{ field, direction }, { field: 'name' }];
      const expected = direction === 'asc' ? ['0', '1', '2', '3', '4', '5'] : ['5', '4', '3', '2', '0', '1'];
      expect(names(q(A.pat, { sort: order }))).toEqual(expected);
      const paged: unknown[] = [];
      let cursor: string | undefined;
      do {
        const r = q(A.pat, { sort: order, limit: 1, cursor });
        paged.push(...names(r)); cursor = r.nextCursor ?? undefined;
      } while (cursor);
      expect(paged).toEqual(expected);
    }
  });

  it('includes fractional local midnights and all supported years in relative timestamp ranges', async () => {
    const { db, A, add, q, names } = await world();
    for (const [name, at] of [
      ['first', '0000-01-01T00:00:00Z'], ['before', '2026-11-04T22:59:59.999999Z'],
      ['midnight', '2026-11-04T23:00:00Z'], ['fraction', '2026-11-04T23:00:00.0001Z'],
      ['last', '2026-11-05T22:59:59.999999Z'], ['tomorrow', '2026-11-05T23:00:00Z'],
      ['tomorrow-fraction', '2026-11-05T23:00:00.0001Z'], ['final', '9999-12-31T23:59:59.999999Z'],
    ]) {
      const r = add(A.pat, { name, at });
      db.prepare('UPDATE record SET created_at = ?, updated_at = ? WHERE id = ?').run(at!, at!, r.id);
    }
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-05T12:00:00Z'));
    for (const field of ['at', '$createdAt', '$updatedAt']) {
      const relative = (value: string) => names(q(A.pat, { filter: { field, op: 'eq', value: { relative: value } }, sort: [{ field }] }));
      expect(relative('today')).toEqual(['midnight', 'fraction', 'last']);
      expect(relative('past')).toEqual(['first', 'before']);
      expect(relative('future')).toEqual(['tomorrow', 'tomorrow-fraction', 'final']);
    }
  });

  it('replaces a raw-value dateTime index with the query comparison expression', async () => {
    const { db, appId, A } = await world([list('all', { sort: [{ field: 'at' }] })]);
    const entity = describeApp(db, A.pat, appId).spec.entities[0]!;
    const at = entity.fields.find((f) => f.key === 'at')!;
    const raw = `ix_${appId}_${at.id}`;
    db.exec(`CREATE INDEX ${raw} ON record (app_id, entity_id, json_extract(data, '$."${at.id}"')) WHERE deleted_at IS NULL`);
    scheduleIndexes(db, appId); await tick();
    const filter = compileFilter({ field: 'at', op: 'gt', value: '2026-11-04T23:00:00.1Z' }, { entity, tz: 'Europe/Budapest', now: new Date(), personId: 'pat' });
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM record r WHERE r.app_id = ? AND r.entity_id = ? AND r.deleted_at IS NULL AND ${filter.sql}`).all(appId, entity.id, ...(filter.params as string[]));
    expect(JSON.stringify(plan)).toContain(`ix_${appId}_${at.id}_datetime`);
    expect(db.prepare('SELECT name FROM sqlite_master WHERE name = ?').get(raw)).toBeUndefined();
  });

  it('numbers above 2^53 already stored still sort', async () => {
    const { db, appId, A, add, q, names } = await world();
    const r = add(A.pat, { name: 'big' });
    add(A.pat, { name: 'small', n: 5 });
    const nId = describeApp(db, A.pat, appId).spec.entities[0]!.fields.find((f) => f.key === 'n')!.id;
    db.prepare(`UPDATE record SET data = json_set(data, '$.${nId}', json('100000000000000000')) WHERE id = ?`).run(r.id);
    expect(names(q(A.pat, { sort: [{ field: 'n' }] }))).toEqual(['small', 'big']);
    expect(names(q(A.pat, { sort: [{ field: 'n', direction: 'desc' }], limit: 1 }))).toEqual(['big']);
  });

  it('Lidl and not bought', async () => {
    const { A, add, q, names } = await world();
    add(A.pat, { name: 'milk', store: 'lidl' });
    add(A.pat, { name: 'bread', store: 'lidl', bought: true });
    add(A.pat, { name: 'eggs', store: 'aldi' });
    add(A.pat, { name: 'oil', store: 'lidl', bought: false });
    add(A.pat, { name: 'salt' });
    const r = q(A.pat, { filter: { and: [{ field: 'store', op: 'eq', value: 'lidl' }, { field: 'bought', op: 'eq', value: false }] }, sort: [{ field: 'name' }] });
    expect(names(r)).toEqual(['milk', 'oil']);
    expect(r.records[0]!.values.store).toBe('lidl');
    expect(r.nextCursor).toBeNull();
    // ne and not include empty values
    expect(names(q(A.pat, { filter: { field: 'store', op: 'ne', value: 'lidl' }, sort: [{ field: 'name' }] }))).toEqual(['eggs', 'salt']);
    expect(names(q(A.pat, { filter: { not: { field: 'store', op: 'in', value: ['lidl', 'aldi'] } } }))).toEqual(['salt']);
  });

  it('pagination is stable under inserts', async () => {
    const { A, add, q, names } = await world();
    for (const n of ['b', 'd', 'f', 'h', 'j', 'l', 'n']) add(A.pat, { name: n });
    const seen: unknown[] = [];
    let cursor: string | undefined, page = 0;
    do {
      const r = q(A.pat, { sort: [{ field: 'name' }], limit: 3, cursor });
      seen.push(...names(r));
      if (page++ === 0) { add(A.pat, { name: 'a' }); add(A.pat, { name: 'c' }); add(A.pat, { name: 'z' }); }
      cursor = r.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(['b', 'd', 'f', 'h', 'j', 'l', 'n', 'z']);
  });

  it('keyset pages match the full order (choice by option order, desc, empty values last)', async () => {
    const { A, add, q } = await world();
    const stores = ['aldi', undefined, 'lidl', 'any', undefined, 'lidl', 'aldi', 'any', 'lidl'];
    stores.forEach((s, i) => add(A.pat, { name: `x${i % 3}`, ...(s ? { store: s } : {}), price: i % 2 ? '1.50' : undefined }));
    for (const sort of [[{ field: 'store' }, { field: 'name', direction: 'desc' }], [{ field: 'price', direction: 'desc' }, { field: 'store', direction: 'desc' }]]) {
      const all = q(A.pat, { sort, limit: 200 }).records.map((r) => r.id);
      const paged: string[] = [];
      let cursor: string | undefined;
      do { const r = q(A.pat, { sort, limit: 2, cursor }); paged.push(...r.records.map((x) => x.id)); cursor = r.nextCursor ?? undefined; } while (cursor);
      expect(paged).toEqual(all);
    }
    const bySt = q(A.pat, { sort: [{ field: 'store' }], limit: 200 }).records.map((r) => r.values.store);
    expect(bySt).toEqual(['lidl', 'lidl', 'lidl', 'aldi', 'aldi', 'any', 'any', undefined, undefined]);
    const desc = q(A.pat, { sort: [{ field: 'store', direction: 'desc' }], limit: 200 }).records.map((r) => r.values.store);
    expect(desc).toEqual(['any', 'any', 'aldi', 'aldi', 'lidl', 'lidl', 'lidl', undefined, undefined]);
    expect(() => q(A.pat, { cursor: 'garbage' })).toThrow(code('VALIDATION_ERROR'));
  });

  it('removed choice options sort after active ones in both directions', async () => {
    const { db, appId, A, add, q } = await world();
    add(A.pat, { name: 'a', store: 'any' }); add(A.pat, { name: 'l', store: 'lidl' }); add(A.pat, { name: 'd', store: 'aldi' }); add(A.pat, { name: 'e' });
    const s = spec();
    (s.entities[0]!.fields[1] as any).options = opt('lidl', 'aldi');
    updateSpec(db, A.pat, appId, describeApp(db, A.pat, appId).seq, s);
    const order = (direction: string) => q(A.pat, { sort: [{ field: 'store', direction }] }).records.map((r) => r.values.name);
    expect(order('asc')).toEqual(['l', 'd', 'a', 'e']);
    expect(order('desc')).toEqual(['d', 'l', 'a', 'e']);
  });

  it('cursor is bound to its query; tampered cursors are VALIDATION_ERROR', async () => {
    const { A, add, q } = await world();
    for (const n of ['a', 'b', 'c']) add(A.pat, { name: n, store: 'lidl' });
    const filter = { field: 'store', op: 'eq', value: 'lidl' };
    const cursor = q(A.pat, { filter, sort: [{ field: 'name' }], limit: 1 }).nextCursor!;
    expect(q(A.pat, { filter, sort: [{ field: 'name' }], limit: 1, cursor }).records.length).toBe(1);
    expect(() => q(A.pat, { filter, sort: [{ field: 'name', direction: 'desc' }], cursor })).toThrow(code('VALIDATION_ERROR'));
    expect(() => q(A.pat, { sort: [{ field: 'name' }], cursor })).toThrow(code('VALIDATION_ERROR'));
    const real = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
    for (const bad of [{ a: 1 }, [1, 2], null, 7, { ...real, k: [{}, 'x'] }, { ...real, k: ['a', 5] }, { ...real, k: [[1], 'x'] }, { ...real, k: 'x' }])
      expect(() => q(A.pat, { filter, sort: [{ field: 'name' }], cursor: b64(bad) })).toThrow(code('VALIDATION_ERROR'));
  });

  it('private records excluded from filters and sorts for non-owners', async () => {
    const { A, add, q, names } = await world();
    add(A.con, { name: 'secret', store: 'lidl' }, 'private');
    add(A.ed, { name: 'public', store: 'lidl' });
    expect(names(q(A.ed, { filter: { field: 'store', op: 'eq', value: 'lidl' } }))).toEqual(['public']);
    expect(names(q(A.ed, { sort: [{ field: 'name' }] }))).toEqual(['public']);
    expect(names(q(A.con, { sort: [{ field: 'name' }] }))).toEqual(['public', 'secret']);
    expect(names(q(A.pat, { sort: [{ field: 'name' }] }))).toEqual(['public', 'secret']);
    expect(names(q(A.ed, { filter: { field: '$visibility', op: 'eq', value: 'private' } }))).toEqual([]);
    expect(names(q(A.con, { filter: { field: '$createdBy', op: 'eq', value: { currentPerson: true } } }))).toEqual(['secret']);
  });

  it('filter values are parameters', async () => {
    const { db, A, add, q } = await world();
    add(A.pat, { name: 'milk' });
    expect(q(A.pat, { filter: { field: 'name', op: 'eq', value: "'); DROP TABLE record;--" } }).records).toEqual([]);
    expect(q(A.pat, { filter: { field: 'name', op: 'contains', value: "'); DROP TABLE record;--" } }).records).toEqual([]);
    expect(() => q(A.pat, { filter: { field: "name') OR 1=1 --", op: 'eq', value: 'x' } })).toThrow(code('VALIDATION_ERROR'));
    expect((db.prepare('SELECT count(*) AS n FROM record').get() as { n: number }).n).toBe(1);
  });

  it('unknown and hidden keys are VALIDATION_ERROR naming the key', async () => {
    const { db, appId, A, q } = await world();
    expect(() => q(A.pat, { filter: { field: 'nope', op: 'eq', value: 1 } })).toThrow(/nope/);
    expect(() => q(A.pat, { sort: [{ field: 'nope' }] })).toThrow(/nope/);
    expect(() => q(A.pat, { filter: { field: 'n', op: 'contains', value: 'x' } })).toThrow(code('VALIDATION_ERROR'));
    expect(() => q(A.pat, { filter: { field: 'store', op: 'eq', value: 'tesco' } })).toThrow(/tesco/);
    const s = spec();
    s.entities[0]!.fields = s.entities[0]!.fields.filter((f) => f.key !== 'n');
    updateSpec(db, A.pat, appId, describeApp(db, A.pat, appId).seq, s);
    expect(() => q(A.pat, { filter: { field: 'n', op: 'eq', value: 1 } })).toThrow(/"n"/);
    expect(() => q(A.pat, { limit: 201 })).toThrow(code('VALIDATION_ERROR'));
  });

  it('forged app id NOT_FOUND', async () => {
    const { db, appId, A } = await world();
    expect(() => queryRecords(db, A.pat, 'a_forged000000000', { entity: 'item' })).toThrow(code('NOT_FOUND'));
    expect(() => queryRecords(db, A.out, appId, { entity: 'item' })).toThrow(code('NOT_FOUND'));
    expect(() => queryRecords(db, A.pat, appId, { entity: 'ghost' })).toThrow(code('NOT_FOUND'));
  });

  it('multiChoice contains is membership', async () => {
    const { A, add, q, names } = await world();
    add(A.pat, { name: 'a', tags: ['red', 'blue'] });
    add(A.pat, { name: 'b', tags: ['blue'] });
    add(A.pat, { name: 'c' });
    expect(names(q(A.pat, { filter: { field: 'tags', op: 'contains', value: 'red' } }))).toEqual(['a']);
    expect(names(q(A.pat, { filter: { field: 'tags', op: 'eq', value: ['blue'] } }))).toEqual(['b']);
    expect(names(q(A.pat, { filter: { field: 'tags', op: 'isEmpty' } }))).toEqual(['c']);
  });

  it('decimal sorts numerically (2.00 < 10.00 < 100.00)', async () => {
    const { A, add, q } = await world();
    for (const p of ['10.00', '100.00', '2.00']) add(A.pat, { name: p, price: p });
    expect(q(A.pat, { sort: [{ field: 'price' }] }).records.map((r) => r.values.price)).toEqual(['2.00', '10.00', '100.00']);
    expect(q(A.pat, { filter: { field: 'price', op: 'gt', value: '9.5' } }).records.length).toBe(2);
  });

  it('sparse matches beyond row 5000 are found', async () => {
    const { db, appId, A, q, names } = await world();
    const e = describeApp(db, A.pat, appId).spec.entities[0]!;
    const [name, store] = [e.fields[0]!, e.fields[1]! as any];
    const aldi = store.options.find((o: any) => o.key === 'aldi').id;
    const ins = db.prepare("INSERT INTO record (id, app_id, entity_id, visibility, created_by, created_at, updated_at, data) VALUES (?,?,?,'shared','pat',?,?,?)");
    db.exec('BEGIN');
    for (let i = 0; i < 6000; i++) ins.run(`r_bulk${i}`, appId, e.id, NOW, NOW, JSON.stringify({ [name.id]: `n${i}`, ...(i === 5500 || i === 5999 ? { [store.id]: aldi } : {}) }));
    db.exec('COMMIT');
    expect(names(q(A.pat, { filter: { field: 'store', op: 'eq', value: 'aldi' }, sort: [{ field: 'name' }] }))).toEqual(['n5500', 'n5999']);
  });

  it('indexes follow Block filters and sorts', async () => {
    const filter = { field: 'store', op: 'eq', value: 'lidl' }, sort = [{ field: 'name' }, { field: '$createdAt' }];
    const view = list('to_buy', { filter, sort });
    const sortOnly = list('by_price', { sort: [{ field: 'price' }, { field: 'store' }] });
    const { db, appId, A } = await world([view, sortOnly]);
    wireIndexes(db);
    const ids = Object.fromEntries(describeApp(db, A.pat, appId).spec.entities[0]!.fields.map((f) => [f.key, f.id]));
    const indexes = () => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'ix\\_%' ESCAPE '\\' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    scheduleIndexes(db, appId);
    await tick();
    expect(indexes()).toEqual([`ix_${appId}_${ids.name}`, `ix_${appId}_${ids.store}`].sort());
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM record r WHERE r.app_id = ? AND r.entity_id = ? AND r.deleted_at IS NULL AND json_extract(r.data, '$."${ids.store}"') = ?`).all('a', 'e', 'x');
    expect(JSON.stringify(plan)).toContain(`ix_${appId}_${ids.store}`);
    updateSpec(db, A.pat, appId, describeApp(db, A.pat, appId).seq, spec([list('to_buy', { filter: { field: '$createdAt', op: 'isNotEmpty' }, sort }), sortOnly]));
    await tick();
    expect(indexes()).toEqual([`ix_${appId}_${ids.name}`]);
  });

  it('wireIndexes chains the previous onSpecChanged hook', async () => {
    const view = list('to_buy', { filter: { field: 'store', op: 'eq', value: 'lidl' } });
    const { db, appId, A } = await world([view]);
    const seen: string[] = [];
    appHooks.onSpecChanged = (id) => { seen.push(id); };
    wireIndexes(db);
    updateSpec(db, A.pat, appId, 1, spec([view]));
    await tick();
    expect(seen).toEqual([appId]);
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name LIKE ?").get(`ix_${appId}_%`)).toBeTruthy();
  });

  it('asOf is the clock of relative dates: validated, returned, kept across pages, and bound to the cursor', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-03-29T00:30:00Z')); // 01:30 in Budapest; DST starts at 02:00
    const { db, appId, A, add, q, names } = await world();
    add(A.pat, { name: 'a-yesterday', due: '2026-03-28', at: '2026-03-28T05:00:00Z' });
    add(A.pat, { name: 'b-today', due: '2026-03-29', at: '2026-03-29T00:10:00Z' });
    add(A.pat, { name: 'c-later-today', due: '2026-03-29', at: '2026-03-29T05:00:00Z' });
    add(A.con, { name: 'd-private', due: '2026-03-28' }, 'private');
    const before = (field: string) => ({ filter: { field, op: 'lt', value: { relative: 'today' } }, sort: [{ field: 'name' }] });
    // The App-local day decides, for a date and for an instant (local midnight was 2026-03-28T23:00Z).
    const first = q(A.pat, before('due'));
    expect(names(first)).toEqual(['a-yesterday', 'd-private']);
    expect(first.asOf).toBe('2026-03-29T00:30:00.000Z');
    expect(names(q(A.pat, before('at')))).toEqual(['a-yesterday']);
    // A caller may give the clock: one day later, today's Records are in the past too. Privacy does not depend on it.
    expect(names(q(A.ed, { ...before('due'), asOf: '2026-03-29T23:30:00.000Z' }))).toEqual(['a-yesterday', 'b-today', 'c-later-today']);
    for (const asOf of ['yesterday', '2026-03-29', '2020-01-01T00:00:00.000Z', '2026-04-02T00:00:00.000Z', 7])
      expect(() => q(A.pat, { ...before('due'), asOf })).toThrow(code('VALIDATION_ERROR'));
    // Later pages keep the first page's clock, also when the wall clock has moved on; another asOf is refused.
    const page = q(A.pat, { ...before('due'), limit: 1 });
    vi.setSystemTime(new Date('2026-03-29T10:00:00Z'));
    const next = q(A.pat, { ...before('due'), limit: 1, cursor: page.nextCursor });
    expect([names(page), names(next), next.asOf]).toEqual([['a-yesterday'], ['d-private'], page.asOf]);
    expect(() => q(A.pat, { ...before('due'), limit: 1, cursor: page.nextCursor, asOf: new Date().toISOString() })).toThrow(code('VALIDATION_ERROR'));
    // A cursor does not survive a new App Spec Version.
    updateSpec(db, A.pat, appId, 1, { ...spec(), description: 'changed' });
    expect(() => q(A.pat, { ...before('due'), limit: 1, cursor: page.nextCursor })).toThrow(code('VALIDATION_ERROR'));
  });

  it('pages completely past 200 Records with one clock', async () => {
    const { db, appId, A, add, q, names } = await world();
    const items = Array.from({ length: 205 }, (_, i) => ({ values: { name: `t${String(i).padStart(3, '0')}`, due: '2020-01-01' } }));
    for (const from of [0, 100, 200]) createRecords(db, A.pat, appId, 'item', items.slice(from, from + 100));
    add(A.con, { name: 'zz-private', due: '2020-01-01' }, 'private');
    add(A.pat, { name: 'zz-pat-private', due: '2020-01-01' }, 'private');
    const past = { filter: { field: 'due', op: 'eq', value: { relative: 'past' } }, sort: [{ field: 'name' }], limit: 200 };
    const first = q(A.con, past), second = q(A.con, { ...past, cursor: first.nextCursor });
    expect(second.asOf).toBe(first.asOf);
    expect([...names(first), ...names(second)]).toEqual([...items.map((i) => i.values.name), 'zz-private']);
    expect(second.nextCursor).toBeNull();
  });
});
