import { RECIPES } from '@boglya/app-spec';
import { briefFor } from './brief.ts';
import { expect } from 'vitest';
import { createApp, updateSpec } from '../src/domain/apps.ts';
import type { Actor } from '../src/domain/policy.ts';
import type { Database } from '../src/db/open.ts';

export { briefFor };
/** createApp and updateSpec with `briefFor` the Spec. */
export const create = (db: Database, actor: Actor, spec: unknown) => createApp(db, actor, spec, { brief: briefFor(spec) });
export const update = (db: Database, actor: Actor, appId: string, baseSeq: number, spec: unknown) => updateSpec(db, actor, appId, baseSeq, spec, { brief: briefFor(spec) });

/** The slice 2 habit tracker: Recipe 2 without its streak Field and its metric Block. `today` holds one list Block at /blocks/0. */
export function habitRecipe(change: (spec: any, brief: any) => void = () => {}): { spec: any; brief: any } {
  const { spec, brief } = structuredClone(RECIPES[1]!) as { spec: any; brief: any };
  spec.entities[0].fields = spec.entities[0].fields.filter((f: { key: string }) => f.key !== 'streak');
  spec.views[0].blocks = spec.views[0].blocks.filter((b: { type: string }) => b.type !== 'metric');
  spec.views[0].blocks[0].supporting = spec.views[0].blocks[0].supporting.filter((p: unknown) => p !== 'streak');
  change(spec, brief);
  return { spec, brief };
}

const HERE = { field: 'habit', op: 'eq', value: { this: '$id' } };
/**
 * The slice 2 habit tracker with what the tests need on top: Private completions, counts that are not per person,
 * a count that reads a Field of its own Record, and Actions with several steps, a where target, pick, update and open.
 */
export const richHabit = () => habitRecipe((spec, brief) => {
  const [habit, entry] = spec.entities;
  entry.allowPrivate = true;
  habit.fields.push(
    { key: 'start', label: 'Start', type: 'date' },
    { key: 'total', label: 'All completions', type: 'rollup', resultType: 'number', expression: { agg: 'count', from: 'entry', via: 'habit' } },
    { key: 'since_start', label: 'Since start', type: 'rollup', resultType: 'number',
      expression: { agg: 'count', from: 'entry', via: 'habit', where: { field: 'day', op: 'gte', value: { this: 'start' } } } },
    { key: 'reached', label: 'Reached', type: 'rollup', resultType: 'boolean',
      expression: { fn: 'gte', args: [{ agg: 'count', from: 'entry', via: 'habit' }, { field: 'target' }] } },
  );
  habit.form.fields.push('start');
  habit.actions.push(
    { key: 'log_and_raise', label: 'Log and raise', needs: [{ name: 'day', type: 'day' }], steps: [
      { create: 'entry', values: { habit: { this: '$id' }, day: { var: 'view.day' } } },
      { update: 'habit', values: { target: { fn: 'add', args: [{ field: 'target' }, { value: 5 }] } } }] },
    { key: 'clear_all', label: 'Clear all', steps: [
      { create: 'entry', values: { habit: { this: '$id' }, day: { var: 'today' } } },
      { trash: 'entry', where: HERE }] },
    { key: 'drop_last', label: 'Drop last', steps: [{ trash: 'entry', where: HERE, pick: 'latest' }] },
    { key: 'pause', label: 'Pause', steps: [{ update: 'habit', values: { active: { value: false }, start: null } }, { navigate: 'habits' }] },
    { key: 'look', label: 'Look', steps: [{ open: 'detail' }] },
  );
  const list = spec.views[0].blocks[0];
  list.supporting.push({ control: 'progress', state: { agg: 'count', from: 'entry', via: 'habit' }, target: { field: 'target' } });
  list.rowEmphasis = [{ when: { fn: 'gte', args: [{ field: 'week_count' }, { field: 'target' }] }, use: 'success' }];
  brief.decisions = [{ question: 'tracked-per-person', answer: 'shared', by: 'agent' }];
});

export const actorOf = (personId: string, o: Partial<Actor> = {}): Actor => ({ via: 'web', personId, isOperator: false, isBuilder: true, ...o }) as Actor;
export const agentOf = (personId: string, grant: 'read' | 'read+write' | 'build' = 'read+write'): Actor =>
  ({ via: 'agent', personId, isOperator: false, isBuilder: true, connectionId: `c_${personId}`, clientName: 'Test Agent', grant });
/** The current day in the App's timezone, as the server computes it. */
export const todayOf = (db: Database, appId: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: (db.prepare('SELECT timezone FROM app WHERE id = ?').get(appId) as { timezone: string }).timezone }).format(new Date());
export const addDays = (day: string, n: number) => { const t = new Date(`${day}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
export const code = (c: string) => expect.objectContaining({ code: c });
