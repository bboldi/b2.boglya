import { describe, expect, it } from 'vitest';
import { BUDGETS, SLICE2_FEATURES, DEFAULT_LIMITS, validateSpec } from '@boglya/app-spec';
import { createApp, describeApp, listVersions, restoreVersion, setMember, updateSpec, validateDraft } from '../src/domain/apps.ts';
import { createRecords, deleteRecords, getRecord, recordHooks, updateRecord } from '../src/domain/records.ts';
import { queryRecords } from '../src/domain/query.ts';
import { authorizeAction, runAction, undoAction, presentRun, UNDO_MS } from '../src/domain/actions.ts';
import { queryBlock } from '../src/domain/blocks.ts';
import { syncIndexes } from '../src/domain/indexes.ts';
import type { Actor, Role } from '../src/domain/policy.ts';
import { BoglyaError } from '../src/errors.ts';
import { testDb } from './helpers.ts';
import { actorOf, addDays, agentOf, code, habitRecipe, richHabit, todayOf } from './fixtures.ts';

const NOW = '2026-01-01T00:00:00.000Z';
const fixture = richHabit;

type People = 'pat' | 'ed' | 'con' | 'kim' | 'vi' | 'out';
async function world(spec = fixture()) {
  const db = await testDb();
  for (const id of ['pat', 'ed', 'con', 'kim', 'vi', 'out'])
    db.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isOperator, isBuilder) VALUES (?,?,?,1,?,?,NULL,1)').run(id, id, `${id}@x.io`, NOW, NOW);
  const A = Object.fromEntries(['pat', 'ed', 'con', 'kim', 'vi', 'out'].map((p) => [p, actorOf(p)])) as Record<People, Actor>;
  const { appId } = createApp(db, A.pat, spec.spec, { brief: spec.brief });
  for (const [p, r] of [['ed', 'editor'], ['con', 'contributor'], ['kim', 'contributor'], ['vi', 'viewer']] as [string, Role][]) setMember(db, A.pat, appId, p, r);
  const today = todayOf(db, appId);
  const habit = (name: string, values: Record<string, unknown> = {}) => createRecords(db, A.pat, appId, 'habit', [{ values: { name, ...values } }])[0]!.id;
  const run = (who: Actor, action: string, recordId?: string, context?: unknown) => runAction(db, who, appId, { entity: 'habit', action, recordId, context });
  const entries = () => (db.prepare("SELECT count(*) AS n FROM record r JOIN app a ON a.id = r.app_id WHERE r.app_id = ? AND r.deleted_at IS NULL AND r.entity_id = (SELECT json_extract(e.value, '$.id') FROM app_spec_version v, json_each(v.spec, '$.entities') e WHERE v.app_id = a.id AND v.seq = a.current_seq AND json_extract(e.value, '$.key') = 'entry')").get(appId) as { n: number }).n;
  const block = (who: Actor, variables?: unknown, extra: object = {}) => queryBlock(db, who, appId, { view: 'today', block: '/blocks/0', variables, ...extra });
  return { db, appId, A, today, habit, run, entries, block };
}
const thrown = (fn: () => unknown): BoglyaError => { try { fn(); } catch (e) { if (e instanceof BoglyaError) return e; throw e; } throw new Error('did not throw'); };

describe('App Specs and the Brief', () => {
  it('any other dslVersion is rejected with one plain message, on create, update and validate', async () => {
    const { db, appId, A } = await world();
    const { spec, brief } = fixture();
    // An App Spec of the removed version, with parts this server no longer knows: only the version is reported.
    const old = { dslVersion: '1', name: 'Tasks', entities: [{ key: 'task', label: 'Task', titleField: 'title', deadline: { field: 'due', doneWhen: { field: 'done', op: 'eq', value: true } }, fields: [{ key: 'title', label: 'Title', type: 'text' }] }], views: [{ key: 'all', label: 'All', type: 'list', entity: 'task' }] };
    const message = 'dslVersion must be "2", and this App Spec says "1". This is the only App Spec version Boglya accepts: describe the App with Views made of Blocks (boglya://guide)';
    for (const input of [old, { ...spec, dslVersion: '1' }]) {
      const issues = [{ path: '/dslVersion', message }];
      expect(thrown(() => createApp(db, A.pat, input, { brief }))).toMatchObject({ code: 'VALIDATION_ERROR', details: { issues } });
      expect(thrown(() => updateSpec(db, A.pat, appId, 1, input, { brief }))).toMatchObject({ code: 'VALIDATION_ERROR', details: { issues } });
      expect(validateDraft(db, input, { brief })).toEqual({ ok: false, issues });
    }
    expect((thrown(() => createApp(db, A.pat, { ...spec, dslVersion: '3' }, { brief })).details as any).issues).toEqual([{ path: '/dslVersion', message: message.replace('"1"', '"3"') }]);
    expect(describeApp(db, A.pat, appId).spec).toMatchObject({ dslVersion: '2' });
  });

  it('create needs a complete Brief with a decision for every open question, and stores it with the version', async () => {
    const { db, A } = await world();
    const { spec, brief } = fixture();
    const none = thrown(() => createApp(db, A.pat, spec));
    expect(none).toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringMatching(/needs a Brief.*Ask the person/) });
    expect((none.details as any).questions.fixed).toHaveProperty('people');
    expect((none.details as any).questions.open.map((q: any) => q.key)).toContain('tracked-per-person');

    const missing = structuredClone(brief); delete missing.answers.done;
    expect(thrown(() => createApp(db, A.pat, spec, { brief: missing }))).toMatchObject({ code: 'VALIDATION_ERROR', details: { briefIssues: [expect.objectContaining({ path: '/answers' })] } });
    const undecided = structuredClone(brief); undecided.decisions = [];
    const u = thrown(() => createApp(db, A.pat, spec, { brief: undecided }));
    expect(u.message).toMatch(/The Brief is not complete or does not fit the App Spec \(1 problem\)\. First: \/decisions: Open question "tracked-per-person"/);
    const astray = structuredClone(brief); astray.activities[0].action = 'nope';
    expect((thrown(() => createApp(db, A.pat, spec, { brief: astray })).details as any).briefIssues.map((i: any) => i.path)).toEqual(['/activities/0/action']);
    // A Spec problem is reported before the Brief, with paths into the Spec.
    const bad = structuredClone(spec); bad.entities[0].titleField = 'nope';
    expect(thrown(() => createApp(db, A.pat, bad, { brief }))).toMatchObject({ details: { issues: [expect.objectContaining({ path: '/entities/0/titleField' })] } });
    // Parts this deployment does not run are not accepted (file Fields; every slice 3 part is on).
    const file = structuredClone(spec); file.entities[0].fields.push({ key: 'photo', label: 'Photo', type: 'file' });
    expect(thrown(() => createApp(db, A.pat, file, { brief })).details).toMatchObject({ issues: [{ message: 'file is not available in this version' }] });

    const { appId, seq } = createApp(db, A.pat, spec, { brief });
    expect(seq).toBe(1);
    const d = describeApp(db, A.pat, appId);
    expect(d.brief).toEqual(brief);
    expect((d.spec as any).entities[0].actions[0]).toMatchObject({ key: 'log_day', id: expect.stringMatching(/^a_/) });
    expect(db.prepare("SELECT kind, count(*) AS n FROM app_element WHERE app_id = ? GROUP BY kind ORDER BY kind").all(appId)).toEqual([
      { kind: 'action', n: 7 }, { kind: 'entity', n: 2 }, { kind: 'field', n: 10 }, { kind: 'view', n: 2 }]);
  });

  it('an update keeps the stored Brief and is stopped only by a contradiction or a new open question', async () => {
    const { db, appId, A } = await world();
    const { spec, brief } = fixture();
    const stored = (describeApp(db, A.pat, appId).spec as any);
    // A change that touches nothing the Brief points to goes through without a Brief.
    const renamed = structuredClone(stored); renamed.name = 'Habits'; renamed.entities[0].fields[1].label = 'Goal';
    expect(updateSpec(db, A.pat, appId, 1, renamed)).toMatchObject({ seq: 2, summary: { metadata: ['name'] } });
    expect(describeApp(db, A.pat, appId).brief).toEqual(brief);

    // Removing the uncheck removes what an activity points to and raises "undo-missing".
    const oneWay = structuredClone(renamed);
    delete oneWay.views[0].blocks[0].leading.on.uncheck;
    oneWay.entities[0].actions = oneWay.entities[0].actions.filter((a: any) => a.key !== 'unlog_day');
    const stop = thrown(() => updateSpec(db, A.pat, appId, 2, oneWay));
    expect(stop).toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringMatching(/does not fit the Brief stored with the App \(2 problems\).*send an updated "brief"/) });
    expect((stop.details as any).briefIssues.map((i: any) => i.path)).toEqual(['/activities/1/action', '/decisions']);
    expect(describeApp(db, A.pat, appId).seq).toBe(2);

    // With an updated Brief the same change is saved, and the new version carries the new Brief.
    const next = structuredClone(brief); next.activities.splice(1, 1); next.decisions.push({ question: 'undo-missing', answer: 'permanent', by: 'agent' });
    expect(updateSpec(db, A.pat, appId, 2, oneWay, { brief: next })).toMatchObject({ seq: 3, summary: { removed: ['action:habit.unlog_day'] } });
    expect(describeApp(db, A.pat, appId).brief).toEqual(next);
    // A Brief that is sent must be complete.
    const partial = structuredClone(next); delete partial.answers.people;
    expect(thrown(() => updateSpec(db, A.pat, appId, 3, oneWay, { brief: partial })).message).toMatch(/The new Brief is not complete/);

    // Restoring a version brings back the Brief it was saved with; the version list is unchanged in shape.
    expect(restoreVersion(db, A.pat, appId, 1, 3)).toMatchObject({ seq: 4, summary: { added: ['action:habit.unlog_day'] } });
    const d = describeApp(db, A.pat, appId);
    expect(d.brief).toEqual(brief);
    expect((d.spec as any).name).toBe(spec.name);
    expect(listVersions(db, A.pat, appId).map((v) => v.seq)).toEqual([4, 3, 2, 1]);
    // Editors may change the Spec; Contributors may not.
    expect(() => updateSpec(db, A.con, appId, 4, renamed)).toThrow(code('FORBIDDEN'));
  });

  it('spec_validate returns issues, advice, questions and Brief issues', async () => {
    const { db } = await world();
    const { spec, brief } = fixture();
    const ok = validateDraft(db, spec, { brief }) as any;
    expect(ok).toMatchObject({ ok: true, briefIssues: [] });
    expect(ok.advice.map((a: any) => a.path)).toEqual(expect.arrayContaining(['/entities/0/actions/2']));
    expect(ok.questions.every((q: any) => q.key === 'tracked-per-person' && q.decided === true)).toBe(true);
    const noBrief = validateDraft(db, spec) as any;
    expect(noBrief).not.toHaveProperty('briefIssues');
    expect(noBrief.questions.some((q: any) => q.decided)).toBe(false);
    const weak = structuredClone(brief); weak.decisions = [];
    expect((validateDraft(db, spec, { brief: weak }) as any).briefIssues.map((i: any) => i.path)).toEqual(['/decisions']);
    const bad = structuredClone(spec); bad.views[0].blocks[0].leading.on.check = 'nope';
    expect(validateDraft(db, bad)).toMatchObject({ ok: false, issues: [{ path: '/views/0/blocks/0/leading/on/check' }] });
  });

  it('describe with expand returns the derived defaults and one line per Control', async () => {
    const { db, A } = await world();
    const bare = habitRecipe((spec, brief) => {
      delete spec.views;
      brief.activities = [{ text: 'Add a habit', view: 'habit', create: 'habit' }];
      brief.decisions = [{ question: 'empty-numbers', answer: 'none', by: 'agent' }];
    });
    const plain = createApp(db, A.pat, bare.spec, { brief: bare.brief });
    const d = describeApp(db, A.pat, plain.appId, { expand: true }) as any;
    expect(d.spec.views).toBeUndefined(); // the stored Spec is not expanded
    expect(d.expanded.derived).toEqual(['/views', '/entities/0/detail', '/entities/1/detail', '/entities/1/form', '/views/0/blocks/0/fields']);
    expect(d.expanded.spec.views).toEqual([{ key: 'habit', label: 'Habit', blocks: [{ type: 'list', entity: 'habit', create: true, refine: true, fields: ['target', 'active', 'week_count'] }] }]);
    expect(d.controls).toEqual([]);
    expect(describeApp(db, A.pat, plain.appId)).not.toHaveProperty('expanded');
    // A default View is a View: the Block route serves it under the Entity Key.
    createRecords(db, A.pat, plain.appId, 'habit', [{ values: { name: 'Run' } }]);
    expect(queryBlock(db, A.pat, plain.appId, { view: 'habit', block: '/blocks/0' })).toMatchObject({ records: [{ values: { name: 'Run', week_count: 0 } }], can: { create: true } });
    // A default View may be refined: the person's own order is accepted there.
    expect(queryBlock(db, A.pat, plain.appId, { view: 'habit', block: '/blocks/0', sort: [{ field: 'name', direction: 'desc' }], drop: [] }).records).toHaveLength(1);

    const w = await world();
    const lines = (describeApp(w.db, w.A.vi, w.appId, { expand: true }) as any).controls;
    expect(lines.map((l: any) => l.path)).toEqual(['/views/0/blocks/0/leading', '/views/0/blocks/0/supporting/0', '/views/0/blocks/0/supporting/1', '/views/1/blocks/0/trailing']);
    expect(lines[0].line).toMatch(/^Check on Habit in View "Today": check runs "Done" \(log_day\), which creates a Completion/);
  });
});

describe('Rollup Fields and aggregates', () => {
  it('record reads return count Rollup Fields like any Field, per reader', async () => {
    const { db, appId, A, today, habit, run } = await world();
    const h = habit('Run', { start: addDays(today, -1) }), other = habit('Read');
    expect(getRecord(db, A.pat, appId, h).values).toMatchObject({ name: 'Run', target: 7, week_count: 0, total: 0, since_start: 0, reached: false });
    run(A.pat, 'log_day', h, { day: today });
    run(A.con, 'log_day', h, { day: today });
    run(A.con, 'log_day', h, { day: addDays(today, -3) });
    // week_count is per person (its where has $createdBy = current person); total counts everyone's.
    expect(getRecord(db, A.pat, appId, h).values).toMatchObject({ week_count: 1, total: 3, since_start: 2 });
    const page = queryRecords(db, A.con, appId, { entity: 'habit', sort: [{ field: 'name' }] });
    expect(page.records.map((r) => [r.values.name, r.values.total, r.values.since_start])).toEqual([['Read', 0, 0], ['Run', 3, 2]]);
    expect(getRecord(db, A.vi, appId, h).values).toMatchObject({ week_count: 0, total: 3 });
    // An empty `this` Field matches no Record: "Read" has no start.
    expect(getRecord(db, A.pat, appId, other).values.since_start).toBe(0);
    // Write results carry them too, and they are read-only.
    expect(updateRecord(db, A.pat, appId, h, { target: 3 }).values).toMatchObject({ target: 3, total: 3, reached: true });
    expect(thrown(() => updateRecord(db, A.pat, appId, h, { total: 9 })).message).toMatch(/"total" is a Rollup Field and read-only/);
    // Records in Trash never count.
    const mine = queryRecords(db, A.pat, appId, { entity: 'entry', filter: { field: '$createdBy', op: 'eq', value: { currentPerson: true } } }).records;
    deleteRecords(db, A.pat, appId, mine.map((r) => r.id));
    expect(getRecord(db, A.pat, appId, h).values).toMatchObject({ week_count: 0, total: 2 });
  });

  it('Rollup Fields filter and sort; their Entity pages at most 50 Records', async () => {
    const { db, appId, A } = await world();
    expect(queryRecords(db, A.pat, appId, { entity: 'habit', filter: { and: [{ field: 'total', op: 'gt', value: 0 }] } }).records).toEqual([]);
    expect(queryRecords(db, A.pat, appId, { entity: 'habit', sort: [{ field: 'week_count' }] }).records).toEqual([]);
    expect(thrown(() => queryRecords(db, A.pat, appId, { entity: 'habit', limit: 51 })).message).toMatch(/limit must be an integer from 1 to 50: "habit" has Rollup Fields/);
    expect(queryRecords(db, A.pat, appId, { entity: 'habit', limit: BUDGETS.rowsPerPageWithAggregates }).records).toEqual([]);
    // An Entity without Rollup Fields pages up to 200 Records.
    expect(queryRecords(db, A.pat, appId, { entity: 'entry', limit: 200 }).records).toEqual([]);
    expect(thrown(() => queryRecords(db, A.pat, appId, { entity: 'entry', limit: 201 })).message).toBe('limit must be an integer from 1 to 200');
  });

  it('each aggregate is one grouped query for the whole page, never one per row', async () => {
    const { db, appId, A, today, habit, run, block } = await world();
    const ids = Array.from({ length: 12 }, (_, i) => habit(`H${String(i).padStart(2, '0')}`));
    for (const id of ids.slice(0, 5)) run(A.pat, 'log_day', id, { day: today });
    const counted = (fn: () => unknown) => {
      const seen: string[] = [], prepare = db.prepare.bind(db);
      db.prepare = ((sql: string) => { if (/count\(\*\) AS n FROM \(SELECT p.id AS id FROM record p JOIN record r/.test(sql)) seen.push(sql); return prepare(sql); }) as typeof db.prepare;
      try { fn(); } finally { db.prepare = prepare; }
      return seen.length;
    };
    // habit has four Rollup Fields with one count each.
    expect(counted(() => queryRecords(db, A.pat, appId, { entity: 'habit' }))).toBe(4);
    expect(counted(() => getRecord(db, A.pat, appId, ids[0]!))).toBe(4);
    // The Block adds two inline counts (the check and the progress) to the four Rollup Fields, for 12 rows.
    let out: ReturnType<typeof block> | undefined;
    expect(counted(() => { out = block(A.pat, { day: today }); })).toBe(6);
    expect(out!.rows!.filter((r) => r.leading!.state === true)).toHaveLength(5);
  });

  it("a Contributor never observes another person's Private Record through a count, a Control state or a Rollup Field", async () => {
    const { db, appId, A, today, habit, block } = await world();
    const h = habit('Run', { start: addDays(today, -7) });
    const secret = createRecords(db, A.con, appId, 'entry', [{ values: { habit: h, day: today }, visibility: 'private' }])[0]!;
    const seen = (who: Actor) => {
      const v = getRecord(db, who, appId, h).values;
      const q = queryRecords(db, who, appId, { entity: 'habit' }).records[0]!.values;
      const row = block(who, { day: today }).rows![0]!;
      expect([q.total, q.since_start, q.reached]).toEqual([v.total, v.since_start, v.reached]);
      return { total: v.total, since: v.since_start, progress: row.supporting![1]!.state, entries: queryRecords(db, who, appId, { entity: 'entry' }).records.length };
    };
    // The creator and the Owner see it; another Contributor, an Editor and a Viewer do not, anywhere.
    expect(seen(A.con)).toEqual({ total: 1, since: 1, progress: 1, entries: 1 });
    expect(seen(A.pat)).toEqual({ total: 1, since: 1, progress: 1, entries: 1 });
    for (const who of [A.kim, A.ed, A.vi]) expect(seen(who)).toEqual({ total: 0, since: 0, progress: 0, entries: 0 });
    expect(() => getRecord(db, A.kim, appId, secret.id)).toThrow(code('NOT_FOUND'));
    // The same through an Agent Grant of that person.
    expect(getRecord(db, agentOf('kim', 'read'), appId, h).values.total).toBe(0);
    // An Action of someone who cannot see it does not touch it: kim clears "all" completions and the private one stays.
    createRecords(db, A.kim, appId, 'entry', [{ values: { habit: h, day: today } }]);
    runAction(db, A.kim, appId, { entity: 'habit', action: 'clear_all', recordId: h });
    expect(seen(A.con)).toMatchObject({ total: 1, entries: 1 });
    expect(seen(A.kim)).toMatchObject({ total: 0, entries: 0 });
    // Shared again: everyone counts it.
    db.prepare("UPDATE record SET visibility = 'shared' WHERE id = ?").run(secret.id);
    expect(seen(A.kim)).toMatchObject({ total: 1, progress: 1 });
  });

  it('sum, avg, min, max and streak: exact decimals, empty sets, visibility, and one query per aggregate for a page', async () => {
    const spec = habitRecipe((sp, br) => {
      const [habit, entry] = sp.entities;
      entry.allowPrivate = true;
      entry.fields.push({ key: 'minutes', label: 'Minutes', type: 'number' }, { key: 'cost', label: 'Cost', type: 'decimal', scale: 2 });
      habit.fields.push(
        { key: 'minutes', label: 'Minutes', type: 'rollup', resultType: 'number', expression: { agg: 'sum', from: 'entry', via: 'habit', field: 'minutes' } },
        { key: 'cost', label: 'Average cost', type: 'rollup', resultType: 'decimal', scale: 2, expression: { agg: 'avg', from: 'entry', via: 'habit', field: 'cost' } },
        { key: 'first', label: 'First', type: 'rollup', resultType: 'date', expression: { agg: 'min', from: 'entry', via: 'habit', field: 'day' } },
        { key: 'streak', label: 'Streak', type: 'rollup', resultType: 'number', expression: { streak: { from: 'entry', via: 'habit', dateField: 'day', period: 'day', atLeast: 1 } } },
      );
      br.decisions = [{ question: 'tracked-per-person', answer: 'shared', by: 'agent' }];
    });
    const { db, appId, A, today, habit } = await world(spec);
    const h = habit('Run'), idle = habit('Idle');
    const log = (who: Actor, day: string, values: object = {}, visibility?: 'private') => createRecords(db, who, appId, 'entry', [{ values: { habit: h, day, ...values }, ...(visibility && { visibility }) }]);
    // Yesterday and the two days before: a streak of 3 while today is still open; a gap before that ends it.
    for (const [n, cost] of [[1, '0.10'], [2, '0.20'], [3, '1.00']] as const) log(A.pat, addDays(today, -n), { minutes: n * 10, cost });
    log(A.pat, addDays(today, -5), { minutes: 5 });
    const values = (who: Actor) => getRecord(db, who, appId, h).values;
    expect(values(A.pat)).toMatchObject({ minutes: 65, cost: '0.433333', first: addDays(today, -5), streak: 3 });
    // Today counts as soon as it has an entry.
    log(A.pat, today);
    expect(values(A.pat)).toMatchObject({ streak: 4, minutes: 65 });
    // Nothing to aggregate: sum is 0, avg and min are left out, the streak is 0.
    const none = getRecord(db, A.pat, appId, idle).values;
    expect(none).toMatchObject({ minutes: 0, streak: 0 });
    expect(none).not.toHaveProperty('cost'); expect(none).not.toHaveProperty('first');
    // Someone else's Private entry never contributes for another Contributor.
    log(A.con, addDays(today, -4), { minutes: 1000 }, 'private');
    expect(values(A.con)).toMatchObject({ minutes: 1065, streak: 6 });
    expect(values(A.kim)).toMatchObject({ minutes: 65, streak: 4 });
    // A page of Records: one query per aggregate node, whatever the number of rows.
    for (let i = 0; i < 9; i++) habit(`H${i}`);
    const seen: string[] = [], prepare = db.prepare.bind(db);
    db.prepare = ((sql: string) => { if (/FROM record p JOIN record r/.test(sql)) seen.push(sql); return prepare(sql); }) as typeof db.prepare;
    try { expect(queryRecords(db, A.pat, appId, { entity: 'habit' }).records).toHaveLength(11); } finally { db.prepare = prepare; }
    // The recipe's own count Rollup Field(s) plus the four above.
    const own = spec.spec.entities[0].fields.filter((f: { type: string }) => f.type === 'rollup').length;
    expect(seen).toHaveLength(own);
    // The gate still keeps a disabled part from being saved.
    const s = fixture().spec; s.entities[0].fields[3].expression.agg = 'max';
    expect(validateSpec(s, { features: SLICE2_FEATURES, limits: DEFAULT_LIMITS }).ok).toBe(false);
  });

  it('indexes cover the Relation each aggregate counts through', async () => {
    const { db, appId } = await world();
    syncIndexes(db, appId);
    const spec = JSON.parse((db.prepare('SELECT spec FROM app_spec_version WHERE app_id = ?').get(appId) as { spec: string }).spec);
    const via = spec.entities[1].fields.find((f: any) => f.key === 'habit').id;
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE ?").all(`ix_${appId}_%`) as { name: string }[]).map((r) => r.name);
    expect(names).toContain(`ix_${appId}_${via}`);
  });
});

describe('Actions', () => {
  it('the habit check: run, state, uncheck, backfill and isolation between two people', async () => {
    const { db, appId, A, today, habit, run, block } = await world();
    const h = habit('Run'), yesterday = addDays(today, -1);
    const state = (who: Actor, day: string) => block(who, { day }).rows!.find((r) => r.id === h)!.leading!.state;
    expect(state(A.con, today)).toBe(false);
    const done = run(A.con, 'log_day', h, { day: today });
    expect(done).toMatchObject({ created: [expect.stringMatching(/^r_/)], updated: [], trashed: [], instruction: null, receipt: { id: expect.stringMatching(/^u_/) } });
    expect(presentRun(db, A.con, appId, done).created[0]).toMatchObject({ entity: 'entry', createdBy: 'con', values: { day: today, habit: { id: h, title: 'Run' } } });
    expect(state(A.con, today)).toBe(true);
    // Per person: kim has not ticked, and ticks for herself.
    expect(state(A.kim, today)).toBe(false);
    run(A.kim, 'log_day', h, { day: today });
    expect(state(A.kim, today)).toBe(true);
    // Uncheck removes only one's own completion of that day.
    expect(run(A.con, 'unlog_day', h, { day: today })).toMatchObject({ created: [], trashed: [done.created[0]] });
    expect([state(A.con, today), state(A.kim, today)]).toEqual([false, true]);
    // Backfill: the day comes from the context.
    run(A.con, 'log_day', h, { day: yesterday });
    expect([state(A.con, yesterday), state(A.con, today), state(A.kim, yesterday)]).toEqual([true, false, false]);
    // Unchecking a day with no completion changes nothing and is not an error.
    expect(run(A.con, 'unlog_day', h, { day: today })).toMatchObject({ created: [], updated: [], trashed: [], receipt: null });
    // Record History names the Action and the person.
    const events = db.prepare('SELECT kind, actor_id, action_key, action_id, run_id FROM record_event WHERE record_id = ? ORDER BY seq').all(done.created[0]!) as any[];
    expect(events).toMatchObject([{ kind: 'create', actor_id: 'con', action_key: 'log_day', run_id: done.receipt!.id }, { kind: 'delete', actor_id: 'con', action_key: 'unlog_day' }]);
    expect(events[0].action_id).toMatch(/^a_/);
    // A plain Record write carries no Action.
    expect(db.prepare('SELECT action_key, run_id FROM record_event WHERE record_id = ?').get(h)).toEqual({ action_key: null, run_id: null });
  });

  it('checks the context against the Action needs, with messages that say what to send', async () => {
    const { A, today, habit, run } = await world();
    const h = habit('Run');
    const msg = (context?: unknown, action = 'log_day', recordId: string | null = h) => thrown(() => run(A.con, action, recordId ?? undefined, context));
    expect(msg()).toMatchObject({ code: 'VALIDATION_ERROR', message: 'Action "log_day" needs a value for "day": a day written YYYY-MM-DD, for example "2026-11-12". It takes: "day" (day)' });
    expect(msg({ day: '' }).message).toMatch(/needs a value for "day"/);
    expect(msg({ day: '12/11/2026' }).message).toMatch(/"day" must be a day written YYYY-MM-DD.*Got "12\/11\/2026"/);
    expect(msg({ day: '2026-02-30' }).message).toMatch(/must be a day/);
    expect(msg({ day: today, date: today }).message).toBe('Action "log_day" has no variable "date". It takes: "day" (day)');
    expect(msg([today]).message).toMatch(/must be an object keyed by variable name/);
    expect(msg({ day: today }, 'nope').message).toMatch(/"nope" is not an Action of "habit" \(Actions: log_day, unlog_day, .*apps_describe/);
    expect(msg({ day: today }, 'log_day', null).message).toBe('Action "log_day" works on a Record of "habit". Give its id in recordId');
    expect(msg({ extra: 1 }, 'drop_last').message).toMatch(/has no variable "extra". It takes: none/);
  });

  it('runs all steps or none: a failing later step leaves nothing behind', async () => {
    const { db, appId, A, today, habit, run, entries } = await world();
    const events: string[] = [], prev = recordHooks.onChanged;
    recordHooks.onChanged = (_a, id) => { events.push(id); };
    try {
      const h = habit('Run', { target: 2 });
      events.length = 0;
      // target 2 + 5 = 7 fits; both steps are applied and both changes are announced after the commit.
      expect(run(A.con, 'log_and_raise', h, { day: today })).toMatchObject({ created: [expect.any(String)], updated: [h] });
      expect(entries()).toBe(1);
      expect(events).toHaveLength(2);
      // 7 + 5 is above the Field's maximum: the update fails, so the Record created by step 1 is rolled back too.
      events.length = 0;
      const e = thrown(() => run(A.con, 'log_and_raise', h, { day: today }));
      expect(e).toMatchObject({ code: 'VALIDATION_ERROR', message: 'Action "log_and_raise", step 2: "target": 12 is above the maximum 7' });
      expect(entries()).toBe(1);
      expect(getRecord(db, A.con, appId, h).values.target).toBe(7);
      expect(events).toEqual([]);
      expect(db.prepare('SELECT count(*) AS n FROM action_run').get()).toEqual({ n: 1 });
    } finally { recordHooks.onChanged = prev; }
  });

  it('a where target: every match up to 50, more is an error; pick latest takes one', async () => {
    const { db, appId, A, today, habit, run, entries } = await world();
    const h = habit('Run'), other = habit('Read');
    const add = (n: number, to = h) => createRecords(db, A.pat, appId, 'entry', Array.from({ length: n }, (_, i) => ({ values: { habit: to, day: addDays(today, -i) } })));
    add(3); add(2, other);
    const last = createRecords(db, A.pat, appId, 'entry', [{ values: { habit: h, day: addDays(today, -9) } }])[0]!.id;
    // pick latest: only the most recently created match, whatever its day.
    expect(run(A.pat, 'drop_last', h)).toMatchObject({ trashed: [last] });
    expect(entries()).toBe(5);
    // clear_all creates one and trashes every completion of this habit (the new one included); the other habit's stay.
    const cleared = run(A.pat, 'clear_all', h);
    expect(cleared.trashed).toHaveLength(4);
    expect(cleared.created).toEqual([]); // created and trashed in the same run: it is in Trash now
    expect(entries()).toBe(2);
    // 50 matches (49 + the one the Action creates) is the limit; one more is an error and nothing changes.
    add(49);
    expect(run(A.pat, 'clear_all', h).trashed).toHaveLength(BUDGETS.recordsPerWhereTarget);
    add(50);
    const e = thrown(() => run(A.pat, 'clear_all', h));
    expect(e).toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringMatching(/^Action "clear_all", step 2: The "where" matches more than 50 Records of "entry".*Nothing was changed/) });
    expect(entries()).toBe(52);
    // pick is not bound by the limit: it changes one Record.
    expect(run(A.pat, 'drop_last', h).trashed).toHaveLength(1);
  });

  it('grants nothing: Viewer, read-only Agent Grant, invisible and foreign Records', async () => {
    const { db, appId, A, today, habit, run, entries } = await world();
    const h = habit('Run');
    // A Viewer may not create or change Records, so no data step runs; a step-free Action is allowed.
    expect(thrown(() => run(A.vi, 'log_day', h, { day: today }))).toMatchObject({ code: 'FORBIDDEN', message: 'Not allowed: record.create' });
    expect(thrown(() => run(A.vi, 'unlog_day', h, { day: today }))).toMatchObject({ code: 'FORBIDDEN', message: 'Not allowed: record.write' });
    expect(run(A.vi, 'look', h)).toEqual({ subjectId: h, created: [], updated: [], trashed: [], instruction: { open: 'detail', recordId: h }, receipt: null });
    // The Agent Grant caps the role: a read Grant of the Owner cannot run a data Action; read+write can, without a receipt.
    expect(() => run(agentOf('pat', 'read'), 'log_day', h, { day: today })).toThrow(code('FORBIDDEN'));
    expect(run(agentOf('pat', 'read+write'), 'log_day', h, { day: today })).toMatchObject({ created: [expect.any(String)], receipt: null });
    expect(entries()).toBe(1);
    // Not a member: the App is NOT_FOUND. Unknown Entity, missing, trashed, foreign and invisible Records: NOT_FOUND.
    expect(() => run(A.out, 'log_day', h, { day: today })).toThrow(code('NOT_FOUND'));
    expect(() => runAction(db, A.con, appId, { entity: 'nope', action: 'log_day', recordId: h })).toThrow(code('NOT_FOUND'));
    expect(() => run(A.con, 'log_day', 'r_missing', { day: today })).toThrow(code('NOT_FOUND'));
    const entry = queryRecords(db, A.pat, appId, { entity: 'entry' }).records[0]!.id;
    expect(() => run(A.con, 'log_day', entry, { day: today })).toThrow(code('NOT_FOUND'));
    const gone = habit('Gone'); deleteRecords(db, A.pat, appId, [gone]);
    expect(() => run(A.con, 'log_day', gone, { day: today })).toThrow(code('NOT_FOUND'));
    // The Owner sees con's Private completion but may not change it: the whole run fails, and its first step is undone.
    createRecords(db, A.con, appId, 'entry', [{ values: { habit: h, day: today }, visibility: 'private' }]);
    const before = entries();
    expect(thrown(() => run(A.pat, 'clear_all', h))).toMatchObject({ code: 'FORBIDDEN', message: 'Not allowed to change this Record' });
    expect(entries()).toBe(before);
    // Permissions are checked before anything runs, also when no Record would match.
    expect(() => run(A.vi, 'drop_last', habit('Empty'))).toThrow(code('FORBIDDEN'));
  });

  it('update steps change this Record, clear with null, and return navigate as an instruction', async () => {
    const { db, appId, A, today, habit, run } = await world();
    const h = habit('Run', { start: today });
    expect(run(A.con, 'pause', h)).toMatchObject({ updated: [h], created: [], trashed: [], instruction: { navigate: 'habits' } });
    const v = getRecord(db, A.con, appId, h).values;
    expect(v.active).toBe(false);
    expect(v).not.toHaveProperty('start');
    // Running it again changes nothing: no History event, no receipt.
    expect(run(A.con, 'pause', h)).toMatchObject({ updated: [], receipt: null, instruction: { navigate: 'habits' } });
    expect(db.prepare("SELECT count(*) AS n FROM record_event WHERE record_id = ? AND kind = 'update'").get(h)).toEqual({ n: 1 });
  });

  it('undo: within 60 seconds, by the same person, only if nothing changed since', async () => {
    const { db, appId, A, today, habit, run, entries } = await world();
    const h = habit('Run', { start: today });
    // Undo a create: the Record moves to Trash.
    const logged = run(A.con, 'log_day', h, { day: today });
    expect(() => undoAction(db, A.kim, appId, logged.receipt!.id)).toThrow(code('NOT_FOUND'));
    expect(() => undoAction(db, agentOf('con'), appId, logged.receipt!.id)).toThrow(code('FORBIDDEN'));
    expect(() => undoAction(db, A.con, appId, 'u_missing')).toThrow(code('NOT_FOUND'));
    expect(undoAction(db, A.con, appId, logged.receipt!.id)).toEqual({ recordIds: logged.created });
    expect(entries()).toBe(0);
    expect(thrown(() => undoAction(db, A.con, appId, logged.receipt!.id))).toMatchObject({ code: 'CONFLICT', message: 'This Action run was already undone' });
    // The undo is in Record History, with the Action Key.
    expect(db.prepare('SELECT kind, action_key, run_id FROM record_event WHERE record_id = ? ORDER BY seq').all(logged.created[0]!)).toEqual([
      { kind: 'create', action_key: 'log_day', run_id: logged.receipt!.id }, { kind: 'delete', action_key: 'log_day', run_id: null }]);

    // Undo a trash: the Record comes back.
    const again = run(A.con, 'log_day', h, { day: today });
    const unlogged = run(A.con, 'unlog_day', h, { day: today });
    undoAction(db, A.con, appId, unlogged.receipt!.id);
    expect(entries()).toBe(1);
    // Undo an update: the values before come back, a cleared one included.
    const paused = run(A.con, 'pause', h);
    undoAction(db, A.con, appId, paused.receipt!.id);
    expect(getRecord(db, A.con, appId, h).values).toMatchObject({ active: true, start: today });

    // Conflict: a touched Record changed after the run.
    const p2 = run(A.con, 'pause', h);
    updateRecord(db, A.pat, appId, h, { name: 'Run far' });
    expect(thrown(() => undoAction(db, A.con, appId, p2.receipt!.id))).toMatchObject({ code: 'CONFLICT', message: expect.stringMatching(/was changed again afterwards.*Nothing was changed/) });
    expect(getRecord(db, A.con, appId, h).values).toMatchObject({ active: false, name: 'Run far' });
    // Conflict: the creation is no longer undoable once the Record is in Trash by other means.
    deleteRecords(db, A.con, appId, again.created);
    expect(() => undoAction(db, A.con, appId, again.receipt!.id)).toThrow(code('CONFLICT'));
    // Conflict: too late.
    const late = run(A.con, 'log_day', h, { day: addDays(today, -1) });
    db.prepare('UPDATE action_run SET created_at = ? WHERE id = ?').run(new Date(Date.now() - UNDO_MS - 1000).toISOString(), late.receipt!.id);
    expect(thrown(() => undoAction(db, A.con, appId, late.receipt!.id))).toMatchObject({ code: 'CONFLICT', message: expect.stringMatching(/60 seconds/) });
    expect(entries()).toBe(1);
    // Conflict: the App Spec changed in between.
    const fresh = run(A.con, 'log_day', h, { day: addDays(today, -2) });
    const spec = describeApp(db, A.pat, appId).spec as any; spec.description = 'changed';
    updateSpec(db, A.pat, appId, 1, spec);
    expect(thrown(() => undoAction(db, A.con, appId, fresh.receipt!.id)).message).toMatch(/The App Spec changed after this Action ran/);
    // A multi-step run is undone as a whole.
    const h2 = habit('Read', { target: 1 });
    const both = run(A.con, 'log_and_raise', h2, { day: today });
    undoAction(db, A.con, appId, both.receipt!.id);
    expect(getRecord(db, A.con, appId, h2).values).toMatchObject({ target: 1, total: 0 });
    // A role that was lost since cannot undo.
    const mine = run(A.kim, 'log_day', h2, { day: today });
    setMember(db, A.pat, appId, 'kim', 'viewer');
    expect(() => undoAction(db, A.kim, appId, mine.receipt!.id)).toThrow(code('FORBIDDEN'));
  });
});

describe('Block evaluation', () => {
  it('advertises permissions for swipe-only Actions and describes them after the Brief accepts the menu route', async () => {
    const draft = habitRecipe((spec) => {
      const block = spec.views[0].blocks[0];
      delete block.leading;
      block.swipe = { start: [{ action: 'log_day', full: true, tone: 'success' }], end: [{ action: 'unlog_day', tone: 'danger' }] };
    });
    const { db, appId, A, habit, block, today } = await world(draft);
    habit('Run');
    expect(block(A.con, { day: today }).can.actions).toEqual({ log_day: true, unlog_day: true });
    expect(block(A.vi, { day: today }).can.actions).toEqual({ log_day: false, unlog_day: false });
    expect(block(agentOf('pat', 'read'), { day: today }).can.actions).toEqual({ log_day: false, unlog_day: false });
    const expanded = describeApp(db, A.pat, appId, { expand: true });
    expect(expanded.controls).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: '/views/0/blocks/0/swipe/start/0', line: expect.stringMatching(/full swipe or tap.*creates a Completion/) }),
      expect.objectContaining({ path: '/views/0/blocks/0/swipe/end/0', line: expect.stringMatching(/reveal and tap.*Trash/) }),
    ]));
  });

  it('returns the page with row parts, emphasis, variables and what the person may do', async () => {
    const { db, appId, A, today, habit, run, block } = await world();
    const run1 = habit('Run', { target: 1 }), read = habit('Read');
    createRecords(db, A.pat, appId, 'habit', [{ values: { name: 'Paused', active: false } }]);
    run(A.con, 'log_day', run1, { day: today });
    const out = block(A.con, { day: today });
    expect(out).toMatchObject({ seq: 1, variables: { day: today }, block: { visible: true, emphasis: 'neutral' }, nextCursor: null,
      can: { create: true, actions: { log_day: true, unlog_day: true } } });
    // The Block's own filter (active = true) and no sort: creation order.
    expect(out.records!.map((r) => r.id)).toEqual([run1, read]);
    expect(out.rows).toEqual([
      { id: run1, editable: true, emphasis: 'success', leading: { visible: true, emphasis: 'neutral', state: true },
        supporting: [{ visible: true, emphasis: 'neutral', state: 1, target: 1 }, { visible: true, emphasis: 'neutral', state: 1, target: 1 }] },
      { id: read, editable: true, emphasis: 'neutral', leading: { visible: true, emphasis: 'neutral', state: false },
        supporting: [{ visible: true, emphasis: 'neutral', state: 0, target: 7 }, { visible: true, emphasis: 'neutral', state: 0, target: 7 }] },
    ]);
    // A Viewer sees the states but may not operate the Controls.
    expect(block(A.vi, { day: today })).toMatchObject({ can: { create: false, actions: { log_day: false, unlog_day: false } }, rows: [{ editable: false }, { editable: false }] });
    expect(block(agentOf('pat', 'read'), { day: today }).can).toEqual({ create: false, actions: { log_day: false, unlog_day: false } });
    // A variable that is left out starts as its default: today.
    expect(block(A.con).variables).toEqual({ day: today });
    expect(block(A.con, { day: addDays(today, -1) }).rows![0]!.leading!.state).toBe(false);
    // The other View: a Control bound to a Field reads that Field; sorted by name.
    const habits = queryBlock(db, A.con, appId, { view: 'habits', block: '/blocks/0' });
    expect(habits.records!.map((r) => r.values.name)).toEqual(['Paused', 'Read', 'Run']);
    expect(habits.rows!.map((r) => r.trailing)).toEqual([false, true, true].map((state) => ({ visible: true, emphasis: 'neutral', state })));
    expect(habits.can).toEqual({ create: true, actions: {} });
    // A further filter of the person narrows the Block; paging works with the Block's sort.
    expect(queryBlock(db, A.con, appId, { view: 'habits', block: '/blocks/0', filter: { field: 'name', op: 'contains', value: 'r' } }).records!.map((r) => r.values.name)).toEqual(['Read', 'Run']);
    const p1 = queryBlock(db, A.con, appId, { view: 'habits', block: '/blocks/0', limit: 2 });
    const p2 = queryBlock(db, A.con, appId, { view: 'habits', block: '/blocks/0', limit: 2, cursor: p1.nextCursor! });
    expect([p1.rows!.length, p2.records!.map((r) => r.values.name), p2.nextCursor]).toEqual([2, ['Run'], null]);
  });

  it('rejects what it cannot evaluate with a message that says what to send', async () => {
    const { db, appId, A, today, block } = await world();
    const bad = (input: object) => thrown(() => queryBlock(db, A.con, appId, { view: 'today', block: '/blocks/0', ...input }));
    expect(bad({ view: 'nope' }).message).toBe('"nope" is not a View of this App (Views: today, habits)');
    expect(bad({ block: '/blocks/9' }).message).toMatch(/View "today" has no Block at "\/blocks\/9"/);
    expect(bad({ variables: { when: today } }).message).toBe('View "today" has no variable "when". It takes: "day" (day)');
    expect(bad({ variables: { day: 'tomorrow' } }).message).toMatch(/"day" must be a day written YYYY-MM-DD/);
    expect(bad({ limit: 51 }).message).toMatch(/limit must be an integer from 1 to 50/);
    expect(bad({ filter: { field: 'total', op: 'eq', value: 'invalid' } }).message).toMatch(/number/);
    expect(() => block(A.out)).toThrow(code('NOT_FOUND'));
  });

  /** Adds a View with a selected Record and stand-alone Controls, and a View whose Blocks filter by every kind of variable. */
  const wide = () => {
    const r = richHabit(), { spec, brief } = r, habit = spec.entities[0];
    habit.fields.push({ key: 'parent', label: 'Parent', type: 'relation', target: 'habit' },
      { key: 'own_parent', label: 'Own parent', type: 'rollup', resultType: 'number',
        expression: { agg: 'count', from: 'entry', via: 'habit', where: { field: 'habit', op: 'eq', value: { this: 'parent' } } } });
    habit.actions.push({ key: 'go', label: 'Go', steps: [{ navigate: 'habits' }] }, { key: 'archive', label: 'Archive', steps: [{ trash: 'habit' }] });
    spec.views.push(
      { key: 'manage', label: 'Manage', variables: [{ name: 'sel', type: 'record', entity: 'habit' }], blocks: [
        { type: 'heading', text: 'Pick a habit', visibleWhen: { fn: 'isEmpty', args: [{ var: 'view.sel' }] } },
        { type: 'list', entity: 'habit', select: 'sel' },
        { type: 'control', control: 'button', entity: 'habit', record: 'sel', label: 'Pause', on: { press: 'pause' }, visibleWhen: { field: 'active' },
          emphasis: [{ when: { fn: 'gt', args: [{ agg: 'count', from: 'entry', via: 'habit' }, { value: 0 }] }, use: 'warning' }] },
        { type: 'control', control: 'button', entity: 'habit', on: { press: 'go' } }] },
      { key: 'log', label: 'Log', variables: [{ name: 'd', type: 'day' }, { name: 'span', type: 'period', unit: 'week' }, { name: 'who', type: 'person' }, { name: 'q', type: 'text' }], blocks: [
        { type: 'table', entity: 'entry', filter: { field: '$createdAt', op: 'eq', value: { var: 'view.d' } } },
        { type: 'table', entity: 'entry', filter: { and: [{ field: 'day', op: 'eq', value: { var: 'view.span' } }, { field: '$createdBy', op: 'eq', value: { var: 'view.who' } }] } },
        { type: 'list', entity: 'habit', filter: { field: 'name', op: 'contains', value: { var: 'view.q' } } }] });
    brief.activities.push({ text: 'Look at the log', view: 'log' });
    return r;
  };

  it('a stand-alone Control works on the selected Record, or on none', async () => {
    const { db, appId, A, today, habit, run } = await world(wide());
    const h = habit('Run');
    const at = (block: string, who: Actor, variables?: unknown) => queryBlock(db, who, appId, { view: 'manage', block, variables });
    expect(at('/blocks/2', A.con, { sel: h })).toMatchObject({ variables: { sel: h }, control: { recordId: h, editable: true }, block: { visible: true, emphasis: 'neutral' }, can: { actions: { pause: true } } });
    expect(at('/blocks/2', A.con, { sel: h })).not.toHaveProperty('records');
    expect(at('/blocks/2', A.con, { sel: h }).control?.record).toMatchObject({ id: h, values: { name: 'Run' } });
    run(A.kim, 'log_day', h, { day: today });
    expect(at('/blocks/2', A.con, { sel: h }).block).toEqual({ visible: true, emphasis: 'warning' });
    run(A.con, 'pause', h);
    expect(at('/blocks/2', A.con, { sel: h }).block.visible).toBe(false);
    // Nothing selected: no Record, so an expression that reads one is empty and the Control is hidden.
    expect(at('/blocks/2', A.con)).toMatchObject({ variables: { sel: null }, control: { recordId: null, editable: false }, block: { visible: false, emphasis: 'neutral' } });
    expect(at('/blocks/2', A.vi, { sel: h })).toMatchObject({ control: { recordId: h, editable: false }, can: { actions: { pause: false } } });
    // A Block with no Records: only its own presentation, evaluated with the View Variables.
    expect(at('/blocks/0', A.con)).toMatchObject({ block: { visible: true, emphasis: 'neutral' } });
    expect(at('/blocks/0', A.con, { sel: h }).block.visible).toBe(false);
    // A Control with no Record; its Action has no data step, so a Viewer may run it too.
    expect(at('/blocks/3', A.vi)).toMatchObject({ control: { recordId: null, editable: false }, block: { visible: true }, can: { actions: { go: true } } });
    expect(run(A.vi, 'go')).toMatchObject({ instruction: { navigate: 'habits' }, receipt: null });
    // A selection the person cannot see, or that is not a habit, is refused with one message.
    const entry = queryRecords(db, A.pat, appId, { entity: 'entry' }).records[0]!.id;
    for (const sel of [entry, 'r_missing', 7]) expect(thrown(() => at('/blocks/2', A.con, { sel })).message).toMatch(/"sel" must be a Record id\. .* is not a Record of "habit" you can see/);
  });

  it('Block filters bind day, period, person and text variables; an unset one does not restrict', async () => {
    const { db, appId, A, today, habit, run } = await world(wide());
    const h = habit('Run'); habit('Read');
    run(A.con, 'log_day', h, { day: today });
    run(A.con, 'log_day', h, { day: addDays(today, -8) });
    run(A.kim, 'log_day', h, { day: today });
    const days = (block: string, who: Actor, variables?: unknown) => queryBlock(db, who, appId, { view: 'log', block, variables }).records!.map((r) => r.values.day ?? r.values.name);
    // A day against a date-time: everything created during that local day.
    expect(days('/blocks/0', A.con, { d: today })).toHaveLength(3);
    expect(days('/blocks/0', A.con, { d: addDays(today, -1) })).toEqual([]);
    expect(days('/blocks/0', A.con)).toHaveLength(3); // d starts as today
    // A period is a range of days, end excluded; it starts as the current week, and the person as the current person.
    const used = queryBlock(db, A.con, appId, { view: 'log', block: '/blocks/1' });
    expect(used.variables).toMatchObject({ who: 'con', q: null, d: today });
    expect((used.variables.span as { start: string; end: string }).start <= today && today < (used.variables.span as { end: string }).end).toBe(true);
    expect(days('/blocks/1', A.con)).toEqual([today]);
    expect(days('/blocks/1', A.con, { who: 'kim' })).toEqual([today]);
    expect(days('/blocks/1', A.con, { span: { start: addDays(today, -8), end: addDays(today, -7) } })).toEqual([addDays(today, -8)]);
    expect(days('/blocks/1', A.con, { span: { start: addDays(today, -7), end: today } })).toEqual([]);
    expect(thrown(() => days('/blocks/1', A.con, { span: { start: today, end: today } })).message).toMatch(/"span" must be a range of days/);
    expect(thrown(() => days('/blocks/1', A.con, { who: 'out' })).message).toMatch(/is not a member of this App/);
    // Text: an empty search box does not restrict; a typed one does.
    expect(days('/blocks/2', A.con)).toEqual(['Run', 'Read']);
    expect(days('/blocks/2', A.con, { q: 'ea' })).toEqual(['Read']);
  });

  it('a count may compare a Relation with a Relation of its own Record, and a retry tolerates a Record the run trashed', async () => {
    const { db, appId, A, today, habit, run } = await world(wide());
    const h = habit('Run'), other = habit('Read');
    run(A.con, 'log_day', h, { day: today });
    const own = () => getRecord(db, A.con, appId, h).values.own_parent;
    expect(own()).toBe(0); // no parent: an empty `this` Field matches nothing
    updateRecord(db, A.pat, appId, h, { parent: other });
    expect(own()).toBe(0);
    updateRecord(db, A.pat, appId, h, { parent: h });
    expect(own()).toBe(1);
    // The Action moves its own Record to Trash; the checks of an idempotent retry still pass for the person who can see it.
    expect(run(A.con, 'archive', other)).toMatchObject({ trashed: [other] });
    expect(() => authorizeAction(db, A.con, appId, { entity: 'habit', action: 'archive', recordId: other })).not.toThrow();
    expect(() => authorizeAction(db, A.out, appId, { entity: 'habit', action: 'archive', recordId: other })).toThrow(code('NOT_FOUND'));
    expect(() => authorizeAction(db, A.con, appId, { entity: 'habit', action: 'archive', recordId: 'r_missing' })).toThrow(code('NOT_FOUND'));
    expect(() => run(A.con, 'archive', other)).toThrow(code('NOT_FOUND'));
  });
});

it('presents the Action subject separately, refreshed per reader and omitted after losing visibility or going to Trash', async () => {
  const { db, appId, A, today, habit, run } = await world();
  const h = habit('Run');
  const done = run(A.con, 'log_day', h, { day: today });
  expect(presentRun(db, A.con, appId, done)).toMatchObject({ subject: { id: h, values: { week_count: 1 } }, updated: [] });
  expect(presentRun(db, A.kim, appId, done).subject).toMatchObject({ id: h, values: { week_count: 0 } });
  // Re-presentation reads current Rollups, rather than a snapshot from the run.
  run(A.con, 'unlog_day', h, { day: today });
  expect(presentRun(db, A.con, appId, done).subject).toMatchObject({ id: h, values: { week_count: 0 } });
  const paused = run(A.con, 'pause', h);
  const out = presentRun(db, A.con, appId, paused);
  expect(out.subject).toEqual(out.updated[0]);
  expect(presentRun(db, A.pat, appId, { ...done, subjectId: null }).subject).toBeNull();
  db.prepare("UPDATE record SET visibility = 'private' WHERE id = ?").run(h);
  expect(presentRun(db, A.con, appId, done).subject).toBeNull();
  expect(presentRun(db, A.pat, appId, done).subject?.id).toBe(h);
  deleteRecords(db, A.pat, appId, [h]);
  expect(presentRun(db, A.pat, appId, done).subject).toBeNull();
});
