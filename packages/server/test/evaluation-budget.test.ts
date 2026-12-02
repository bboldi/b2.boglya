import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, setMember, validateDraft } from '../src/domain/apps.ts';
import { createRecords, getRecord, load, recordHooks } from '../src/domain/records.ts';
import { queryRecords } from '../src/domain/query.ts';
import { queryBlock, queryDetail } from '../src/domain/blocks.ts';
import { aggregateRecords } from '../src/domain/aggregate.ts';
import { presentRun, runAction, undoAction } from '../src/domain/actions.ts';
import { EvaluationBudget } from '../src/domain/evaluationBudget.ts';
import { testDb } from './helpers.ts';
import { actorOf, briefFor, code } from './fixtures.ts';

const NOW = '2026-11-13T12:00:00.000Z';
afterEach(() => vi.restoreAllMocks());

async function world(kind = 'count') {
  const db = await testDb();
  for (const id of ['pat', 'kim']) db.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt,isBuilder) VALUES (?,?,?,1,?,?,1)').run(id, id, `${id}@x.io`, NOW, NOW);
  const pat = actorOf('pat'), kim = actorOf('kim');
  const expression = kind === 'count' ? { agg: 'count', from: 'child', via: 'parent' }
    : kind === 'streak' ? { streak: { from: 'child', via: 'parent', dateField: 'day', period: 'day', atLeast: 1 } }
    : { agg: 'sum', from: 'child', via: 'parent', field: kind === 'chain' ? 'total' : 'amount' };
  const spec = { dslVersion: '2', name: 'Budget', entities: [
    { key: 'parent', label: 'Parent', titleField: 'name', allowPrivate: true, fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'total', label: 'Total', type: 'rollup', resultType: 'number', expression },
    ], actions: [{ key: 'rename', label: 'Rename', steps: [{ update: 'parent', values: { name: { value: 'Renamed' } } }] }] },
    { key: 'child', label: 'Child', titleField: 'name', allowPrivate: true, fields: [
      { key: 'name', label: 'Name', type: 'text' }, { key: 'parent', label: 'Parent', type: 'relation', target: 'parent' },
      { key: 'amount', label: 'Amount', type: 'number' }, { key: 'day', label: 'Day', type: 'date' },
      { key: 'at', label: 'At', type: 'dateTime' },
      ...(kind === 'chain' ? [{ key: 'total', label: 'Total', type: 'rollup', resultType: 'number', expression: { agg: 'sum', from: 'leaf', via: 'child', field: 'amount' } }] : []),
    ] },
    { key: 'leaf', label: 'Leaf', titleField: 'name', allowPrivate: true, fields: [
      { key: 'name', label: 'Name', type: 'text' }, { key: 'child', label: 'Child', type: 'relation', target: 'child' }, { key: 'amount', label: 'Amount', type: 'number' },
    ] },
  ], views: [{ key: 'all', label: 'All', variables: [{ name: 'selected', type: 'record', entity: 'parent' }], blocks: [
    { type: 'list', entity: 'parent', create: true, select: 'selected', leading: { control: 'progress', state: { agg: 'count', from: 'child', via: 'parent' }, target: { value: 10 } } },
    { type: 'metric', label: 'Count', entity: 'child', value: { agg: 'count' }, compare: { label: 'Again', filter: { field: 'day', op: 'isEmpty' } } },
    { type: 'heatmap', entity: 'child', dateField: 'day', weeks: 4 },
    { type: 'heatmap', entity: 'child', dateField: 'at', weeks: 4 },
    { type: 'control', entity: 'parent', record: 'selected', control: 'button', label: 'Rename', on: { press: 'rename' } },
  ] }] };
  const checked = validateDraft(db, spec);
  expect(checked, JSON.stringify(checked)).toMatchObject({ ok: true });
  const { appId } = createApp(db, pat, spec, { brief: briefFor(spec) });
  setMember(db, pat, appId, 'kim', 'contributor');
  const c = load(db, pat, appId);
  // Seed directly by stable Field id: large fan-out without repeatedly presenting it during setup.
  let serial = 0;
  const seed = (entity: string, values: object = {}, visibility = 'shared', creator = 'pat') => {
    const e = c.spec.entities.find((e) => e.key === entity)!;
    const data = Object.fromEntries(Object.entries(values).map(([k, v]) => [e.fields.find((f) => f.key === k)!.id, v]));
    const id = `r_seed${++serial}`;
    db.prepare('INSERT INTO record (id,app_id,entity_id,visibility,created_by,created_at,updated_at,data) VALUES (?,?,?,?,?,?,?,?)').run(id, appId, e.id, visibility, creator, NOW, NOW, JSON.stringify(data));
    return id;
  };
  const budget = (records: number) => new EvaluationBudget({ records });
  return { db, appId, pat, kim, seed, budget };
}

describe('the shared evaluation budget', () => {
  it.each(['count', 'sum'])('bounds 50 parents × many children before returning a %s', async (kind) => {
    const w = await world(kind);
    for (let p = 0; p < 50; p++) {
      const parent = w.seed('parent', { name: `Parent ${p}` });
      for (let ch = 0; ch < 60; ch++) w.seed('child', { parent, amount: 1 });
    }
    const limited = w.budget(1000), scanned = vi.spyOn(limited, 'consume');
    expect(() => queryRecords(w.db, w.kim, w.appId, { entity: 'parent', limit: 50 }, limited)).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
    // The second scan stops at remaining + 1, even though 3000 children match. No unbounded allocation before refusal.
    expect(scanned.mock.calls.map(([rows]) => rows)).toEqual([50, 951]);
    const complete = queryRecords(w.db, w.kim, w.appId, { entity: 'parent', limit: 50 }, w.budget(3050));
    expect(complete.records).toHaveLength(50);
    expect(complete.records.every((r) => r.values.total === 60)).toBe(true);
  });

  it('shares the remaining allowance through Rollup chains and recursive child pages', async () => {
    const w = await world('chain'), parent = w.seed('parent');
    for (let ch = 0; ch < 60; ch++) {
      const child = w.seed('child', { parent });
      for (let n = 0; n < 10; n++) w.seed('leaf', { child, amount: 1 });
    }
    expect(() => getRecord(w.db, w.kim, w.appId, parent, w.budget(600))).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
    expect(getRecord(w.db, w.kim, w.appId, parent, w.budget(1000)).values.total).toBe(600);
  });

  it('charges page lookahead, never evaluates the next page, and gives each request a new allowance', async () => {
    const w = await world();
    for (let p = 0; p < 51; p++) {
      const parent = w.seed('parent');
      w.seed('child', { parent }); w.seed('child', { parent });
    }
    const input = { entity: 'parent', limit: 50 };
    expect(() => queryRecords(w.db, w.kim, w.appId, input, w.budget(150))).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
    const first = queryRecords(w.db, w.kim, w.appId, input, w.budget(151));
    expect(first.records).toHaveLength(50);
    expect(first.nextCursor).toBeTruthy();
    const last = queryRecords(w.db, w.kim, w.appId, { ...input, cursor: first.nextCursor! }, w.budget(3));
    expect(last.records).toHaveLength(1);
    expect(last.records[0]!.values.total).toBe(2);
    expect(last.nextCursor).toBeNull();
    expect(new Set([...first.records, ...last.records].map((r) => r.id)).size).toBe(51);
  });

  it('does not charge or reveal other people’s Private children, including in chains and aggregates', async () => {
    const w = await world('chain'), parent = w.seed('parent'), child = w.seed('child', { parent });
    w.seed('leaf', { child, amount: 7 });
    const before = getRecord(w.db, w.kim, w.appId, parent, w.budget(5));
    for (let n = 0; n < 100; n++) {
      w.seed('child', { parent }, 'private');
      w.seed('leaf', { child, amount: 100 }, 'private');
    }
    expect(getRecord(w.db, w.kim, w.appId, parent, w.budget(5))).toEqual(before);
    expect(aggregateRecords(w.db, w.kim, w.appId, { entity: 'leaf', aggregate: { agg: 'sum', field: 'amount' } }, w.budget(1))).toMatchObject({ value: 7, records: 1 });
    expect(() => getRecord(w.db, w.pat, w.appId, parent, w.budget(5))).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
    const own = w.seed('child', { parent }, 'private', 'kim');
    w.seed('leaf', { child: own, amount: 3 }, 'private', 'kim');
    expect(getRecord(w.db, w.kim, w.appId, parent, w.budget(20)).values.total).toBe(10);
  });

  it('shares one allowance between presentation and inline aggregates, and between metric comparisons', async () => {
    const w = await world(), parent = w.seed('parent');
    for (let n = 0; n < 5; n++) w.seed('child', { parent });
    expect(() => queryBlock(w.db, w.kim, w.appId, { view: 'all', block: '/blocks/0' }, w.budget(10))).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
    expect(queryBlock(w.db, w.kim, w.appId, { view: 'all', block: '/blocks/0' }, w.budget(11)).rows![0]!.leading!.state).toBe(5);
    expect(() => queryBlock(w.db, w.kim, w.appId, { view: 'all', block: '/blocks/1' }, w.budget(9))).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
    expect(queryBlock(w.db, w.kim, w.appId, { view: 'all', block: '/blocks/1' }, w.budget(10)).metric).toMatchObject({ value: 5, compare: { value: 5 } });
    expect(() => queryDetail(w.db, w.kim, w.appId, parent, w.budget(5))).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
    // Exhaustion while reading the selected Record must not turn into "nothing selected".
    expect(() => queryBlock(w.db, w.kim, w.appId, { view: 'all', block: '/blocks/4', variables: { selected: parent } }, w.budget(1))).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
  });

  it('bounds streak reads, excluding old and future days in SQL', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW);
    try {
      const w = await world('streak'), parent = w.seed('parent');
      w.seed('child', { parent, day: '2026-11-12' }); w.seed('child', { parent, day: '2026-11-13' });
      for (let n = 0; n < 10; n++) {
        w.seed('child', { parent, day: '2000-01-01' }); w.seed('child', { parent, day: '2030-01-01' });
      }
      expect(getRecord(w.db, w.kim, w.appId, parent, w.budget(3)).values.total).toBe(2);
      expect(() => getRecord(w.db, w.kim, w.appId, parent, w.budget(2))).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
    } finally { vi.useRealTimers(); }
  });

  it('restricts heatmap scans to the local-day window before grouping (date and dateTime, DST)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime('2026-03-29T12:00:00Z');
    try {
      const w = await world();
      w.db.prepare('UPDATE app SET timezone = ? WHERE id = ?').run('Europe/Budapest', w.appId);
      w.seed('child', { day: '2026-03-02', at: '2026-03-01T23:00:00.000Z' });
      w.seed('child', { day: '2026-03-29', at: '2026-03-29T21:59:59.999Z' });
      for (let n = 0; n < 20; n++) {
        w.seed('child', { day: '2026-03-01', at: '2026-03-01T22:59:59.999Z' });
        w.seed('child', { day: '2026-03-30', at: '2026-03-29T22:00:00.000Z' });
        w.seed('child');
      }
      for (const block of ['/blocks/2', '/blocks/3']) {
        const h = queryBlock(w.db, w.kim, w.appId, { view: 'all', block }, w.budget(2)).heatmap;
        expect(h).toEqual({ from: '2026-03-02', to: '2026-03-29', days: [{ day: '2026-03-02', count: 1 }, { day: '2026-03-29', count: 1 }] });
      }
    } finally { vi.useRealTimers(); }
  });

  it('enforces a monotonic deadline on reads and after expensive combining', async () => {
    const w = await world('sum'), parent = w.seed('parent');
    w.seed('child', { parent, amount: 1 });
    const now = vi.spyOn(performance, 'now').mockReturnValue(0), budget = new EvaluationBudget({ deadlineMs: 1 });
    now.mockReturnValue(1);
    expect(() => getRecord(w.db, w.kim, w.appId, parent, budget)).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
    now.mockReturnValue(0);
    const later = new EvaluationBudget({ deadlineMs: 1 });
    // A query may finish inside the deadline while presentation finishes after it.
    const original = later.consume.bind(later);
    vi.spyOn(later, 'consume').mockImplementation((rows) => { original(rows); now.mockReturnValue(2); });
    expect(() => aggregateRecords(w.db, w.kim, w.appId, { entity: 'child', aggregate: { agg: 'sum', field: 'amount' } }, later)).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
  });

  it('returns a committed Action receipt with unavailable presentation, keeps Undo, and rolls back pre-commit exhaustion', async () => {
    const w = await world(), parent = w.seed('parent', { name: 'Before' });
    for (let n = 0; n < 20; n++) w.seed('child', { parent });
    const input = { entity: 'parent', action: 'rename', recordId: parent };
    expect(() => runAction(w.db, w.kim, w.appId, input, w.budget(1))).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
    expect(getRecord(w.db, w.kim, w.appId, parent).values.name).toBe('Before');
    const budget = w.budget(10), changed = vi.fn();
    const previous = recordHooks.onChanged; recordHooks.onChanged = changed;
    try {
      const run = runAction(w.db, w.kim, w.appId, input, budget);
      const out = presentRun(w.db, w.kim, w.appId, run, budget);
      expect(out).toMatchObject({ subject: null, created: [], updated: [], changes: { created: [], updated: [parent], trashed: [] }, receipt: { id: expect.any(String) }, presentation: { available: false, code: 'EVALUATION_BUDGET_EXCEEDED' } });
      expect(changed).toHaveBeenCalledTimes(1);
      expect(getRecord(w.db, w.kim, w.appId, parent).values.name).toBe('Renamed');
      const fresh = presentRun(w.db, w.kim, w.appId, run);
      expect(fresh.presentation.available).toBe(true);
      expect(fresh.subject?.id).toBe(parent);
      undoAction(w.db, w.kim, w.appId, out.receipt!.id);
      expect(getRecord(w.db, w.kim, w.appId, parent).values.name).toBe('Before');
    } finally { recordHooks.onChanged = previous; }
  });

  it('rolls back an ordinary write if its presentation exceeds the allowance', async () => {
    const w = await world();
    expect(() => createRecords(w.db, w.kim, w.appId, 'parent', [{ values: { name: 'Never saved' } }], { budget: w.budget(0) })).toThrow(code('EVALUATION_BUDGET_EXCEEDED'));
    expect(queryRecords(w.db, w.kim, w.appId, { entity: 'parent' }).records).toHaveLength(0);
  });
});
