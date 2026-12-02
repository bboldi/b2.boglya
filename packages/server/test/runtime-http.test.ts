import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { testDb } from './helpers.ts';
import { createAuth } from '../src/auth/auth.ts';
import { loadConfig } from '../src/config.ts';
import { createApp, setMember } from '../src/domain/apps.ts';
import type { Actor, Role } from '../src/domain/policy.ts';
import { buildHttp } from '../src/http/app.ts';
import { createRecords } from '../src/domain/records.ts';
import { EVALUATION_LIMITS } from '../src/domain/evaluationBudget.ts';
import { actorOf, addDays, richHabit, todayOf } from './fixtures.ts';

const config = loadConfig({ PUBLIC_URL: 'http://localhost:3000', BETTER_AUTH_SECRET: 'test-secret-0123456789-0123456789-abc' });
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const f of cleanups.splice(0).reverse()) await f(); });

/** A habit App with an Owner, two Contributors (con, kim), a Viewer and an outsider, behind the real HTTP stack. */
async function world(change: (spec: any) => void = () => {}) {
  const db = await testDb(), auth = createAuth(db, config);
  const cookies: Record<string, string> = {}, actors: Record<string, Actor> = {};
  for (const personId of ['owner', 'con', 'kim', 'viewer', 'outsider']) {
    const now = new Date().toISOString(), token = `session-${personId}`;
    db.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt,isOperator,isBuilder,locale) VALUES (?,?,?,1,?,?,0,1,?)').run(personId, personId, `${personId}@x.io`, now, now, 'en');
    db.prepare('INSERT INTO session (id,token,userId,expiresAt,createdAt,updatedAt) VALUES (?,?,?,?,?,?)').run(personId, token, personId, new Date(Date.now() + 3600000).toISOString(), now, now);
    cookies[personId] = `better-auth.session_token=${encodeURIComponent(`${token}.${createHmac('sha256', config.authSecret).update(token).digest('base64')}`)}`;
    actors[personId] = { via: 'web', personId, isOperator: false, isBuilder: true };
  }
  const { spec, brief } = richHabit();
  change(spec);
  const { appId } = createApp(db, actors.owner!, spec, { brief });
  for (const [p, r] of [['con', 'contributor'], ['kim', 'contributor'], ['viewer', 'viewer']] as [string, Role][]) setMember(db, actors.owner!, appId, p, r);
  const http = buildHttp({ db, auth, cfg: config });
  cleanups.push(() => { http.dispose(); db.close(); });
  const req = (path: string, person = 'owner', method = 'GET', body?: unknown, headers: Record<string, string> = {}) => http.request(`${config.publicUrl.origin}${path}`, {
    method, headers: { host: config.publicUrl.host, cookie: `${cookies[person] ?? ''}; bg_csrf=test-csrf`, origin: config.publicUrl.origin, 'x-csrf-token': 'test-csrf', 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const api = `/api/apps/${appId}`;
  /** Sends a request and returns the JSON body after checking the status. */
  const json = async (path: string, person: string, method: string, body: unknown, status = 200): Promise<any> => {
    const r = await req(`${api}${path}`, person, method, body);
    expect(r.status, await r.clone().text()).toBe(status);
    return r.json();
  };
  const habit = async (name: string, values: object = {}) => (await json('/records', 'owner', 'POST', { entity: 'habit', items: [{ values: { name, ...values } }] }, 201))[0].id as string;
  const run = (person: string, action: string, recordId?: string, context?: unknown, status = 200) => json('/actions/run', person, 'POST', { entity: 'habit', action, recordId, context }, status);
  const today = todayOf(db, appId);
  const state = async (person: string, id: string, day = today) =>
    (await json('/blocks/query', person, 'POST', { view: 'today', block: '/blocks/0', variables: { day } })).rows.find((r: any) => r.id === id).leading.state;
  const entries = async (person = 'owner') => (await json('/records/query', person, 'POST', { entity: 'entry' })).records as any[];
  return { db, appId, api, req, json, habit, run, state, entries, today, spec, brief };
}

it('passes board column paging through HTTP and validates malformed, obsolete and non-board selections', async () => {
  const w = await world(spec => {
    spec.entities[0].fields.push({ key: 'state', label: 'State', type: 'choice', options: [{ key: 'todo', label: 'To do' }, { key: 'doing', label: 'Doing' }] });
    spec.views.push({ key: 'board', label: 'Board', blocks: [{ type: 'board', entity: 'habit', groupBy: 'state' }] });
  });
  await w.habit('Walk', { state: 'todo' }); const doing = await w.habit('Read', { state: 'doing' });
  const request = { view: 'board', block: '/blocks/0' };
  const selected = await w.json('/blocks/query', 'viewer', 'POST', { ...request, board: { column: 'doing' } });
  expect(selected.records.map((record: any) => record.id)).toEqual([doing]);
  expect(selected.board.groups).toMatchObject([{ key: 'todo', records: 1 }, { key: 'doing', records: 1 }]);
  expect((await w.json('/blocks/query', 'viewer', 'POST', request)).records).toHaveLength(2);
  expect((await w.json('/blocks/query', 'viewer', 'POST', { ...request, board: { column: null } })).records).toEqual([]);
  for (const board of [null, [], {}, { column: false }, { column: 'old' }])
    expect(await w.json('/blocks/query', 'viewer', 'POST', { ...request, board }, 422)).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
  await w.json('/blocks/query', 'viewer', 'POST', { view: 'today', block: '/blocks/0', board: { column: 'doing' } }, 422);
  expect(await w.json('/blocks/query', 'outsider', 'POST', { ...request, board: { column: 'old' } }, 404)).toMatchObject({ error: { code: 'NOT_FOUND' } });
});

it('projects Record queries through POST arrays and one JSON-encoded GET parameter', async () => {
  const w = await world(), id = await w.habit('Walk', { target: 3 });
  const full = await w.json('/records/query', 'viewer', 'POST', { entity: 'habit' });
  expect(full).not.toHaveProperty('fields');
  expect(full.records[0].values).toMatchObject({ name: 'Walk', target: 3, total: 0 });
  const projected = await w.json('/records/query', 'viewer', 'POST', { entity: 'habit', fields: ['target'] });
  expect(projected.fields).toEqual(['name', 'target']);
  expect(projected.records[0]).toEqual({ ...full.records[0], values: { name: 'Walk', target: 3 } });
  const get = await w.json(`/records?entity=habit&fields=${encodeURIComponent('[]')}`, 'viewer', 'GET', undefined);
  expect(get).toMatchObject({ fields: ['name'], records: [{ id, values: { name: 'Walk' }, flags: { grandfathered: [] } }], nextCursor: null, asOf: expect.any(String) });
  for (const fields of ['[]', null, ['name', 'name'], ['$createdAt'], ['unknown'], [1]]) {
    await w.json('/records/query', 'viewer', 'POST', { entity: 'habit', fields }, 422);
  }
  for (const param of ['broken', 'null', '%22name%22', '%7B%7D', '%5B%22name%22%2C%22name%22%5D', '[]&fields=[]']) {
    await w.json(`/records?entity=habit&fields=${param}`, 'viewer', 'GET', undefined, 422);
  }
  await w.json('/records/query', 'viewer', 'POST', { entity: 'habit', fields: [], aggregate: { agg: 'count' } }, 422);
  await w.json('/records/query', 'outsider', 'POST', { entity: 'habit', fields: [] }, 404);
});

it('passes Runtime title search through HTTP and validates it after App authorization', async () => {
  const w = await world(spec => {
    spec.views.push({ key: 'search', label: 'Search', blocks: [{ type: 'list', entity: 'habit', refine: true, create: true }] });
  });
  const id = await w.habit('Álma Őr'); await w.habit('Other');
  const input = { view: 'search', block: '/blocks/0' };
  expect((await w.json('/blocks/query', 'viewer', 'POST', { ...input, search: 'alma or' })).records.map((r: any) => r.id)).toEqual([id]);
  for (const search of [null, 1, [], {}, '🙂'.repeat(101)]) await w.json('/blocks/query', 'viewer', 'POST', { ...input, search }, 422);
  await w.json('/blocks/query', 'viewer', 'POST', { view: 'today', block: '/blocks/0', search: '' }, 422);
  expect(await w.json('/blocks/query', 'outsider', 'POST', { ...input, search: 123 }, 404)).toMatchObject({ error: { code: 'NOT_FOUND' } });
});

it('returns Computed values and assertion messages through HTTP forms and queries', async () => {
  const w = await world(spec => {
    const e = spec.entities[0];
    e.fields.push({ key: 'double_target', label: 'Double target', type: 'computed', resultType: 'number', integer: true, expression: { fn: 'mul', args: [{ field: 'target' }, { value: 2 }] } });
    e.assert = [{ when: { fn: 'gte', args: [{ field: 'target' }, { value: 2 }] }, message: 'Choose at least two.' }];
  });
  const id = await w.habit('Walk', { target: 3 });
  expect((await w.json(`/records/${id}`, 'viewer', 'GET', undefined)).values.double_target).toBe(6);
  expect((await w.json('/records/query', 'con', 'POST', { entity: 'habit', filter: { field: 'double_target', op: 'gte', value: 6 } })).records.map((r: any) => r.id)).toEqual([id]);
  const failed = await w.json(`/records/${id}`, 'con', 'PATCH', { values: { target: 1 } }, 422);
  expect(failed.error.details.assertions).toEqual([{ index: 0, fields: ['target'], message: 'Choose at least two.' }]);
});

it('serves History and Field restore under session permissions, exports only for Owners and imports a new App', async () => {
  const w = await world(), id = await w.habit('Run');
  await w.json(`/records/${id}`, 'con', 'PATCH', { values: { name: 'Running' } });
  const history = await w.json(`/records/${id}/history`, 'viewer', 'GET', undefined);
  expect(history.events[0]).toMatchObject({ actor: { name: 'con', clientName: null }, changes: [{ label: 'Habit', before: 'Run', after: 'Running' }] });
  const restore = { seq: history.events[0].seq, fieldId: history.events[0].changes[0].fieldId };
  await w.json(`/records/${id}/history/restore`, 'viewer', 'POST', restore, 403);
  expect((await w.json(`/records/${id}/history/restore`, 'con', 'POST', restore)).values.name).toBe('Run');
  // Like record_history: any App Member reads App History, filtered by visibility then and now.
  expect((await w.json('/history', 'viewer', 'GET', undefined)).events.length).toBeGreaterThan(0);
  expect((await w.json('/history?limit=1', 'owner', 'GET', undefined)).nextCursor).toBeTruthy();
  const exported = await w.req(`${w.api}/export`);
  expect(exported.status).toBe(200); expect(exported.headers.get('content-disposition')).toContain('attachment');
  await w.json('/export', 'con', 'GET', undefined, 403);
  const archive = await exported.json();
  const imported = await w.req('/api/apps/import', 'outsider', 'POST', archive);
  expect(imported.status, await imported.clone().text()).toBe(201);
  const created = await imported.json() as { appId: string };
  expect(created.appId).not.toBe(w.appId);
  expect(w.db.prepare('SELECT person_id, role FROM app_member WHERE app_id=?').all(created.appId)).toEqual([{ person_id: 'outsider', role: 'owner' }]);
  expect((await w.req('/api/apps/import', 'owner', 'POST', archive, { 'content-length': String(21 * 1024 * 1024) })).status).toBe(422);
});

describe('The Runtime routes over HTTP: Actions, undo, Blocks, detail, Brief', () => {
  it('the habit Recipe end to end: create habits, check, state, uncheck, per-person isolation, backfill', async () => {
    const w = await world(), { today } = w;
    const h = await w.habit('Run'), read = await w.habit('Read');
    expect([await w.state('con', h), await w.state('con', read)]).toEqual([false, false]);

    const done = await w.run('con', 'log_day', h, { day: today });
    expect(done).toMatchObject({ subject: { id: h, values: { week_count: 1, total: 1 } }, created: [{ entity: 'entry', createdBy: 'con', values: { day: today, habit: { id: h, title: 'Run' } } }], updated: [], trashed: [], instruction: null,
      receipt: { id: expect.stringMatching(/^u_/), expiresAt: expect.any(String) } });
    expect([await w.state('con', h), await w.state('con', read)]).toEqual([true, false]);
    // The Rollup Field is returned by the Record reads, per reader.
    expect((await w.json(`/records/${h}`, 'con', 'GET', undefined)).values).toMatchObject({ week_count: 1, total: 1 });
    expect((await w.json(`/records/${h}`, 'kim', 'GET', undefined)).values).toMatchObject({ week_count: 0, total: 1 });
    const listed = await w.json('/records/query', 'con', 'POST', { entity: 'habit', sort: [{ field: 'name' }] });
    expect(listed.records.map((r: any) => [r.values.name, r.values.week_count])).toEqual([['Read', 0], ['Run', 1]]);
    expect((await w.req(`${w.api}/records?entity=habit`, 'con')).status).toBe(200);

    // kim has her own tick.
    expect(await w.state('kim', h)).toBe(false);
    await w.run('kim', 'log_day', h, { day: today });
    expect([await w.state('kim', h), await w.state('con', h)]).toEqual([true, true]);
    // Uncheck: con's completion goes to Trash, kim's stays.
    expect(await w.run('con', 'unlog_day', h, { day: today })).toMatchObject({ subject: { id: h, values: { week_count: 0 } }, created: [], trashed: [done.created[0].id] });
    expect([await w.state('con', h), await w.state('kim', h)]).toEqual([false, true]);
    // Backfill with a day in the context.
    const yesterday = addDays(today, -1);
    await w.run('con', 'log_day', h, { day: yesterday });
    expect([await w.state('con', h, yesterday), await w.state('con', h), await w.state('kim', h, yesterday)]).toEqual([true, false, false]);
    expect((await w.entries()).map((r) => [r.createdBy, r.values.day]).sort()).toEqual([['con', yesterday], ['kim', today]]);
  });

  it('undo restores, and conflicts when a touched Record changed since', async () => {
    const w = await world(), { today } = w;
    const h = await w.habit('Run');
    const done = await w.run('con', 'log_day', h, { day: today });
    const undo = (person: string, receipt: unknown, status = 200) => w.json('/actions/undo', person, 'POST', { receipt }, status);
    // Only the person who ran it, and only with a session that passes CSRF.
    expect((await undo('kim', done.receipt.id, 404)).error.code).toBe('NOT_FOUND');
    expect((await w.req(`${w.api}/actions/undo`, 'con', 'POST', { receipt: done.receipt.id }, { 'x-csrf-token': 'wrong' })).status).toBe(403);
    expect(await undo('con', done.receipt.id)).toEqual({ recordIds: [done.created[0].id] });
    expect(await w.state('con', h)).toBe(false);
    expect(await undo('con', done.receipt.id, 409)).toMatchObject({ error: { code: 'CONFLICT', message: 'This Action run was already undone' } });
    expect((await undo('con', 42, 422)).error.message).toBe('receipt must be a string');

    // Undo of an uncheck brings the completion back.
    await w.run('con', 'log_day', h, { day: today });
    const off = await w.run('con', 'unlog_day', h, { day: today });
    await undo('con', off.receipt.id);
    expect(await w.state('con', h)).toBe(true);

    // Someone changes the habit after "pause": the undo is refused and nothing is reverted.
    const paused = await w.run('con', 'pause', h);
    expect(paused).toMatchObject({ updated: [{ id: h, values: { active: false } }], instruction: { navigate: 'habits' } });
    await w.json(`/records/${h}`, 'owner', 'PATCH', { values: { name: 'Run far' } });
    expect((await undo('con', paused.receipt.id, 409)).error).toMatchObject({ code: 'CONFLICT', message: expect.stringMatching(/changed again afterwards/) });
    expect((await w.json(`/records/${h}`, 'con', 'GET', undefined)).values).toMatchObject({ active: false, name: 'Run far' });
  });

  it('is all or nothing, and refuses what the person may not do without revealing hidden Records', async () => {
    const w = await world(), { today } = w;
    const h = await w.habit('Run', { target: 7 });
    // The second step fails (7 + 5 is above the maximum), so the completion of the first step is not kept.
    const failed = await w.run('con', 'log_and_raise', h, { day: today }, 422);
    expect(failed.error).toMatchObject({ code: 'VALIDATION_ERROR', message: 'Action "log_and_raise", step 2: "target": 12 is above the maximum 7' });
    expect(await w.entries()).toEqual([]);
    // Viewer: forbidden. Outsider and unknown Record: not found. No session: unauthorized. Bad context: validation.
    expect((await w.run('viewer', 'log_day', h, { day: today }, 403)).error).toEqual({ code: 'FORBIDDEN', message: 'Not allowed: record.create' });
    expect((await w.run('outsider', 'log_day', h, { day: today }, 404)).error.code).toBe('NOT_FOUND');
    expect((await w.run('con', 'log_day', 'r_nope', { day: today }, 404)).error.code).toBe('NOT_FOUND');
    expect((await w.req(`${w.api}/actions/run`, 'nobody', 'POST', { entity: 'habit', action: 'log_day', recordId: h, context: { day: today } })).status).toBe(401);
    expect((await w.run('con', 'log_day', h, {}, 422)).error.message).toMatch(/needs a value for "day"/);
    expect((await w.json('/actions/run', 'con', 'POST', { action: 'log_day' }, 422)).error.message).toBe('entity must be a string');
    expect(await w.entries()).toEqual([]);

    // con keeps a Private completion. kim cannot see it in any count; the Owner can, but cannot trash it through an Action.
    const secret = (await w.json('/records', 'con', 'POST', { entity: 'entry', items: [{ values: { habit: h, day: today }, visibility: 'private' }] }, 201))[0];
    const totals = async (person: string) => {
      const block = await w.json('/blocks/query', person, 'POST', { view: 'today', block: '/blocks/0', variables: { day: today } });
      const record = await w.json(`/records/${h}`, person, 'GET', undefined);
      return [record.values.total, block.records[0].values.total, block.rows[0].supporting[1].state, (await w.entries(person)).length];
    };
    expect(await totals('con')).toEqual([1, 1, 1, 1]);
    expect(await totals('owner')).toEqual([1, 1, 1, 1]);
    expect(await totals('kim')).toEqual([0, 0, 0, 0]);
    expect(await totals('viewer')).toEqual([0, 0, 0, 0]);
    expect((await w.req(`${w.api}/records/${secret.id}`, 'kim')).status).toBe(404);
    expect((await w.run('owner', 'clear_all', h, undefined, 403)).error).toEqual({ code: 'FORBIDDEN', message: 'Not allowed to change this Record' });
    // kim's "clear all" does not reach it either, and tells her nothing about it.
    expect(await w.run('kim', 'clear_all', h)).toMatchObject({ created: [], trashed: [expect.any(String)] });
    expect(await totals('con')).toEqual([1, 1, 1, 1]);
  });

  it('the Block route returns what a data Block needs, and says what is wrong with a request', async () => {
    const w = await world(), { today } = w;
    const h = await w.habit('Run', { target: 1 });
    await w.run('con', 'log_day', h, { day: today });
    const out = await w.json('/blocks/query', 'con', 'POST', { view: 'today', block: '/blocks/0', variables: { day: today } });
    expect(out).toMatchObject({
      seq: 1, asOf: expect.any(String), variables: { day: today }, block: { visible: true, emphasis: 'neutral' }, nextCursor: null,
      can: { create: true, actions: { log_day: true, unlog_day: true } },
      records: [{ id: h, values: { name: 'Run', week_count: 1 } }],
      rows: [{ id: h, editable: true, emphasis: 'success', leading: { visible: true, emphasis: 'neutral', state: true },
        supporting: [{ visible: true, emphasis: 'neutral', state: 1, target: 1 }, { visible: true, emphasis: 'neutral', state: 1, target: 1 }] }],
    });
    expect((await w.json('/blocks/query', 'viewer', 'POST', { view: 'today', block: '/blocks/0' })).can).toEqual({ create: false, actions: { log_day: false, unlog_day: false } });
    expect((await w.json('/blocks/query', 'con', 'POST', { view: 'today', block: '/blocks/7' }, 422)).error.message).toMatch(/has no Block at/);
    expect((await w.json('/blocks/query', 'con', 'POST', { view: 'today', block: '/blocks/0', variables: { day: 'soon' } }, 422)).error.message).toMatch(/must be a day written YYYY-MM-DD/);
    expect((await w.json('/blocks/query', 'con', 'POST', { view: 'today', block: '/blocks/0', limit: 51 }, 422)).error.message).toMatch(/from 1 to 50/);
    expect((await w.json('/blocks/query', 'outsider', 'POST', { view: 'today', block: '/blocks/0' }, 404)).error.code).toBe('NOT_FOUND');
    // The Record routes share per-reader Rollup sorting with Blocks.
    expect((await w.json('/records/query', 'con', 'POST', { entity: 'habit', sort: [{ field: 'total' }] })).records).toHaveLength(1);
  });

  it('the Block route takes the refinement of a person: a further filter, their own order, and the Block conditions they turned off', async () => {
    // "habits" gains two tables a person may refine (/blocks/n and /blocks/n+1) and one they may not.
    let n = 0;
    const w = await world((spec) => {
      spec.entities[0].allowPrivate = true;
      n = spec.views[1].blocks.length;
      spec.views[1].blocks.push(
        { type: 'table', entity: 'habit', refine: true, sort: [{ field: 'name' }], fields: ['target'],
          filter: { and: [{ field: 'active', op: 'eq', value: true }, { field: 'target', op: 'gte', value: 2 }, { or: [{ field: 'name', op: 'ne', value: 'Nap' }, { field: 'target', op: 'eq', value: 7 }] }] } },
        { type: 'cards', entity: 'habit', refine: true, sort: [{ field: 'name' }], fields: ['target'], filter: { field: 'active', op: 'eq', value: true } },
        { type: 'table', entity: 'habit', refine: false, sort: [{ field: 'name' }], fields: ['target'], filter: { field: 'active', op: 'eq', value: true } },
      );
    });
    await w.habit('Run', { target: 3 }); await w.habit('Read', { target: 5 }); await w.habit('Stretch', { target: 4, active: false });
    await w.habit('Walk', { target: 1 }); await w.habit('Idle', { target: 1, active: false }); await w.habit('Nap', { target: 2, active: false });
    // kim keeps a Private habit that is not active: the Block's own filter hides it from everyone, privacy from con.
    await w.json('/records', 'kim', 'POST', { entity: 'habit', items: [{ values: { name: 'Secret', target: 6, active: false }, visibility: 'private' }] }, 201);
    const table = `/blocks/${n}`, cards = `/blocks/${n + 1}`, fixed = `/blocks/${n + 2}`;
    const names = async (person: string, block: string, more: object = {}) => (await w.json('/blocks/query', person, 'POST', { view: 'habits', block, ...more })).records.map((r: any) => r.values.name);
    const refused = async (block: string, more: object) => (await w.json('/blocks/query', 'con', 'POST', { view: 'habits', block, ...more }, 422)).error.message;

    // Nothing sent: the Block exactly as the App Spec declares it.
    expect(await names('con', table)).toEqual(['Read', 'Run']);
    // The person's own order replaces the Block's; their filter is ANDed with it.
    expect(await names('con', table, { sort: [{ field: 'target', direction: 'desc' }] })).toEqual(['Read', 'Run']);
    expect(await names('con', table, { sort: [{ field: 'target' }] })).toEqual(['Run', 'Read']);
    expect(await names('con', table, { sort: [] })).toEqual(['Read', 'Run']);
    expect(await names('con', table, { filter: { field: 'target', op: 'eq', value: 5 } })).toEqual(['Read']);
    // "All": the Block's own condition on that Field is off; every other condition of the Block still applies.
    expect(await names('con', table, { drop: ['active'] })).toEqual(['Read', 'Run', 'Stretch']);
    expect(await names('con', table, { drop: ['active'], filter: { field: 'active', op: 'ne', value: true }, sort: [{ field: '$createdAt', direction: 'desc' }] })).toEqual(['Stretch']);
    expect(await names('con', cards, { drop: ['active'] })).toEqual(['Idle', 'Nap', 'Read', 'Run', 'Stretch', 'Walk']);
    expect(await names('con', cards, { drop: [] })).toEqual(['Read', 'Run', 'Walk']);

    // Turning a Block condition off never widens what the reader may see: someone else's Private Record stays invisible.
    expect(await names('kim', table, { drop: ['active'] })).toEqual(['Read', 'Run', 'Secret', 'Stretch']);
    expect(await names('owner', table, { drop: ['active'] })).toEqual(['Read', 'Run', 'Secret', 'Stretch']); // an Owner reads others' Private Records
    expect(await names('viewer', table, { drop: ['active'] })).toEqual(['Read', 'Run', 'Stretch']);
    expect(await names('viewer', cards, { drop: ['active'], filter: { field: 'name', op: 'eq', value: 'Secret' } })).toEqual([]);
    expect(await names('con', cards, { drop: ['active'], sort: [{ field: 'target', direction: 'desc' }, { field: 'name' }] })).toEqual(['Read', 'Stretch', 'Run', 'Nap', 'Idle', 'Walk']);
    expect((await w.req(`${w.api}/blocks/query`, 'outsider', 'POST', { view: 'habits', block: table, drop: ['active'] })).status).toBe(404);

    // Only a single top-level "eq" condition on a Field can be turned off.
    expect(await refused(table, { drop: ['target'] })).toMatch(/no single top-level "eq" condition on "target"/);
    expect(await refused(table, { drop: ['name'] })).toMatch(/no single top-level "eq" condition on "name"/); // only inside a group
    expect(await refused(cards, { drop: ['target'] })).toMatch(/no single top-level "eq" condition on "target"/);
    expect(await refused(table, { drop: ['nope'] })).toMatch(/"nope" is not a Field of "habit"/);
    for (const drop of ['active', ['$createdBy'], ['active', 'active'], [7], { active: true }]) expect(await refused(table, { drop })).toBe('drop must be a list of at most 50 different Field Keys');
    // The order follows the shared per-reader records_query rules.
    expect(await names('con', table, { sort: [{ field: 'total' }] })).toHaveLength(2);
    expect(await refused(table, { sort: [{ field: 'nope' }] })).toMatch(/unknown Field "nope"/);
    expect(await refused(table, { sort: [{ field: 'name' }, { field: 'target' }, { field: 'active' }, { field: '$createdAt' }] })).toMatch(/sort/);
    expect(await names('con', table, { filter: { field: 'total', op: 'eq', value: 1 } })).toEqual([]);
    // A Block without "refine": true takes neither, so the App Spec decides where a person may refine.
    for (const more of [{ drop: ['active'] }, { sort: [{ field: 'name' }] }, { drop: [] }]) {
      expect(await refused(fixed, more)).toMatch(/does not take "sort" or "drop".*"refine": true/);
      expect((await w.json('/blocks/query', 'con', 'POST', { view: 'today', block: '/blocks/0', ...more }, 422)).error.message).toMatch(/does not take "sort" or "drop"/);
    }
    expect(await names('con', fixed)).toEqual(['Read', 'Run', 'Walk']);

    // A cursor belongs to one refinement.
    const first = await w.json('/blocks/query', 'con', 'POST', { view: 'habits', block: table, drop: ['active'], limit: 2 });
    expect(first.records.map((r: any) => r.values.name)).toEqual(['Read', 'Run']);
    expect(await names('con', table, { drop: ['active'], limit: 2, cursor: first.nextCursor })).toEqual(['Stretch']);
    expect(await refused(table, { limit: 2, cursor: first.nextCursor })).toMatch(/Invalid cursor/);
    expect(await refused(table, { drop: ['active'], sort: [{ field: 'target' }], limit: 2, cursor: first.nextCursor })).toMatch(/Invalid cursor/);
  });

  it('the detail route returns the conditional presentation of the Field references of the Entity detail', async () => {
    const w = await world(), { today } = w;
    const spec = (await w.json('', 'owner', 'GET', undefined)).spec;
    spec.entities[0].detail = { fields: ['name', { field: 'target', emphasis: [{ when: { fn: 'gte', args: [{ field: 'week_count' }, { field: 'target' }] }, use: 'success' }] },
      { field: 'start', visibleWhen: { field: 'active' } }, 'week_count'] };
    await w.json('', 'owner', 'PUT', { baseSeq: 1, spec });
    const h = await w.habit('Run', { target: 1 }), paused = await w.habit('Read', { active: false });
    expect(await w.json(`/records/${h}/detail`, 'con', 'GET', undefined)).toEqual({ seq: 2, fields: { target: { visible: true, emphasis: 'neutral' }, start: { visible: true, emphasis: 'neutral' } } });
    await w.run('con', 'log_day', h, { day: today });
    // Per reader: con reached the target, kim did not.
    expect((await w.json(`/records/${h}/detail`, 'con', 'GET', undefined)).fields.target).toEqual({ visible: true, emphasis: 'success' });
    expect((await w.json(`/records/${h}/detail`, 'kim', 'GET', undefined)).fields.target).toEqual({ visible: true, emphasis: 'neutral' });
    expect((await w.json(`/records/${paused}/detail`, 'viewer', 'GET', undefined)).fields.start).toEqual({ visible: false, emphasis: 'neutral' });
    expect((await w.json(`/records/${h}/detail`, 'outsider', 'GET', undefined, 404)).error.code).toBe('NOT_FOUND');
    expect((await w.json('/records/r_0000000000000000/detail', 'con', 'GET', undefined, 404)).error.code).toBe('NOT_FOUND');
  });

  it('describes the App with its Brief, and gates Spec changes on the Brief', async () => {
    const w = await world();
    const d = await w.json('', 'viewer', 'GET', undefined);
    expect(d.brief).toEqual(w.brief);
    expect(d).not.toHaveProperty('controls');
    const expanded = await w.json('?expand=true', 'viewer', 'GET', undefined);
    expect(expanded.controls).toHaveLength(4);
    expect(expanded.expanded.derived).toContain('/entities/0/detail');

    // Removing the uncheck contradicts the stored Brief; with an updated Brief it is saved.
    const next = structuredClone(d.spec);
    delete next.views[0].blocks[0].leading.on.uncheck;
    next.entities[0].actions = next.entities[0].actions.filter((a: any) => a.key !== 'unlog_day');
    const stopped = await w.json('', 'owner', 'PUT', { baseSeq: 1, spec: next }, 422);
    expect(stopped.error.details.briefIssues.map((i: any) => i.path)).toEqual(['/activities/1/action', '/decisions']);
    const brief = structuredClone(w.brief); brief.activities.splice(1, 1); brief.decisions.push({ question: 'undo-missing', answer: 'permanent', by: 'person' });
    expect((await w.json('', 'owner', 'PUT', { baseSeq: 1, spec: next, brief }, 422)).error.details.briefIssues[0].message).toMatch(/"auto" mode/);
    brief.decisions[1].by = 'agent';
    expect(await w.json('', 'owner', 'PUT', { baseSeq: 1, spec: next, brief })).toMatchObject({ seq: 2 });
    expect((await w.json('', 'owner', 'GET', undefined)).brief).toEqual(brief);
    expect((await w.json('/restore', 'owner', 'POST', { seq: 1, baseSeq: 2 })).seq).toBe(3);
    expect((await w.json('', 'owner', 'GET', undefined)).brief).toEqual(w.brief);
  });

  it('any other dslVersion is rejected with one plain message, and the App stays as it was', async () => {
    const w = await world(), { today } = w;
    const d = await w.json('', 'owner', 'GET', undefined);
    for (const version of ['1', '3']) {
      const rejected = await w.json('', 'owner', 'PUT', { baseSeq: 1, spec: { ...d.spec, dslVersion: version, name: 'Other' } }, 422);
      expect(rejected.error.code).toBe('VALIDATION_ERROR');
      expect(rejected.error.details.issues).toEqual([{ path: '/dslVersion', message: expect.stringMatching(new RegExp(`^dslVersion must be "2", and this App Spec says "${version}"\\. This is the only App Spec version Boglya accepts`)) }]);
    }
    expect(await w.json('', 'owner', 'GET', undefined)).toMatchObject({ seq: 1, name: d.name });
    const h = await w.habit('Run');
    await w.run('con', 'log_day', h, { day: today });
    expect(await w.state('con', h)).toBe(true);
  });
});

async function contextWorld(selectFirst = false) {
  return world(spec => {
    spec.entities[0].allowPrivate = true;
    spec.entities.push({ key: 'guest', label: 'Guest', titleField: 'name', allowPrivate: false, form: { fields: ['name'] }, fields: [
      { key: 'name', label: 'Name', type: 'text', required: true }, { key: 'habit', label: 'Habit', type: 'relation', target: 'habit', required: true },
      { key: 'invited', label: 'Invited', type: 'boolean' },
    ] });
    spec.views.push({ key: 'guests', label: 'Guests', variables: [{ name: 'parent', type: 'record', entity: 'habit', selectFirst }], blocks: [
      { type: 'list', entity: 'habit', select: 'parent', sort: [{ field: 'name' }], create: true },
      { type: 'list', entity: 'guest', quickAdd: true, filter: { field: 'habit', op: 'eq', value: { var: 'view.parent' } },
        create: { values: { habit: { var: 'view.parent' }, invited: true } } },
    ] });
  });
}
const guestSource = (parent: string | null) => ({ view: 'guests', block: '/blocks/1', seq: 1, variables: { parent } });

describe('Explicit Block creation context', () => {
  it('a creation value can be an App Setting: the Block offers its current value and the write resolves it again', async () => {
    const w = await world(spec => {
      spec.settings = [{ key: 'invite', label: 'Invite by default', type: 'boolean', default: true }];
      spec.entities.push({ key: 'guest', label: 'Guest', titleField: 'name', allowPrivate: false, form: { fields: ['name'] }, fields: [
        { key: 'name', label: 'Name', type: 'text', required: true }, { key: 'invited', label: 'Invited', type: 'boolean' }] });
      spec.views.push({ key: 'guests', label: 'Guests', blocks: [{ type: 'list', entity: 'guest', create: { values: { invited: { var: 'app.invite' } } } }] });
    });
    expect(await w.json('/blocks/query', 'con', 'POST', { view: 'guests', block: '/blocks/0' })).toMatchObject({ create: { values: { invited: true } } });
    const app = await w.json('', 'owner', 'GET', undefined);
    await w.json('/settings', 'owner', 'PATCH', { values: { invite: false }, baseRevision: app.settings.revision, baseSeq: app.seq });
    const out = await w.json('/records', 'con', 'POST', { entity: 'guest', source: { view: 'guests', block: '/blocks/0', seq: app.seq, variables: {} }, items: [{ values: { name: 'Ann' } }] }, 201);
    expect(out[0].values).toMatchObject({ invited: false });
  });

  it('returns a distinct missing selection state, selects the first visible Record by Block order, and respects explicit empty', async () => {
    const w = await contextWorld(true);
    const read = (variables?: unknown) => w.json('/blocks/query', 'con', 'POST', { view: 'guests', block: '/blocks/1', variables });
    expect(await read()).toMatchObject({ create: { missing: ['habit'] }, records: [], can: { create: false } });
    const z = await w.habit('Zebra'), a = await w.habit('Anna');
    await w.json('/records', 'con', 'POST', { entity: 'guest', source: guestSource(z), items: [{ values: { name: 'Z guest' } }] }, 201);
    const initial = await read();
    expect(initial).toMatchObject({ variables: { parent: a }, create: { values: { habit: a, invited: true }, missing: [], relations: [{ field: 'habit', id: a, title: 'Anna' }] }, records: [] });
    expect(await read({ parent: '' })).toMatchObject({ variables: { parent: null }, create: { missing: ['habit'] }, can: { create: false }, records: [] });
    expect((await read({ parent: z })).records.map((r: any) => r.values.name)).toEqual(['Z guest']);
    expect((await w.req(`${w.api}/records/${a}`, 'owner', 'DELETE')).status).toBe(204);
    expect(await read({ parent: a })).toMatchObject({ variables: { parent: null }, create: { missing: ['habit'] }, records: [] });
  });

  it('fixes the declared Relation, keeps the captured selection on save, and accepts a required Relation supplied by context', async () => {
    const w = await contextWorld(), anna = await w.habit('Anna'), bob = await w.habit('Bob');
    // A later Block query using Bob cannot move the already opened Anna form.
    await w.json('/blocks/query', 'con', 'POST', { view: 'guests', block: '/blocks/1', variables: { parent: bob } });
    const out = await w.json('/records', 'con', 'POST', { entity: 'guest', source: guestSource(anna), items: [{ values: { name: 'Guest', habit: bob } }] }, 201);
    expect(out[0].values).toMatchObject({ habit: { id: anna, title: 'Anna' }, invited: true });
    await w.json('/records', 'con', 'POST', { entity: 'guest', source: guestSource(null), items: [{ values: { name: 'Nobody', habit: bob } }] }, 422);
    await w.json('/records', 'con', 'POST', { entity: 'habit', source: guestSource(anna), items: [{ values: { name: 'Wrong Entity' } }] }, 422);
    await w.json('/records', 'con', 'POST', { entity: 'guest', source: { ...guestSource(anna), seq: 0 }, items: [{ values: { name: 'Old Spec' } }] }, 409);
  });

  it('rechecks deleted and newly hidden parents before writing and replaying an idempotent create', async () => {
    const w = await contextWorld(), parent = await w.habit('Private context');
    const body = { entity: 'guest', source: guestSource(parent), items: [{ values: { name: 'Guest' } }] };
    const headers = { 'Idempotency-Key': 'guest-context' };
    const first = await w.req(`${w.api}/records`, 'con', 'POST', body, headers);
    expect(first.status).toBe(201);
    const replay = await w.req(`${w.api}/records`, 'con', 'POST', body, headers);
    expect(replay.status).toBe(201); expect(await replay.json()).toEqual(await first.json());
    await w.json(`/records/${parent}/visibility`, 'owner', 'POST', { visibility: 'private' });
    await w.json('/records', 'con', 'POST', body, 422);
    expect((await w.req(`${w.api}/records`, 'con', 'POST', body, headers)).status).toBe(422);
    const hidden = await w.json('/blocks/query', 'con', 'POST', { view: 'guests', block: '/blocks/1', variables: { parent } });
    expect(hidden).toMatchObject({ variables: { parent: null }, records: [], create: { missing: ['habit'] } });
    await w.json(`/records/${parent}/visibility`, 'owner', 'POST', { visibility: 'shared' });
    expect((await w.req(`${w.api}/records/${parent}`, 'owner', 'DELETE')).status).toBe(204);
    await w.json('/records', 'con', 'POST', body, 422);
    const guests = await w.json('/records/query', 'owner', 'POST', { entity: 'guest' });
    expect(guests.records).toHaveLength(1);
  });

  it('rejects a visible parent the person cannot write, and rejects Viewer creation', async () => {
    const w = await contextWorld();
    const [parent] = await w.json('/records', 'con', 'POST', { entity: 'habit', items: [{ values: { name: 'Mine' }, visibility: 'private' }] }, 201);
    const body = { entity: 'guest', source: guestSource(parent.id), items: [{ values: { name: 'Guest' } }] };
    expect(await w.json('/blocks/query', 'owner', 'POST', { view: 'guests', block: '/blocks/1', variables: { parent: parent.id } })).toMatchObject({ can: { create: false }, create: { writable: false } });
    await w.json('/records', 'owner', 'POST', body, 404);
    const shared = await w.habit('Shared');
    await w.json('/records', 'viewer', 'POST', { ...body, source: guestSource(shared) }, 403);
  });

  it('returns every matching reason while the first matching emphasis still supplies the tone', async () => {
    const rules = [{ when: { value: true }, use: 'warning', label: 'Low' }, { when: { value: false }, use: 'subdued', label: 'Hidden' }, { when: { value: true }, use: 'danger', label: 'Expired' }];
    const w = await world(spec => {
      const b = spec.views[0].blocks[0]; b.rowEmphasis = rules;
      b.supporting = [{ field: 'name', emphasis: rules }];
      spec.entities[0].detail = { fields: [{ field: 'name', emphasis: rules }] };
    });
    const parent = await w.habit('Milk');
    const out = await w.json('/blocks/query', 'con', 'POST', { view: 'today', block: '/blocks/0' });
    expect(out.rows[0]).toMatchObject({ emphasis: 'warning', labels: ['Low', 'Expired'], supporting: [{ emphasis: 'warning', labels: ['Low', 'Expired'] }] });
    expect(await w.json(`/records/${parent}/detail`, 'con', 'GET', undefined)).toMatchObject({ fields: { name: { emphasis: 'warning', labels: ['Low', 'Expired'] } } });
  });
});

it('HTTP budget errors are typed; a committed Action returns success with its receipt and unavailable presentation', async () => {
  const w = await world(), h = await w.habit('Run');
  createRecords(w.db, actorOf('con'), w.appId, 'entry', Array.from({ length: 20 }, () => ({ values: { habit: h, day: w.today } })));
  const defaults = { ...EVALUATION_LIMITS };
  Object.assign(EVALUATION_LIMITS, { records: 10 });
  try {
    const read = await w.json(`/records/${h}`, 'con', 'GET', undefined, 422);
    expect(read).toMatchObject({ error: { code: 'EVALUATION_BUDGET_EXCEEDED', message: expect.stringContaining('complete result') } });
    expect(read.records).toBeUndefined();
    expect(await w.json('/blocks/query', 'con', 'POST', { view: 'today', block: '/blocks/0' }, 422)).toMatchObject({ error: { code: 'EVALUATION_BUDGET_EXCEEDED' } });
    const out = await w.run('con', 'pause', h);
    expect(out).toMatchObject({ updated: [], created: [], changes: { updated: [h] }, receipt: { id: expect.any(String) }, presentation: { available: false, code: 'EVALUATION_BUDGET_EXCEEDED' } });
    Object.assign(EVALUATION_LIMITS, defaults);
    expect((await w.json(`/records/${h}`, 'con', 'GET', undefined)).values.active).toBe(false);
    await w.json('/actions/undo', 'con', 'POST', { receipt: out.receipt.id });
    expect((await w.json(`/records/${h}`, 'con', 'GET', undefined)).values.active).toBe(true);
  } finally { Object.assign(EVALUATION_LIMITS, defaults); }
});

it('HTTP Field preconditions conflict without writes, and successful retries bypass the old precondition', async () => {
  const w = await world(), h = await w.habit('Before');
  const request = { values: { name: 'After' }, ifValues: { name: 'Before' } }, headers = { 'Idempotency-Key': 'conditional-patch' };
  const first = await w.req(`${w.api}/records/${h}`, 'con', 'PATCH', request, headers);
  expect(first.status).toBe(200);
  const out = await first.json() as any;
  const history = w.db.prepare('SELECT * FROM record_event').all();
  expect((await w.json(`/records/${h}`, 'kim', 'PATCH', { values: { name: 'Lost', start: w.today }, ifValues: { name: 'Before' } }, 409)).error)
    .toMatchObject({ code: 'CONFLICT', details: { fields: ['name'], currentValues: { name: 'After' } } });
  expect(w.db.prepare('SELECT * FROM record_event').all()).toEqual(history);
  const replay = await w.req(`${w.api}/records/${h}`, 'con', 'PATCH', request, headers);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toMatchObject({ values: { name: 'After' }, undo: out.undo });
  expect(w.db.prepare('SELECT * FROM record_event').all()).toEqual(history);
  await w.json(`/records/${h}`, 'kim', 'PATCH', { values: { name: 'Later' } });
  const laterReplay = await w.req(`${w.api}/records/${h}`, 'con', 'PATCH', request, headers);
  expect(laterReplay.status).toBe(200);
  expect(await laterReplay.json()).toMatchObject({ values: { name: 'Later' }, undo: out.undo });
  // Revoking write access wins over both a stale precondition and an idempotent replay.
  w.db.prepare("UPDATE app_member SET role = 'viewer' WHERE app_id = ? AND person_id = 'con'").run(w.appId);
  for (const replayHeaders of [{}, headers]) {
    const denied = await w.req(`${w.api}/records/${h}`, 'con', 'PATCH', request, replayHeaders);
    expect(denied.status).toBe(403);
    const body = await denied.json() as any;
    expect(body.error.code).toBe('FORBIDDEN'); expect(body.error.details?.currentValues).toBeUndefined();
  }
});

it('HTTP writes keep their committed result and Undo when a post-commit response read exceeds the budget', async () => {
  const w = await world(), h = await w.habit('Before');
  const defaults = { ...EVALUATION_LIMITS }, headers = { 'Idempotency-Key': 'committed-patch' };
  try {
    // patchRecord: authorize, original row, changed row. The response's fourth read exceeds this allowance.
    Object.assign(EVALUATION_LIMITS, { records: 3 });
    const response = await w.req(`${w.api}/records/${h}`, 'con', 'PATCH', { values: { name: 'After' } }, headers);
    expect(response.status).toBe(200);
    const out = await response.json() as any;
    expect(out).toMatchObject({ id: h, undo: { revision: expect.any(Number) }, presentation: { available: false, code: 'EVALUATION_BUDGET_EXCEEDED' } });
    expect(out.values).toBeUndefined();
    Object.assign(EVALUATION_LIMITS, defaults);
    expect((await w.json(`/records/${h}`, 'con', 'GET', undefined)).values.name).toBe('After');
    const retry = await w.req(`${w.api}/records/${h}`, 'con', 'PATCH', { values: { name: 'After' } }, headers);
    expect((await retry.json() as any).undo).toEqual(out.undo);
    await w.json(`/records/${h}/undo`, 'con', 'POST', out.undo);
    expect((await w.json(`/records/${h}`, 'con', 'GET', undefined)).values.name).toBe('Before');
    Object.assign(EVALUATION_LIMITS, { records: 1 });
    const created = await w.req(`${w.api}/records`, 'con', 'POST', { entity: 'habit', items: [{ values: { name: 'Committed' } }] }, { 'Idempotency-Key': 'committed-create' });
    expect(created.status).toBe(201);
    const result = await created.json() as any;
    expect(result).toMatchObject({ records: [], changes: { created: [expect.any(String)] }, presentation: { available: false } });
    Object.assign(EVALUATION_LIMITS, defaults);
    expect((await w.json(`/records/${result.changes.created[0]}`, 'con', 'GET', undefined)).values.name).toBe('Committed');
  } finally { Object.assign(EVALUATION_LIMITS, defaults); }
});
