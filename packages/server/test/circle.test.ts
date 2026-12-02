import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db/open.ts';
import { getMigrations } from 'better-auth/db/migration';
import { authOptions, createAuth } from '../src/auth/auth.ts';
import { loadConfig } from '../src/config.ts';
import { ensureSetupToken, issueToken, redeemSetup, createInvite, redeemInvite, issueAccountRecovery, redeemRecovery, removePerson, setBuilder, getSettings, updateSettings, checkRecordQuota, checkAppQuota } from '../src/domain/circle.ts';
import { DEFAULT_LIMITS } from '@boglya/app-spec';
import { canSeeRecord } from '../src/domain/policy.ts';
import type { Actor } from '../src/domain/policy.ts';
import { testDb } from './helpers.ts';

const cfg = loadConfig({ PUBLIC_URL: 'http://localhost:3000', BETTER_AUTH_SECRET: 'test-secret-0123456789-0123456789-abc' });
const creds = { name: 'Op', email: 'op@example.com', password: 'correct horse battery' };
const setup = async () => { const db = await testDb(); return { db, auth: createAuth(db, cfg) }; };
const count = (db: any, sql: string) => Object.values(db.prepare(sql).get())[0];

describe('circle', () => {
  it('setup token creates exactly one operator', async () => {
    const { db, auth } = await setup();
    const { personId } = await redeemSetup(db, auth, issueToken(db, 'setup', { ttlMs: 1000 }), creds);
    expect(db.prepare('SELECT isOperator, isBuilder FROM "user" WHERE id = ?').get(personId)).toMatchObject({ isOperator: 1, isBuilder: 1 });
    await expect(redeemSetup(db, auth, issueToken(db, 'setup', { ttlMs: 1000 }), { ...creds, email: 'b@example.com' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(count(db, 'SELECT count(*) FROM "user"')).toBe(1);
    expect(ensureSetupToken(db)).toBeNull();
  });

  it('setup token is single-use under concurrent redemption', async () => {
    const { db, auth } = await setup();
    const t = issueToken(db, 'setup', { ttlMs: 1000 });
    const r = await Promise.allSettled([redeemSetup(db, auth, t, creds), redeemSetup(db, auth, t, { ...creds, email: 'b@example.com' })]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(count(db, 'SELECT count(*) FROM "user"')).toBe(1);
  });

  it('token stored hashed', async () => {
    const { db } = await setup();
    const t = issueToken(db, 'setup', { ttlMs: 1000 });
    expect(Buffer.from(t, 'base64url')).toHaveLength(32);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name as string);
    const dump = tables.map((n) => JSON.stringify(db.prepare(`SELECT * FROM "${n}"`).all())).join('\n');
    expect(dump).toContain('"purpose":"setup"');
    expect(dump).not.toContain(t);
  });

  it('expired token rejected and released token can be retried', async () => {
    const { db, auth } = await setup();
    await expect(redeemSetup(db, auth, issueToken(db, 'setup', { ttlMs: -1 }), creds)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const t = issueToken(db, 'setup', { ttlMs: 1000 });
    await expect(redeemSetup(db, auth, t, { ...creds, password: 'x' })).rejects.toThrow(); // too short
    expect(count(db, 'SELECT count(*) FROM "user"')).toBe(0);
    await redeemSetup(db, auth, t, creds);
  });

  it('ensureSetupToken issues once', async () => {
    const { db } = await setup();
    expect(ensureSetupToken(db)).toBeTypeOf('string');
    expect(ensureSetupToken(db)).toBeNull();
  });

  it('11th sign-in attempt in a minute is RATE_LIMITED', async () => {
    const { auth } = await setup();
    const post = () => auth.handler(new Request('http://localhost:3000/api/auth/sign-in/email', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '9.9.9.9', origin: 'http://localhost:3000' },
      body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong-password-1' }),
    }));
    for (let i = 0; i < 10; i++) expect((await post()).status).not.toBe(429);
    expect((await post()).status).toBe(429);
  });

  it('user cannot self-promote via update-user', async () => {
    const { db, auth } = await setup();
    const { personId } = await redeemSetup(db, auth, issueToken(db, 'setup', { ttlMs: 1000 }), creds);
    db.prepare('UPDATE "user" SET isOperator = 0, isBuilder = 0 WHERE id = ?').run(personId);
    const h = { 'content-type': 'application/json', origin: 'http://localhost:3000' };
    const si = await auth.handler(new Request('http://localhost:3000/api/auth/sign-in/email', { method: 'POST', headers: h, body: JSON.stringify({ email: creds.email, password: creds.password }) }));
    expect(si.status).toBe(200);
    const cookie = si.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    expect(si.headers.getSetCookie().join()).toMatch(/HttpOnly/i);
    const up = await auth.handler(new Request('http://localhost:3000/api/auth/update-user', { method: 'POST', headers: { ...h, cookie }, body: JSON.stringify({ isOperator: true, isBuilder: true, removedAt: new Date().toISOString(), locale: 'hu' }) }));
    expect(up.status).toBeGreaterThanOrEqual(400);
    const up2 = await auth.handler(new Request('http://localhost:3000/api/auth/update-user', { method: 'POST', headers: { ...h, cookie }, body: JSON.stringify({ locale: 'hu' }) }));
    expect(up2.status).toBe(200);
    expect(db.prepare('SELECT isOperator, isBuilder, removedAt, locale FROM "user" WHERE id = ?').get(personId)).toMatchObject({ isOperator: 0, isBuilder: 0, removedAt: null, locale: 'hu' });
  });

  it('two different setup tokens racing create exactly one operator', async () => {
    const { db, auth } = await setup();
    const r = await Promise.allSettled([
      redeemSetup(db, auth, issueToken(db, 'setup', { ttlMs: 1000 }), creds),
      redeemSetup(db, auth, issueToken(db, 'setup', { ttlMs: 1000 }), { ...creds, email: 'b@example.com' }),
    ]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const bad = r.find((x) => x.status === 'rejected') as PromiseRejectedResult;
    expect(bad.reason).toMatchObject({ code: 'FORBIDDEN' });
    expect(count(db, 'SELECT count(*) FROM "user" WHERE isOperator = 1')).toBe(1);
    expect(count(db, 'SELECT count(*) FROM "user"')).toBe(1);
    expect(count(db, 'SELECT count(*) FROM one_time_token WHERE used_at IS NULL')).toBe(1);
  });

  it('redeemSetup validates credentials', async () => {
    const { db, auth } = await setup();
    for (const bad of [{ name: '  ' }, { email: 'nope' }, { password: 'short' }, { password: 'x'.repeat(129) }]) {
      await expect(redeemSetup(db, auth, issueToken(db, 'setup', { ttlMs: 1000 }), { ...creds, ...bad })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    }
    expect(count(db, 'SELECT count(*) FROM one_time_token WHERE used_at IS NOT NULL')).toBe(0);
  });

  it('public sign-up is rejected', async () => {
    const { db, auth } = await setup();
    const res = await auth.handler(new Request('http://localhost:3000/api/auth/sign-up/email', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
      body: JSON.stringify({ name: 'X', email: 'x@example.com', password: 'longenough1', isOperator: true }),
    }));
    expect(res.status).toBe(400);
    expect(count(db, 'SELECT count(*) FROM "user"')).toBe(0);
  });

  it('locale accepts only en or hu', async () => {
    const { db, auth } = await setup();
    const { personId } = await redeemSetup(db, auth, issueToken(db, 'setup', { ttlMs: 1000 }), creds);
    const h = { 'content-type': 'application/json', origin: 'http://localhost:3000' };
    const si = await auth.handler(new Request('http://localhost:3000/api/auth/sign-in/email', { method: 'POST', headers: h, body: JSON.stringify({ email: creds.email, password: creds.password }) }));
    const cookie = si.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const upd = (locale: string) => auth.handler(new Request('http://localhost:3000/api/auth/update-user', { method: 'POST', headers: { ...h, cookie }, body: JSON.stringify({ locale }) }));
    expect((await upd('xx')).status).toBeGreaterThanOrEqual(400);
    expect((await upd('hu')).status).toBe(200);
    expect(db.prepare('SELECT locale FROM "user" WHERE id = ?').get(personId)).toMatchObject({ locale: 'hu' });
  });

  it('a removed person cannot sign in', async () => {
    const { db, auth } = await setup();
    const { personId } = await redeemSetup(db, auth, issueToken(db, 'setup', { ttlMs: 1000 }), creds);
    db.prepare('UPDATE "user" SET removedAt = ? WHERE id = ?').run(new Date().toISOString(), personId);
    const res = await auth.handler(new Request('http://localhost:3000/api/auth/sign-in/email', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
      body: JSON.stringify({ email: creds.email, password: creds.password }),
    }));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(count(db, 'SELECT count(*) FROM session')).toBe(0);
  });

  it('boglya setup refuses when an Operator exists', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'boglya-cli-'));
    const env = { ...process.env, PUBLIC_URL: 'http://localhost:3000', DATA_DIR: dir, BETTER_AUTH_SECRET: 'test-secret-0123456789-0123456789-abc', NODE_OPTIONS: '--no-warnings' };
    const run = () => spawnSync('node', [join(import.meta.dirname, '../src/cli.ts'), 'setup'], { env, encoding: 'utf8' });
    try {
      expect(run().status).toBe(0);
      const db = openDb(join(dir, 'boglya.sqlite'));
      db.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt,isOperator) VALUES (?,?,?,?,?,?,1)').run('u', 'Op', 'o@example.com', 1, '2026-01-01', '2026-01-01');
      db.close();
      const r = run();
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/Operator/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('migration 002 matches Better Auth schema', async () => {
    const { db } = await setup();
    const { toBeCreated, toBeAdded } = await getMigrations(authOptions(db, cfg) as any);
    expect([toBeCreated.length, toBeAdded.length]).toEqual([0, 0]);
  });
});

const actorOf = (personId: string, isOperator: boolean): Actor => ({ via: 'web', personId, isOperator, isBuilder: true });
const NOW = '2026-01-01T00:00:00.000Z';
async function circle() {
  const { db, auth } = await setup();
  const { personId: opId } = await redeemSetup(db, auth, issueToken(db, 'setup', { ttlMs: 1000 }), creds);
  const op = actorOf(opId, true);
  const { personId: pid } = await redeemInvite(db, auth, createInvite(db, op), { name: 'Pat', email: 'pat@example.com', password: 'pat password 1' });
  return { db, auth, op, opId, pid, pat: actorOf(pid, false) };
}
const addApp = (db: any, id: string, owner: string) => {
  db.prepare('INSERT INTO app (id, slug, name, timezone, created_by, created_at) VALUES (?,?,?,?,?,?)').run(id, id, id, 'UTC', owner, NOW);
  db.prepare("INSERT INTO app_member (app_id, person_id, role) VALUES (?,?,'owner')").run(id, owner);
};

describe('circle management', () => {
  it('non-operator cannot invite', async () => {
    const { db, pat, pid } = await circle();
    expect(() => createInvite(db, pat)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
    expect(() => issueAccountRecovery(db, pat, pid)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
    expect(() => setBuilder(db, pat, pid, true)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
    expect(() => removePerson(db, pat, pid)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
  });

  it('invite single-use', async () => {
    const { db, auth, op } = await circle();
    const t = createInvite(db, op);
    const c = { name: 'Q', email: 'q@example.com', password: 'q password 123' };
    await redeemInvite(db, auth, t, c);
    await expect(redeemInvite(db, auth, t, { ...c, email: 'r@example.com' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.prepare('SELECT isOperator, isBuilder FROM "user" WHERE email = ?').get('q@example.com')).toMatchObject({ isOperator: 0, isBuilder: 0 });
  });

  it('failed invite redemption releases the token', async () => {
    const { db, auth, op } = await circle();
    const t = createInvite(db, op);
    await expect(redeemInvite(db, auth, t, { name: 'P', email: 'pat@example.com', password: 'dup email 12345' })).rejects.toThrow(); // email taken
    await redeemInvite(db, auth, t, { name: 'P', email: 'new@example.com', password: 'dup email 12345' });
  });

  it('recovery revokes sessions and connections', async () => {
    const { db, auth, op, pid } = await circle();
    db.prepare('INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, userId) VALUES (?,?,?,?,?,?)').run('s1', NOW, 'tok', NOW, NOW, pid);
    db.prepare("INSERT INTO passkey (id, publicKey, userId, credentialID, counter, deviceType, backedUp) VALUES ('pk','k',?,'c',0,'single',0)").run(pid);
    db.prepare("INSERT INTO agent_connection (id, person_id, client_id, client_name, grant, created_at) VALUES ('c1',?,'cl','Claude','read',?)").run(pid, NOW);
    await redeemRecovery(db, auth, issueAccountRecovery(db, op, pid), { password: 'brand new pass 1' });
    expect(count(db, 'SELECT count(*) FROM session WHERE userId = ?'.replace('?', `'${pid}'`))).toBe(0);
    expect(count(db, 'SELECT count(*) FROM passkey')).toBe(0);
    expect((db.prepare("SELECT revoked_at FROM agent_connection WHERE id = 'c1'").get() as any).revoked_at).not.toBeNull();
    const si = (password: string) => auth.handler(new Request('http://localhost:3000/api/auth/sign-in/email', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' }, body: JSON.stringify({ email: 'pat@example.com', password }) }));
    expect((await si('pat password 1')).status).toBeGreaterThanOrEqual(400);
    expect((await si('brand new pass 1')).status).toBe(200);
  });

  it('recovery and invites are refused for removed people, and the Operator cannot be removed', async () => {
    const { db, op, opId, pid } = await circle();
    expect(() => removePerson(db, op, opId)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
    const gone: string[] = [];
    removePerson(db, op, pid, (id) => gone.push(id));
    expect(gone).toEqual([pid]);
    expect(() => issueAccountRecovery(db, op, pid)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
    const t = issueToken(db, 'account_recovery', { personId: pid, ttlMs: 1000 });
    await expect(redeemRecovery(db, undefined as any, t, { password: 'whatever pass 1' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('removing sole owner reassigns app to operator', async () => {
    const { db, op, opId, pid } = await circle();
    addApp(db, 'solo', pid);
    addApp(db, 'shared', opId);
    db.prepare("INSERT INTO app_member (app_id, person_id, role) VALUES ('shared', ?, 'owner')").run(pid);
    db.prepare('INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, userId) VALUES (?,?,?,?,?,?)').run('s1', NOW, 'tok', NOW, NOW, pid);
    removePerson(db, op, pid);
    expect(db.prepare("SELECT person_id, role FROM app_member WHERE app_id = 'solo'").all()).toEqual([{ person_id: opId, role: 'owner' }]);
    expect(db.prepare("SELECT person_id FROM app_member WHERE app_id = 'shared'").all()).toEqual([{ person_id: opId }]);
    expect(count(db, 'SELECT count(*) FROM session')).toBe(0);
    expect((db.prepare('SELECT removedAt FROM "user" WHERE id = ?').get(pid) as any).removedAt).not.toBeNull();
  });

  it("removed person's records stay", async () => {
    const { db, op, opId, pid } = await circle();
    addApp(db, 'a', pid);
    db.prepare("INSERT INTO record (id, app_id, entity_id, visibility, created_by, created_at, updated_at, data) VALUES ('r','a','e','private',?,?,?,'{}')").run(pid, NOW, NOW);
    removePerson(db, op, pid);
    const role = (db.prepare("SELECT role FROM app_member WHERE app_id='a' AND person_id=?").get(opId) as any).role;
    const rec = db.prepare("SELECT visibility, created_by AS createdBy FROM record WHERE id='r'").get() as any;
    expect(canSeeRecord(opId, role, rec)).toBe(true);
  });

  it('setBuilder flips the flag', async () => {
    const { db, op, pid } = await circle();
    setBuilder(db, op, pid, true);
    expect(count(db, `SELECT isBuilder FROM "user" WHERE id = '${pid}'`)).toBe(1);
    setBuilder(db, op, pid, false);
    expect(count(db, `SELECT isBuilder FROM "user" WHERE id = '${pid}'`)).toBe(0);
  });

  it('settings: defaults, lowering, bounds', async () => {
    const { db, op, pat } = await circle();
    expect(getSettings(db)).toEqual({ defaultTimezone: 'UTC', appQuotaPerBuilder: 20, trashDays: 30, limits: DEFAULT_LIMITS, recordsPerApp: 50000, mcpCallsPerMinute: 60 });
    expect(() => updateSettings(db, pat, { trashDays: 5 })).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
    updateSettings(db, op, { limits: { entities: 5 }, defaultTimezone: 'Europe/Budapest', trashDays: 7 });
    expect(getSettings(db)).toMatchObject({ defaultTimezone: 'Europe/Budapest', trashDays: 7, limits: { ...DEFAULT_LIMITS, entities: 5 } });
    for (const bad of [{ limits: { entities: 21 } }, { limits: { views: 0 } }, { limits: { views: 1.5 } }, { defaultTimezone: 'Mars/Base' }, { trashDays: 0 }, { recordsPerApp: -1 }]) {
      expect(() => updateSettings(db, op, bad as any)).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    }
  });

  it('records quota reached gives VALIDATION_ERROR naming the limit', async () => {
    const { db, op, opId } = await circle();
    addApp(db, 'a', opId);
    updateSettings(db, op, { recordsPerApp: 2 });
    const ins = (id: string, del: string | null) => db.prepare("INSERT INTO record (id, app_id, entity_id, visibility, created_by, created_at, updated_at, deleted_at, data) VALUES (?,'a','e','shared',?,?,?,?,'{}')").run(id, opId, NOW, NOW, del);
    ins('r1', null); ins('r2', NOW); // deleted rows do not count
    expect(() => checkRecordQuota(db, 'a')).not.toThrow();
    ins('r3', null);
    expect(() => checkRecordQuota(db, 'a')).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR', message: expect.stringMatching(/recordsPerApp.*2/) }));
  });

  it('app quota reached gives VALIDATION_ERROR naming the limit', async () => {
    const { db, op, opId } = await circle();
    updateSettings(db, op, { appQuotaPerBuilder: 1 });
    expect(() => checkAppQuota(db, opId)).not.toThrow();
    addApp(db, 'a', opId);
    expect(() => checkAppQuota(db, opId)).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR', message: expect.stringMatching(/appQuotaPerBuilder.*1/) }));
  });

  it('settings reject unknown keys, including inherited ones', async () => {
    const { db, op } = await circle();
    for (const k of ['toString', 'bogus', 'constructor']) expect(() => updateSettings(db, op, { [k]: 5 } as any)).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    expect(() => `${getSettings(db)}`).not.toThrow();
  });

  it('defaultTimezone is canonicalised and offsets are rejected', async () => {
    const { db, op } = await circle();
    for (const bad of ['+01:00', '-05:00']) expect(() => updateSettings(db, op, { defaultTimezone: bad })).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    updateSettings(db, op, { defaultTimezone: 'europe/budapest' });
    expect(getSettings(db).defaultTimezone).toBe('Europe/Budapest');
    updateSettings(db, op, { defaultTimezone: 'utc' });
    expect(getSettings(db).defaultTimezone).toBe('UTC');
  });

  it('recovery invalidates the other live recovery tokens and re-checks removal after hashing', async () => {
    const { db, auth, op, pid } = await circle();
    const t1 = issueAccountRecovery(db, op, pid);
    const t2 = issueAccountRecovery(db, op, pid);
    await redeemRecovery(db, auth, t1, { password: 'brand new pass 1' });
    await expect(redeemRecovery(db, auth, t2, { password: 'another new pass 1' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // removal landing during the awaited hash must not yield a new credential
    const t3 = issueToken(db, 'account_recovery', { personId: pid, ttlMs: 1000 });
    const ctx = await auth.$context;
    const orig = ctx.password.hash;
    ctx.password.hash = async (pw: string) => { removePerson(db, op, pid); return orig(pw); };
    try {
      await expect(redeemRecovery(db, auth, t3, { password: 'late new pass 1' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    } finally { ctx.password.hash = orig; }
    expect(count(db, `SELECT count(*) FROM account WHERE userId = '${pid}'`)).toBe(1); // only the t1 credential, no second row
  });

  it('expired invite is rejected', async () => {
    const { db, auth, op } = await circle();
    await expect(redeemInvite(db, auth, createInvite(db, op, -1), { name: 'Q', email: 'q@example.com', password: 'q password 123' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('removing an Owner who has another Editor leaves the Operator as sole Owner', async () => {
    const { db, op, opId, pid } = await circle();
    addApp(db, 'a', pid);
    db.prepare("INSERT INTO app_member (app_id, person_id, role) VALUES ('a', ?, 'editor')").run(opId);
    removePerson(db, op, pid);
    expect(db.prepare("SELECT person_id, role FROM app_member WHERE app_id = 'a'").all()).toEqual([{ person_id: opId, role: 'owner' }]);
  });
});
