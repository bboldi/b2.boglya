import { afterEach, expect, it, vi } from 'vitest';
import type { AppSpec, Filter, StoredSpec } from '@boglya/app-spec';
import { testDb } from './helpers.ts';
import { actorOf, create, update } from './fixtures.ts';
import { describeApp } from '../src/domain/apps.ts';
import { createRecords, getRecord, updateRecord } from '../src/domain/records.ts';
import { compileFilter, queryRecords } from '../src/domain/query.ts';
import { queryBlock } from '../src/domain/blocks.ts';
import { aggregateRecords } from '../src/domain/aggregate.ts';
import { syncIndexes } from '../src/domain/indexes.ts';

const cleanups: (() => void)[] = [];
afterEach(() => { vi.useRealTimers(); cleanups.splice(0).forEach(fn => fn()); });
async function world(timezone = 'Europe/Budapest') {
  const db = await testDb(); cleanups.push(() => db.close());
  db.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt,isBuilder) VALUES (?,?,?,1,?,?,1)').run('owner', 'Owner', 'owner@example.com', '2026-01-01', '2026-01-01');
  const actor = actorOf('owner');
  const input: AppSpec = { dslVersion: '2', name: 'Tasks', timezone, entities: [{ key: 'task', label: 'Task', titleField: 'title', fields: [
    { key: 'title', label: 'Title', type: 'text' },
    { key: 'at', label: 'At', type: 'dateTime', time: 'optional', remind: { before: 'P0D', unless: { field: 'done', op: 'eq', value: true } } },
    { key: 'done', label: 'Done', type: 'boolean' },
    { key: 'past', label: 'Past', type: 'computed', resultType: 'boolean', expression: { fn: 'lt', args: [{ field: 'at' }, { fn: 'now' }] } },
  ] }], views: [{ key: 'all', label: 'All', blocks: [
    { type: 'calendar', entity: 'task', dateField: 'at', create: true },
    { type: 'calendar', entity: 'task', dateField: 'at', mode: 'agenda' },
    { type: 'list', entity: 'task', sort: [{ field: 'at' }], refine: true },
  ] }] };
  const { appId } = create(db, actor, input);
  const add = (title: string, at: string) => createRecords(db, actor, appId, 'task', [{ values: { title, at } }])[0]!;
  const query = (filter?: Filter, limit = 200, cursor?: string) => queryRecords(db, actor, appId, { entity: 'task', filter, sort: [{ field: 'at' }], limit, cursor });
  const names = (filter?: Filter) => query(filter).records.map(r => r.values.title);
  return { db, actor, appId, input, add, query, names };
}
it.each([
  ['Europe/Budapest', '2026-03-29', '2026-03-28T23:00:00Z', '2026-03-29T22:00:00Z'],
  ['Europe/Budapest', '2026-10-25', '2026-10-24T22:00:00Z', '2026-10-25T23:00:00Z'],
  ['America/New_York', '2026-11-01', '2026-11-01T04:00:00Z', '2026-11-02T05:00:00Z'],
])('sorts, filters, pages, buckets and places all-day values across DST in %s', async (tz, day, start, end) => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(Date.parse(start) + 12 * 3600000));
  const w = await world(tz);
  w.add('before', new Date(Date.parse(start) - 1).toISOString());
  const allDay = w.add('all day', day);
  const timed = w.add('timed', new Date(Date.parse(start) + 3600000).toISOString());
  w.add('tomorrow', end);
  const filter = (op: 'eq' | 'lt' | 'gte', value: unknown) => w.names({ field: 'at', op, value: value as never });
  expect(w.names()).toEqual(['before', 'all day', 'timed', 'tomorrow']);
  expect(filter('eq', { relative: 'today' })).toEqual(['all day', 'timed']);
  expect(filter('lt', { relative: 'today' })).toEqual(['before']);
  expect(filter('eq', { relative: 'tomorrow' })).toEqual(['tomorrow']);
  expect(filter('eq', day)).toEqual(['all day']);
  expect(filter('gte', start)).toEqual(['all day', 'timed', 'tomorrow']);
  const page = w.query(undefined, 2);
  expect(w.query(undefined, 2, page.nextCursor!).records.map(r => r.values.title)).toEqual(['timed', 'tomorrow']);
  expect(getRecord(w.db, w.actor, w.appId, allDay.id).values).toMatchObject({ at: day, past: true });
  const calendar = queryBlock(w.db, w.actor, w.appId, { view: 'all', block: '/blocks/0', calendar: { day } });
  expect(calendar.records!.map(r => r.id)).toEqual([allDay.id, timed.id]);
  expect(calendar.rows!.map(r => r.allDay)).toEqual([true, false]);
  expect(calendar.calendar!.days.find(d => d.day === day)?.count).toBe(2);
  const agenda = queryBlock(w.db, w.actor, w.appId, { view: 'all', block: '/blocks/1' });
  expect(agenda.records!.map(r => r.values.title)).toEqual(['all day', 'timed', 'tomorrow']);
  const min = aggregateRecords(w.db, w.actor, w.appId, { entity: 'task', aggregate: { agg: 'min', field: 'at' }, filter: { field: 'at', op: 'eq', value: { relative: 'today' } } });
  expect(min).toMatchObject({ value: new Date(start).toISOString(), records: 2 });
  syncIndexes(w.db, w.appId);
  const entity = describeApp(w.db, w.actor, w.appId).spec.entities[0]!;
  const q = compileFilter({ field: 'at', op: 'gte', value: day }, { entity, tz, now: new Date(), personId: 'owner' });
  const plan = w.db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM record r WHERE app_id=? AND entity_id=? AND deleted_at IS NULL AND ${q.sql}`).all(w.appId, entity.id, ...q.params as string[]);
  expect(JSON.stringify(plan)).toContain('_datetime_');
  expect(JSON.stringify(plan)).toContain('<expr>>?');
});
it('preserves values when adding optional time and reports grandfathered dates when removing it', async () => {
  const w = await world(), allDay = w.add('all day', '2026-10-25');
  const timed = w.add('timed', '2026-10-25T10:00:00Z');
  const spec = describeApp(w.db, w.actor, w.appId).spec;
  const at = spec.entities[0]!.fields.find(f => f.key === 'at')!;
  if (at.type !== 'dateTime') throw new Error('fixture');
  delete at.time;
  const changed = update(w.db, w.actor, w.appId, 1, spec);
  expect(changed.unconverted).toEqual([{ recordId: allDay.id, field: 'at', value: '2026-10-25' }]);
  expect(changed.summary.typeChanged).toEqual([]);
  expect(getRecord(w.db, w.actor, w.appId, allDay.id)).toMatchObject({ values: { at: '2026-10-25' }, flags: { grandfathered: ['at'] } });
  expect(() => updateRecord(w.db, w.actor, w.appId, allDay.id, { at: '2026-10-25' })).toThrow();
  expect(updateRecord(w.db, w.actor, w.appId, allDay.id, { title: 'kept' }).values.at).toBe('2026-10-25');
  at.time = 'optional';
  const restored = update(w.db, w.actor, w.appId, changed.seq, spec);
  expect(restored.unconverted).toEqual([]);
  expect(getRecord(w.db, w.actor, w.appId, allDay.id).flags.grandfathered).toEqual([]);
  expect(getRecord(w.db, w.actor, w.appId, timed.id).values.at).toBe('2026-10-25T10:00:00Z');
});
it('rebuilds datetime indexes after timezone changes', async () => {
  const w = await world(); w.add('all day', '2026-10-25'); syncIndexes(w.db, w.appId);
  const indexes = () => w.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'ix_%datetime_%'").all().map(r => r.name);
  const before = indexes();
  const spec: StoredSpec = describeApp(w.db, w.actor, w.appId).spec; spec.timezone = 'America/New_York';
  update(w.db, w.actor, w.appId, 1, spec); syncIndexes(w.db, w.appId);
  expect(indexes()).not.toEqual(before);
  expect(w.names({ field: 'at', op: 'eq', value: '2026-10-25T04:00:00Z' })).toEqual(['all day']);
});

it('calendar pagination puts all-day before a timed midnight even when the timed Record id sorts first', async () => {
  const w = await world();
  const a = w.add('one', '2026-10-25T00:00:00+02:00'), b = w.add('two', '2026-10-25T00:00:00+02:00');
  const [timed, allDay] = [a, b].sort((a, b) => a.id.localeCompare(b.id));
  updateRecord(w.db, w.actor, w.appId, allDay!.id, { at: '2026-10-25' });
  const input = { view: 'all', block: '/blocks/0', calendar: { day: '2026-10-25' }, limit: 1 };
  const first = queryBlock(w.db, w.actor, w.appId, input);
  expect(first.records!.map(r => r.id)).toEqual([allDay!.id]);
  const next = queryBlock(w.db, w.actor, w.appId, { ...input, cursor: first.nextCursor! });
  expect(next.records!.map(r => r.id)).toEqual([timed!.id]);
  expect(next.nextCursor).toBeNull();
});
