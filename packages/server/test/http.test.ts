import webpush from 'web-push';
import { request as nodeRequest } from 'node:http';
import { createECDH, createHmac, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import serverPackage from '../package.json' with { type: 'json' };
import { openDb } from '../src/db/open.ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testDb } from './helpers.ts';
import { createAuth } from '../src/auth/auth.ts';
import { loadConfig } from '../src/config.ts';
import { setMember } from '../src/domain/apps.ts';
import { create as createApp } from './fixtures.ts';
import { createRecords } from '../src/domain/records.ts';
import { issueToken } from '../src/domain/circle.ts';
import type { Actor, Role } from '../src/domain/policy.ts';
import { BoglyaError, type ErrorCode } from '../src/errors.ts';
import { buildHttp } from '../src/http/app.ts';
import { startServer } from '../src/main.ts';
import * as sseModule from '../src/live/sse.ts';
import { runBackup } from '../src/ops/backup.ts';

const cfg = loadConfig({ PUBLIC_URL: 'http://localhost:3000', BETTER_AUTH_SECRET: 'test-secret-0123456789-0123456789-abc' });
const spec = { dslVersion: '2', name: 'Tasks', entities: [{ key: 'task', label: 'Task', titleField: 'title', allowPrivate: true, fields: [{ key: 'title', label: 'Title', type: 'text', required: true }] }], views: [{ key: 'all', label: 'All', blocks: [{ type: 'list', entity: 'task', create: true }] }] };
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const f of cleanups.splice(0).reverse()) await f(); });
async function world(push = false, appSpec: unknown = spec) {
  const config = push ? { ...cfg, push: { ...webpush.generateVAPIDKeys(), subject: "mailto:test@example.com" } } : cfg;
  const db = await testDb(), auth = createAuth(db, cfg);
  const cookies: Record<string, string> = {}, actors: Record<string, Actor> = {};
  for (const personId of ['owner', 'editor', 'contributor', 'viewer', 'outsider', 'operator']) {
    const now = new Date().toISOString(), token = `session-${personId}`;
    db.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt,isOperator,isBuilder,locale) VALUES (?,?,?,1,?,?,?,1,?)').run(personId, personId, `${personId}@x.io`, now, now, personId === 'operator' ? 1 : 0, 'en');
    db.prepare('INSERT INTO session (id,token,userId,expiresAt,createdAt,updatedAt) VALUES (?,?,?,?,?,?)').run(personId, token, personId, new Date(Date.now() + 3600000).toISOString(), now, now);
    cookies[personId] = `better-auth.session_token=${encodeURIComponent(`${token}.${createHmac('sha256', cfg.authSecret).update(token).digest('base64')}`)}`;
    actors[personId] = { via: 'web', personId, isOperator: personId === 'operator', isBuilder: true };
  }
  const { appId } = createApp(db, actors.owner!, appSpec);
  for (const role of ['editor', 'contributor', 'viewer'] as Role[]) setMember(db, actors.owner!, appId, role, role);
  const shared = createRecords(db, actors.owner!, appId, 'task', [{ values: { title: 'Shared' } }])[0]!;
  const privateRecord = createRecords(db, actors.contributor!, appId, 'task', [{ values: { title: 'Secret' }, visibility: 'private' }])[0]!;
  const http = buildHttp({ db, auth, cfg: config });
  cleanups.push(() => { http.dispose(); db.close(); });
  const req = (path: string, person = 'owner', method = 'GET', body?: unknown, headers: Record<string, string> = {}) => http.request(`${cfg.publicUrl.origin}${path}`, {
    method, headers: { host: cfg.publicUrl.host, cookie: `${cookies[person] ?? ''}; bg_csrf=test-csrf`, origin: cfg.publicUrl.origin, 'x-csrf-token': 'test-csrf', 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { db, auth, http, appId, shared, privateRecord, actors, req };
}

describe('HTTP browser boundary', () => {
  it('batch Move to Trash: atomic, same rules as single delete, bounded and CSRF-protected', async () => {
    const w = await world();
    const two = createRecords(w.db, w.actors.owner!, w.appId, 'task', [{ values: { title: 'A' } }, { values: { title: 'B' } }]).map((r) => r.id);
    const url = `/api/apps/${w.appId}/records/trash`;
    // Owner cannot trash another creator's Private Record: the whole batch fails, nothing moves.
    expect((await w.req(url, 'owner', 'POST', { ids: [...two, w.privateRecord.id] })).status).toBe(403);
    expect((await w.req(url, 'viewer', 'POST', { ids: two })).status).toBe(403);
    expect((await w.req(url, 'owner', 'POST', { ids: [two[0], two[0]] })).status).toBe(422);
    expect((await w.req(url, 'owner', 'POST', { ids: [] })).status).toBe(422);
    expect((await w.req(url, 'owner', 'POST', { ids: two }, { 'x-csrf-token': '' })).status).toBe(403);
    expect((w.db.prepare('SELECT count(*) AS n FROM record WHERE deleted_at IS NOT NULL').get() as { n: number }).n).toBe(0);
    expect((await w.req(url, 'owner', 'POST', { ids: two })).status).toBe(204);
    expect((w.db.prepare('SELECT count(*) AS n FROM record WHERE deleted_at IS NOT NULL').get() as { n: number }).n).toBe(2);
    expect((await w.req(url, 'owner', 'POST', { ids: two })).status).toBe(404);
  });
  it('Empty Trash: owner-only permanent delete of listed Trash Records, atomic, active Records untouched', async () => {
    const w = await world();
    const [a, b, live] = createRecords(w.db, w.actors.owner!, w.appId, 'task', [{ values: { title: 'A' } }, { values: { title: 'B' } }, { values: { title: 'Live' } }]).map((r) => r.id);
    expect((await w.req(`/api/apps/${w.appId}/records/trash`, 'owner', 'POST', { ids: [a, b] })).status).toBe(204);
    expect((await w.req(`/api/apps/${w.appId}/records/trash`, 'contributor', 'POST', { ids: [w.privateRecord.id] })).status).toBe(204);
    const url = `/api/apps/${w.appId}/trash/purge`, count = () => (w.db.prepare('SELECT count(*) AS n FROM record').get() as { n: number }).n;
    const before = count();
    for (const person of ['editor', 'contributor', 'viewer']) expect((await w.req(url, person, 'POST', { ids: [a] })).status).toBe(403);
    // A live Record in the batch fails the whole call: nothing is purged.
    expect((await w.req(url, 'owner', 'POST', { ids: [a, live] })).status).toBe(404);
    expect((await w.req(url, 'owner', 'POST', { ids: [] })).status).toBe(422);
    expect((await w.req(url, 'owner', 'POST', { ids: [a] }, { 'x-csrf-token': '' })).status).toBe(403);
    expect(count()).toBe(before);
    expect((await w.req(url, 'owner', 'POST', { ids: [a, b, w.privateRecord.id] })).status).toBe(204);
    expect(count()).toBe(before - 3);
    expect((w.db.prepare('SELECT count(*) AS n FROM record_event WHERE record_id IN (?,?)').get(a!, b!) as { n: number }).n).toBe(0);
    expect(await (await w.req(`/api/apps/${w.appId}/trash`)).json()).toEqual([]);
    expect((await w.req(`/api/apps/${w.appId}/records/${live}`)).status).toBe(200);
  });
  it('requires a live session, rejects bearer even with session, and emits security headers', async () => {
    const w = await world();
    expect((await w.req('/api/me', 'none')).status).toBe(401);
    expect((await w.req('/api/me', 'owner', 'GET', undefined, { authorization: 'Bearer secret' })).status).toBe(401);
    const r = await w.req('/api/me');
    expect(r.status).toBe(200); expect(await r.json()).toMatchObject({ personId: 'owner', locale: 'en' });
    expect(r.headers.get('content-security-policy')).toContain("default-src 'self'");
    // ADR 0006: scripts stay strict; only styles may be inline.
    expect(r.headers.get('content-security-policy')).toContain("script-src 'self';");
    expect(r.headers.get('content-security-policy')!.replace("style-src 'self' 'unsafe-inline'", '')).not.toContain('unsafe-');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('referrer-policy')).toBe('same-origin');
    expect(r.headers.get('strict-transport-security')).toContain('max-age=');
    expect(r.headers.get('x-request-id')).toBeTruthy();
    w.db.prepare('DELETE FROM session WHERE userId = ?').run('owner');
    expect((await w.req('/api/me')).status).toBe(401);
  });
  it('requires CSRF, same Origin and deployment Host for mutations', async () => {
    const w = await world();
    for (const headers of [{ 'x-csrf-token': '' }, { origin: 'https://evil.example' }, { host: 'localhost.evil.example:3000' }, { origin: '' }] as Record<string, string>[]) {
      expect((await w.req('/api/me', 'owner', 'PATCH', { locale: 'hu' }, headers)).status).toBe(403);
    }
    expect((await w.req('/api/me', 'owner', 'PATCH', { locale: 'hu' })).status).toBe(200);
    expect(await (await w.req('/api/me')).json()).toMatchObject({ locale: 'hu' });
    const r = await w.http.request(`${cfg.publicUrl.origin}/api/me`, { headers: { host: cfg.publicUrl.host } });
    expect(r.headers.get('set-cookie')).toMatch(/bg_csrf=.+; Path=\//);
  });
  it('returns 422 for malformed JSON after authorization', async () => {
    const w = await world();
    const r = await w.req('/api/me');
    expect(r.status).toBe(200);
    const token = 'session-owner';
    const cookie = `better-auth.session_token=${encodeURIComponent(`${token}.${createHmac('sha256', cfg.authSecret).update(token).digest('base64')}`)}; bg_csrf=x`;
    const bad = await w.http.request(`${cfg.publicUrl.origin}/api/me`, { method: 'PATCH', headers: { host: cfg.publicUrl.host, origin: cfg.publicUrl.origin, cookie, 'x-csrf-token': 'x' }, body: '{' });
    expect(bad.status).toBe(422); expect(await bad.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
  });
  it('rate limits public token redemption to ten attempts per minute per IP', async () => {
    const w = await world();
    for (let i = 0; i < 10; i++) expect((await w.req('/api/recover/invalid', 'none', 'POST', { password: 'valid password' }, { 'x-forwarded-for': '192.0.2.1' })).status).toBe(403);
    expect((await w.req('/api/setup', 'none', 'POST', {}, { 'x-forwarded-for': '192.0.2.1' })).status).toBe(429);
    expect((await w.req('/api/recover/invalid', 'none', 'POST', { password: 'valid password' }, { 'x-forwarded-for': '192.0.2.2' })).status).toBe(403);
  });
  it('rejects non-recovery purposes and non-Operator CLI recovery', async () => {
    const w = await world();
    for (const purpose of ['setup', 'invite', 'operator_recovery'] as const) {
      const token = issueToken(w.db, purpose, { personId: 'viewer', ttlMs: 10000 });
      expect((await w.req(`/api/recover/${token}`, 'none', 'POST', { password: 'valid password' })).status).toBe(403);
    }
  });
  it('allows App hosts but rejects lookalike hosts', async () => {
    const w = await world();
    expect((await w.req('/api/me', 'owner', 'GET', undefined, { host: 'tasks.localhost:3000' })).status).toBe(200);
    expect((await w.req('/api/me', 'owner', 'GET', undefined, { host: 'evil-localhost:3000' })).status).toBe(403);
  });
  it('forwards auth token exchanges and discovery without browser-only guards', async () => {
    const w = await world();
    const forwarded: Request[] = [];
    const http = buildHttp({ db: w.db, cfg, auth: { ...w.auth, handler: async (r: Request) => { forwarded.push(r); return new Response('protocol'); } } });
    cleanups.push(() => http.dispose());
    for (const grant_type of ['authorization_code', 'refresh_token']) {
      const r = await http.request(`${cfg.publicUrl.origin}/api/auth/oauth2/token`, { method: 'POST', headers: { host: cfg.publicUrl.host, authorization: 'Bearer protocol', 'content-type': 'application/x-www-form-urlencoded' }, body: `grant_type=${grant_type}` });
      expect(await r.text()).toBe('protocol');
    }
    expect((await http.request(`${cfg.publicUrl.origin}/.well-known/oauth-authorization-server`, { headers: { host: cfg.publicUrl.host } })).status).toBe(200);
    expect(forwarded).toHaveLength(3);
  });
  it.each([['NOT_FOUND',404], ['FORBIDDEN',403], ['UNAUTHORIZED',401], ['VALIDATION_ERROR',422], ['CONFLICT',409], ['RATE_LIMITED',429], ['INTERNAL_ERROR',500]] as [ErrorCode, number][])('maps %s errors', async (code, status) => {
    const w = await world(); w.http.get('/api/test-error', () => { throw new BoglyaError(code, 'message', { value: 1 }); });
    const r = await w.req('/api/test-error'); expect(r.status).toBe(status); expect(await r.json()).toEqual({ error: code === 'INTERNAL_ERROR' ? { code, message: 'Internal server error' } : { code, message: 'message', details: { value: 1 } } });
  });
  it('hides unknown errors and rejects malformed JSON and typed-input violations', async () => {
    const w = await world(); w.http.get('/api/test-error', () => { throw new Error('secret database path'); });
    expect(await (await w.req('/api/test-error')).json()).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
    for (const body of [null, [], { locale: 3 }, { locale: 'fr' }]) expect((await w.req('/api/me', 'owner', 'PATCH', body)).status).toBe(422);
    const bad = await w.http.request(`${cfg.publicUrl.origin}/api/me`, { method: 'PATCH', headers: { host: cfg.publicUrl.host, origin: cfg.publicUrl.origin, cookie: 'bg_csrf=x', 'x-csrf-token': 'x' }, body: '{' });
    // Session authorization precedes parsing.
    expect(bad.status).toBe(401);
    for (const [path,body] of [[`/api/apps/${w.appId}`, { baseSeq: '1', spec }], [`/api/apps/${w.appId}/records`, { entity: 'task', items: [null] }], [`/api/apps/${w.appId}/records/query`, { entity: 'task', cursor: {} }], ['/api/admin/settings', { limits: [] }]] as const) {
      expect((await w.req(path, path.includes('/admin/') ? 'operator' : 'owner', path.endsWith(w.appId) ? 'PUT' : path.includes('/admin/') ? 'PATCH' : 'POST', body)).status).toBe(422);
    }
  });
});

describe('HTTP domain routes', () => {
  it.each(['owner','editor','contributor','viewer','outsider','operator'])('preserves the role matrix for %s', async (person) => {
    const w = await world(), member = !['outsider','operator'].includes(person), writer = ['owner','editor','contributor'].includes(person), builder = ['owner','editor'].includes(person);
    expect((await w.req(`/api/apps/${w.appId}`, person)).status).toBe(member ? 200 : 404);
    expect((await w.req(`/api/apps/${w.appId}/records/${w.shared.id}`, person)).status).toBe(member ? 200 : 404);
    expect((await w.req(`/api/apps/${w.appId}/records/${w.privateRecord.id}`, person)).status).toBe(['owner','contributor'].includes(person) ? 200 : 404);
    expect((await w.req(`/api/apps/${w.appId}/records/${w.shared.id}`, person, 'PATCH', { values: { title: 'Changed' } })).status).toBe(writer ? 200 : member ? 403 : 404);
    expect((await w.req(`/api/apps/${w.appId}`, person, 'PUT', { baseSeq: 1, spec })).status).toBe(builder ? 200 : member ? 403 : 404);
    expect((await w.req(`/api/apps/${w.appId}/restore`, person, 'POST', { seq: 1, baseSeq: builder ? 2 : 1 })).status).toBe(builder ? 200 : member ? 403 : 404);
    expect((await w.req(`/api/apps/${w.appId}/records`, person, 'POST', { entity: 'task', items: [{ values: { title: 'Created' } }] })).status).toBe(writer ? 201 : member ? 403 : 404);
    expect((await w.req(`/api/apps/${w.appId}/records/${w.shared.id}/visibility`, person, 'POST', { visibility: 'shared' })).status).toBe(person === 'owner' ? 200 : member ? 403 : 404);
    expect((await w.req(`/api/apps/${w.appId}/records/${w.shared.id}`, person, 'DELETE')).status).toBe(writer ? 204 : member ? 403 : 404);
    w.db.prepare('UPDATE record SET deleted_at = ? WHERE id = ?').run(new Date().toISOString(), w.shared.id);
    expect((await w.req(`/api/apps/${w.appId}/records/${w.shared.id}/restore`, person, 'POST')).status).toBe(writer ? 200 : member ? 403 : 404);
    expect((await w.req(`/api/apps/${w.appId}/members/outsider`, person, 'PUT', { role: 'viewer' })).status).toBe(person === 'owner' ? 204 : member ? 403 : 404);
    expect((await w.req('/api/admin/people', person)).status).toBe(person === 'operator' ? 200 : 403);
  });
  it('a Viewer cannot change even their own private Record', async () => {
    const w = await world(); w.db.prepare('UPDATE record SET created_by = ? WHERE id = ?').run('viewer', w.privateRecord.id);
    const path = `/api/apps/${w.appId}/records/${w.privateRecord.id}`;
    expect((await w.req(path, 'viewer')).status).toBe(200);
    expect((await w.req(path, 'viewer', 'PATCH', { values: { title: 'No' } })).status).toBe(403);
    expect((await w.req(`${path}/visibility`, 'viewer', 'POST', { visibility: 'shared' })).status).toBe(403);
    expect((await w.req(path, 'viewer', 'DELETE')).status).toBe(403);
    w.db.prepare('UPDATE record SET deleted_at = ? WHERE id = ?').run(new Date().toISOString(), w.privateRecord.id);
    expect((await w.req(`${path}/restore`, 'viewer', 'POST')).status).toBe(403);
  });
  it('disposes live streams before releasing the database', async () => {
    const w = await world(); const r = await w.req(`/api/apps/${w.appId}/events`); const reader = r.body!.getReader();
    w.http.dispose(); expect((await reader.read()).done).toBe(true);
  });
  it('lists Apps and versions, conflicts and restores versions', async () => {
    const w = await world();
    expect(await (await w.req('/api/apps')).json()).toMatchObject([{ appId: w.appId }]);
    expect((await w.req(`/api/apps/${w.appId}`, 'owner', 'PUT', { baseSeq: 0, spec })).status).toBe(409);
    expect((await w.req(`/api/apps/${w.appId}`, 'owner', 'PUT', { baseSeq: 1, spec: { ...spec, name: 'Changed' } })).status).toBe(200);
    expect(await (await w.req(`/api/apps/${w.appId}/versions`)).json()).toHaveLength(2);
    expect(await (await w.req(`/api/apps/${w.appId}/restore`, 'owner', 'POST', { seq: 1, baseSeq: 2 })).json()).toMatchObject({ seq: 3 });
  });
  it('App settings: metadata edits are summarised, slug kept, role-gated; current Spec follows membership', async () => {
    const w = await world(), base = `/api/apps/${w.appId}`;
    const { slug } = await (await w.req(base)).json();
    for (const who of ['contributor', 'viewer']) expect((await w.req(base, who, 'PUT', { baseSeq: 1, spec: { ...spec, name: 'X' } })).status).toBe(403);
    for (const who of ['outsider', 'operator']) {
      expect((await w.req(base, who, 'PUT', { baseSeq: 1, spec: { ...spec, name: 'X' } })).status).toBe(404);
      expect((await w.req(base, who)).status).toBe(404);
    }
    const r = await w.req(base, 'editor', 'PUT', { baseSeq: 1, spec: { ...spec, name: 'Chores', description: 'Weekly', icon: 'home' } });
    expect(r.status).toBe(200);
    expect((await r.json()).summary).toMatchObject({ added: [], removed: [], metadata: ['name', 'description', 'icon'] });
    const after = await (await w.req(base, 'viewer')).json();
    expect(after).toMatchObject({ slug, name: 'Chores', spec: { name: 'Chores', icon: 'home' } });
    expect(await (await w.req('/api/apps', 'viewer')).json()).toMatchObject([{ slug, name: 'Chores', icon: 'home' }]);
    // A stale base never overwrites the concurrent change.
    expect((await w.req(base, 'owner', 'PUT', { baseSeq: 1, spec: { ...spec, name: 'Stale' } })).status).toBe(409);
    const restored = await (await w.req(`${base}/restore`, 'owner', 'POST', { seq: 1, baseSeq: 2 })).json();
    expect(restored.summary.metadata).toEqual(['name', 'description', 'icon']);
    // Summaries stored before metadata existed still list.
    w.db.prepare('UPDATE app_spec_version SET summary = ? WHERE app_id = ? AND seq = 1').run(JSON.stringify({ added: [], removed: [], renamed: [], typeChanged: [] }), w.appId);
    expect((await w.req(`${base}/versions`)).status).toBe(200);
    // The web sends the stored Spec back (element ids, timezone) with only metadata changed.
    const cur = await (await w.req(base)).json();
    const web = await w.req(base, 'owner', 'PUT', { baseSeq: cur.seq, spec: { ...cur.spec, accentColor: 'blue' } });
    expect(web.status).toBe(200);
    expect((await web.json()).summary).toEqual({ added: [], removed: [], renamed: [], typeChanged: [], metadata: ['accentColor'] });
  });
  it('Hide from Home is per person and presentation-only', async () => {
    const w = await world(), base = `/api/apps/${w.appId}`;
    expect((await w.req(`${base}/hidden`, 'viewer', 'PUT', { hidden: true })).status).toBe(204);
    expect(await (await w.req('/api/apps', 'viewer')).json()).toMatchObject([{ appId: w.appId, hidden: true }]);
    expect(await (await w.req('/api/apps', 'editor')).json()).toMatchObject([{ appId: w.appId, hidden: false }]);
    expect((await w.req(base, 'viewer')).status).toBe(200);
    expect((await w.req(`${base}/hidden`, 'viewer', 'PUT', { hidden: 'yes' })).status).toBe(422);
    expect((await w.req(`${base}/hidden`, 'outsider', 'PUT', { hidden: true })).status).toBe(404);
    // Leaving drops the preference; rejoining starts visible.
    setMember(w.db, w.actors.owner!, w.appId, 'viewer', null);
    expect((await w.req(`${base}/hidden`, 'viewer', 'PUT', { hidden: false })).status).toBe(404);
    setMember(w.db, w.actors.owner!, w.appId, 'viewer', 'viewer');
    expect(await (await w.req('/api/apps', 'viewer')).json()).toMatchObject([{ hidden: false }]);
    expect((await w.req(`${base}/hidden`, 'viewer', 'PUT', { hidden: false })).status).toBe(204);
  });
  it('rejects empty system timestamp query literals with a validation error', async () => {
    const w = await world();
    for (const field of ['$createdAt', '$updatedAt']) {
      const r = await w.req(`/api/apps/${w.appId}/records/query`, 'owner', 'POST', { entity: 'task', filter: { field, op: 'eq', value: '' } });
      expect(r.status).toBe(422);
      expect(await r.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', message: expect.stringContaining(field) } });
      const empty = await w.req(`/api/apps/${w.appId}/records/query`, 'owner', 'POST', { entity: 'task', filter: { field, op: 'isEmpty' } });
      expect(empty.status).toBe(200);
      expect(await empty.json()).toMatchObject({ records: [] });
    }
  });
  it('preserves sub-millisecond precision in system timestamp query literals', async () => {
    const w = await world();
    w.db.prepare('UPDATE record SET created_at = ?, updated_at = ? WHERE id = ?').run('2026-11-04T23:00:00.123Z', '2026-11-04T23:00:00.123Z', w.shared.id);
    for (const field of ['$createdAt', '$updatedAt']) for (const op of ['eq', 'lt']) {
      const r = await w.req(`/api/apps/${w.appId}/records/query`, 'viewer', 'POST', { entity: 'task', filter: { field, op, value: '2026-11-04T23:00:00.1231Z' } });
      expect(r.status).toBe(200);
      expect((await r.json()).records.map((record: any) => record.id)).toEqual(op === 'eq' ? [] : [w.shared.id]);
    }
  });
  it('roundtrips fractional dateTimes and queries them in chronological order', async () => {
    const w = await world(), base = `/api/apps/${w.appId}`;
    const dated = structuredClone(spec);
    dated.entities[0]!.fields.push({ key: 'at', label: 'At', type: 'dateTime', required: false });
    expect((await w.req(base, 'owner', 'PUT', { baseSeq: 1, spec: dated })).status).toBe(200);
    const response = await w.req(`${base}/records`, 'owner', 'POST', { entity: 'task', items: [
      { values: { title: 'fraction', at: '2026-11-05T00:00:00.12500+01:00' } },
      { values: { title: 'whole', at: '2026-11-04T23:00:00Z' } },
    ] });
    expect(response.status).toBe(201);
    expect((await response.json())[0].values.at).toBe('2026-11-04T23:00:00.125Z');
    const queried = await w.req(`${base}/records/query`, 'viewer', 'POST', { entity: 'task', filter: { field: 'at', op: 'gte', value: '2026-11-04T23:00:00.0Z' }, sort: [{ field: 'at' }] });
    expect(queried.status).toBe(200);
    expect((await queried.json()).records.map((r: any) => r.values.title)).toEqual(['whole', 'fraction']);
  });
  it('creates, queries, changes visibility, trashes and restores Records', async () => {
    const w = await world(), base = `/api/apps/${w.appId}`;
    const r = await w.req(`${base}/records`, 'contributor', 'POST', { entity: 'task', items: [{ values: { title: 'New' } }] });
    expect(r.status).toBe(201); const [record] = await r.json();
    expect(await (await w.req(`${base}/records?entity=task`, 'viewer')).json()).toMatchObject({ records: expect.arrayContaining([{ ...record }]) });
    expect(await (await w.req(`${base}/records/query`, 'viewer', 'POST', { entity: 'task', filter: { field: 'title', op: 'eq', value: 'New' } })).json()).toMatchObject({ records: [{ id: record.id }] });
    expect((await w.req(`${base}/records/${record.id}/visibility`, 'contributor', 'POST', { visibility: 'private' })).status).toBe(200);
    expect((await w.req(`${base}/records/${record.id}`, 'viewer')).status).toBe(404);
    expect((await w.req(`${base}/records/${record.id}`, 'owner', 'PATCH', { values: { title: 'No' } })).status).toBe(403);
    expect((await w.req(`${base}/records/${record.id}`, 'contributor', 'DELETE')).status).toBe(204);
    expect(await (await w.req(`${base}/trash`, 'contributor')).json()).toMatchObject([{ id: record.id }]);
    expect((await w.req(`${base}/records/${record.id}/restore`, 'contributor', 'POST')).status).toBe(200);
  });
  it('limits the Circle directory and connections to allowed fields and own connections', async () => {
    const w = await world();
    const people = await (await w.req('/api/circle/people')).json(); expect(people).toHaveLength(6); expect(Object.keys(people[0]).sort()).toEqual(['name','personId']);
    for (const person of ['owner','viewer']) w.db.prepare('INSERT INTO agent_connection (id,person_id,client_id,client_name,grant,created_at) VALUES (?,?,?,?,?,?)').run(`c_${person}`, person, person, 'Agent', 'read', new Date().toISOString());
    expect(await (await w.req('/api/connections')).json()).toMatchObject([{ id: 'c_owner', clientName: 'Agent', grant: 'read' }]);
    expect((await w.req('/api/connections/c_viewer', 'owner', 'DELETE')).status).toBe(404);
    expect((await w.req('/api/connections/c_owner', 'owner', 'DELETE')).status).toBe(204);
    expect(await (await w.req('/api/connections')).json()).toEqual([]);
  });
  it('supports Operator settings, invites, Builder flags, recovery and removal', async () => {
    const w = await world();
    expect((await w.req('/api/admin/settings', 'operator', 'PATCH', { trashDays: 10 })).status).toBe(200);
    expect(await (await w.req('/api/admin/settings', 'operator')).json()).toMatchObject({ trashDays: 10 });
    expect((await w.req('/api/admin/people/viewer', 'operator', 'PATCH', { isBuilder: true })).status).toBe(204);
    const invite = await (await w.req('/api/admin/invites', 'operator', 'POST')).json();
    expect(invite.url).toBe(`${cfg.publicUrl.origin}/home/invites/${invite.token}`);
    expect(await (await w.req(`/api/invites/${invite.token}`, 'none')).json()).toEqual({ valid: true });
    const creds = { name: 'New', email: 'new@example.org', password: 'correct horse battery' };
    expect((await w.req(`/api/invites/${invite.token}`, 'none', 'POST', creds)).status).toBe(201);
    expect((await w.req(`/api/invites/${invite.token}`, 'none')).status).toBe(403);
    expect((await w.req('/api/admin/people', 'operator', 'POST')).status).toBe(201);
    const recovery = await (await w.req('/api/admin/people/viewer/recovery', 'operator', 'POST')).json();
    expect(recovery.url).toBe(`${cfg.publicUrl.origin}/home/recover/${recovery.token}`);
    expect((await w.req(`/api/recover/${recovery.token}`, 'none', 'POST', { password: 'new correct password' })).status).toBe(204);
    expect((await w.req('/api/me', 'viewer')).status).toBe(401);
    expect((await w.req('/api/admin/people/editor', 'operator', 'DELETE')).status).toBe(204);
    expect((await w.req('/api/me', 'editor')).status).toBe(401);
  });
  it('accepts CLI Operator recovery tokens only for the Operator and only once', async () => {
    const w = await world(), token = issueToken(w.db, 'operator_recovery', { personId: 'operator', ttlMs: 10000 });
    expect((await w.req(`/api/recover/${token}`, 'none', 'POST', { password: 'new correct password' })).status).toBe(204);
    expect((await w.req(`/api/recover/${token}`, 'none', 'POST', { password: 'new correct password' })).status).toBe(403);
    expect((await w.req('/api/me', 'operator')).status).toBe(401);
  });
  it('bootstraps an empty Circle using a one-time setup token', async () => {
    const db = await testDb(), auth = createAuth(db, cfg), http = buildHttp({ db, auth, cfg }); cleanups.push(() => { http.dispose(); db.close(); });
    const token = issueToken(db, 'setup', { ttlMs: 10000 });
    const r = await http.request(`${cfg.publicUrl.origin}/api/setup`, { method: 'POST', headers: { host: cfg.publicUrl.host, origin: cfg.publicUrl.origin, cookie: 'bg_csrf=x', 'x-csrf-token': 'x', 'content-type': 'application/json' }, body: JSON.stringify({ token, name: 'Op', email: 'op@example.org', password: 'correct horse battery' }) });
    expect(r.status).toBe(201); expect(db.prepare('SELECT isOperator FROM "user"').get()).toMatchObject({ isOperator: 1 });
  });
  it('delegates authenticated SSE and closes it on person removal', async () => {
    const w = await world();
    expect((await w.req(`/api/apps/${w.appId}/events`, 'outsider')).status).toBe(404);
    const r = await w.req(`/api/apps/${w.appId}/events`, 'editor'); expect(r.headers.get('content-type')).toBe('text/event-stream');
    const reader = r.body!.getReader();
    await w.req('/api/admin/people/editor', 'operator', 'DELETE');
    expect((await reader.read()).done).toBe(true);
  });
});

it('starts and closes an ephemeral server, keeps unknown API paths out of SPA, and dispatches MCP separately', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'boglya-http-')); cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const root = fileURLToPath(new URL('../../web/dist/', import.meta.url)), index = join(root, 'index.html');
  const hadRoot = existsSync(root), hadIndex = existsSync(index);
  mkdirSync(root, { recursive: true });
  if (!hadIndex) writeFileSync(index, '<!doctype html><title>HTTP test SPA</title>');
  const assetName = `__http_test_${randomUUID()}.txt`, asset = join(root, assetName); writeFileSync(asset, 'static asset', { flag: 'wx' });
  cleanups.push(() => { rmSync(asset); if (!hadIndex) rmSync(index); if (!hadRoot) rmdirSync(root); });
  const server = await startServer({ ...cfg, dataDir, port: 0 }, { mcp: async (_req, res) => { res.end('mcp'); } }); cleanups.push(() => server.close());
  const request = (path: string, accept = '*/*') => new Promise<{ status: number; text: string; location?: string }>((resolve, reject) => {
    const req = nodeRequest(server.url, { path, headers: { host: cfg.publicUrl.host, accept } }, (res) => { let text = ''; res.on('data', (c) => { text += c; }); res.on('end', () => resolve({ status: res.statusCode!, text, location: res.headers.location })); });
    req.on('error', reject); req.end();
  });
  expect((await request('/mcp')).text).toBe('mcp');
  expect((await request('/api/missing')).status).toBe(404);
  expect((await request('/api/me')).status).toBe(401);
  expect((await request(`/${assetName}`)).text).toBe('static asset');
  expect((await request('/some/spa/page')).text).toBe(readFileSync(index, 'utf8'));
  // Boglya's screens under /home/ get the default shell; their old paths redirect there with the query.
  for (const path of ['/home/', '/home/account', '/home/login?next=%2Fa%2Fx%2Fr%2Fr_1', '/home/invites/t0k']) expect((await request(path, 'text/html')).text, path).toBe(readFileSync(index, 'utf8'));
  for (const [path, location] of [['/', '/home/'], ['/?utm=1', '/home/?utm=1'], ['/home', '/home/'], ['/account', '/home/account'], ['/login?next=%2Fa%2Fx%2Fr%2Fr_1', '/home/login?next=%2Fa%2Fx%2Fr%2Fr_1'], ['/invites/t0k', '/home/invites/t0k']] as [string, string][]) {
    expect(await request(path, 'text/html'), path).toMatchObject({ status: 302, location });
  }
  // Protocol URLs that Agents already know did not move.
  const discovery = await request('/.well-known/oauth-authorization-server', 'application/json');
  expect(discovery.status).toBe(200);
  expect(JSON.parse(discovery.text)).toMatchObject({ issuer: cfg.publicUrl.origin, authorization_endpoint: `${cfg.publicUrl.origin}/api/auth/oauth2/authorize`, token_endpoint: `${cfg.publicUrl.origin}/api/auth/oauth2/token` });
  expect((await request('http://[')).status).toBe(400);
  expect((await request('/api/me')).status).toBe(401);
  const db = openDb(join(dataDir, 'boglya.sqlite')), now = new Date().toISOString();
  db.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt,isBuilder) VALUES (?,?,?,1,?,?,1)').run('live', 'Live', 'live@example.org', now, now);
  db.prepare('INSERT INTO session (id,token,userId,expiresAt,createdAt,updatedAt) VALUES (?,?,?,?,?,?)').run('live', 'live', 'live', new Date(Date.now() + 60000).toISOString(), now, now);
  const { appId } = createApp(db, { personId: 'live', via: 'web', isOperator: false, isBuilder: true }, spec); db.close();
  const cookie = `better-auth.session_token=${encodeURIComponent(`live.${createHmac('sha256', cfg.authSecret).update('live').digest('base64')}`)}`;
  const stream = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    const req = nodeRequest(server.url, { path: `/api/apps/${appId}/events`, headers: { host: cfg.publicUrl.host, cookie, 'last-event-id': 'old' } }, resolve); req.on('error', reject); req.end();
  });
  expect(stream.statusCode).toBe(200); stream.resume();
  const ended = new Promise<void>((resolve) => stream.once('close', resolve));
  await server.close(); await ended; await server.close();
});

it('waits for in-flight handlers before completing shutdown', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'boglya-http-close-')); cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  let release!: () => void, finished = false;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const server = await startServer({ ...cfg, dataDir, port: 0 }, { mcp: async (_req, res) => { res.write('started'); await gate; finished = true; res.end(); } }); cleanups.push(() => server.close());
  await new Promise<void>((resolve, reject) => { const req = nodeRequest(`${server.url}/mcp`, (res) => { res.on('data', () => resolve()); res.on('error', () => {}); }); req.on('error', reject); req.end(); });
  let closed = false;
  const stopping = server.close().then(() => { closed = true; });
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  const closedEarly = closed;
  release(); await stopping;
  expect(closedEarly).toBe(false); expect(finished).toBe(true);
});


it('disposes an SSE stream that finishes session lookup during shutdown', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'boglya-http-late-sse-')); cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((r) => { release = r; }), lookup = new Promise<void>((r) => { entered = r; });
  const originalSse = sseModule.sseHandler;
  vi.spyOn(sseModule, 'sseHandler').mockImplementation((db, resolveActor, opts) => originalSse(db, async (c) => { entered(); await gate; return resolveActor(c); }, opts));
  cleanups.push(() => { release(); vi.restoreAllMocks(); });
  const server = await startServer({ ...cfg, dataDir, port: 0 }); cleanups.push(() => server.close());
  const db = openDb(join(dataDir, 'boglya.sqlite')), now = new Date().toISOString();
  db.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt,isBuilder) VALUES (?,?,?,1,?,?,1)').run('late', 'Late', 'late@example.org', now, now);
  db.prepare('INSERT INTO session (id,token,userId,expiresAt,createdAt,updatedAt) VALUES (?,?,?,?,?,?)').run('late', 'late', 'late', new Date(Date.now() + 60000).toISOString(), now, now);
  const { appId } = createApp(db, { personId: 'late', via: 'web', isOperator: false, isBuilder: true }, spec); db.close();
  const cookie = `better-auth.session_token=${encodeURIComponent(`late.${createHmac('sha256', cfg.authSecret).update('late').digest('base64')}`)}`;
  const intervals = vi.spyOn(globalThis, 'setInterval'), clears = vi.spyOn(globalThis, 'clearInterval');
  cleanups.push(() => { for (const result of intervals.mock.results) if (result.type === 'return') clearInterval(result.value); });
  const disconnected = new Promise<void>((resolve, reject) => {
    const req = nodeRequest(server.url, { path: `/api/apps/${appId}/events`, headers: { host: cfg.publicUrl.host, cookie } });
    req.on('error', (e: NodeJS.ErrnoException) => e.code === 'ECONNRESET' ? resolve() : reject(e)); req.end();
  });
  await lookup;
  const stopping = server.close(); await disconnected;
  release(); await stopping;
  expect(intervals).toHaveBeenCalledTimes(1);
  // A late stream must not retain its heartbeat after SQLite has closed.
  expect(clears).toHaveBeenCalledWith(intervals.mock.results[0]!.value);
});

it('reports effective configured retention and the latest complete backup only to Operator', async () => {
  const w = await world(), dataDir = mkdtempSync(join(tmpdir(), 'boglya-status-'));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const http = buildHttp({ db: w.db, auth: w.auth, cfg: { ...cfg, dataDir, trashDays: 9 } }); cleanups.push(() => http.dispose());
  const req = (path: string, person = 'operator', method = 'GET', body?: unknown) => http.request(new Request(`${cfg.publicUrl.origin}${path}`, { method, headers: { host: cfg.publicUrl.host, origin: cfg.publicUrl.origin, cookie: `better-auth.session_token=${encodeURIComponent(`session-${person}.${createHmac('sha256', cfg.authSecret).update(`session-${person}`).digest('base64')}`)}; bg_csrf=test`, 'x-csrf-token': 'test', 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }));
  expect((await req('/api/admin/status', 'owner')).status).toBe(403);
  expect(await (await req('/api/admin/status')).json()).toMatchObject({ version: serverPackage.version, errorCount: expect.any(Number), latestBackupAt: null });
  expect(await (await req('/api/admin/settings')).json()).toMatchObject({ trashDays: 9 });
  expect(await (await req('/api/admin/settings', 'operator', 'PATCH', { appQuotaPerBuilder: 12 })).json()).toMatchObject({ trashDays: 9, appQuotaPerBuilder: 12 });
  expect(await (await req('/api/admin/settings', 'operator', 'PATCH', { trashDays: 4 })).json()).toMatchObject({ trashDays: 4 });
  const { dir } = await runBackup(w.db, dataDir);
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  mkdirSync(join(dataDir, 'backups', 'incomplete'));
  expect(await (await req('/api/admin/status')).json()).toMatchObject({ version: serverPackage.version, errorCount: expect.any(Number), latestBackupAt: manifest.createdAt });
});


it('serves a minimal public health check with the container Host', async () => {
  const w = await world();
  const res = await w.http.request('http://127.0.0.1:3000/healthz');
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
  expect((await w.req('/api/admin/status', 'none')).status).toBe(401);
});

it('counts internal HTTP failures, including provider 500s, without counting validation or authorization', async () => {
  const w = await world();
  w.http.get('/api/test-failure', () => { throw new Error('private record and password'); });
  const status = async () => (await (await w.req('/api/admin/status', 'operator')).json()).errorCount;
  const before = await status();
  expect(typeof before).toBe('number');
  await w.req('/api/me', 'none');
  await w.req('/api/me', 'owner', 'PATCH', { locale: 'bad' });
  expect(await status()).toBe(before);
  expect((await w.req('/api/test-failure')).status).toBe(500);
  expect(await status()).toBe(before + 1);
  const http = buildHttp({ db: w.db, cfg, auth: { ...w.auth, handler: async () => new Response(null, { status: 500 }) } });
  cleanups.push(() => http.dispose());
  await http.request(`${cfg.publicUrl.origin}/api/auth/test`);
  expect(await status()).toBe(before + 2);
});


it('notification API requires session/CSRF, binds devices, and keeps each member mute private', async () => {
  const w=await world(true), key=createECDH('prime256v1'); key.generateKeys();
  const sub={endpoint:'https://fcm.googleapis.com/fcm/send/test',keys:{p256dh:key.getPublicKey().toString('base64url'),auth:Buffer.alloc(16,1).toString('base64url')}};
  expect((await w.req('/api/notifications/config','none')).status).toBe(401);
  const config=await (await w.req('/api/notifications/config')).json(); expect(config.publicKey).toBeTruthy(); expect(config.privateKey).toBeUndefined();
  expect((await w.req('/api/notifications/subscriptions','viewer','POST',sub,{'x-csrf-token':''})).status).toBe(403);
  expect((await w.req('/api/notifications/subscriptions','viewer','POST',sub)).status).toBe(204);
  expect(await (await w.req('/api/notifications/status','viewer','POST',{endpoint:sub.endpoint})).json()).toEqual({enabled:true});
  expect(await (await w.req('/api/notifications/status','owner','POST',{endpoint:sub.endpoint})).json()).toEqual({enabled:false});
  expect((await w.req('/api/notifications/subscriptions','owner','POST',sub)).status).toBe(409);
  const url=`/api/apps/${w.appId}/notifications`;
  expect((await w.req(url,'outsider')).status).toBe(404);
  expect((await w.req(url,'viewer','PUT',{muted:true})).status).toBe(204);
  expect(await (await w.req(url,'viewer')).json()).toEqual({muted:true}); expect(await (await w.req(url,'owner')).json()).toEqual({muted:false});
  expect((await w.req(url,'viewer','PUT',{muted:'true'})).status).toBe(422);
  w.db.prepare('DELETE FROM session WHERE id=?').run('viewer');
  expect(w.db.prepare('SELECT * FROM push_subscription').all()).toEqual([]);
});

const writesSpec = {
  ...spec, entities: [{ ...spec.entities[0], fields: [...spec.entities[0]!.fields,
    { key: 'quantity', label: 'Quantity', type: 'number', integer: true, min: 0, max: 10, default: 3 },
    { key: 'amount', label: 'Amount', type: 'decimal', scale: 2, min: '-999999999999999.99', max: '999999999999999.99', default: '0.10' },
    { key: 'done', label: 'Done', type: 'boolean', default: false },
    { key: 'stage', label: 'Stage', type: 'choice', options: [{ key: 'open', label: 'Open' }, { key: 'closed', label: 'Closed' }] },
  ], actions: [{ key: 'copy', label: 'Copy', steps: [{ create: 'task', values: { title: { field: 'title' } } }] }] }],
};

describe('HTTP write intents and conditional Undo', () => {
  it('replays a lost creation response once, binds the payload and path, and rechecks current permissions', async () => {
    const w = await world(), path = `/api/apps/${w.appId}/records`;
    const body = { entity: 'task', items: [{ values: { title: 'Lost response' } }] }, headers = { 'Idempotency-Key': 'create-1' };
    // Discard the first response exactly as a disconnected browser does after the write commits.
    expect((await w.req(path, 'contributor', 'POST', body, headers)).status).toBe(201);
    const replay = await w.req(path, 'contributor', 'POST', body, headers);
    expect(replay.status).toBe(201);
    const [record] = await replay.json();
    expect((await (await w.req(`${path}/query`, 'owner', 'POST', { entity: 'task', filter: { field: 'title', op: 'eq', value: 'Lost response' } })).json()).records).toHaveLength(1);
    expect(w.db.prepare('SELECT count(*) AS n FROM record_event WHERE record_id = ?').get(record.id)).toEqual({ n: 1 });
    expect((await w.req(path, 'contributor', 'POST', { items: body.items, entity: body.entity }, headers)).status).toBe(201);
    expect((await w.req(path, 'contributor', 'POST', { ...body, items: [{ values: { title: 'Different' } }] }, headers)).status).toBe(422);
    const other = createApp(w.db, w.actors.owner!, spec).appId;
    setMember(w.db, w.actors.owner!, other, 'contributor', 'contributor');
    expect((await w.req(`/api/apps/${other}/records`, 'contributor', 'POST', { ...body, appId: w.appId }, headers)).status).toBe(422);
    for (const key of ['', ' ', 'x'.repeat(201)]) expect((await w.req(path, 'contributor', 'POST', body, { 'Idempotency-Key': key })).status).toBe(422);
    // Current read permission applies to values on replay, too.
    expect((await w.req(`${path}/${record.id}`, 'owner', 'PATCH', { values: { title: 'Current result' } })).status).toBe(200);
    expect(await (await w.req(path, 'contributor', 'POST', body, headers)).json()).toMatchObject([{ values: { title: 'Current result' } }]);
    setMember(w.db, w.actors.owner!, w.appId, 'contributor', 'viewer');
    expect((await w.req(path, 'contributor', 'POST', body, headers)).status).toBe(403);
    setMember(w.db, w.actors.owner!, w.appId, 'contributor', null);
    expect((await w.req(path, 'contributor', 'POST', body, headers)).status).toBe(404);
    // Keys belong to one person and operation; another person has a distinct intent.
    expect((await w.req(path, 'editor', 'POST', body, headers)).status).toBe(201);
  });

  it('replays Action effects and their original Undo receipt, then refuses replay after permission or privacy loss', async () => {
    const w = await world(false, writesSpec), base = `/api/apps/${w.appId}`, path = `${base}/actions/run`;
    const body = { entity: 'task', action: 'copy', recordId: w.shared.id }, headers = { 'Idempotency-Key': 'action-1' };
    const first = await (await w.req(path, 'editor', 'POST', body, headers)).json();
    const replay = await (await w.req(path, 'editor', 'POST', body, headers)).json();
    expect(replay).toEqual(first); expect(first.receipt).toBeTruthy(); expect(first.created).toHaveLength(1);
    expect(w.db.prepare("SELECT count(*) AS n FROM record WHERE app_id = ? AND created_by = 'editor'").get(w.appId)).toEqual({ n: 1 });
    expect((await w.req(path, 'editor', 'POST', { ...body, context: { day: '2026-11-13' } }, headers)).status).toBe(422);
    setMember(w.db, w.actors.owner!, w.appId, 'editor', 'viewer');
    expect((await w.req(path, 'editor', 'POST', body, headers)).status).toBe(403);
    setMember(w.db, w.actors.owner!, w.appId, 'editor', 'editor');
    await w.req(`${base}/records/${w.shared.id}/visibility`, 'owner', 'POST', { visibility: 'private' });
    expect((await w.req(path, 'editor', 'POST', body, headers)).status).toBe(404);
  });

  it('rolls back both the effect and identity if the idempotency entry cannot be stored', async () => {
    const w = await world(false, writesSpec), base = `/api/apps/${w.appId}`;
    w.db.exec("CREATE TRIGGER fail_web_replay BEFORE INSERT ON idempotency WHEN NEW.key = 'fail' BEGIN SELECT RAISE(ABORT, 'cannot save identity'); END");
    const headers = { 'Idempotency-Key': 'fail' }, count = () => w.db.prepare('SELECT count(*) AS n FROM record').get();
    const before = count();
    expect((await w.req(`${base}/records`, 'owner', 'POST', { entity: 'task', items: [{ values: { title: 'No partial write' } }] }, headers)).status).toBe(500);
    expect(count()).toEqual(before);
    expect((await w.req(`${base}/actions/run`, 'owner', 'POST', { entity: 'task', action: 'copy', recordId: w.shared.id }, headers)).status).toBe(500);
    expect(count()).toEqual(before);
    expect(w.db.prepare('SELECT count(*) AS n FROM idempotency').get()).toEqual({ n: 0 });
  });

  it('applies concurrent deltas, replays a lost increment once, and validates the resulting number and exact decimal', async () => {
    const w = await world(false, writesSpec), path = `/api/apps/${w.appId}/records/${w.shared.id}`;
    const delta = { op: 'increment', field: 'quantity', by: 1 };
    const responses = await Promise.all([
      w.req(path, 'editor', 'PATCH', delta, { 'Idempotency-Key': 'phone-1' }),
      w.req(path, 'contributor', 'PATCH', delta, { 'Idempotency-Key': 'phone-2' }),
    ]);
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    // Both deltas count; which phone's write commits second is up to the server.
    const bodies = await Promise.all(responses.map(r => r.json()));
    expect(bodies.map(b => b.values.quantity).sort()).toEqual([4, 5]);
    const second = bodies.findIndex(b => b.values.quantity === 5), written = bodies[second], earlier = bodies[1 - second];
    const [secondPerson, firstPerson] = second === 1 ? ['contributor', 'editor'] as const : ['editor', 'contributor'] as const;
    expect((await w.req(`${path}/undo`, firstPerson, 'POST', earlier.undo)).status).toBe(409);
    expect((await (await w.req(path, 'editor', 'PATCH', delta, { 'Idempotency-Key': 'phone-1' })).json()).values.quantity).toBe(5);
    for (const body of [{ ...delta, by: 0.5 }, { ...delta, by: 6 }, { ...delta, by: -6 }, { ...delta, field: 'title' }, { ...delta, values: {} }, { ...delta, by: '1' }])
      expect((await w.req(path, 'editor', 'PATCH', body)).status).toBe(422);
    expect((await w.req(path, 'viewer', 'PATCH', delta)).status).toBe(403);
    // Undo restores the value immediately before the second phone's increment: 4, not its stale display of 3.
    expect((await (await w.req(`${path}/undo`, secondPerson, 'POST', written.undo)).json()).values.quantity).toBe(4);
    for (const [start, by, expected] of [['0.10', '0.20', '0.30'], ['999999999999999.98', '0.01', '999999999999999.99'], ['-0.10', '-0.20', '-0.30']]) {
      await w.req(path, 'owner', 'PATCH', { values: { amount: start } });
      const response = await w.req(path, 'editor', 'PATCH', { op: 'increment', field: 'amount', by });
      expect(response.status).toBe(200); expect((await response.json()).values.amount).toBe(expected);
    }
    for (const by of ['0.001', 0.1, '', '1e2', '9999999999999999'])
      expect((await w.req(path, 'editor', 'PATCH', { op: 'increment', field: 'amount', by })).status).toBe(422);
    await w.req(path, 'owner', 'PATCH', { values: { quantity: null, amount: '999999999999999.99' } });
    // An empty counter's first tap starts from zero.
    expect((await (await w.req(path, 'editor', 'PATCH', delta)).json()).values.quantity).toBe(1);
    expect((await w.req(path, 'editor', 'PATCH', { op: 'increment', field: 'amount', by: '0.01' })).status).toBe(422);
  });

  it.each([{ done: true }, { stage: 'closed' }, { title: 'Edited', quantity: 7 }])('conditionally undoes %j and refuses even an intervening change back to the same value', async values => {
    const w = await world(false, writesSpec), path = `/api/apps/${w.appId}/records/${w.shared.id}`;
    const before = await (await w.req(path)).json();
    const first = await (await w.req(path, 'editor', 'PATCH', { values })).json();
    expect(first.undo).toMatchObject({ revision: expect.any(Number), specSeq: 1 });
    expect((await w.req(`${path}/undo`, 'contributor', 'POST', first.undo)).status).toBe(409);
    const undoHeaders = { 'Idempotency-Key': 'undo-1' };
    expect((await w.req(`${path}/undo`, 'editor', 'POST', first.undo, undoHeaders)).status).toBe(200);
    expect((await w.req(`${path}/undo`, 'editor', 'POST', first.undo, undoHeaders)).status).toBe(200);
    expect((await (await w.req(path)).json()).values).toEqual(before.values);
    const second = await (await w.req(path, 'editor', 'PATCH', { values })).json();
    await w.req(path, 'contributor', 'PATCH', { values: { title: 'Someone else' } });
    await w.req(path, 'contributor', 'PATCH', { values: { title: second.values.title } });
    const refused = await w.req(`${path}/undo`, 'editor', 'POST', second.undo);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { message: 'Changed by someone else since; not undone' } });
    expect((await (await w.req(path)).json()).values).toEqual(second.values);
  });

  it('does not issue Undo for a no-op and refuses an expired edit or lost write permission', async () => {
    const w = await world(false, writesSpec), path = `/api/apps/${w.appId}/records/${w.shared.id}`;
    expect(await (await w.req(path, 'editor', 'PATCH', { values: { title: 'Shared' } })).json()).toMatchObject({ undo: null });
    const edit = await (await w.req(path, 'editor', 'PATCH', { values: { title: 'Changed' } })).json();
    setMember(w.db, w.actors.owner!, w.appId, 'editor', 'viewer');
    expect((await w.req(`${path}/undo`, 'editor', 'POST', edit.undo)).status).toBe(403);
    setMember(w.db, w.actors.owner!, w.appId, 'editor', 'editor');
    w.db.prepare('UPDATE record_event SET at = ? WHERE seq = ?').run(new Date(Date.now() - 61_000).toISOString(), edit.undo.revision);
    expect((await w.req(`${path}/undo`, 'editor', 'POST', edit.undo)).status).toBe(409);
    const next = await (await w.req(path, 'editor', 'PATCH', { values: { title: 'Next edit' } })).json();
    expect((await w.req(`/api/apps/${w.appId}`, 'owner', 'PUT', { baseSeq: 1, spec: { ...writesSpec, name: 'New name' } })).status).toBe(200);
    expect((await w.req(`${path}/undo`, 'editor', 'POST', next.undo)).status).toBe(409);
  });
});

it('Action replay rechecks permission on effects selected by where, even without a subject', async () => {
  const effectSpec = { ...writesSpec, entities: [{ ...writesSpec.entities[0], actions: [...writesSpec.entities[0]!.actions,
    { key: 'rename', label: 'Rename', steps: [{ update: 'task', where: { field: 'title', op: 'eq', value: 'Shared' }, values: { title: { value: 'Renamed' } } }] },
  ] }] };
  const w = await world(false, effectSpec), base = `/api/apps/${w.appId}`, request = { entity: 'task', action: 'rename' };
  const headers = { 'Idempotency-Key': 'where-editor' };
  expect((await w.req(`${base}/actions/run`, 'editor', 'POST', request, headers)).status).toBe(200);
  await w.req(`${base}/records/${w.shared.id}/visibility`, 'owner', 'POST', { visibility: 'private' });
  expect((await w.req(`${base}/actions/run`, 'editor', 'POST', request, headers)).status).toBe(404);
  const [other] = await (await w.req(`${base}/records`, 'contributor', 'POST', { entity: 'task', items: [{ values: { title: 'Shared' } }] })).json();
  const ownerHeaders = { 'Idempotency-Key': 'where-owner' };
  expect((await w.req(`${base}/actions/run`, 'owner', 'POST', request, ownerHeaders)).status).toBe(200);
  await w.req(`${base}/records/${other.id}/visibility`, 'contributor', 'POST', { visibility: 'private' });
  expect((await w.req(`${base}/actions/run`, 'owner', 'POST', request, ownerHeaders)).status).toBe(403);
});

it('serves Settings as shared App data, writes with a revision, and keeps the App Spec Version unchanged', async () => {
  const w = await world(false, { ...spec, settings: [{ key: 'rate', label: 'Rate', type: 'decimal', default: '1.25' }] }), base = `/api/apps/${w.appId}`;
  const app = await (await w.req(base)).json();
  expect(app.settings.values).toEqual({ rate: '1.25' });
  const input = { values: { rate: '2.50' }, baseSeq: app.seq, baseRevision: app.settings.revision };
  expect((await w.req(`${base}/settings`, 'contributor', 'PATCH', input)).status).toBe(403);
  expect((await w.req(`${base}/settings`, 'viewer', 'PATCH', input)).status).toBe(403);
  expect((await w.req(`${base}/settings`, 'outsider', 'PATCH', input)).status).toBe(404);
  expect((await w.req(`${base}/settings`, 'editor', 'PATCH', input)).status).toBe(200);
  expect((await w.req(`${base}/settings`, 'owner', 'PATCH', input)).status).toBe(409);
  const fresh = await (await w.req(base, 'viewer')).json();
  expect(fresh.seq).toBe(app.seq); expect(fresh.settings.values).toEqual({ rate: '2.50' });
  const history = await (await w.req(`${base}/settings/history`, 'viewer')).json();
  expect(history[0]).toMatchObject({ kind: 'update', actorName: 'editor' });
  expect((await w.req(`${base}/settings/history`, 'outsider')).status).toBe(404);
  expect((await w.req(`${base}/settings`, 'owner', 'PATCH', { ...input, baseRevision: fresh.settings.revision }, { 'x-csrf-token': 'wrong' })).status).toBe(403);
});

it('HTTP PATCH and subject Actions share recurring completion, date conflicts, effects, replay and Undo', async () => {
  const s = structuredClone(spec) as any;
  s.entities[0].completedBy = 'done';
  s.entities[0].fields.push({ key: 'done', label: 'Done', type: 'boolean', default: false }, { key: 'due', label: 'Due', type: 'date' }, { key: 'recurrence', label: 'Recurrence', type: 'recurrence', of: 'due' });
  s.entities[0].actions = [{ key: 'complete', label: 'Complete', steps: [{ update: 'task', values: { done: { value: true } } }] }];
  const w = await world(false, s), base = `/api/apps/${w.appId}`;
  const records = createRecords(w.db, w.actors.owner!, w.appId, 'task', [0, 1].map(i => ({ values: { title: `Task ${i}`, due: '2090-01-31', recurrence: { every: 1, unit: 'day' } } })));
  const patchPath = `${base}/records/${records[0]!.id}`, patch = { values: { done: true }, ifValues: { done: false, due: '2090-01-31' } };
  const send = async (path: string, method: string, body: unknown, key: string, status = 200) => { const response = await w.req(path, 'owner', method, body, { 'Idempotency-Key': key }); expect(response.status, await response.clone().text()).toBe(status); return response.json() as Promise<any>; };
  await send(patchPath, 'PATCH', { values: { done: true } }, 'missing-baseline', 422);
  const first = await send(patchPath, 'PATCH', patch, 'patch-complete');
  expect(first).toMatchObject({ id: records[0]!.id, values: { done: false, due: '2090-02-01' }, recurrence: { field: 'due', previousDate: '2090-01-31', nextDate: '2090-02-01' } });
  expect((await send(patchPath, 'PATCH', patch, 'stale-device', 409)).error.code).toBe('CONFLICT');
  await send(`${patchPath}/undo`, 'POST', first.undo, 'undo-patch');
  const replay = await send(patchPath, 'PATCH', patch, 'patch-complete'); expect(replay.values.due).toBe('2090-01-31'); expect(replay.recurrence).toEqual(first.recurrence);
  const action = { entity: 'task', action: 'complete', recordId: records[1]!.id, ifValues: patch.ifValues };
  const run = await send(`${base}/actions/run`, 'POST', action, 'action-complete');
  expect(run.subject.values).toMatchObject({ ...first.values, title: 'Task 1' }); expect(run.recurrence).toEqual({ ...first.recurrence, recordId: records[1]!.id });
  await w.req(`${base}/actions/undo`, 'owner', 'POST', { receipt: run.receipt.id });
  expect((await send(`${base}/actions/run`, 'POST', action, 'action-complete')).subject.values.due).toBe('2090-01-31');
});
