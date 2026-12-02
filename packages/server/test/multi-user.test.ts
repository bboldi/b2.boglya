import { afterEach, expect, it } from 'vitest';
import type { ActionOut } from '../src/domain/actions.ts';
import type { BlockOut } from '../src/domain/blocks.ts';
import { appFrom, member, world, type BrowserSession, type RecordRow, type World } from './acceptance/helpers.ts';
import { familyPantry } from './acceptance/family.ts';
import { TODAY } from './acceptance/ten-apps/corpus.ts';

let w: World;
afterEach(async () => { await w?.close(); });

it('ten members create, increment, run retried Actions and change visibility concurrently without losing intent or leaking private stock', async () => {
  w = await world();
  const app = await appFrom(await w.owner.agent(), familyPantry()), base = `/api/apps/${app.appId}`;
  const people = await Promise.all(Array.from({ length: 10 }, (_, i) => w.invite(`member${i}`)));
  await Promise.all(people.map(person => member(w.owner, app.appId, person, 'contributor')));
  const [cupboard] = await w.owner.json<RecordRow[]>(`${base}/records`, 'POST', { entity: 'cupboard', items: [{ values: { name: 'Family cupboard' } }] }, 201);
  const [counter] = await w.owner.json<RecordRow[]>(`${base}/records`, 'POST', { entity: 'item', items: [{ values: { name: 'Shared counter', quantity: 0, cupboard: cupboard!.id } }] }, 201);
  const send = async <T>(person: BrowserSession, path: string, method: string, body: object, key: string, status = 200): Promise<T> => {
    const response = await person.request(`${base}${path}`, method, body, { 'Idempotency-Key': key });
    expect(response.status, await response.clone().text()).toBe(status);
    return response.json() as Promise<T>;
  };
  // Deliberately reuse keys across people: operation identity belongs to the actor too.
  const stock = await Promise.all(people.map(async (person, i) => {
    const body = { entity: 'item', items: [{ values: { name: `Stock ${i}`, quantity: i + 1, cupboard: cupboard!.id, expires: TODAY } }] };
    const [first, retry] = await Promise.all([send<RecordRow[]>(person, '/records', 'POST', body, 'stock', 201), send<RecordRow[]>(person, '/records', 'POST', body, 'stock', 201)]);
    expect(first).toEqual(retry);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ createdBy: person.personId, visibility: 'shared', values: { name: `Stock ${i}`, quantity: i + 1, cupboard: { id: cupboard!.id, title: 'Family cupboard' }, expires: TODAY } });
    return first[0]!;
  }));
  expect(new Set(stock.map(record => record.id)).size).toBe(10);

  const taps = 3;
  const runs = await Promise.all(people.map(async (person, i) => {
    const increment = async (tap: number) => {
      const body = { op: 'increment', field: 'quantity', by: 1 };
      type Write = RecordRow & { undo: { revision: number; specSeq: number } };
      const [first, retry] = await Promise.all([send<Write>(person, `/records/${counter!.id}`, 'PATCH', body, `tap-${tap}`), send<Write>(person, `/records/${counter!.id}`, 'PATCH', body, `tap-${tap}`)]);
      expect(first.undo).toEqual(retry.undo);
      return first.undo.revision;
    };
    const action = async () => {
      const body = { entity: 'item', action: 'use', recordId: counter!.id };
      const [first, retry] = await Promise.all([send<ActionOut>(person, '/actions/run', 'POST', body, 'use'), send<ActionOut>(person, '/actions/run', 'POST', body, 'use')]);
      expect(first.created.map(record => record.id)).toEqual(retry.created.map(record => record.id));
      expect(first.receipt).toEqual(retry.receipt);
      expect(first.created).toHaveLength(1);
      return first.created[0]!;
    };
    const visibility = async () => {
      await person.json(`${base}/records/${stock[i]!.id}/visibility`, 'POST', { visibility: 'private' });
      if (i % 2 === 1) await person.json(`${base}/records/${stock[i]!.id}/visibility`, 'POST', { visibility: 'shared' });
    };
    const [revisions, created] = await Promise.all([Promise.all(Array.from({ length: taps }, (_, tap) => increment(tap))), action(), visibility()]);
    return { revisions, created };
  }));
  expect(new Set(runs.flatMap(run => run.revisions)).size).toBe(people.length * taps);
  expect(new Set(runs.map(run => run.created.id)).size).toBe(people.length);

  const query = (person: BrowserSession, block: number) => person.json<BlockOut>(`${base}/blocks/query`, 'POST', { view: 'stock', block: `/blocks/${block}`, ...(block === 3 && { calendar: { day: TODAY } }) });
  for (const [index, person] of [w.owner, ...people].entries()) {
    const memberIndex = index - 1;
    const visible = stock.filter((_, i) => person === w.owner || i % 2 === 1 || i === memberIndex);
    const total = people.length * taps + visible.reduce((sum, record) => sum + Number(record.values.quantity), 0);
    const [list, count, metric, calendar, cupboards, uses, current] = await Promise.all([
      query(person, 0), query(person, 1), query(person, 2), query(person, 3), query(person, 4), query(person, 5),
      person.json<RecordRow>(`${base}/records/${counter!.id}`),
    ]);
    expect(list.records!.map(record => record.id).sort()).toEqual([counter!.id, ...visible.map(record => record.id)].sort());
    expect(count.metric).toMatchObject({ value: visible.length + 1, records: visible.length + 1 });
    expect(metric.metric).toMatchObject({ value: total, records: visible.length + 1 });
    expect(calendar.records!.map(record => record.id).sort()).toEqual(visible.map(record => record.id).sort());
    expect(calendar.calendar!.days).toEqual([{ day: TODAY, count: visible.length }]);
    expect(cupboards.records).toMatchObject([{ id: cupboard!.id, values: { quantity: total } }]);
    expect(uses.metric).toMatchObject({ value: people.length, records: people.length });
    expect(current.values).toMatchObject({ quantity: people.length * taps, uses: people.length });
    const logs = await person.json<{ records: RecordRow[] }>(`${base}/records/query`, 'POST', { entity: 'use' });
    expect(logs.records.map(record => record.id).sort()).toEqual(runs.map(run => run.created.id).sort());
    expect(logs.records.map(record => record.createdBy).sort()).toEqual(people.map(person => person.personId).sort());
    for (const [i, record] of stock.entries()) {
      const canSee = person === w.owner || i % 2 === 1 || i === memberIndex;
      expect((await person.request(`${base}/records/${record.id}`)).status).toBe(canSee ? 200 : 404);
      expect((await person.request(`${base}/records/${record.id}/history`)).status).toBe(canSee ? 200 : 404);
    }
  }
}, 60_000);
