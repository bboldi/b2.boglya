import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { openDb, type Database } from '../src/db/open.ts';
import { migrate } from '../src/db/migrate.ts';
import { createLog } from '../src/log.ts';
import { testDb } from './helpers.ts';

const tables = ['app', 'app_spec_version', 'app_element', 'app_member', 'record', 'record_event', 'idempotency', 'agent_connection', 'one_time_token', 'setting', 'schema_migration'];

describe('db', () => {
  const dirs: string[] = [];
  const dbs: Database[] = [];
  afterEach(() => {
    for (const d of dbs.splice(0)) try { d.close(); } catch { /* already closed */ }
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('migrates a fresh db', async () => {
    const db = await testDb();
    dbs.push(db);
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
    for (const t of tables) expect(names).toContain(t);
  });

  const mk = () => { const d = mkdtempSync(join(tmpdir(), 'boglya-')); dirs.push(d); return d; };
  const migs = (d: string, ...names: string[]) => {
    mkdirSync(join(d, 'm'), { recursive: true });
    for (const n of names) writeFileSync(join(d, 'm', `00${n}_t.sql`), `CREATE TABLE t${n} (x)`);
    return join(d, 'm');
  };

  it('pre-migration backup only when non-empty and pending', async () => {
    const dir = mk();
    const backupDir = join(dir, 'bk');
    const db = openDb(join(dir, 'x.sqlite'));
    dbs.push(db);
    await migrate(db, { backupDir, migrationsDir: migs(dir, '1') });
    expect(() => readdirSync(backupDir)).toThrow(); // fresh db: no backup
    expect((await migrate(db, { backupDir, migrationsDir: migs(dir, '1') })).applied).toEqual([]);
    expect(() => readdirSync(backupDir)).toThrow(); // nothing pending: no backup
    const r = await migrate(db, { backupDir, migrationsDir: migs(dir, '1', '2') });
    expect(r.applied).toEqual(['002_t.sql']);
    expect(readdirSync(backupDir).filter((f) => f.startsWith('pre-migration-'))).toHaveLength(1);
  });

  it('failed backup prevents migration', async () => {
    const dir = mk();
    const backupDir = join(dir, 'bk');
    const db = openDb(join(dir, 'x.sqlite'));
    dbs.push(db);
    await migrate(db, { backupDir, migrationsDir: migs(dir, '1') });
    mkdirSync(backupDir);
    chmodSync(backupDir, 0o500); // exists but not writable: backup() itself fails
    try {
      await expect(migrate(db, { backupDir, migrationsDir: migs(dir, '1', '2') })).rejects.toThrow();
    } finally {
      chmodSync(backupDir, 0o700);
    }
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='t2'").all()).toHaveLength(0);
    expect(db.prepare('SELECT name FROM schema_migration').all()).toHaveLength(1);
  });

  it('enforces app_id foreign keys', async () => {
    const db = await testDb();
    dbs.push(db);
    expect(() => db.prepare("INSERT INTO record (id,app_id,entity_id,visibility,created_by,created_at,updated_at,data) VALUES ('r','nope','e','shared','p','t','t','{}')").run()).toThrow(/FOREIGN KEY/);
  });

  it('loadConfig validates PORT and TRASH_DAYS', () => {
    const base = { PUBLIC_URL: 'http://x.test', BETTER_AUTH_SECRET: 'test-secret-0123456789-0123456789-abc' };
    expect(loadConfig({ ...base, PORT: '', TRASH_DAYS: '' })).toMatchObject({ port: 3000, trashDays: 30 });
    expect(loadConfig({ ...base, PORT: '8080', TRASH_DAYS: '1' })).toMatchObject({ port: 8080, trashDays: 1 });
    for (const PORT of ['abc', '0', '65536', '1.5', '-1']) expect(() => loadConfig({ ...base, PORT })).toThrow(/PORT/);
    for (const TRASH_DAYS of ['0', 'x', '2.5']) expect(() => loadConfig({ ...base, TRASH_DAYS })).toThrow(/TRASH_DAYS/);
    expect(() => loadConfig({})).toThrow(/PUBLIC_URL/);
    expect(() => loadConfig({ PUBLIC_URL: 'http://x.test' })).toThrow(/BETTER_AUTH_SECRET/);
    expect(() => loadConfig({ PUBLIC_URL: 'http://x.test', BETTER_AUTH_SECRET: 'short' })).toThrow(/BETTER_AUTH_SECRET/);
  });

  it('ulower folds Hungarian', async () => {
    const db = await testDb();
    dbs.push(db);
    expect(db.prepare("SELECT ulower('ÁRVÍZTŰRŐ') AS v").get()?.v).toBe('árvíztűrő');
    expect(db.prepare('SELECT ulower(NULL) AS v').get()?.v).toBeNull();
  });

  it('log redacts', () => {
    let out = '';
    const log = createLog(new Writable({ write(c, _e, cb) { out += c; cb(); } }));
    log.info({ token: 'top', req: { token: 'secret', headers: { authorization: 'Bearer z', cookie: 'c=1' } } }, 'x');
    const o = JSON.parse(out);
    expect([o.token, o.req.token, o.req.headers.authorization, o.req.headers.cookie]).toEqual(Array(4).fill('[Redacted]'));
  });
});
