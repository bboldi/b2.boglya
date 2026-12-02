import { beforeEach, expect, it } from 'vitest';
import type { Action, DataBlock, StoredSpec } from '@boglya/app-spec/types';
import { setLocale } from '../i18n';
import { ALL, EMPTY_REFINE, choose, clearField, describe, fixedConditions, ownDefaults, shownValues, type Refine } from '../refine/model';
import type { StoredEntity, StoredView } from '../runtime';
import { canLeave, decodeRefine, encodeRefine, readRefine, refineParam, refineQuery, refineRequest, refineTarget, refines, writeRefine, writtenFields } from './refine';
import { originParams, returnPath, viewPath, type Known } from './variables';

const entity = { id: 'e', key: 'task', label: 'Task', titleField: 'title', fields: [
  { id: 'f1', key: 'title', label: 'Title', type: 'text', required: true }, { id: 'f2', key: 'done', label: 'Done', type: 'boolean' },
  { id: 'f3', key: 'stage', label: 'Stage', type: 'choice', required: true, options: [{ id: 'o1', key: 'todo', label: 'To do' }, { id: 'o2', key: 'doing', label: 'Doing' }] },
  { id: 'f4', key: 'due', label: 'Due', type: 'date' }, { id: 'f5', key: 'owner', label: 'Owner', type: 'person' }, { id: 'f6', key: 'times', label: 'Times', type: 'number' },
  { id: 'f7', key: 'cost', label: 'Cost', type: 'decimal', scale: 2 }, { id: 'f8', key: 'project', label: 'Project', type: 'relation', target: 'task' },
  { id: 'f9', key: 'subtasks', label: 'Subtasks', type: 'rollup', resultType: 'number', expression: { agg: 'count', from: 'task', via: 'project' } },
  { id: 'f10', key: 'late', label: 'Late', type: 'computed', resultType: 'boolean', expression: { fn: 'lt', args: [{ field: 'due' }, { var: 'today' }] } },
  { id: 'f11', key: 'archived', label: 'Archived', type: 'boolean' },
] } as unknown as StoredEntity;
const open = { field: 'done', op: 'eq', value: false }, todo = { field: 'stage', op: 'eq', value: 'todo' };
// What the sheet cannot show: another operator, a group, a View Variable, a Field with no control, two conditions on one Field.
const few = { field: 'times', op: 'lt', value: 3 }, group = { or: [{ field: 'title', op: 'contains', value: 'a' }, { field: 'done', op: 'eq', value: true }] }, mine = { field: 'owner', op: 'eq', value: { var: 'view.who' } }, week = { field: 'due', op: 'eq', value: { var: 'view.week' } }, kept = { field: 'archived', op: 'ne', value: true };
const fixed = [few, group, mine, week, kept];
const block = { type: 'table', entity: 'task', refine: true, filter: { and: [open, todo, ...fixed] } } as unknown as DataBlock;
const target = (b: DataBlock = block, variables?: Record<string, string | null>) => refineTarget(entity, b, 'v-blocks-0', variables);
const only = (filter: unknown) => ({ ...block, filter }) as DataBlock;
beforeEach(() => setLocale('en'));

it('offers filters and sort by Computed results and exact decimals, including Rollups and excluding Relation sorts', () => {
  expect(target().fields.map(field => field.key)).toEqual(['done', 'stage', 'due', 'owner', 'project', 'late', 'archived']);
  expect(target().sortable.map(field => field.key)).toEqual(['title', 'done', 'stage', 'due', 'times', 'cost', 'subtasks', 'late', 'archived']);
  expect([refines(block), refines({ ...block, refine: false } as DataBlock), refines({ type: 'list', entity: 'task' }), refines({ type: 'board', entity: 'task', groupBy: 'stage', refine: true } as never)]).toEqual([true, false, false, false]);
});
it('shows the Block conditions the sheet can show as chosen and sends nothing while nothing is changed', () => {
  expect(ownDefaults(target())).toEqual({ done: 'no', stage: 'todo' });
  expect(shownValues(target(), EMPTY_REFINE)).toEqual({ done: 'no', stage: 'todo' });
  expect(refineRequest(target(), EMPTY_REFINE)).toEqual({});
  expect(fixedConditions(target(), EMPTY_REFINE)).toEqual(fixed);
  expect(ownDefaults(target(only({ and: [open, { field: 'done', op: 'isNotEmpty' }] })))).toEqual({});
  expect(ownDefaults(target(only(undefined)))).toEqual({});
});
it('"All" names the Block condition to drop and sends no filter; another value drops it and sends the person\'s own condition', () => {
  const all = clearField(target(), EMPTY_REFINE, 'done');
  expect(all.values).toEqual({ done: ALL });
  expect(refineRequest(target(), all)).toEqual({ drop: ['done'] });
  const yes = choose(target(), EMPTY_REFINE, 'done', 'yes');
  expect(refineRequest(target(), yes)).toEqual({ drop: ['done'], filter: { and: [{ field: 'done', op: 'eq', value: true }] } });
  // Choosing the Block's own value again is no choice: the Block applies exactly as written.
  expect(refineRequest(target(), choose(target(), yes, 'done', 'no'))).toEqual({});
  // A Field without a Block condition only adds a filter.
  expect(refineRequest(target(), choose(target(), EMPTY_REFINE, 'due', 'thisWeek'))).toEqual({ filter: { and: [{ field: 'due', op: 'eq', value: { relative: 'thisWeek' } }] } });
  expect(refineRequest(target(), { values: { owner: 'me', stage: 'doing' }, sort: [{ field: 'title' }, { field: '$updatedAt', direction: 'desc' }] })).toEqual({
    drop: ['stage'], filter: { and: [{ field: 'stage', op: 'eq', value: 'doing' }, { field: 'owner', op: 'eq', value: { currentPerson: true } }] }, sort: [{ field: 'title' }, { field: '$updatedAt', direction: 'desc' }] });
  expect(refineRequest(target(only(open)), all)).toEqual({ drop: ['done'] });
});
it('keeps every condition the sheet cannot show, also on a Field the person filters by', () => {
  const everything: Refine = { values: { done: ALL, stage: ALL, owner: 'me', archived: 'yes', due: 'today' } };
  expect(fixedConditions(target(), everything)).toEqual(fixed);
  expect(refineRequest(target(), everything).drop).toEqual(['done', 'stage']);
  // A condition on a View Variable with no value does not apply (the server drops it), so it is not listed.
  expect(fixedConditions(target(block, { who: null, week: '2026-11-09' }), EMPTY_REFINE)).toEqual([few, group, week, kept]);
  expect(fixedConditions(target(only(mine), { who: null }), EMPTY_REFINE)).toEqual([]);
  expect(fixed.map(condition => describe(target(), condition as never))).toEqual(['Saved View conditions', 'Saved View conditions', 'Owner: View', 'Due: View', 'Saved View conditions']);
});
it('writes a refinement into one URL parameter per Block and reads it back', () => {
  expect([refineParam('/blocks/1'), refineParam('/blocks/2/blocks/0')]).toEqual(['refine.1', 'refine.2.0']);
  const refine: Refine = { values: { done: ALL, stage: 'doing', due: 'next7Days', owner: 'empty' }, sort: [{ field: 'title' }, { field: 'due', direction: 'desc' }, { field: '$createdAt', direction: 'desc' }] };
  expect(encodeRefine(refine)).toBe('done-*.due-next7Days.owner-empty.stage-doing.*title.*due-desc.*-createdAt-desc');
  expect(decodeRefine(target(), encodeRefine(refine))).toEqual(refine);
  const params = writeRefine(new URLSearchParams('day=2026-11-11'), '/blocks/1', refine);
  expect(params.toString()).toBe('day=2026-11-11&refine.1=done-*.due-next7Days.owner-empty.stage-doing.*title.*due-desc.*-createdAt-desc');
  expect(readRefine(target(), params, '/blocks/1')).toEqual(refine);
  expect(readRefine(target(), params, '/blocks/0')).toBe(EMPTY_REFINE);
  expect(writeRefine(params, '/blocks/1', EMPTY_REFINE).toString()).toBe('day=2026-11-11');
  expect(writeRefine(params, '/blocks/1', { values: { done: '' } }).toString()).toBe('day=2026-11-11');
  // The Block's own value in a link is no choice.
  expect(decodeRefine(target(), 'done-no.stage-doing').values).toEqual({ done: '', stage: 'doing' });
  expect(encodeRefine(decodeRefine(target(), 'done-no.stage-doing'))).toBe('stage-doing');
  expect(decodeRefine(target(), 'done-no')).toBe(EMPTY_REFINE);
});
it('round-trips a Computed boolean filter and exact decimal sort', () => {
  expect(decodeRefine(target(), 'late-yes.*cost')).toEqual({ values: { late: 'yes' }, sort: [{ field: 'cost' }] });
});
it('replaces only a single literal Relation default, with Any, another Record or Empty; reset keeps the default', () => {
  const first = 'r_0123456789abcdef', next = 'r_fedcba9876543210';
  const own = { field: 'project', op: 'eq', value: first }, t = target(only(own));
  expect(describe(t, { ...own, op: 'eq', value: { var: 'view.parent' } })).toBe('Project: View');
  expect(ownDefaults(t)).toEqual({ project: first });
  expect(shownValues(t, EMPTY_REFINE)).toEqual({ project: first });
  expect(refineRequest(t, EMPTY_REFINE)).toEqual({});
  expect(refineRequest(t, clearField(t, EMPTY_REFINE, 'project'))).toEqual({ drop: ['project'] });
  expect(refineRequest(t, choose(t, EMPTY_REFINE, 'project', next))).toEqual({ drop: ['project'], filter: { and: [{ field: 'project', op: 'eq', value: next }] } });
  expect(refineRequest(t, choose(t, EMPTY_REFINE, 'project', 'empty'))).toEqual({ drop: ['project'], filter: { and: [{ field: 'project', op: 'isEmpty' }] } });
  expect(refineRequest(t, choose(t, { values: { project: next } }, 'project', first))).toEqual({});
  for (const fixed of [{ ...own, value: { var: 'view.parent' } }, { and: [{ or: [own] }] }, { and: [own, own] }, { ...own, op: 'in', value: [first] }]) {
    const t = target(only(fixed));
    expect(ownDefaults(t)).toEqual({});
    expect(fixedConditions(t, { values: { project: next } })).not.toHaveLength(0);
    expect(refineRequest(t, { values: { project: next } }).drop).toBeUndefined();
  }
});
it('round-trips only validated Relation IDs and the existing markers, including copied origin URLs', () => {
  const id = 'r_0123456789abcdef';
  for (const value of [id, 'empty']) {
    const r = { values: { project: value } };
    const params = writeRefine(new URLSearchParams(), '/blocks/0', r);
    expect(readRefine(target(), params, '/blocks/0')).toEqual(r);
    const spec = { entities: [entity] } as unknown as StoredSpec, view = { id: 'v', key: 'tasks', label: 'Tasks', blocks: [block] } as StoredView;
    const known: Known = { members: [], options: () => [], refine: (v, p) => refineQuery(spec, v, p) };
    expect(returnPath('app', [view], new URLSearchParams(originParams(view, {}, refineQuery(spec, view, params))), known)).toBe(`/a/app/v/tasks?refine.0=project-${value}`);
  }
  for (const value of ['r_bad', 'r_0123456789abcdef-title', 'r_0123456789ABCDEF', 'r_0123456789abcdef0', '%72_0123456789abcdef', 'today', '{"id":"r_0123456789abcdef","title":"Secret"}', '*'])
    expect(decodeRefine(target(), `project-${value}`), value).toBe(EMPTY_REFINE);
  const required = { ...entity, fields: entity.fields.map(f => f.type === 'relation' && f.key === 'project' ? { ...f, required: true } : f) };
  expect(decodeRefine(refineTarget(required, block, 'required'), 'project-empty')).toBe(EMPTY_REFINE);
  expect(readRefine(target(), new URLSearchParams(`refine.0=project-${id}&refine.0=project-empty`), '/blocks/0')).toBe(EMPTY_REFINE);
});
it('takes a malformed, unknown or repeated refinement as none', () => {
  for (const raw of ['', 'nope-yes', 'title-x', 'done-maybe', 'done-empty', 'stage-gone', 'stage-empty', 'due-someday', 'owner-p_1', 'owner-*', 'done-yes.done-no', 'subtasks-1',
    '*project', '*owner', '*title.*title-desc', '*title.*done.*stage.*due', '*-createdBy', '*title-up', 'done', '-yes', 'done-yes..', '$all'])
    expect(decodeRefine(target(), raw), raw).toBe(EMPTY_REFINE);
  expect(readRefine(target(), new URLSearchParams('refine.0=done-*&refine.0=stage-doing'), '/blocks/0')).toBe(EMPTY_REFINE);
  expect(decodeRefine(target(), '*subtasks-desc')).toEqual({ values: {}, sort: [{ field: 'subtasks', direction: 'desc' }] });
  expect(decodeRefine(target(), 'owner-empty.*-updatedAt')).toEqual({ values: { owner: 'empty' }, sort: [{ field: '$updatedAt' }] });
});
it('carries the valid refinements of a View to a Record and back, parsed again', () => {
  const spec = { entities: [entity] } as unknown as StoredSpec;
  const view = { id: 'v', key: 'tasks', label: 'Tasks', variables: [{ name: 'day', type: 'day' }], blocks: [{ type: 'list', entity: 'task' }, block, { type: 'section', label: 'More', blocks: [{ ...block, type: 'cards' }, { type: 'board', entity: 'task', groupBy: 'stage' }] }] } as unknown as StoredView;
  const known: Known = { members: [], options: () => [], refine: (v, params) => refineQuery(spec, v, params) };
  const params = new URLSearchParams('day=2026-11-11&refine.1=done-*.*title&refine.0=done-*&refine.2.0=stage-doing&refine.2.1=done-*&refine.2=done-*&refine.9=x&other=1');
  expect(refineQuery(spec, view, params)).toEqual([['refine.1', 'done-*.*title'], ['refine.2.0', 'stage-doing']]);
  const origin = originParams(view, { day: '2026-11-11' }, refineQuery(spec, view, params));
  expect(origin).toEqual({ from: 'tasks', fv: 'day=2026-11-11&refine.1=done-*.*title&refine.2.0=stage-doing' });
  expect(returnPath('app', [view], new URLSearchParams(origin), known)).toBe('/a/app/v/tasks?day=2026-11-11&refine.1=done-*.*title&refine.2.0=stage-doing');
  expect(returnPath('app', [view], new URLSearchParams({ from: 'tasks', fv: 'refine.1=done-maybe&refine.2.0=stage-doing&refine.7=x' }), known)).toBe('/a/app/v/tasks?refine.2.0=stage-doing');
  expect(viewPath('app', view, {}, [])).toBe('/a/app/v/tasks');
});
it('knows when a change can take a Record out of the Block: only a Field the filter that applies reads', () => {
  const t = target();
  expect([canLeave(block, t, EMPTY_REFINE, undefined, ['done']), canLeave(block, t, EMPTY_REFINE, undefined, ['cost']), canLeave(block, t, EMPTY_REFINE, undefined, ['title']), canLeave(block, t, EMPTY_REFINE, undefined, [])]).toEqual([true, false, true, false]);
  // "All" on the only condition that reads the Field: a change of it keeps the row. The group still reads `done` in this Block.
  expect(canLeave(only(open), target(only(open)), { values: { done: ALL } }, undefined, ['done'])).toBe(false);
  expect(canLeave(block, t, { values: { done: ALL } }, undefined, ['done'])).toBe(true);
  expect(canLeave(only(todo), target(only(todo)), { values: { done: 'yes' } }, undefined, ['done'])).toBe(true);
  // A Block without refine: its own filter, and the further filter the Runtime adds (a calendar's day).
  const plain = { type: 'list', entity: 'task', filter: open } as unknown as DataBlock;
  expect([canLeave(plain, undefined, EMPTY_REFINE, undefined, ['done']), canLeave(plain, undefined, EMPTY_REFINE, undefined, ['stage']), canLeave(plain, undefined, EMPTY_REFINE, { field: 'due', op: 'eq', value: '2026-11-11' }, ['due'])]).toEqual([true, false, true]);
  const finish = { key: 'finish', label: 'Finish', steps: [{ update: 'task', values: { done: { value: true }, stage: { value: 'doing' } } }, { update: 'task', where: todo, values: { times: { value: 0 } } }, { create: 'task', values: { title: { value: 'x' } } }] } as unknown as Action;
  expect(writtenFields(finish, 'task')).toEqual(['done', 'stage']);
  expect(writtenFields({ key: 'log', label: 'Log', steps: [{ create: 'entry', values: {} }] } as unknown as Action, 'task')).toEqual([]);
});

it('stores Unicode title search separately, preserving filters, sort, other Blocks and View origins', () => {
  const path = '/blocks/2/blocks/0', refine: Refine = { values: { done: ALL }, sort: [{ field: 'title' }], search: '  Árvíz %_ / 🙂  ' };
  const params = writeRefine(new URLSearchParams('q=declared&search.1=other'), path, refine);
  expect(params.get('refine.2.0')).toBe('done-*.*title');
  expect(params.get('search.2.0')).toBe('Árvíz %_ / 🙂');
  const read = readRefine(target(), new URLSearchParams(params.toString()), path);
  expect(read).toEqual({ ...refine, search: 'Árvíz %_ / 🙂' });
  expect(refineRequest(target(), read)).toEqual({ drop: ['done'], sort: [{ field: 'title' }], search: 'Árvíz %_ / 🙂' });
  expect(writeRefine(params, path, { ...read, search: '' }).toString()).toBe('q=declared&search.1=other&refine.2.0=done-*.*title');
  expect(writeRefine(params, path, EMPTY_REFINE).toString()).toBe('q=declared&search.1=other');
  const spec = { entities: [entity] } as unknown as StoredSpec;
  const view = { id: 'v', key: 'tasks', label: 'Tasks', blocks: [{ type: 'section', label: 'More', blocks: [block] }] } as StoredView;
  const originQuery = new URLSearchParams('search.0.0=Álma+%25_&refine.0.0=done-*&search.9=forged');
  const known: Known = { members: [], options: () => [], refine: (v, p) => refineQuery(spec, v, p) };
  const origin = originParams(view, {}, refineQuery(spec, view, originQuery));
  expect(returnPath('app', [view], new URLSearchParams(origin), known)).toBe('/a/app/v/tasks?refine.0.0=done-*&search.0.0=%C3%81lma+%25_');
});

it('validates search independently from the refine codec and tracks search exits', () => {
  for (const text of ['search.0=x&search.0=y', `search.0=${'🙂'.repeat(101)}`, 'search.0=+++']) {
    const params = new URLSearchParams(`refine.0=stage-doing&${text}`);
    expect(readRefine(target(), params, '/blocks/0')).toEqual({ values: { stage: 'doing' } });
  }
  expect(readRefine(target(), new URLSearchParams('refine.0=bad&search.0=alma'), '/blocks/0')).toEqual({ values: {}, search: 'alma' });
  expect(readRefine(target(), new URLSearchParams(`search.0=${'🙂'.repeat(100)}`), '/blocks/0').search).toBe('🙂'.repeat(100));
  const plain = { type: 'list', entity: 'task', refine: true } as DataBlock;
  expect(canLeave(plain, target(plain), { values: {}, search: 'alma' }, undefined, ['title'])).toBe(true);
  expect(canLeave(plain, target(plain), { values: {}, search: 'alma' }, undefined, ['cost'])).toBe(false);
  expect(canLeave(plain, target(plain), EMPTY_REFINE, undefined, ['title'])).toBe(false);
  const computed: StoredEntity = { ...entity, titleField: 'caption', fields: [...entity.fields, { id: 'fc', key: 'caption', label: 'Caption', type: 'computed', resultType: 'text', expression: { fn: 'upper', args: [{ field: 'title' }] } }] };
  expect(canLeave(plain, refineTarget(computed, plain, 'computed'), { values: {}, search: 'alma' }, undefined, ['title'])).toBe(true);
});
