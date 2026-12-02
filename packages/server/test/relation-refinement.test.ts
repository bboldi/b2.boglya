import { afterEach, expect, it } from 'vitest';
import type { TableBlock } from '@boglya/app-spec';
import { describeApp, setMember } from '../src/domain/apps.ts';
import { queryBlock, type BlockInput } from '../src/domain/blocks.ts';
import { createRecords, deleteRecords, getRecord, setVisibility } from '../src/domain/records.ts';
import { actorOf, code, create, update } from './fixtures.ts';
import { testDb } from './helpers.ts';

const close: (() => void)[] = [];
afterEach(() => close.splice(0).forEach(fn => fn()));
async function world() {
  const db = await testDb(); close.push(() => db.close());
  for (const id of ['owner', 'reader']) db.prepare('INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt,isOperator,isBuilder) VALUES(?,?,?,1,?,?,0,1)').run(id, id, `${id}@x.io`, '2026-01-01', '2026-01-01');
  const owner = actorOf('owner'), reader = actorOf('reader');
  const { appId } = create(db, owner, { dslVersion: '2', name: 'Invoices', entities: [
    { key: 'client', label: 'Client', titleField: 'name', allowPrivate: true, fields: [{ key: 'name', label: 'Name', type: 'text' }] },
    { key: 'invoice', label: 'Invoice', titleField: 'name', allowPrivate: true, fields: [
      { key: 'name', label: 'Name', type: 'text' }, { key: 'client', label: 'Client', type: 'relation', target: 'client' },
      { key: 'amount', label: 'Amount', type: 'decimal', scale: 2 },
    ] },
  ], views: [{ key: 'invoices', label: 'Invoices', blocks: [{ type: 'table', entity: 'invoice', fields: ['client', 'amount'], totals: { amount: 'sum' }, refine: true, create: true }] }] });
  setMember(db, owner, appId, 'reader', 'viewer');
  const clients = createRecords(db, owner, appId, 'client', ['First', 'Second', 'Hidden', 'Trashed'].map(name => ({ values: { name } })));
  const [first, second, hidden, trashed] = clients.map(record => record.id) as [string, string, string, string];
  const add = (client: string | null, amount: string, visibility: 'shared' | 'private' = 'shared') => createRecords(db, owner, appId, 'invoice', [{ values: { name: 'Invoice', client, amount }, visibility }])[0]!;
  createRecords(db, owner, appId, 'invoice', Array.from({ length: 73 }, (_, i) => ({ values: { name: `Invoice ${i}`, client: first, amount: '0.10' } })));
  add(second, '1.25'); add(second, '2.25'); add(null, '2.50'); add(hidden, '100.00'); add(trashed, '11.00');
  add(first, '99.00', 'private');
  const deleted = add(first, '88.00'); deleteRecords(db, owner, appId, [deleted.id, trashed]);
  setVisibility(db, owner, appId, hidden, 'private');
  const described = describeApp(db, owner, appId), spec = structuredClone(described.spec);
  (spec.views![0]!.blocks[0] as TableBlock).filter = { field: 'client', op: 'eq', value: first };
  update(db, owner, appId, described.seq, spec);
  const query = (input: Partial<BlockInput> = {}) => queryBlock(db, reader, appId, { view: 'invoices', block: '/blocks/0', ...input });
  return { db, appId, owner, reader, first, second, hidden, trashed, query };
}

it('applies Relation refinement and default replacement to every page and full-query totals', async () => {
  const w = await world();
  const first = w.query({ limit: 20 });
  expect(first.records).toHaveLength(20);
  expect(first.totals!.amount).toMatchObject({ value: '7.30', records: 73 });
  const next = w.query({ limit: 20, cursor: first.nextCursor! });
  expect(next.totals).toEqual(first.totals);
  const filter = { field: 'client', op: 'eq' as const, value: w.second };
  expect(w.query({ filter }).records).toHaveLength(0); // The default stays until explicitly dropped.
  const replacement = w.query({ drop: ['client'], filter, limit: 1 });
  expect(replacement.records).toHaveLength(1);
  expect(replacement.totals!.amount).toMatchObject({ value: '3.50', records: 2 });
  expect(w.query({ drop: ['client'], filter, limit: 1, cursor: replacement.nextCursor! }).totals).toEqual(replacement.totals);
  expect(w.query({ drop: ['client'] }).totals!.amount).toMatchObject({ value: '124.30', records: 78 });
  expect(w.query().totals).toEqual(first.totals); // Reset restores the literal default.
});

it('matches nothing for revoked, deleted, forged or wrong-Entity selections; Empty keeps Relation semantics', async () => {
  const w = await world(), invoice = w.query().records![0]!.id;
  for (const value of [w.hidden, w.trashed, 'r_aaaaaaaaaaaaaaaa', invoice]) {
    const result = w.query({ drop: ['client'], filter: { field: 'client', op: 'eq', value } });
    expect(result.records).toEqual([]);
    expect(result.totals!.amount).toMatchObject({ value: '0.00', records: 0 });
  }
  for (const id of [w.hidden, w.trashed, 'r_aaaaaaaaaaaaaaaa']) expect(() => getRecord(w.db, w.reader, w.appId, id)).toThrow(code('NOT_FOUND'));
  const empty = w.query({ drop: ['client'], filter: { field: 'client', op: 'isEmpty' } });
  expect(empty.totals!.amount).toMatchObject({ value: '13.50', records: 2 });
  expect(empty.records!.every(record => record.values.client === undefined)).toBe(true);
  const set = w.query({ drop: ['client'], filter: { field: 'client', op: 'isNotEmpty' }, limit: 100 });
  expect(set.records!.some(record => (record.values.client as { hidden?: boolean } | undefined)?.hidden)).toBe(true);
  expect(() => w.query({ sort: [{ field: 'client' }] })).toThrow(code('VALIDATION_ERROR'));
  setVisibility(w.db, w.owner, w.appId, w.second, 'private');
  expect(w.query({ drop: ['client'], filter: { field: 'client', op: 'eq', value: w.second } }).records).toEqual([]);
});
