import { afterEach, expect, it } from 'vitest';
import type { AppSpec } from '@boglya/app-spec';
import type { Database } from '../src/db/open.ts';
import { describeApp, setMember } from '../src/domain/apps.ts';
import { queryBlock, type BlockInput } from '../src/domain/blocks.ts';
import { createRecords } from '../src/domain/records.ts';
import { actorOf, code, create, update } from './fixtures.ts';
import { testDb } from './helpers.ts';

const opened: Database[] = [];
afterEach(() => { for (const db of opened.splice(0)) db.close(); });
async function world() {
  const db = await testDb(); opened.push(db);
  for (const id of ['owner', 'con', 'viewer', 'outsider'])
    db.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt,isOperator,isBuilder) VALUES (?,?,?,1,?,?,0,1)').run(id, id, `${id}@x.io`, '2026-01-01', '2026-01-01');
  const owner = actorOf('owner'), con = actorOf('con'), viewer = actorOf('viewer');
  const spec: AppSpec = { dslVersion: '2', name: 'Tasks', entities: [{ key: 'task', label: 'Task', titleField: 'title', allowPrivate: true, fields: [
    { key: 'title', label: 'Title', type: 'text', required: true },
    { key: 'state', label: 'State', type: 'choice', options: [{ key: 'todo', label: 'To do' }, { key: 'doing', label: 'Doing' }, { key: 'done', label: 'Done' }, { key: 'old', label: 'Old' }] },
    { key: 'amount', label: 'Amount', type: 'decimal', scale: 2 },
    { key: 'active', label: 'Active', type: 'boolean' },
  ] }], views: [{ key: 'tasks', label: 'Tasks', blocks: [
    { type: 'board', entity: 'task', groupBy: 'state', sum: 'amount', filter: { field: 'active', op: 'eq', value: true }, sort: [{ field: 'title' }], create: true },
    { type: 'list', entity: 'task' }, { type: 'heading', text: 'Tasks' },
  ] }] };
  const { appId } = create(db, owner, spec);
  setMember(db, owner, appId, 'con', 'contributor'); setMember(db, owner, appId, 'viewer', 'viewer');
  const add = (state: string | null, count: number, more: object = {}, who = owner, visibility: 'shared' | 'private' = 'shared') =>
    createRecords(db, who, appId, 'task', Array.from({ length: count }, (_, i) => ({ values: { title: `${state === 'doing' ? 'Z' : 'A'} ${state ?? 'empty'} ${String(i).padStart(3, '0')}`, active: true, amount: '1.25', state, ...more }, visibility })));
  const read = (extra: Partial<BlockInput> = {}, who = viewer) => queryBlock(db, who, appId, { view: 'tasks', block: '/blocks/0', ...extra });
  return { db, appId, owner, con, viewer, add, read };
}

it('pages a late column directly beyond 50 cards while counts and exact sums remain global and authorized', async () => {
  const w = await world();
  w.add('todo', 55); const doing = w.add('doing', 53); w.add('doing', 1, {}, w.con, 'private');
  w.add('done', 2); w.add('doing', 1, { active: false });
  const first = w.read({ board: { column: 'doing' } });
  expect(first.records).toHaveLength(50);
  expect(first.records!.every(record => record.values.state === 'doing')).toBe(true);
  expect(first.board!.groups).toEqual([
    { key: 'todo', label: 'To do', records: 55, value: '68.75' },
    { key: 'doing', label: 'Doing', records: 53, value: '66.25' },
    { key: 'done', label: 'Done', records: 2, value: '2.50' },
  ]);
  const next = w.read({ board: { column: 'doing' }, cursor: first.nextCursor! });
  expect(next.records).toHaveLength(3); expect(next.nextCursor).toBeNull(); expect(next.board).toEqual(first.board);
  expect([...first.records!, ...next.records!].map(record => record.id).sort()).toEqual(doing.map(record => record.id).sort());
  expect(w.read({ board: { column: 'done' } }, w.owner).board!.groups.find(group => group.key === 'doing')).toMatchObject({ records: 54, value: '67.50' });
  expect(w.read({ board: { column: 'done' }, filter: { field: 'title', op: 'contains', value: 'doing' } }).board!.groups).toEqual([{ key: 'doing', label: 'Doing', records: 53, value: '66.25' }]);
  expect(w.read({ board: { column: 'done' }, filter: { field: 'title', op: 'contains', value: 'doing' } }).records).toEqual([]);
  // Omitting board retains the all-column page, and a cursor cannot cross either boundary.
  expect(w.read().records!.some(record => record.values.state !== 'doing')).toBe(true);
  for (const board of [undefined, { column: 'todo' }, { column: null }])
    expect(() => w.read({ board, cursor: first.nextCursor! })).toThrow(/different query/);
});

it('pages missing and removed options together as Not set, retaining a selected empty column', async () => {
  const w = await world(); const missing = w.add(null, 1), removed = w.add('old', 51);
  w.add('todo', 2); w.add('old', 1, {}, w.con, 'private');
  const spec = describeApp(w.db, w.owner, w.appId).spec;
  const field = spec.entities[0]!.fields.find(field => field.key === 'state');
  if (field?.type !== 'choice') throw new Error('Missing choice Field');
  field.options = field.options.filter(option => option.key !== 'old');
  update(w.db, w.owner, w.appId, 1, spec);
  const first = w.read({ board: { column: null } });
  const second = w.read({ board: { column: null }, cursor: first.nextCursor! });
  expect(first.records).toHaveLength(50); expect(second.records).toHaveLength(2);
  expect([...first.records!, ...second.records!].map(record => record.id).sort()).toEqual([...missing, ...removed].map(record => record.id).sort());
  expect(first.board!.groups).toEqual([{ key: 'todo', label: 'To do', records: 2, value: '2.50' }, { key: null, label: '', records: 52, value: '65.00' }]);
  expect(w.read({ board: { column: 'doing' } })).toMatchObject({ records: [], nextCursor: null, board: first.board });
  expect(() => w.read({ board: { column: 'old' } })).toThrow(code('VALIDATION_ERROR'));
});

it('validates board requests in the shared service after authorization, on every Block type', async () => {
  const w = await world();
  for (const board of [null, [], {}, 'todo', { column: 1 }, { column: '' }, { column: 'forged' }, { column: 'todo', extra: true }])
    expect(() => w.read({ board } as Partial<BlockInput>)).toThrow(code('VALIDATION_ERROR'));
  for (const block of ['/blocks/1', '/blocks/2'])
    expect(() => w.read({ block, board: { column: null } })).toThrow(/only available on a board Block/);
  expect(() => w.read({ board: { column: 'forged' } }, actorOf('outsider'))).toThrow(code('NOT_FOUND'));
  expect(() => queryBlock(w.db, w.viewer, 'forged', { view: 'tasks', block: '/blocks/0', board: { column: null } })).toThrow(code('NOT_FOUND'));
});
