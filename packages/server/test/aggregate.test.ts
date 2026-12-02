import { describe, expect, it } from 'vitest';
import { RECIPES } from '@boglya/app-spec';
import { createApp, setMember } from '../src/domain/apps.ts';
import { createRecords } from '../src/domain/records.ts';
import { queryBlock } from '../src/domain/blocks.ts';
import { aggregateRecords } from '../src/domain/aggregate.ts';
import { testDb } from './helpers.ts';
import { actorOf, addDays, code, todayOf } from './fixtures.ts';

const NOW = '2026-01-01T00:00:00.000Z';
/** Recipe 5 (amounts by period) with a comparison on its total and a heatmap of expenses. */
async function expenses() {
  const db = await testDb();
  for (const id of ['pat', 'con', 'kim'])
    db.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isOperator, isBuilder) VALUES (?,?,?,1,?,?,NULL,1)').run(id, id === 'pat' ? 'Pat' : id, `${id}@x.io`, NOW, NOW);
  const { spec, brief } = structuredClone(RECIPES[4]!) as { spec: any; brief: any };
  spec.entities[0].allowPrivate = true;
  spec.views[0].blocks[0].compare = { label: 'Last month', filter: { field: 'date', op: 'eq', value: { relative: 'lastMonth' } } };
  spec.views[0].blocks.push({ type: 'heatmap', entity: 'expense', dateField: 'date', weeks: 4 });
  const pat = actorOf('pat'), con = actorOf('con'), kim = actorOf('kim');
  const { appId } = createApp(db, pat, spec, { brief });
  setMember(db, pat, appId, 'con', 'contributor'); setMember(db, pat, appId, 'kim', 'contributor');
  const today = todayOf(db, appId), lastMonth = addDays(`${today.slice(0, 8)}01`, -1);
  const add = (who: typeof pat, title: string, amount: string, category: string, date: string, visibility?: 'private') =>
    createRecords(db, who, appId, 'expense', [{ values: { title, amount, category, date }, ...(visibility && { visibility }) }]);
  add(pat, 'Bread', '12.10', 'food', today); add(pat, 'Milk', '3.05', 'food', today); add(pat, 'Lamp', '20', 'home', today);
  add(pat, 'Bus', '7.5', 'transport', lastMonth);
  add(con, 'Cinema', '100', 'fun', today, 'private');
  const block = (who: typeof pat, path: string) => queryBlock(db, who, appId, { view: 'overview', block: path });
  return { db, appId, pat, con, kim, today, lastMonth, block };
}

describe('metric, chart and heatmap Blocks, and records_query with aggregate', () => {
  it('a metric sums exactly at the Field scale and compares under its own filter; a count counts Records', async () => {
    const { pat, kim, con, block } = await expenses();
    expect(block(kim, '/blocks/0').metric).toEqual({ value: '35.15', records: 3, compare: { label: 'Last month', value: '7.50' } });
    expect(block(kim, '/blocks/1').metric).toEqual({ value: 3, records: 3, compare: { label: 'Previous period', value: 1 } });
    // Someone else's Private expense counts for its creator and the Owner only.
    expect(block(con, '/blocks/0').metric!.value).toBe('135.15');
    expect(block(pat, '/blocks/1').metric!.value).toBe(4);
  });

  it('a chart groups in option order with labels; only groups with Records are returned', async () => {
    const { kim, block } = await expenses();
    expect(block(kim, '/blocks/2').chart).toEqual({ truncated: false, groups: [
      { key: 'food', label: 'Food', value: '15.15', records: 2 }, { key: 'home', label: 'Home', value: '20.00', records: 1 }] });
  });

  it('a heatmap counts Records per day over its weeks, from a Monday to today', async () => {
    const { kim, today, lastMonth, block } = await expenses();
    const h = block(kim, '/blocks/4').heatmap!;
    expect(h.to).toBe(today);
    expect(new Date(`${h.from}T00:00:00Z`).getUTCDay()).toBe(1);
    expect(h.days.find((d) => d.day === today)).toEqual({ day: today, count: 3 });
    expect(h.days.every((d) => d.day >= h.from && d.day <= today)).toBe(true);
    if (lastMonth >= h.from) expect(h.days.find((d) => d.day === lastMonth)).toEqual({ day: lastMonth, count: 1 });
  });

  it('records_query aggregate: whole, grouped by a date bucket or a person, and plain errors for what cannot be aggregated', async () => {
    const { db, appId, pat, kim, today, lastMonth } = await expenses();
    const q = (who: typeof pat, input: object) => aggregateRecords(db, who, appId, { entity: 'expense', ...input } as never);
    expect(q(kim, { aggregate: { agg: 'max', field: 'date' } })).toMatchObject({ value: today, records: 4 });
    expect(q(kim, { aggregate: { agg: 'avg', field: 'amount' }, filter: { field: 'category', op: 'eq', value: 'food' } })).toMatchObject({ value: '7.575', records: 2 });
    expect(q(kim, { aggregate: { agg: 'sum', field: 'amount' }, groupBy: { field: 'date', bucket: 'month' } })).toMatchObject({ truncated: false, groups: [
      { key: `${lastMonth.slice(0, 8)}01`, value: '7.50', records: 1 }, { key: `${today.slice(0, 8)}01`, value: '35.15', records: 3 }] });
    expect(() => q(pat, { aggregate: { agg: 'count' }, groupBy: { field: '$createdBy' } })).toThrow(/must be a choice, boolean, person, relation, date or dateTime Field/);
    expect(() => q(kim, { aggregate: { agg: 'sum', field: 'title' } })).toThrow(/needs a number or decimal Field; "title" is a text Field/);
    expect(() => q(kim, { aggregate: { agg: 'count' }, groupBy: { field: 'date' } })).toThrow(/needs a "bucket"/);
    expect(() => q(kim, { aggregate: { agg: 'count' }, groupBy: { field: 'category', bucket: 'day' } })).toThrow(/bucket is only allowed on date and dateTime Fields/);
    expect(() => q(kim, { aggregate: { agg: 'count', field: 'amount' } })).toThrow(code('VALIDATION_ERROR'));
  });
});
