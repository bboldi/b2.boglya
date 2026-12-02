import { settingHooks, updateAppSettings } from '../src/domain/app-settings.ts';
import { describeApp } from '../src/domain/apps.ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { appHooks, setMember } from '../src/domain/apps.ts';
import { wireIndexes } from '../src/domain/indexes.ts';
import { createRecords, deleteRecords, recordHooks, restoreRecords, setVisibility, updateRecord } from '../src/domain/records.ts';
import { removePerson } from '../src/domain/circle.ts';
import { bus, wireLive } from '../src/live/bus.ts';
import { sseHandler } from '../src/live/sse.ts';
import type { Actor, Role } from '../src/domain/policy.ts';
import { create as createApp, update as updateSpec } from './fixtures.ts';
import { testDb } from './helpers.ts';

const NOW = '2026-01-01T00:00:00.000Z';
const actorOf = (personId: string): Actor => ({ via: 'web', personId, isOperator: personId === 'op', isBuilder: true });
const spec = {
  dslVersion: '2', name: 'Tasks',
  entities: [{ key: 'task', label: 'Task', titleField: 'title', allowPrivate: true, fields: [{ key: 'title', label: 'Title', type: 'text', required: true }] }],
  views: [{ key: 'all', label: 'All', blocks: [{ type: 'list', entity: 'task', create: true }] }],
};
const hooks0 = { app: { ...appHooks }, rec: { ...recordHooks }, settings: { ...settingHooks } };
const disposers: (() => void)[] = [];
afterEach(() => { Object.assign(appHooks, hooks0.app); Object.assign(recordHooks, hooks0.rec); Object.assign(settingHooks, hooks0.settings); disposers.splice(0).forEach((d) => d()); vi.restoreAllMocks(); });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tick = () => new Promise((r) => setImmediate(r));

async function world(opts: { epoch?: number; heartbeatMs?: number } = {}) {
  const db = await testDb();
  for (const id of ['op', 'pat', 'ed', 'con', 'out'])
    db.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isOperator, isBuilder) VALUES (?,?,?,1,?,?,?,1)').run(id, id, `${id}@x.io`, NOW, NOW, id === 'op' ? 1 : null);
  const onPersonRemoved = wireLive(db);
  const A = Object.fromEntries(['op', 'pat', 'ed', 'con', 'out'].map((p) => [p, actorOf(p)])) as Record<string, Actor>;
  const { appId } = createApp(db, A.pat!, spec);
  for (const [p, r] of [['ed', 'editor'], ['con', 'contributor']] as [string, Role][]) setMember(db, A.pat!, appId, p, r);
  const signedIn = new Set(Object.keys(A));
  const epoch = opts.epoch ?? 1000;
  const mk = (ep: number) => {
    const h = new Hono();
    const handler = sseHandler(db, (c) => { const p = c.req.header('x-person'); return p && signedIn.has(p) ? actorOf(p) : null; }, { epoch: ep, heartbeatMs: opts.heartbeatMs });
    disposers.push(handler.dispose);
    h.get('/api/apps/:appId/events', handler);
    return h;
  };
  const http = mk(epoch);
  const open = async (person: string, lastId?: string, h = http) => {
    const res = await h.request(`/api/apps/${appId}/events`, { headers: { 'x-person': person, ...(lastId ? { 'last-event-id': lastId } : {}) } });
    return stream(res);
  };
  const add = (who: string, title: string, visibility: 'shared' | 'private' = 'shared') => createRecords(db, A[who]!, appId, 'task', [{ values: { title }, visibility }])[0]!.id;
  return { db, appId, A, http, mk, open, add, signedIn, onPersonRemoved, epoch };
}

function stream(res: Response) {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  const s = {
    res, text: '', done: false,
    /** Reads until pred(text) holds or the stream ends; fails after ms. */
    async until(pred: (t: string) => boolean, ms = 2000) {
      const deadline = Date.now() + ms;
      while (!pred(s.text) && !s.done) {
        let t: NodeJS.Timeout | undefined;
        const r = await Promise.race([reader.read(), new Promise<'timeout'>((ok) => { t = setTimeout(() => ok('timeout'), Math.max(1, deadline - Date.now())); })]);
        clearTimeout(t);
        if (r === 'timeout') throw new Error(`timeout; got: ${s.text}`);
        if (r.done) s.done = true; else s.text += dec.decode(r.value);
      }
      return s.text;
    },
    events: () => s.text.split('\n\n').filter((b) => /^(event|data|id):/m.test(b)).map((b) => Object.fromEntries(b.split('\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 2)]))),
    cancel: () => reader.cancel(),
  };
  return s;
}

describe('live SSE', () => {
  it('401 without actor, 404 for an invisible App', async () => {
    const w = await world();
    expect((await w.http.request(`/api/apps/${w.appId}/events`)).status).toBe(401);
    const r = await w.http.request(`/api/apps/${w.appId}/events`, { headers: { 'x-person': 'out' } });
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Not found' } });
  });

  it('payload has no record values', async () => {
    const w = await world();
    const s = await w.open('con');
    const id = w.add('pat', 'Secret milk');
    await s.until((t) => t.includes(id));
    expect(s.res.headers.get('content-type')).toBe('text/event-stream');
    const ev = s.events().find((e) => e.event === 'record')!;
    expect(JSON.parse(ev.data!)).toEqual({ recordId: id, accessChanged: false });
    expect(ev.id).toMatch(/^1000-\d+$/);
    expect(s.text).not.toContain('Secret');
    await s.cancel();
  });

  it('marks ordinary changes false and visibility, Trash and restore changes true, including replay', async () => {
    const w = await world();
    const s = await w.open('pat');
    const id = w.add('pat', 'x');
    await s.until(() => s.events().length === 1);
    const first = s.events()[0]!.id!;
    updateRecord(w.db, w.A.pat!, w.appId, id, { title: 'changed' });
    await s.until(() => s.events().length === 2);
    setVisibility(w.db, w.A.pat!, w.appId, id, 'private');
    await s.until(() => s.events().length === 3);
    setVisibility(w.db, w.A.pat!, w.appId, id, 'shared');
    await s.until(() => s.events().length === 4);
    deleteRecords(w.db, w.A.pat!, w.appId, [id]);
    await s.until(() => s.events().length === 5);
    restoreRecords(w.db, w.A.pat!, w.appId, [id]);
    await s.until(() => s.events().length === 6);
    expect(s.events().map(e => JSON.parse(e.data!))).toEqual([false, false, true, true, true, true].map(accessChanged => ({ recordId: id, accessChanged })));
    const replay = await w.open('pat', first);
    await replay.until(() => replay.events().length === 5);
    expect(replay.events()).toEqual(s.events().slice(1));
    await replay.cancel(); await s.cancel();
  });

  it('spec events carry only seq', async () => {
    const w = await world();
    const s = await w.open('con');
    bus.emit({ kind: 'spec', appId: w.appId, seq: 7 });
    await s.until((t) => t.includes('event: spec'));
    expect(JSON.parse(s.events().find((e) => e.event === 'spec')!.data!)).toEqual({ seq: 7 });
    await s.cancel();
  });

  it('private record event not delivered to contributor', async () => {
    const w = await world();
    const s = await w.open('con');
    const own = await w.open('pat');
    const hidden = w.add('pat', 'p', 'private');
    const marker = w.add('pat', 'm');
    await s.until((t) => t.includes(marker));
    expect(s.text).not.toContain(hidden);
    await own.until((t) => t.includes(marker));
    expect(own.text).toContain(hidden);
    await s.cancel(); await own.cancel();
  });

  it('stream closes on removal from app', async () => {
    const w = await world();
    const s = await w.open('con');
    const e = await w.open('ed');
    setMember(w.db, w.A.pat!, w.appId, 'con', null);
    await s.until(() => false);
    expect(s.done).toBe(true);
    const marker = w.add('pat', 'm');
    await e.until((t) => t.includes(marker));
    expect(e.done).toBe(false);
    await e.cancel();
  });

  it('stream closes when the person is removed from the Circle', async () => {
    const w = await world();
    const s = await w.open('ed');
    removePerson(w.db, w.A.op!, 'ed', w.onPersonRemoved);
    await s.until(() => false);
    expect(s.done).toBe(true);
  });

  it('stream closes at heartbeat after sign-out', async () => {
    const w = await world({ heartbeatMs: 20 });
    const s = await w.open('con');
    await s.until((t) => t.includes(': heartbeat'));
    w.signedIn.delete('con');
    await s.until(() => false);
    expect(s.done).toBe(true);
  });

  it('replay after reconnect', async () => {
    const w = await world();
    const s = await w.open('con');
    const r1 = w.add('pat', 'a');
    await s.until((t) => t.includes(r1));
    const last = s.events().at(-1)!.id!;
    await s.cancel();
    const r2 = w.add('pat', 'b'), r3 = w.add('pat', 'c');
    const s2 = await w.open('con', last);
    await s2.until((t) => t.includes(r3));
    expect(s2.events().map((e) => JSON.parse(e.data!).recordId)).toEqual([r2, r3]);
    await s2.cancel();
  });

  it('reload when outside window', async () => {
    const w = await world();
    for (let i = 0; i < 510; i++) bus.emit({ kind: 'spec', appId: w.appId, seq: i });
    const s = await w.open('con', `${w.epoch}-1`);
    await s.until((t) => t.includes('event: reload'));
    expect(s.events()[0]!.event).toBe('reload');
    expect(s.events()[0]!.id).toBe(`${w.epoch}-510`);
    expect(s.text).not.toContain('event: spec');
    await s.cancel();
  });

  it('reload after restart epoch change', async () => {
    const w = await world();
    const s = await w.open('con');
    const r1 = w.add('pat', 'a');
    await s.until((t) => t.includes(r1));
    const last = s.events().at(-1)!.id!;
    await s.cancel();
    const s2 = await w.open('con', last, w.mk(2000));
    await s2.until((t) => t.includes('event: reload'));
    expect(s2.text).not.toContain(r1);
    await s2.cancel();
  });

  it('shared→private then new member replay reveals nothing', async () => {
    const w = await world();
    const watcher = await w.open('pat'); // sawBefore is only computed while the App has subscribers
    const r = w.add('con', 'x');
    setVisibility(w.db, w.A.con!, w.appId, r, 'private');
    setMember(w.db, w.A.pat!, w.appId, 'out', 'contributor');
    const fresh = await w.open('out', `${w.epoch}-0`);
    const old = await w.open('ed', `${w.epoch}-0`);
    const marker = w.add('pat', 'm');
    await fresh.until((t) => t.includes(marker));
    expect(fresh.text).not.toContain(r);
    await old.until((t) => t.includes(marker));
    expect(old.events().filter((e) => e.data?.includes(r))).toHaveLength(1); // only the change that took it away: it saw it before
    await fresh.cancel(); await old.cancel(); await watcher.cancel();
  });

  it('slow client dropped', async () => {
    const w = await world();
    const slow = await w.open('con');
    const fast = await w.open('ed');
    const reading = fast.until((t) => t.includes('"seq":149'));
    for (let i = 0; i < 150; i++) { bus.emit({ kind: 'spec', appId: w.appId, seq: i }); await tick(); }
    await reading;
    expect(fast.done).toBe(false);
    await slow.until(() => false);
    expect(slow.done).toBe(true);
    expect(slow.events().length).toBeLessThan(10);
    await fast.cancel();
  });

  it('a burst of invisible events does not drop the subscriber', async () => {
    const w = await world();
    const s = await w.open('con');
    createRecords(w.db, w.A.pat!, w.appId, 'task', Array.from({ length: 100 }, (_, i) => ({ values: { title: `p${i}` }, visibility: 'private' as const })));
    createRecords(w.db, w.A.pat!, w.appId, 'task', Array.from({ length: 100 }, (_, i) => ({ values: { title: `q${i}` }, visibility: 'private' as const })));
    const marker = w.add('pat', 'm');
    await s.until((t) => t.includes(marker));
    expect(s.events()).toHaveLength(1);
    await s.cancel();
  });

  it('stalled client on a quiet App is dropped by the heartbeat', async () => {
    const w = await world({ heartbeatMs: 10 });
    const s = await w.open('con');
    await pause(150);
    await s.until(() => false);
    expect(s.done).toBe(true);
  });

  it('malformed Last-Event-ID gets reload, never an error', async () => {
    const w = await world();
    for (const bad of ['garbage', '1000-', '-5', '1000-1-2', '1000-99999999999999999999']) {
      const s = await w.open('con', bad);
      expect(s.res.status).toBe(200);
      await s.until((t) => t.includes('event: reload'));
      await s.cancel();
    }
  });

  it('live delivery of the lost-it event', async () => {
    const w = await world();
    const s = await w.open('ed');
    const r = w.add('con', 'x');
    await s.until((t) => t.includes(r));
    setVisibility(w.db, w.A.con!, w.appId, r, 'private');
    const marker = w.add('pat', 'm');
    await s.until((t) => t.includes(marker));
    expect(s.events().filter((e) => e.data?.includes(r)).map(e => JSON.parse(e.data!))).toEqual([
      { recordId: r, accessChanged: false }, { recordId: r, accessChanged: true },
    ]);
    const r2 = w.add('con', 'y', 'private');
    const m2 = w.add('pat', 'm2');
    await s.until((t) => t.includes(m2));
    expect(s.text).not.toContain(r2);
    await s.cancel();
  });

  it("Owner sees others' private record events", async () => {
    const w = await world();
    const s = await w.open('pat');
    const r = w.add('con', 'x', 'private');
    await s.until((t) => t.includes(r));
    await s.cancel();
  });

  it('role change that keeps membership keeps the stream open and filters', async () => {
    const w = await world();
    setMember(w.db, w.A.pat!, w.appId, 'ed', 'owner');
    const s = await w.open('ed');
    const r1 = w.add('con', 'a', 'private');
    await s.until((t) => t.includes(r1));
    setMember(w.db, w.A.pat!, w.appId, 'ed', 'viewer');
    const r2 = w.add('con', 'b', 'private');
    const marker = w.add('pat', 'm');
    await s.until((t) => t.includes(marker));
    expect(s.done).toBe(false);
    expect(s.text).not.toContain(r2);
    expect(s.events().filter(e => e.event === 'reload')).toEqual([{ event: 'reload', data: '' }]);
    await s.cancel();
  });

  it('replay after Owner demotion hides private record updates', async () => {
    const w = await world();
    setMember(w.db, w.A.pat!, w.appId, 'ed', 'owner');
    const s = await w.open('ed');
    const r = w.add('con', 'a', 'private');
    await s.until((t) => t.includes(r));
    const last = s.events().at(-1)!.id!;
    updateRecord(w.db, w.A.con!, w.appId, r, { title: 'updated' });
    setMember(w.db, w.A.pat!, w.appId, 'ed', 'viewer');
    await s.cancel();
    const replay = await w.open('ed', last);
    const marker = w.add('pat', 'm');
    await replay.until((t) => t.includes(marker));
    expect(replay.text).not.toContain(r);
    await replay.cancel();
  });

  it('revocation aborts a blocked write instead of draining it', async () => {
    const w = await world();
    const s = await w.open('con');
    for (let i = 0; i < 10; i++) { bus.emit({ kind: 'spec', appId: w.appId, seq: i }); await tick(); }
    setMember(w.db, w.A.pat!, w.appId, 'con', null);
    await s.until(() => false);
    expect(s.done).toBe(true);
    expect(s.events()).toHaveLength(1); // only the event already buffered by the response can escape
  });

  it('wireLive is idempotent and the spec hook tolerates a missing App', async () => {
    const w = await world();
    wireLive(w.db);
    const s = await w.open('con');
    const r = w.add('pat', 'x');
    const marker = w.add('pat', 'm');
    await s.until((t) => t.includes(marker));
    expect(s.events().filter((e) => e.data?.includes(r))).toHaveLength(1);
    expect(() => appHooks.onSpecChanged('a_missing')).not.toThrow();
    await s.cancel();
  });

  it.each(['live-first', 'indexes-first'])('spec hooks compose in %s order', async (order) => {
    const w = await world();
    Object.assign(appHooks, hooks0.app); Object.assign(recordHooks, hooks0.rec); Object.assign(settingHooks, hooks0.settings);
    if (order === 'live-first') { wireLive(w.db); wireIndexes(w.db); }
    else { wireIndexes(w.db); wireLive(w.db); }
    wireLive(w.db);
    const s = await w.open('con');
    updateSpec(w.db, w.A.pat!, w.appId, 1, { ...spec, views: [{ ...spec.views[0]!, blocks: [{ ...spec.views[0]!.blocks[0]!, filter: { field: 'title', op: 'eq', value: 'x' } }] }] });
    await s.until((t) => t.includes('"seq":2'));
    await tick();
    expect(s.events()).toHaveLength(1);
    expect(w.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name LIKE ?").get(`ix_${w.appId}_%`)).toBeTruthy();
    await s.cancel();
  });

  it('no per-event DB work for Apps without subscribers', async () => {
    const w = await world();
    const spy = vi.spyOn(w.db, 'prepare');
    bus.emit({ kind: 'record', appId: w.appId, recordId: 'r_x', visibilityBefore: 'shared', visibilityAfter: 'private', createdBy: 'con' });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('Relation live delivery', () => {
  it('a hidden target moving to/from Trash sends an id-free event to readers of a linking source only', async () => {
    const w = await world();
    const { appId } = createApp(w.db, w.A.pat!, {
      dslVersion: '2', name: 'Links',
      entities: [
        { key: 'habit', label: 'Habit', titleField: 'name', allowPrivate: true, fields: [{ key: 'name', label: 'Name', type: 'text' }] },
        { key: 'log', label: 'Log', titleField: 'entry', fields: [{ key: 'entry', label: 'Entry', type: 'text' }, { key: 'habit', label: 'Habit', type: 'relation', target: 'habit' }] },
      ],
      views: [{ key: 'logs', label: 'Logs', blocks: [{ type: 'list', entity: 'log', create: true }] }],
    });
    setMember(w.db, w.A.pat!, appId, 'ed', 'editor'); setMember(w.db, w.A.pat!, appId, 'con', 'contributor');
    const secret = createRecords(w.db, w.A.pat!, appId, 'habit', [{ values: { name: 'Secret' }, visibility: 'private' }])[0]!.id;
    const unlinked = createRecords(w.db, w.A.pat!, appId, 'habit', [{ values: { name: 'Lonely' }, visibility: 'private' }])[0]!.id;
    createRecords(w.db, w.A.pat!, appId, 'log', [{ values: { entry: 'x', habit: secret } }]);
    const h = new Hono(); const handler = sseHandler(w.db, (c) => actorOf(c.req.header('x-person')!), { epoch: 7 }); disposers.push(handler.dispose);
    h.get('/api/apps/:appId/events', handler);
    const ed = stream(await h.request(`/api/apps/${appId}/events`, { headers: { 'x-person': 'ed' } }));
    const shared = createRecords(w.db, w.A.pat!, appId, 'habit', [{ values: { name: 'Shared' } }])[0]!.id;
    await ed.until((t) => t.includes(shared));
    deleteRecords(w.db, w.A.pat!, appId, [unlinked]);
    deleteRecords(w.db, w.A.pat!, appId, [secret]);
    await ed.until((t) => t.includes('data: {"accessChanged":true}'));
    restoreRecords(w.db, w.A.pat!, appId, [secret]);
    await ed.until(() => ed.events().length === 3);
    expect(ed.events().map(e => JSON.parse(e.data!))).toEqual([
      { recordId: shared, accessChanged: false }, { accessChanged: true }, { accessChanged: true },
    ]);
    expect(ed.text).not.toContain(secret); expect(ed.text).not.toContain(unlinked);
    const replay = stream(await h.request(`/api/apps/${appId}/events`, { headers: { 'x-person': 'ed', 'last-event-id': ed.events()[0]!.id! } }));
    await replay.until(() => replay.events().length === 2);
    expect(replay.events().map(e => JSON.parse(e.data!))).toEqual([{ accessChanged: true }, { accessChanged: true }]);
    expect(replay.text).not.toContain(secret); expect(replay.text).not.toContain(unlinked);
    await replay.cancel(); await ed.cancel();
  });
});

it('Setting updates send an ID-free live event to members, replay it, and recheck membership', async () => {
  const w = await world();
  updateSpec(w.db, w.A.pat!, w.appId, 1, { ...spec, settings: [{ key: 'rate', label: 'Rate', type: 'integer', default: 1 }] });
  const live = await w.open('con');
  const app = describeApp(w.db, w.A.pat!, w.appId);
  updateAppSettings(w.db, w.A.ed!, w.appId, { values: { rate: 7 }, baseSeq: app.seq, baseRevision: app.settings.revision });
  await live.until(text => text.includes('event: settings'));
  const event = live.events().find(e => e.event === 'settings')!;
  expect(event.data).toBe('{}'); expect(live.text).not.toContain('rate');
  const replay = await w.open('con', `${w.epoch}-${Number(event.id!.split('-')[1]) - 1}`);
  await replay.until(text => text.includes('event: settings'));
  setMember(w.db, w.A.pat!, w.appId, 'con', null);
  await live.until(() => live.done); await replay.cancel(); await live.cancel();
});
