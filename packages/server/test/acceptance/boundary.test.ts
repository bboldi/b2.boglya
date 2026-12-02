import { type DatabaseSync } from 'node:sqlite';
import { BUDGETS, type AppSpec, type Expression, type SpecIssue } from '@boglya/app-spec';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { EVALUATION_LIMITS } from '../../src/domain/evaluationBudget.ts';
import { applySpecPatch, type SpecPatchOperation } from '../../src/domain/spec-patch.ts';
import { briefFor } from '../brief.ts';
import { familyPantry } from './family.ts';
import { appFrom, create, world, type Agent, type App, type World } from './helpers.ts';
import { appSnapshot, openAcceptanceDb } from './snapshot.ts';

let w: World, db: DatabaseSync, app: App, agent: Agent, retiredId: string;
const path = () => `/api/apps/${app.appId}`;

beforeAll(async () => {
  w = await world();
  agent = await w.owner.agent();
  const initial = await appFrom(agent, familyPantry());
  const spec = structuredClone(initial.spec);
  spec.entities[0]!.fields.push({ key: 'retired', label: 'Retired', type: 'text' });
  const endpoint = `/api/apps/${initial.appId}`;
  await w.owner.json(endpoint, 'PUT', { baseSeq: initial.seq, spec });
  const withRetired = await w.owner.json<App>(endpoint);
  retiredId = withRetired.spec.entities[0]!.fields.at(-1)!.id!;
  const item = await create(w.owner, initial.appId, 'Rice');
  await w.owner.json(`${endpoint}/records/${item.id}`, 'PATCH', { values: { quantity: 4, retired: 'Preserve this stored value' } });
  await agent.call('app_update_spec', { appId: initial.appId, baseSeq: withRetired.seq, patch: [{ op: 'remove', path: `/entities/0/fields/${spec.entities[0]!.fields.length - 1}` }] });
  app = await w.owner.json<App>(endpoint);
  await w.owner.json(`${path()}/settings`, 'PATCH', { values: { currency: 'HUF' }, baseSeq: app.seq, baseRevision: 1 });
  db = openAcceptanceDb(w.dataDir);
}, 30_000);
afterAll(async () => { db?.close(); await w?.close(); });

const block = '/views/0/blocks/0';
const fields = '/entities/0/fields';
const computed = (key: string, expression: unknown) => ({ key, label: key, type: 'computed', resultType: 'number', expression });
const rollup = (key: string, field: string) => ({ key, label: key, type: 'rollup', resultType: 'number', expression: { agg: 'sum', from: 'item', via: 'parent', field } });
const replace = (path: string, value: unknown): SpecPatchOperation => ({ op: 'replace', path, value });
const add = (path: string, value: unknown): SpecPatchOperation => ({ op: 'add', path, value });
const nestedExpression = Array.from({ length: BUDGETS.expressionDepth }).reduce<Expression>(
  inner => ({ fn: 'add', args: [inner, { value: 1 }] }), { value: 1 });
const wideExpression = Array.from({ length: Math.floor(Math.log2(BUDGETS.expressionNodes + 1)) }).reduce<Expression>(
  inner => ({ fn: 'add', args: [inner, structuredClone(inner)] }), { value: 1 });
// typing.ts allows five filter levels, including the condition.
const nestedFilter = Array.from({ length: 5 }).reduce<unknown>(inner => ({ not: inner }), { field: 'quantity', op: 'gt', value: 0 });

type BoundaryCase = { name: string; patch: () => SpecPatchOperation[]; issue: string | RegExp; message: RegExp; needsAppContext?: true };
const cases: BoundaryCase[] = [
  { name: 'unknown Block type', patch: () => [replace(`${block}/type`, 'unknown_block')], issue: new RegExp(`^${block}(?:/type)?$`), message: /Block/i },
  { name: 'unknown expression function', patch: () => [add(`${fields}/-`, computed('unknown', { fn: 'unknown_fn' }))], issue: /\/entities\/0\/fields\/\d+\/expression(?:\/fn)?$/, message: /must be one of/ },
  { name: 'unknown property on a Block', patch: () => [add(`${block}/markup`, '<b>markup</b>')], issue: block, message: /unknown property "markup"/ },
  { name: 'View Block references a missing Entity', patch: () => [replace(`${block}/entity`, 'missing')], issue: `${block}/entity`, message: /missing/ },
  { name: 'View Block references a missing Field', patch: () => [replace(`${block}/fields/0`, 'missing')], issue: `${block}/fields/0`, message: /missing/ },
  { name: 'Action sets a missing Field', patch: () => [add('/entities/0/actions/0/steps/0/values/missing', { value: 1 })], issue: '/entities/0/actions/0/steps/0/values/missing', message: /missing/ },
  { name: 'Relation targets a missing Entity', patch: () => [add(`${fields}/-`, { key: 'missing_relation', label: 'Missing Relation', type: 'relation', target: 'missing' })], issue: /\/entities\/0\/fields\/\d+\/target$/, message: /missing/ },
  { name: 'sibling Fields claim the same ID', patch: () => [add(`${fields}/-`, { ...app.spec.entities[0]!.fields[0], key: 'duplicate', required: false })], issue: /\/entities\/0\/fields\/\d+$/, message: /same id/ },
  { name: 'new Field claims a retired ID', patch: () => [add(`${fields}/-`, { id: retiredId, key: 'reuse', label: 'Reuse', type: 'text' })], issue: /\/entities\/0\/fields\/\d+$/, message: /never reused/, needsAppContext: true },
  { name: 'Computed Fields form a cycle', patch: () => [add(`${fields}/-`, computed('cycle_one', { field: 'cycle_two' })), add(`${fields}/-`, computed('cycle_two', { field: 'cycle_one' }))], issue: /\/entities\/0\/fields\/\d+$/, message: /cycle/ },
  { name: 'Rollup Fields form a cycle', patch: () => [
    add(`${fields}/-`, { key: 'parent', label: 'Parent', type: 'relation', target: 'item' }),
    add(`${fields}/-`, rollup('cycle_one', 'cycle_two')), add(`${fields}/-`, rollup('cycle_two', 'cycle_one')),
  ], issue: /\/entities\/0\/fields\/\d+$/, message: /Rollup Field .* cycle/ },
  { name: 'expression exceeds depth limit', patch: () => [add(`${fields}/-`, computed('deep', nestedExpression))], issue: /\/entities\/0\/fields\/\d+\/expression$/, message: /levels deep/ },
  { name: 'filter exceeds depth limit', patch: () => [add(`${block}/filter`, nestedFilter)], issue: `${block}/filter`, message: /levels deep/ },
  { name: 'expression exceeds node budget', patch: () => [add(`${fields}/-`, computed('wide', wideExpression))], issue: /\/entities\/0\/fields\/\d+\/expression$/, message: /nodes; at most/ },
];

function candidate(entry: BoundaryCase) {
  const patch = [replace('/name', 'Name that must never be saved'), ...entry.patch()];
  const { spec } = applySpecPatch(app.spec, patch);
  return { patch, spec };
}
function expectIssue(issues: SpecIssue[] | undefined, { issue, message }: BoundaryCase) {
  expect(issues).toEqual(expect.arrayContaining([expect.objectContaining({
    path: typeof issue === 'string' ? issue : expect.stringMatching(issue), message: expect.stringMatching(message),
  })]));
}

type ValidationError = { code: string; details?: { issues: SpecIssue[] } };
for (const entry of cases) {
  it.each(['HTTP whole App Spec', 'MCP whole App Spec', 'MCP JSON Patch'] as const)('%s rejects ' + entry.name + ' without mutation', async surface => {
    const before = appSnapshot(db, app.appId), { spec, patch } = candidate(entry);
    if (surface === 'HTTP whole App Spec') {
      const { error } = await w.owner.json<{ error: ValidationError }>(path(), 'PUT', { baseSeq: app.seq, spec }, 422);
      expect(error.code).toBe('VALIDATION_ERROR');
      expectIssue(error.details?.issues, entry);
    } else {
      const error: ValidationError = await agent.error('app_update_spec', { appId: app.appId, baseSeq: app.seq, ...(surface === 'MCP JSON Patch' ? { patch } : { spec }), idempotencyKey: `${surface}: ${entry.name}` }, 'VALIDATION_ERROR');
      expectIssue(error.details?.issues, entry);
    }
    expect(appSnapshot(db, app.appId)).toEqual(before);
  });
  // Update paths are the authority for retired IDs because they know the App's history.
  if (entry.needsAppContext) it('spec_validate is context-free by design and accepts the draft when ' + entry.name, async () => {
    const before = appSnapshot(db, app.appId);
    expect(await agent.call('spec_validate', { spec: candidate(entry).spec })).toMatchObject({ ok: true });
    expect(appSnapshot(db, app.appId)).toEqual(before);
  });
  else it('spec_validate rejects ' + entry.name + ' without mutation', async () => {
    const before = appSnapshot(db, app.appId);
    const result = await agent.call<{ ok: boolean; issues?: SpecIssue[] }>('spec_validate', { spec: candidate(entry).spec });
    expect(result.ok).toBe(false);
    expectIssue(result.issues, entry);
    expect(appSnapshot(db, app.appId)).toEqual(before);
  });
}

it('app_create rejects a fresh App Spec with duplicate Field IDs without mutation', async () => {
  const spec = familyPantry(), fields = spec.entities[0]!.fields;
  const id = 'f_duplicate';
  fields[0]!.id = id;
  const issue = { path: `/entities/0/fields/${fields.length}`, message: `Element "duplicate" uses the same id (${id}) as another sibling.` };
  fields.push({ ...fields[0]!, key: 'duplicate', required: false });
  const before = db.prepare('SELECT id FROM app ORDER BY id').all();
  const error: ValidationError = await agent.error('app_create', { spec, brief: briefFor(spec) }, 'VALIDATION_ERROR');
  expect(error.details?.issues).toEqual([issue]);
  expect(db.prepare('SELECT id FROM app ORDER BY id').all()).toEqual(before);
});

it('HTTP App import rejects duplicate App Setting IDs without mutation', async () => {
  const archive = await w.owner.json<{ versions: { spec: AppSpec }[] }>(`${path()}/export`);
  const settings = archive.versions.at(-1)!.spec.settings!, setting = settings[0]!;
  const issue = { path: `/settings/${settings.length}`, message: `Element "duplicate" uses the same id (${setting.id}) as another sibling.` };
  settings.push({ ...setting, key: 'duplicate' });
  const before = db.prepare('SELECT id FROM app ORDER BY id').all();
  const { error } = await w.owner.json<{ error: ValidationError }>('/api/apps/import', 'POST', archive, 422);
  expect(error).toMatchObject({ code: 'VALIDATION_ERROR', details: { issues: [issue] } });
  expect(db.prepare('SELECT id FROM app ORDER BY id').all()).toEqual(before);
});

it('HTTP and MCP fail an aggregate beyond the production evaluation budget without mutation', async () => {
  const budgetApp = await appFrom(agent, familyPantry()), item = budgetApp.spec.entities[0]!;
  // Seed in one SQL statement to exercise the real limit without API setup calls or quota changes.
  const seed = openAcceptanceDb(w.dataDir, false);
  try {
    seed.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < ?)
      INSERT INTO record (id, app_id, entity_id, visibility, created_by, created_at, updated_at, data)
      SELECT 'r_budget_' || i, ?, ?, 'shared', ?, '2026-11-13', '2026-11-13', json_object(?, 'Seed') FROM n`)
      .run(EVALUATION_LIMITS.records + 1, budgetApp.appId, item.id!, w.owner.personId, item.fields[0]!.id!);
  } finally { seed.close(); }
  const before = appSnapshot(db, budgetApp.appId);
  expect(before.records.count).toBe(EVALUATION_LIMITS.records + 1);
  const response = await w.owner.request(`/api/apps/${budgetApp.appId}/blocks/query`, 'POST', { view: 'stock', block: '/blocks/1' });
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ error: { code: 'EVALUATION_BUDGET_EXCEEDED' } });
  expect(appSnapshot(db, budgetApp.appId)).toEqual(before);
  await agent.error('records_query', { appId: budgetApp.appId, entity: 'item', aggregate: { agg: 'count' } }, 'EVALUATION_BUDGET_EXCEEDED');
  expect(appSnapshot(db, budgetApp.appId)).toEqual(before);
}, 30_000);
