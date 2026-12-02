import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LIMITS, SLICE4_FEATURES, blocksOf, validateBrief, validateSpec } from '@boglya/app-spec';
import type { BlockOut } from '../../src/domain/blocks.ts';
import type { ActionOut } from '../../src/domain/actions.ts';
import { member, world, type Agent, type App, type BrowserSession, type RecordRow, type World } from './helpers.ts';
import { NOW, TODAY, TIMEZONE, addDays, corpus, seedApp, seedValue, type CorpusApp } from './ten-apps/corpus.ts';
import { expected } from './ten-apps/expected.ts';

let w: World, contributor: BrowserSession, viewer: BrowserSession, agent: Agent;
const apps = new Map<string, { app: App } & Awaited<ReturnType<typeof seedApp>>>();
const query = (person: BrowserSession, app: App, view: string, block: string, extra: object = {}) =>
  person.json<BlockOut>(`/api/apps/${app.appId}/blocks/query`, 'POST', { view, block, ...extra });
const get = (person: BrowserSession, app: App, id: string) => person.json<RecordRow>(`/api/apps/${app.appId}/records/${id}`);
const sorted = (values: unknown[][]) => values.sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'en'));
async function createApp(fixture: CorpusApp) {
  const { appId } = await agent.call<{ appId: string }>('app_create', { spec: fixture.spec, brief: fixture.brief });
  await member(w.owner, appId, contributor, 'contributor');
  await member(w.owner, appId, viewer, 'viewer');
  return agent.call<App>('apps_describe', { appId });
}

beforeAll(async () => {
  // Bootstrap's CLI is a separate process. Freeze only Date after setup; sockets and auth timers keep running.
  w = await world();
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(NOW));
  contributor = await w.invite('contributor'); viewer = await w.invite('viewer');
  agent = await w.owner.agent();
  for (const fixture of corpus) {
    const app = await createApp(fixture);
    apps.set(fixture.key, { app, ...await seedApp(contributor, app, fixture.seeds) });
  }
}, 60_000);
afterAll(async () => { try { await w?.close(); } finally { vi.useRealTimers(); } });

for (const fixture of corpus) describe(fixture.key, () => {
  it('validates the Spec with slice 4 enabled and the complete, original Brief', () => {
    const result = validateSpec(fixture.spec, { features: SLICE4_FEATURES, limits: DEFAULT_LIMITS, brief: fixture.brief });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(validateBrief(fixture.brief, fixture.spec)).toEqual({ ok: true, brief: fixture.brief });
    expect(fixture.spec.timezone).toBe(TIMEZONE);
    expect(apps.get(fixture.key)!.app.brief).toEqual(fixture.brief);
  });

  it('returns concrete Rollups, Action results and Block numbers under reader permissions', async () => {
    const { app, ids, actions } = apps.get(fixture.key)!, baseline = expected[fixture.key]!;
    if (baseline.settings) for (const person of [contributor, viewer]) {
      const described = await person.json<{ settings: { values: Record<string, unknown> } }>(`/api/apps/${app.appId}`);
      expect(described.settings.values).toEqual(baseline.settings);
    }
    const outputs = new Map<string, BlockOut>();
    for (const view of app.spec.views ?? []) for (const { block, path } of blocksOf(view, '')) {
      for (const person of [contributor, viewer]) {
        const out = await query(person, app, view.key, path);
        expect(out.asOf).toBe(NOW);
        if (out.records) {
          expect(out.rows).toHaveLength(out.records.length);
          expect(out.rows!.every(row => row.editable === (person === contributor))).toBe(true);
          expect(out.can.create).toBe(person === contributor);
          expect(Object.values(out.can.actions).every(can => can === (person === contributor))).toBe(true);
        }
        if (person === contributor) outputs.set(`${view.key}/${path.slice('/blocks/'.length)}`, out);
        const totals = baseline.totals?.[`${view.key}/${path.slice('/blocks/'.length)}`];
        if (totals) for (const [field, value] of Object.entries(totals)) expect(out.totals?.[field]?.value, `${view.key}${path} ${field}`).toEqual(value);
        if (block.type === 'metric') expect(out.metric).toBeTruthy();
      }
    }
    for (const [path, names] of Object.entries(baseline.lists ?? {})) {
      const [view, index] = path.split('/');
      for (const person of [contributor, viewer]) {
        const out = await query(person, app, view!, `/blocks/${index}`);
        expect(out.records!.map(record => record.values.name).sort(), path).toEqual([...names].sort());
      }
    }
    for (const [ref, fields] of Object.entries(baseline.rollups ?? {})) {
      const [entity, key] = ref.split(':'), record = await get(contributor, app, ids[entity!]![key!]!);
      for (const [field, value] of Object.entries(fields)) {
        if (value === undefined) expect(record.values, ref).not.toHaveProperty(field);
        else expect(record.values[field], `${ref}.${field}`).toEqual(value);
      }
    }
    for (const [ref, values] of Object.entries(baseline.values ?? {})) {
      const [entity, key] = ref.split(':');
      for (const person of [contributor, viewer]) expect((await get(person, app, ids[entity!]![key!]!)).values, ref).toMatchObject(values);
    }
    for (const [path, [value, records, compare]] of Object.entries(baseline.metrics ?? {})) {
      const metric = outputs.get(path)!.metric!;
      expect({ value: metric.value, records: metric.records }, path).toEqual({ value, records });
      if (compare !== undefined) expect(metric.compare?.value, `${path} comparison`).toEqual(compare);
    }
    for (const [path, groups] of Object.entries(baseline.charts ?? {})) {
      const chart = outputs.get(path)!.chart!;
      expect(chart.truncated, path).toBe(false);
      expect(sorted(chart.groups.map(group => [group.label, group.value, group.records])), path).toEqual(sorted(structuredClone(groups)));
    }
    for (const [path, heatmap] of Object.entries(baseline.heatmaps ?? {})) expect(outputs.get(path)!.heatmap, path).toEqual({
      from: heatmap.from, to: TODAY, days: heatmap.days.map(([offset, count]) => ({ day: addDays(TODAY, offset), count })),
    });
    for (const { input, result } of actions) {
      const recordId = ids[input.entity]![input.key]!, day = seedValue(input.context.day, ids);
      let entity: string, values: Record<string, unknown>;
      if (input.entity === 'habit') { entity = 'entry'; values = { habit: { id: recordId }, day }; }
      else if (input.entity === 'plant') { entity = 'watering'; values = { plant: { id: recordId }, day, days_ago: Math.round((Date.parse(TODAY) - Date.parse(String(day))) / 86_400_000) }; }
      else {
        const chore = seedValue(fixture.seeds.records.chore!.find(seed => seed.key === input.key)!.values, ids) as Record<string, unknown>;
        entity = 'done'; values = { chore: { id: recordId }, kid: { id: chore.kid }, points: chore.points, day };
      }
      expect(result.created).toHaveLength(1);
      expect(result.created[0]).toMatchObject({ entity, values, createdBy: contributor.personId, createdAt: NOW });
      expect(result.updated).toEqual([]); expect(result.trashed).toEqual([]); expect(result.instruction).toBeNull();
      expect(result.receipt).toMatchObject({ id: expect.any(String), expiresAt: '2026-11-12T23:31:00.000Z' });
      expect(await get(contributor, app, result.created[0]!.id)).toMatchObject({ entity, values });
    }
  });

  it('allows Contributor writes and refuses the same direct Viewer requests', async () => {
    const { app, ids } = apps.get(fixture.key)!, first = app.spec.entities[0]!, seed = fixture.seeds.records[first.key]![0]!;
    const path = `/api/apps/${app.appId}`, values = seedValue(seed.values, ids);
    await viewer.json(`${path}/records`, 'POST', { entity: first.key, items: [{ values }] }, 403);
    const [record] = await contributor.json<RecordRow[]>(`${path}/records`, 'POST', { entity: first.key, items: [{ values }] }, 201);
    await viewer.json(`${path}/records/${record!.id}`, 'PATCH', { values: { [first.titleField!]: 'Changed' } }, 403);
    expect(await contributor.json<RecordRow>(`${path}/records/${record!.id}`, 'PATCH', { values: { [first.titleField!]: 'Changed' } })).toMatchObject({ values: { [first.titleField!]: 'Changed' } });
    await viewer.json(`${path}/records/${record!.id}`, 'DELETE', undefined, 403);
    await contributor.json(`${path}/records/${record!.id}`, 'DELETE', undefined, 204);
    const action = fixture.seeds.actions?.[0];
    if (action) {
      const input = { entity: action.entity, action: action.action, recordId: ids[action.entity]![action.key], context: { day: TODAY } };
      await viewer.json(`${path}/actions/run`, 'POST', input, 403);
      const result = await contributor.json<ActionOut>(`${path}/actions/run`, 'POST', input);
      expect(result.created).toHaveLength(1);
      await contributor.json(`${path}/actions/undo`, 'POST', { receipt: result.receipt!.id });
    }
  });

  it('queries every Block of an empty App for Contributor and Viewer without inventing data', async () => {
    const app = await createApp(fixture);
    try {
      for (const person of [contributor, viewer]) for (const view of app.spec.views ?? []) for (const { block, path } of blocksOf(view, '')) {
        const out = await query(person, app, view.key, path);
        if (out.records) { expect(out.records).toEqual([]); expect(out.rows).toEqual([]); expect(out.nextCursor).toBeNull(); }
        if (block.type === 'metric') {
          let empty: number | string | null = null;
          if (block.value.agg === 'count') empty = 0;
          if (block.value.agg === 'sum') {
            const field = app.spec.entities.find(entity => entity.key === block.entity)!.fields.find(field => field.key === block.value.field)!;
            empty = field.type === 'decimal' ? '0.00' : 0;
          }
          expect(out.metric).toMatchObject({ value: empty, records: 0 });
        }
        if (out.chart) expect(out.chart).toEqual({ groups: [], truncated: false });
        if (out.totals) for (const total of Object.values(out.totals)) expect(total).toMatchObject({ value: '0.00', records: 0 });
        if (out.heatmap) expect(out.heatmap.days).toEqual([]);
      }
    } finally { await w.owner.json(`/api/apps/${app.appId}`, 'DELETE', { name: app.spec.name }, 204); }
  });
});

it('keeps a Private expense out of another member’s Records, Rollups, metrics and charts', async () => {
  const { app, ids } = apps.get('01-family-budget')!, path = `/api/apps/${app.appId}`;
  const [secret] = await contributor.json<RecordRow[]>(`${path}/records`, 'POST', { entity: 'expense', items: [{
    values: { title: 'Private present', amount: '9.99', category: ids.category!.fun, date: TODAY }, visibility: 'private',
  }] }, 201);
  await viewer.json(`${path}/records/${secret!.id}`, 'GET', undefined, 404);
  for (const person of [contributor, w.owner]) {
    expect(await get(person, app, secret!.id)).toMatchObject({ visibility: 'private' });
    expect((await get(person, app, ids.category!.fun!)).values.spent).toBe('120.49');
    expect((await query(person, app, 'month', '/blocks/0')).metric!.value).toBe('507.63');
    expect((await query(person, app, 'trend', '/blocks/1')).totals!.amount!.value).toBe('683.73');
    expect((await query(person, app, 'limits', '/blocks/1')).totals!.spent!.value).toBe('120.49');
  }
  expect((await get(viewer, app, ids.category!.fun!)).values.spent).toBe('110.50');
  expect((await query(viewer, app, 'month', '/blocks/0')).metric).toMatchObject({ value: '497.64', records: 8 });
  expect((await query(viewer, app, 'trend', '/blocks/1')).totals!.amount!.value).toBe('673.74');
  expect((await query(viewer, app, 'limits', '/blocks/1')).totals!.spent!.value).toBe('110.50');
  expect((await query(viewer, app, 'month', '/blocks/2')).chart!.groups.find(group => group.label === 'Fun')).toMatchObject({ value: '110.50', records: 2 });
  const page = await viewer.json<{ records: RecordRow[] }>(`${path}/records/query`, 'POST', { entity: 'expense' });
  expect(page.records.map(record => record.id)).not.toContain(secret!.id);
});

it('Finding #13 / plan risk 2: Reading List board counts include every page while Records page once each', async () => {
  const app = await createApp(corpus.find(fixture => fixture.key === '04-reading')!), path = `/api/apps/${app.appId}`;
  const records: RecordRow[] = [];
  for (let start = 0; start < 123; start += 100) records.push(...await contributor.json<RecordRow[]>(`${path}/records`, 'POST', {
    entity: 'book', items: Array.from({ length: Math.min(100, 123 - start) }, (_, i) => ({ values: {
      title: `Book ${String(start + i).padStart(3, '0')}`, status: 'done', pages: 10, genre: 'novel', finished: TODAY,
    } })),
  }, 201));
  for (const person of [contributor, viewer]) {
    expect((await query(person, app, 'shelf', '/blocks/0', { limit: 50, variables: { who: contributor.personId } })).board?.groups).toEqual([{ key: 'done', label: 'Read', value: 123, records: 123 }]);
    const seen: string[] = [], lengths: number[] = [];
    let cursor: string | null = null;
    do {
      const page = await query(person, app, 'all', '/blocks/0', { limit: 50, ...(cursor && { cursor }) });
      seen.push(...page.records!.map(record => record.id)); lengths.push(page.records!.length); cursor = page.nextCursor!;
      expect(lengths.length).toBeLessThanOrEqual(3);
    } while (cursor);
    expect(lengths).toEqual([50, 50, 23]);
    expect(new Set(seen).size).toBe(123);
    expect(seen.sort()).toEqual(records.map(record => record.id).sort());
    expect((await query(person, app, 'stats', '/blocks/1')).metric).toEqual({ value: 1230, records: 123 });
    expect((await query(person, app, 'stats', '/blocks/4')).chart!.groups).toEqual([{ key: 'novel', label: 'Novel', value: 123, records: 123 }]);
  }
});

it('keeps personal habit streaks and ticks separate, and unticks only the actor’s completion', async () => {
  const { app, ids } = apps.get('03-health')!, path = `/api/apps/${app.appId}`;
  const id = ids.habit!['walk-10k-steps']!;
  expect((await get(viewer, app, id)).values).toMatchObject({ week_count: 0, streak: 0 });
  expect((await query(viewer, app, 'today', '/blocks/0')).metric).toEqual({ value: 0, records: 0 });
  const ownerLog = await w.owner.json<ActionOut>(`${path}/actions/run`, 'POST', { entity: 'habit', action: 'log_day', recordId: id, context: { day: TODAY } });
  const untick = await contributor.json<ActionOut>(`${path}/actions/run`, 'POST', { entity: 'habit', action: 'unlog_day', recordId: id, context: { day: TODAY } });
  expect(untick.created).toEqual([]); expect(untick.trashed).toHaveLength(1);
  expect((await get(w.owner, app, ownerLog.created[0]!.id)).createdBy).toBe(w.owner.personId);
  expect((await get(contributor, app, id)).values).toMatchObject({ week_count: 2, streak: 2 });
  await contributor.json(`${path}/actions/undo`, 'POST', { receipt: untick.receipt!.id });
  expect((await get(contributor, app, id)).values).toMatchObject({ week_count: 3, streak: 3 });
});

it('Finding #28: watering Action returns Basil with refreshed last/next watering as subject', async () => {
  const { app, ids } = apps.get('09-plants')!, basil = ids.plant!.basil!, input = { appId: app.appId, entity: 'plant', action: 'water', recordId: basil, context: { day: TODAY } };
  const web = await contributor.json<ActionOut>(`/api/apps/${app.appId}/actions/run`, 'POST', input);
  expect(web.subject).toMatchObject({ id: basil, values: { last: TODAY, next: addDays(TODAY, 2), thirsty: false } });
  expect(web.updated).toEqual([]);
  await contributor.json(`/api/apps/${app.appId}/actions/undo`, 'POST', { receipt: web.receipt!.id });
  const mcp = await agent.call<{ subject: RecordRow | null }>('action_run', input);
  expect(mcp.subject).toMatchObject({ id: basil, values: { last: TODAY, next: addDays(TODAY, 2) } });
});

it('Plan risk 1: two phones increment a Pantry counter without losing a delta; Undo preserves intervening writes', async () => {
  const { app, ids } = apps.get('02-pantry')!, path = `/api/apps/${app.appId}/records/${ids.item!.eggs}`;
  type Write = RecordRow & { undo: { revision: number; specSeq: number } };
  const people = [contributor, w.owner], delta = { op: 'increment', field: 'quantity', by: 1 };
  const writes = await Promise.all(people.map(async (person, i) => {
    const response = await person.request(path, 'PATCH', delta, { 'Idempotency-Key': `phone-${i}` });
    expect(response.status).toBe(200);
    return { person, write: await response.json() as Write };
  }));
  expect((await get(viewer, app, ids.item!.eggs!)).values.quantity).toBe(8);
  const [earlier, later] = writes.sort((a, b) => a.write.undo.revision - b.write.undo.revision);
  // The earlier phone's Undo would erase the later delta: refused. The later one restores the value between them.
  await earlier!.person.json(`${path}/undo`, 'POST', earlier!.write.undo, 409);
  expect((await later!.person.json<RecordRow>(`${path}/undo`, 'POST', later!.write.undo)).values.quantity).toBe(7);
});

it('Finding #1: Runtime and MCP filter, sort and count the same bounded derived lists', async () => {
  const readerAgent = await viewer.agent('read');
  for (const [key, entity, field, op, value, view, list, metric, count] of [
    ['09-plants', 'plant', 'thirsty', 'eq', true, 'today', 1, 0, 2],
    ['01-family-budget', 'category', 'over', 'eq', true, 'limits', 1, 2, 1],
    ['06-crm', 'client', 'unpaid', 'gt', '0', 'clients', 1, 2, 2],
    ['05-maintenance', 'asset', 'open', 'gt', 0, 'assets', 1, 2, 3],
  ] as const) {
    const { app } = apps.get(key)!;
    const filter = { field, op, value }, sort = [{ field, direction: 'desc' }];
    const page = await readerAgent.call<{ records: RecordRow[] }>('records_query', { appId: app.appId, entity, filter, sort });
    const runtime = await query(viewer, app, view, `/blocks/${list}`);
    expect(page.records.map(r => r.id).sort()).toEqual(runtime.records!.map(r => r.id).sort());
    expect(page.records).toHaveLength(count);
    expect(await readerAgent.call('records_query', { appId: app.appId, entity, filter, aggregate: { agg: 'count' } })).toMatchObject({ value: count, records: count });
    expect((await query(viewer, app, view, `/blocks/${metric}`)).metric).toMatchObject({ value: count, records: count });
  }
});

it('Finding #17 / plan risk 2: signed chart aggregates keep refunds visible to each reader', async () => {
  const fixture = structuredClone(corpus.find(fixture => fixture.key === '01-family-budget')!);
  const amount = fixture.spec.entities.find(entity => entity.key === 'expense')!.fields.find(field => field.key === 'amount')!;
  if (amount.type === 'decimal') delete amount.min;
  const app = await createApp(fixture), seeded = await seedApp(contributor, app, fixture.seeds);
  await contributor.json(`/api/apps/${app.appId}/records`, 'POST', { entity: 'expense', items: [{ values: { title: 'Refund', amount: '-200.00', category: seeded.ids.category!.groceries, date: TODAY, paid_by: contributor.personId } }] }, 201);
  for (const person of [contributor, viewer]) {
    const pie = (await query(person, app, 'month', '/blocks/2')).chart!;
    expect(pie.groups.find(group => group.label === 'Groceries')).toMatchObject({ value: '-50.75', records: 4 });
    expect((await query(person, app, 'month', '/blocks/3')).chart!.groups[0]).toMatchObject({ value: '297.64' });
  }
});
it('Plan risk 3: compare filter advice preserves explicit scope and queries use the new App day at midnight', async () => {
  const fixture = structuredClone(corpus.find(fixture => fixture.key === '03-health')!);
  const metric = fixture.spec.views!.find(view => view.key === 'training')!.blocks[0]!;
  if (metric.type !== 'metric') throw new Error('Training metric missing');
  const person = { field: '$createdBy', op: 'eq', value: { currentPerson: true } } as const;
  metric.compare!.filter = { field: 'day', op: 'eq', value: { relative: 'lastWeek' } };
  let result = validateSpec(fixture.spec, { features: SLICE4_FEATURES, limits: DEFAULT_LIMITS });
  expect(result.ok && result.advice.some(item => item.path.endsWith('/compare/filter'))).toBe(true);
  metric.compare!.filter = { and: [metric.compare!.filter, person] };
  result = validateSpec(fixture.spec, { features: SLICE4_FEATURES, limits: DEFAULT_LIMITS });
  expect(result.ok && result.advice.filter(item => item.path.endsWith('/compare/filter'))).toEqual([]);
  const { app } = apps.get('03-health')!;
  try {
    expect((await query(contributor, app, 'today', '/blocks/0')).metric?.value).toBe(2);
    vi.setSystemTime('2026-11-13T23:00:00.000Z');
    expect((await query(contributor, app, 'today', '/blocks/0')).metric?.value).toBe(0);
  } finally { vi.setSystemTime(new Date(NOW)); }
});

it('Finding #7: Maintenance, Clients and Trip Planner agendas expose upcoming work under both roles', async () => {
  for (const person of [contributor, viewer]) {
    const maintenance = apps.get('05-maintenance')!;
    const due = await query(person, maintenance.app, 'due', '/blocks/0');
    expect(due.calendar).toMatchObject({ from: TODAY, to: addDays(TODAY, 30) });
    expect(due.records!.map(record => record.id)).toEqual([maintenance.ids.service!['winter-tyres'], maintenance.ids.service!['yearly-boiler-service']]);
    expect(due.calendar!.days).toEqual(expect.arrayContaining([{ day: addDays(TODAY, 4), count: 1 }, { day: addDays(TODAY, 20), count: 1 }]));
    const crm = apps.get('06-crm')!;
    expect((await query(person, crm.app, 'follow_ups', '/blocks/0')).records!.map(record => record.id)).toEqual([crm.ids.deal!['menu-design'], crm.ids.deal!['exhibition-posters'], crm.ids.deal!.website]);
    const trip = apps.get('10-trip')!;
    const itinerary = await query(person, trip.app, 'itinerary', '/blocks/0');
    expect(itinerary.records).toHaveLength(4);
    expect(itinerary.calendar!.days).toEqual([{ day: addDays(TODAY, 1), count: 3 }, { day: addDays(TODAY, 2), count: 1 }]);
  }
});

for (const key of ['07-event', '10-trip']) it(`${key}: context defaults, explicit empty and captured create values`, async () => {
  const { app, ids } = apps.get(key)!;
  for (const [path, expectedContext] of Object.entries(expected[key]!.contexts!)) {
    const [view, index] = path.split('/'), { variable, entity, first, field, records } = expectedContext;
    const block = `/blocks/${index}`, id = ids[entity]![first]!;
    for (const person of [contributor, viewer]) {
      const selected = await query(person, app, view!, block);
      expect(selected.variables[variable]).toBe(id);
      expect(selected.create).toMatchObject({ values: { [field]: id }, missing: [] });
      expect(selected.records).toHaveLength(person === viewer ? expectedContext.viewerRecords ?? records : records);
      const empty = await query(person, app, view!, block, { variables: { [variable]: '' } });
      expect(empty).toMatchObject({ create: { missing: [entity] }, records: [], can: { create: false } });
    }
  }
});
