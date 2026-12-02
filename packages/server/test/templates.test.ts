import { describe, expect, it } from 'vitest';
import { ALL_FEATURES, BUILTIN_TEMPLATES, RECIPES, SLICE2_FEATURES, blocksOf, type AppSpec } from '@boglya/app-spec';
import { createApp, describeApp, setMember } from '../src/domain/apps.ts';
import { createRecords, getRecord, listTrash, updateRecord } from '../src/domain/records.ts';
import { runAction } from '../src/domain/actions.ts';
import { queryBlock, queryDetail } from '../src/domain/blocks.ts';
import { listTemplates } from '../src/domain/templates.ts';
import type { Actor } from '../src/domain/policy.ts';
import { testDb } from './helpers.ts';
import { actorOf, addDays, todayOf } from './fixtures.ts';

const NOW = '2026-01-01T00:00:00.000Z';

/** An App created from one built-in Template, unchanged, with a second person who may write Records. */
async function fromTemplate(key: string) {
  const db = await testDb();
  for (const id of ['pat', 'con']) db.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isOperator, isBuilder) VALUES (?,?,?,1,?,?,NULL,1)').run(id, id, `${id}@x.io`, NOW, NOW);
  const pat = actorOf('pat'), con = actorOf('con');
  const t = listTemplates().find((x) => x.key === key)!;
  const { appId } = createApp(db, pat, t.spec, { brief: t.brief });
  setMember(db, pat, appId, 'con', 'contributor');
  const today = todayOf(db, appId);
  const add = (who: Actor, entity: string, values: Record<string, unknown>) => createRecords(db, who, appId, entity, [{ values }])[0]!.id;
  const block = (who: Actor, view: string, at = '/blocks/0', variables?: unknown, extra: object = {}) => queryBlock(db, who, appId, { view, block: at, variables, ...extra });
  const titles = (out: ReturnType<typeof block>, field: string) => out.records!.map((r) => r.values[field]);
  return { db, appId, pat, con, today, add, block, titles, template: t };
}

describe('listTemplates', () => {
  it('lists the four built-in Templates with their Briefs, in order', () => {
    const list = listTemplates();
    expect(list.map((t) => t.key)).toEqual(['shopping-list', 'family-todo', 'habit-tracker', 'chore-calendar']);
    for (const t of list) {
      expect(t.source).toBe('builtin');
      expect(t.spec.dslVersion).toBe('2');
      expect(t.name).toBe(t.spec.name);
      expect(t.description).toBe(t.spec.description);
      expect(t.brief.mode).toBe('auto');
    }
    // The same list under every feature: no Template waits for slice 3.
    expect(listTemplates(ALL_FEATURES).map((t) => t.key)).toEqual(list.map((t) => t.key));
  });

  it('leaves out a Template this deployment cannot create an App from as it is', () => {
    const [shopping] = BUILTIN_TEMPLATES, tracked = RECIPES[1]!;
    const registry = [
      { key: 'ok', spec: shopping!.spec, brief: shopping!.brief },
      // Needs streak and metric, which slice 2 does not run.
      { key: 'slice3', spec: tracked.spec, brief: tracked.brief },
      // A Brief that names a View the App Spec does not have would fail the gate of app_create.
      { key: 'bad-brief', spec: shopping!.spec, brief: { ...(shopping!.brief as object), activities: [{ text: 'Look', view: 'nowhere' }] } },
      { key: 'no-brief', spec: shopping!.spec, brief: undefined },
    ];
    expect(listTemplates(SLICE2_FEATURES, registry).map((t) => t.key)).toEqual(['ok']);
    expect(listTemplates(ALL_FEATURES, registry).map((t) => t.key)).toEqual(['ok', 'slice3']);
  });
});

describe('an App created from a Template, unchanged', () => {
  for (const t of BUILTIN_TEMPLATES) it(`${t.key}: is created with its Brief, and the server answers every Block of every View`, async () => {
    const { db, appId, pat, con, block, template } = await fromTemplate(t.key);
    const app = describeApp(db, pat, appId, { expand: true }) as unknown as { brief: unknown; spec: AppSpec; controls: { line: string }[] };
    expect(app.brief).toEqual(template.brief);
    expect(app.controls.length).toBeGreaterThan(0);
    for (const [i, v] of app.spec.views!.entries()) for (const { path } of blocksOf(v, '')) {
      const out = block(con, v.key, path);
      expect(out.block.visible, `${v.key}${path} (view ${i})`).toBe(true);
      // A Contributor may do everything the Template offers: create Records and run its Actions.
      if (out.records) expect(out.can.create, `${v.key}${path}`).toBe(true);
      expect(Object.values(out.can.actions).every(Boolean), `${v.key}${path}`).toBe(true);
    }
  });

  it('shopping-list: tick, the done row recedes and sorts last, the store chips filter, and one button clears what was bought', async () => {
    const { db, appId, pat, con, add, block, titles } = await fromTemplate('shopping-list');
    const milk = add(pat, 'item', { name: 'Milk', store: 'lidl' }), bread = add(con, 'item', { name: 'Bread' }), soap = add(pat, 'item', { name: 'Soap', store: 'aldi', quantity: 2 });
    expect(titles(block(con, 'list'), 'name')).toEqual(['Milk', 'Soap', 'Bread']);
    // The check is bound to the Field: one write, by anyone who may write Records.
    updateRecord(db, con, appId, milk, { bought: true });
    const list = block(pat, 'list');
    expect(titles(list, 'name')).toEqual(['Soap', 'Bread', 'Milk']);
    expect(list.rows!.map((r) => [r.emphasis, r.leading!.state])).toEqual([['neutral', false], ['neutral', false], ['subdued', true]]);
    // No chip chosen: everything. A chip: that store, and the items for any store (no store set).
    expect(list.variables).toEqual({ store: null });
    expect(titles(block(pat, 'list', '/blocks/0', { store: 'aldi' }), 'name')).toEqual(['Soap', 'Bread']);
    expect(titles(block(pat, 'list', '/blocks/0', { store: 'lidl' }), 'name')).toEqual(['Bread', 'Milk']);
    // The button needs no Record, and clears every store, whatever chip is chosen.
    expect(block(con, 'list', '/blocks/1', { store: 'aldi' })).toMatchObject({ can: { actions: { clear_bought: true } }, control: { recordId: null } });
    const run = runAction(db, con, appId, { entity: 'item', action: 'clear_bought' });
    expect(run.trashed).toEqual([milk]);
    expect(titles(block(pat, 'list'), 'name')).toEqual(['Soap', 'Bread']);
    expect(listTrash(db, pat, appId).map((r) => r.id)).toEqual([milk]);
    expect(getRecord(db, pat, appId, soap).values).toMatchObject({ quantity: 2, bought: false });
    expect(getRecord(db, pat, appId, bread).values).toEqual({ name: 'Bread', quantity: 1, bought: false }); // no store: any store
  });

  it('family-todo: My tasks holds my open tasks and those finished today; an overdue task is danger until it is ticked', async () => {
    const { db, appId, pat, con, today, add, block, titles } = await fromTemplate('family-todo');
    const late = add(pat, 'task', { title: 'Pay the bill', due: addDays(today, -2) });
    const soon = add(pat, 'task', { title: 'Book the dentist', due: addDays(today, 3) });
    const someday = add(pat, 'task', { title: 'Sort the photos' });
    const hers = add(con, 'task', { title: 'Call the plumber', due: today });
    // A new task belongs to the person who adds it, so quick add in My tasks keeps the row on screen.
    expect(getRecord(db, con, appId, hers).values.assignee).toBe('con');
    const mine = block(pat, 'mine');
    expect(titles(mine, 'title').sort()).toEqual(['Book the dentist', 'Pay the bill', 'Sort the photos']);
    const emphasis = (out: typeof mine) => Object.fromEntries(out.records!.map((r, i) => [r.values.title, out.rows![i]!.emphasis]));
    expect(emphasis(mine)).toEqual({ 'Pay the bill': 'danger', 'Book the dentist': 'neutral', 'Sort the photos': 'neutral' });
    expect(queryDetail(db, pat, appId, late).fields.due).toMatchObject({ emphasis: 'danger' });
    expect(queryDetail(db, pat, appId, soon).fields.due).toMatchObject({ emphasis: 'neutral' });
    // Ticked: it stays in My tasks today, last and subdued, so the tick can be taken back; it is no longer overdue.
    updateRecord(db, pat, appId, late, { done: true });
    const after = block(pat, 'mine');
    expect(titles(after, 'title').at(-1)).toBe('Pay the bill');
    expect(emphasis(after)['Pay the bill']).toBe('subdued');
    expect(queryDetail(db, pat, appId, late).fields.due).toMatchObject({ emphasis: 'neutral' });
    // From the next day on it is in All tasks only.
    db.prepare('UPDATE record SET updated_at = ? WHERE id = ?').run(new Date(Date.now() - 48 * 3600 * 1000).toISOString(), late);
    expect(titles(block(pat, 'mine'), 'title').sort()).toEqual(['Book the dentist', 'Sort the photos']);
    expect(titles(block(pat, 'all'), 'title').sort()).toEqual(['Book the dentist', 'Call the plumber', 'Pay the bill', 'Sort the photos']);
    expect(titles(block(pat, 'all'), 'title').at(-1)).toBe('Pay the bill');
    // The calendar is asked for one day, as the Runtime does.
    expect(titles(block(pat, 'day', '/blocks/0', undefined, { filter: { field: 'due', op: 'eq', value: today } }), 'title')).toEqual(['Call the plumber']);
    // A Private task is its creator's only.
    const secret = createRecords(db, pat, appId, 'task', [{ values: { title: 'Buy a present' }, visibility: 'private' }])[0]!.id;
    expect(titles(block(pat, 'mine'), 'title')).toContain('Buy a present');
    expect(block(con, 'all').records!.map((r) => r.id)).not.toContain(secret);
    expect(block(con, 'all').records!.map((r) => r.id)).toContain(someday);
  });

  it('chore-calendar: the day shows who does what, a missed chore is danger, and a chore added for myself is for today', async () => {
    const { db, appId, pat, con, today, add, block, titles } = await fromTemplate('chore-calendar');
    const bins = add(pat, 'chore', { title: 'Take out the bins', who: 'con', on: addDays(today, -1) });
    const dishes = add(con, 'chore', { title: 'Dishes' });
    add(pat, 'chore', { title: 'Vacuum', who: 'pat', on: addDays(today, 1) });
    expect(getRecord(db, con, appId, dishes).values).toMatchObject({ who: 'con', on: today, done: false });
    const day = block(pat, 'day', '/blocks/0', undefined, { filter: { field: 'on', op: 'eq', value: today } });
    expect(titles(day, 'title')).toEqual(['Dishes']);
    expect(day.records![0]!.values.who).toBe('con');
    const mine = block(con, 'mine');
    expect(titles(mine, 'title')).toEqual(['Take out the bins', 'Dishes']);
    expect(mine.rows!.map((r) => r.emphasis)).toEqual(['danger', 'neutral']);
    expect(queryDetail(db, con, appId, bins).fields.on).toMatchObject({ emphasis: 'danger' });
    updateRecord(db, con, appId, bins, { done: true });
    expect(block(con, 'mine').rows!.map((r) => r.emphasis)).toEqual(['neutral', 'subdued']);
    expect(titles(block(pat, 'all'), 'title')).toEqual(['Vacuum', 'Dishes', 'Take out the bins']);
    expect(titles(block(pat, 'mine'), 'title')).toEqual(['Vacuum']);
  });

  for (const [key, entity, field, values] of [['family-todo', 'task', 'due', { title: 'Book the dentist' }], ['chore-calendar', 'chore', 'on', { title: 'Vacuum' }]] as const)
    it(`${key}: a ${entity} reminds its Assignee about its ${field} until it is done, and again when the tick is taken back`, async () => {
      const { db, appId, pat, today, add } = await fromTemplate(key);
      const reminders = () => db.prepare('SELECT record_id AS record, person_id AS person FROM reminder_occurrence WHERE active = 1').all();
      const id = add(pat, entity, { ...values, [field]: addDays(today, 3), [entity === 'task' ? 'assignee' : 'who']: 'con' });
      expect(reminders()).toEqual([{ record: id, person: 'con' }]);
      updateRecord(db, pat, appId, id, { done: true });
      expect(reminders()).toEqual([]);
      updateRecord(db, pat, appId, id, { done: false });
      expect(reminders()).toEqual([{ record: id, person: 'con' }]);
    });

  it('habit-tracker: tick and untick a day, an earlier day included, each person for themselves, with a streak and a metric of the day', async () => {
    const { db, appId, pat, con, today, add, block } = await fromTemplate('habit-tracker');
    const run = add(pat, 'habit', { name: 'Run', target: 3 });
    const yesterday = addDays(today, -1);
    runAction(db, pat, appId, { entity: 'habit', action: 'log_day', recordId: run, context: { day: today } });
    runAction(db, pat, appId, { entity: 'habit', action: 'log_day', recordId: run, context: { day: yesterday } });
    const row = (who: Actor, day: string) => { const out = block(who, 'today', '/blocks/1', { day }); return [out.rows![0]!.leading!.state, out.rows![0]!.emphasis]; };
    expect(row(pat, today)).toEqual([true, 'subdued']);
    expect(row(pat, yesterday)).toEqual([true, 'subdued']);
    expect(row(pat, addDays(today, -2))).toEqual([false, 'neutral']);
    expect(row(con, today)).toEqual([false, 'neutral']);
    // Two days in a row for pat; nothing for con. The metric counts pat's ticks of the chosen day.
    expect(getRecord(db, pat, appId, run).values.streak).toBe(2);
    expect(getRecord(db, con, appId, run).values.streak).toBe(0);
    expect(block(pat, 'today', '/blocks/0', { day: today }).metric).toEqual({ value: 1, records: 1 });
    expect(block(con, 'today', '/blocks/0', { day: today }).metric).toEqual({ value: 0, records: 0 });
    runAction(db, pat, appId, { entity: 'habit', action: 'unlog_day', recordId: run, context: { day: yesterday } });
    expect(row(pat, yesterday)).toEqual([false, 'neutral']);
    expect(row(pat, today)).toEqual([true, 'subdued']);
    // Yesterday taken back: the streak is today only.
    expect(getRecord(db, pat, appId, run).values.streak).toBe(1);
    expect(getRecord(db, con, appId, run).values).toMatchObject({ week_count: 0, target: 3 });
    expect(getRecord(db, pat, appId, run).values.week_count).toBeGreaterThanOrEqual(1);
  });
});
