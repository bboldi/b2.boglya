import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAuth } from '../src/auth/auth.ts';
import { loadConfig } from '../src/config.ts';
import type { Database } from '../src/db/open.ts';
import { listApps, setMember } from '../src/domain/apps.ts';
import { listAppTrash, purgeTrashedApps, restoreApp, trashApp } from '../src/domain/appTrash.ts';
import { createRecords } from '../src/domain/records.ts';
import type { Actor, Role } from '../src/domain/policy.ts';
import { buildHttp } from '../src/http/app.ts';
import { startScheduler } from '../src/ops/scheduler.ts';
import { APP_TABLES, currentApp, dump, people } from './app-rows.ts';
import { agentOf, code, create } from './fixtures.ts';
import { testDb } from './helpers.ts';

const cfg = loadConfig({ PUBLIC_URL: 'http://localhost:3000', BETTER_AUTH_SECRET: 'test-secret-0123456789-0123456789-abc' });
const DAY = 86400_000;
const spec = (name: string) => ({ dslVersion: '2', name, entities: [{ key: 'task', label: 'Task', titleField: 'title', fields: [{ key: 'title', label: 'Title', type: 'text', required: true }] }], views: [{ key: 'all', label: 'All', blocks: [{ type: 'list', entity: 'task', create: true }] }] });
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const f of cleanups.splice(0).reverse()) await f(); });

/** The browser boundary over one App with an Owner, an Editor, a Contributor and a Viewer, and an outsider. */
async function world() {
  const db = await testDb(), auth = createAuth(db, cfg);
  const cookies: Record<string, string> = {}, actors: Record<string, Actor> = {};
  for (const personId of ['owner', 'editor', 'contributor', 'viewer', 'outsider']) {
    const now = new Date().toISOString(), token = `session-${personId}`;
    db.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt,isOperator,isBuilder,locale) VALUES (?,?,?,1,?,?,0,1,?)').run(personId, personId, `${personId}@x.io`, now, now, 'en');
    db.prepare('INSERT INTO session (id,token,userId,expiresAt,createdAt,updatedAt) VALUES (?,?,?,?,?,?)').run(personId, token, personId, new Date(Date.now() + 3600000).toISOString(), now, now);
    cookies[personId] = `better-auth.session_token=${encodeURIComponent(`${token}.${createHmac('sha256', cfg.authSecret).update(token).digest('base64')}`)}`;
    actors[personId] = { via: 'web', personId, isOperator: false, isBuilder: true };
  }
  const app = (name: string) => {
    const { appId } = create(db, actors.owner!, spec(name));
    for (const role of ['editor', 'contributor', 'viewer'] as Role[]) setMember(db, actors.owner!, appId, role, role);
    createRecords(db, actors.owner!, appId, 'task', [{ values: { title: 'Milk' } }]);
    return appId;
  };
  const appId = app('Tasks');
  const http = buildHttp({ db, auth, cfg });
  cleanups.push(() => { http.dispose(); db.close(); });
  const req = (path: string, person = 'owner', method = 'GET', body?: unknown) => http.request(`${cfg.publicUrl.origin}${path}`, {
    method, headers: { host: cfg.publicUrl.host, cookie: `${cookies[person] ?? ''}; bg_csrf=test-csrf`, origin: cfg.publicUrl.origin, 'x-csrf-token': 'test-csrf', 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = async (path: string, person = 'owner', method = 'GET', body?: unknown) => { const r = await req(path, person, method, body); return { status: r.status, body: r.status === 204 ? null : await r.json() }; };
  return { db, appId, app, actors, req, json };
}
const appIds = (db: Database) => (db.prepare('SELECT id FROM app ORDER BY id').all() as { id: string }[]).map((r) => r.id);

describe('App deletion over HTTP', () => {
  it('only the Owner moves an App to the App Trash, and only with its exact name', async () => {
    const w = await world();
    for (const person of ['editor', 'contributor', 'viewer'])
      expect(await w.json(`/api/apps/${w.appId}`, person, 'DELETE', { name: 'Tasks' }), person).toMatchObject({ status: 403, body: { error: code('FORBIDDEN') } });
    expect((await w.req(`/api/apps/${w.appId}`, 'outsider', 'DELETE', { name: 'Tasks' })).status).toBe(404);
    for (const body of [{ name: 'tasks' }, { name: 'Tasks ' }, { name: '' }, {}])
      expect(await w.json(`/api/apps/${w.appId}`, 'owner', 'DELETE', body), JSON.stringify(body)).toMatchObject({ status: 422, body: { error: code('VALIDATION_ERROR') } });
    expect((await w.req(`/api/apps/${w.appId}`, 'owner', 'DELETE')).status).toBe(422); // no body
    expect(listApps(w.db, w.actors.owner!).map((a) => a.appId)).toEqual([w.appId]);

    expect((await w.req(`/api/apps/${w.appId}`, 'owner', 'DELETE', { name: 'Tasks' })).status).toBe(204);
    // Already in Trash: there is no live App to delete.
    expect((await w.req(`/api/apps/${w.appId}`, 'owner', 'DELETE', { name: 'Tasks' })).status).toBe(404);
  });

  it('a trashed App is hidden from the app list and every Runtime route, for every member', async () => {
    const w = await world();
    const rid = (await w.json(`/api/apps/${w.appId}/records?entity=task`)).body.records[0].id;
    expect((await w.req(`/api/apps/${w.appId}`, 'owner', 'DELETE', { name: 'Tasks' })).status).toBe(204);
    for (const person of ['owner', 'editor', 'contributor', 'viewer']) {
      expect((await w.json('/api/apps', person)).body, person).toEqual([]);
      for (const [path, method, body] of [
        [`/api/apps/${w.appId}?expand=true`, 'GET'], [`/api/apps/${w.appId}/records?entity=task`, 'GET'], [`/api/apps/${w.appId}/records/${rid}`, 'GET'],
        [`/api/apps/${w.appId}/records`, 'POST', { entity: 'task', items: [{ values: { title: 'Bread' } }] }], [`/api/apps/${w.appId}/records/${rid}`, 'PATCH', { values: { title: 'x' } }],
        [`/api/apps/${w.appId}/trash`, 'GET'], [`/api/apps/${w.appId}/versions`, 'GET'], [`/api/apps/${w.appId}/members/outsider`, 'PUT', { role: 'viewer' }],
        [`/api/apps/${w.appId}/notifications`, 'GET'], [`/api/apps/${w.appId}/hidden`, 'PUT', { hidden: true }], [`/api/apps/${w.appId}/events`, 'GET'],
      ] as [string, string, unknown?][]) expect((await w.req(path, person, method, body)).status, `${person} ${method} ${path}`).toBe(404);
    }
    // Only the Owner's App Trash lists it, with the day it will be purged (30 days by default).
    const [trashed] = (await w.json('/api/app-trash')).body;
    expect(trashed).toMatchObject({ appId: w.appId, name: 'Tasks', slug: 'tasks' });
    expect(Date.parse(trashed.purgeAt) - Date.parse(trashed.deletedAt)).toBe(30 * DAY);
    for (const person of ['editor', 'contributor', 'viewer', 'outsider']) expect((await w.json('/api/app-trash', person)).body, person).toEqual([]);
  });

  it('only the Owner restores; the App comes back whole', async () => {
    const w = await world();
    await w.req(`/api/apps/${w.appId}`, 'owner', 'DELETE', { name: 'Tasks' });
    for (const person of ['editor', 'contributor', 'viewer', 'outsider']) expect((await w.req(`/api/app-trash/${w.appId}/restore`, person, 'POST')).status, person).toBe(404);
    expect((await w.req(`/api/app-trash/${w.appId}/restore`, 'owner', 'POST')).status).toBe(204);
    expect((await w.req(`/api/app-trash/${w.appId}/restore`, 'owner', 'POST')).status).toBe(404); // not in Trash any more
    for (const person of ['owner', 'editor', 'contributor', 'viewer']) expect((await w.json('/api/apps', person)).body.map((a: { appId: string }) => a.appId), person).toEqual([w.appId]);
    expect((await w.json(`/api/apps/${w.appId}/records?entity=task`, 'viewer')).body.records.map((r: { values: { title: string } }) => r.values.title)).toEqual(['Milk']);
    expect((await w.json(`/api/apps/${w.appId}`, 'editor')).body.members).toHaveLength(4);
    expect((await w.json('/api/app-trash')).body).toEqual([]);
  });

  it('only the Owner deletes permanently or empties the App Trash, exactly what was confirmed, all or nothing', async () => {
    const w = await world();
    const second = w.app('Second'), third = w.app('Third'), live = w.app('Live');
    for (const [id, name] of [[w.appId, 'Tasks'], [second, 'Second'], [third, 'Third']]) expect((await w.req(`/api/apps/${id}`, 'owner', 'DELETE', { name })).status).toBe(204);
    for (const person of ['editor', 'contributor', 'viewer', 'outsider']) {
      expect((await w.req(`/api/app-trash/${w.appId}`, person, 'DELETE')).status, person).toBe(404);
      expect((await w.req('/api/app-trash/empty', person, 'POST', { ids: [second, third] })).status, person).toBe(404);
    }
    expect((await w.req(`/api/app-trash/${live}`, 'owner', 'DELETE')).status).toBe(404); // a live App is not in the Trash
    expect(appIds(w.db)).toHaveLength(4);

    expect(await w.json(`/api/app-trash/${w.appId}`, 'owner', 'DELETE')).toEqual({ status: 200, body: { apps: 1, records: 1 } });
    expect((await w.req(`/api/app-trash/${w.appId}/restore`, 'owner', 'POST')).status).toBe(404);

    // One App that is not in the caller's App Trash stops the whole batch.
    expect((await w.req('/api/app-trash/empty', 'owner', 'POST', { ids: [second, third, live] })).status).toBe(404);
    for (const ids of [[], [second, second], 'x', Array.from({ length: 101 }, (_, i) => `a_${i}`)])
      expect((await w.req('/api/app-trash/empty', 'owner', 'POST', { ids })).status, JSON.stringify(ids).slice(0, 40)).toBe(422);
    expect(appIds(w.db).sort()).toEqual([second, third, live].sort());

    expect(await w.json('/api/app-trash/empty', 'owner', 'POST', { ids: [second, third] })).toEqual({ status: 200, body: { apps: 2, records: 2 } });
    expect(appIds(w.db)).toEqual([live]);
    expect((await w.json('/api/app-trash')).body).toEqual([]);
    expect((await w.json('/api/apps', 'viewer')).body.map((a: { name: string }) => a.name)).toEqual(['Live']);
  });

  it('a co-Owner sees the App in their App Trash too; restoring counts against the creator\'s App quota', async () => {
    const w = await world();
    setMember(w.db, w.actors.owner!, w.appId, 'editor', 'owner');
    await w.req(`/api/apps/${w.appId}`, 'editor', 'DELETE', { name: 'Tasks' });
    expect((await w.json('/api/app-trash', 'owner')).body.map((a: { appId: string }) => a.appId)).toEqual([w.appId]);
    w.db.exec("INSERT INTO setting (key, value) VALUES ('appQuotaPerBuilder', '1')");
    w.app('Replacement');
    expect(await w.json(`/api/app-trash/${w.appId}/restore`, 'editor', 'POST')).toMatchObject({ status: 422, body: { error: { message: expect.stringMatching(/appQuotaPerBuilder/) } } });
  });
});

describe('App deletion is web only', () => {
  it('an Agent actor can never delete, list, restore or purge, whatever its Grant', async () => {
    const db = await testDb(); cleanups.push(() => db.close());
    people(db);
    const { appId, pat } = currentApp(db);
    for (const grant of ['read', 'read+write', 'build'] as const) {
      const agent = agentOf('pat', grant);
      expect(() => trashApp(db, agent, appId, 'Tasks'), grant).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
      expect(() => listAppTrash(db, agent)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
    }
    trashApp(db, pat, appId, 'Tasks');
    for (const grant of ['read', 'read+write', 'build'] as const) {
      expect(() => restoreApp(db, agentOf('pat', grant), appId)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
      expect(() => purgeTrashedApps(db, agentOf('pat', grant), [appId])).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
    }
    expect(listAppTrash(db, pat).map((a) => a.appId)).toEqual([appId]);
  });
});

describe('App Trash and the rest of the App', () => {
  it('Reminders stop while the App is in Trash and come back on restore', async () => {
    const db = await testDb(); cleanups.push(() => db.close());
    people(db);
    const { appId, pat } = currentApp(db);
    const occurrences = () => db.prepare('SELECT o.id, o.active, d.state FROM reminder_occurrence o LEFT JOIN push_delivery d ON d.occurrence_id = o.id JOIN record r ON r.id = o.record_id WHERE r.app_id = ? ORDER BY o.id').all(appId);
    const before = occurrences();
    expect(before.filter((o) => o.active === 1).map((o) => o.state)).toEqual(['pending']);
    trashApp(db, pat, appId, 'Tasks');
    expect(occurrences()).toEqual(before.map((o) => ({ ...o, active: 0, state: o.state && 'cancelled' })));
    restoreApp(db, pat, appId);
    expect(occurrences()).toEqual(before);
  });

  it('purging leaves nothing of the App anywhere and nothing of another App changes', async () => {
    const db = await testDb(); cleanups.push(() => db.close());
    people(db);
    const kept = currentApp(db);
    const clean = dump(db);
    const gone = currentApp(db, { tag: '-gone', unattributed: false });
    const seeded = dump(db);
    // The fixture puts something of the purged App into every table that can hold something of an App.
    for (const t of APP_TABLES) expect(seeded[t]!.length, t).toBeGreaterThan(clean[t]!.length);
    trashApp(db, gone.pat, gone.appId, 'Tasks');
    expect(purgeTrashedApps(db, gone.pat, [gone.appId])).toEqual({ apps: 1, records: 4 });
    const after = dump(db);
    for (const [table, rows] of Object.entries(after)) for (const id of [gone.appId, gone.live, gone.trashed]) expect(rows.join('\n'), `${id} in ${table}`).not.toContain(id);
    expect(after).toEqual(clean);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(listApps(db, kept.pat).map((a) => a.appId)).toEqual([kept.appId]);
  });

  it('the hourly retention job purges Apps in Trash longer than the Trash retention, with the same setting as Records', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'boglya-app-trash-'));
    const db = await testDb();
    const scheduler = startScheduler(db, loadConfig({ PUBLIC_URL: 'http://localhost', BETTER_AUTH_SECRET: 's'.repeat(32), DATA_DIR: dataDir, TRASH_DAYS: '7' }));
    cleanups.push(() => rm(dataDir, { recursive: true, force: true }), () => db.close(), () => scheduler.stop());
    people(db);
    const old = currentApp(db), recent = currentApp(db, { tag: '-recent' }), live = currentApp(db, { tag: '-live' });
    for (const a of [old, recent]) trashApp(db, a.pat, a.appId, 'Tasks');
    const at = db.prepare('UPDATE app SET deleted_at = ? WHERE id = ?');
    at.run('2025-12-01T00:00:00.000Z', old.appId); at.run('2025-12-30T00:00:00.000Z', recent.appId);
    expect(listAppTrash(db, old.pat, 7).map((a) => [a.appId, a.purgeAt])).toEqual([[recent.appId, '2026-01-06T00:00:00.000Z'], [old.appId, '2025-12-08T00:00:00.000Z']]);

    await scheduler.tick(new Date('2026-01-02T01:00:00.000Z'));
    expect(appIds(db).sort()).toEqual([recent.appId, live.appId].sort());
    expect(db.prepare('SELECT count(*) AS n FROM record WHERE app_id = ?').get(old.appId)).toEqual({ n: 0 });
    // The Operator shortens the retention: the next hourly run applies it.
    db.exec("INSERT INTO setting VALUES ('trashDays','1')");
    await scheduler.tick(new Date('2026-01-02T02:00:00.000Z'));
    expect(appIds(db)).toEqual([live.appId]);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });
});
