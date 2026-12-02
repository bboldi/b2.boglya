import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm, mkdir, readdir, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { backup } from 'node:sqlite';
import { openDb, type Database } from '../src/db/open.ts';
import { migrate } from '../src/db/migrate.ts';
import { create as createApp } from './fixtures.ts';
import { createRecords } from '../src/domain/records.ts';
import type { Actor } from '../src/domain/policy.ts';
import * as backups from '../src/ops/backup.ts';

vi.mock('node:sqlite', async (importOriginal) => {
  const sqlite = await importOriginal<typeof import('node:sqlite')>();
  return { ...sqlite, backup: vi.fn(sqlite.backup) };
});

const dirs: string[] = [], databases: Database[] = [];
const actor: Actor = { via: 'web', personId: 'p', isOperator: true, isBuilder: true };
const now = '2026-01-01T00:00:00.000Z';
async function world() {
  const dataDir = await mkdtemp(join(tmpdir(), 'boglya-backup-')); dirs.push(dataDir);
  const db = openDb(join(dataDir, 'boglya.sqlite')); databases.push(db);
  await migrate(db, { backupDir: join(dataDir, 'backups') });
  db.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').run('p', 'P', 'p@example.com', now, now);
  const { appId } = createApp(db, actor, { dslVersion: '2', name: 'Notes', entities: [{ key: 'note', label: 'Note', titleField: 'title', fields: [{ key: 'title', label: 'Title', type: 'text' }] }], views: [{ key: 'all', label: 'All', blocks: [{ type: 'list', entity: 'note', create: true }] }] });
  const create = () => createRecords(db, actor, appId, 'note', [{ values: { title: 'hello' } }])[0]!;
  create();
  return { db, dataDir, create };
}
const count = (db: Database, table: string) => (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
const reopened = (dataDir: string) => { const db = openDb(join(dataDir, 'boglya.sqlite')); databases.push(db); return db; };
afterEach(async () => {
  for (const db of databases.splice(0)) if (db.isOpen) db.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe('backup and restore', () => {
  it('publishes a checksummed manifest after a consistent online snapshot during 100 creates', async () => {
    const { db, dataDir, create } = await world();
    db.exec('CREATE TABLE padding (data BLOB); INSERT INTO padding VALUES (zeroblob(1000000))');
    const sqlite = await vi.importActual<typeof import('node:sqlite')>('node:sqlite');
    let overlapping = 0;
    vi.mocked(backup).mockImplementationOnce((source, path) => sqlite.backup(source, path, {
      rate: 1,
      progress: ({ remainingPages }) => {
        // Perform real domain transactions only while the native copy still has pages left.
        if (remainingPages > 0 && overlapping < 100) { create(); overlapping++; }
      },
    }));
    const { dir } = await backups.runBackup(db, dataDir);
    expect(overlapping).toBe(100);
    const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
    expect(manifest).toMatchObject({ version: 1, complete: true, files: [{ path: 'boglya.sqlite', sha256: createHash('sha256').update(await readFile(join(dir, 'boglya.sqlite'))).digest('hex') }] });
    db.close(); await backups.restoreBackup(dataDir, dir);
    const restored = reopened(dataDir);
    expect(count(restored, 'record')).toBe(101);
    expect(count(restored, 'record')).toBe(count(restored, 'record_event'));
  });

  it('revokes restored credentials while retaining Records and connection history', async () => {
    const { db, dataDir } = await world();
    db.exec(`INSERT INTO session (id,token,userId,expiresAt,createdAt,updatedAt) VALUES ('s','tok','p','2099', '${now}','${now}');
      INSERT INTO agent_connection (id,person_id,client_id,client_name,grant,created_at) VALUES ('c','p','client','Agent','build','${now}');
      INSERT INTO oauthClient (id,clientId,redirectUris) VALUES ('client','client','[]');
      INSERT INTO oauthRefreshToken (id,token,clientId,userId,expiresAt,createdAt,scopes) VALUES ('r','refresh','client','p','2099','${now}','boglya:read');
      INSERT INTO oauthAccessToken (id,token,clientId,userId,refreshId,expiresAt,createdAt,scopes) VALUES ('a','access','client','p','r','2099','${now}','boglya:read');
      INSERT INTO oauthConsent (id,clientId,userId,scopes,createdAt,updatedAt) VALUES ('o','client','p','boglya:read','${now}','${now}');
      INSERT INTO one_time_token (hash,purpose,expires_at) VALUES ('hash','invite','2099');
      INSERT INTO verification (id,identifier,value,expiresAt,createdAt,updatedAt) VALUES ('v','code','{"type":"authorization_code"}','2099','${now}','${now}');
      INSERT INTO jwks (id,publicKey,privateKey,createdAt) VALUES ('j','public','private','${now}')`);
    const { dir } = await backups.runBackup(db, dataDir); db.close();
    await backups.restoreBackup(dataDir, dir);
    const restored = reopened(dataDir);
    expect(count(restored, 'record')).toBe(1);
    expect(count(restored, 'agent_connection')).toBe(1);
    expect(restored.prepare('SELECT revoked_at FROM agent_connection').get()?.revoked_at).toEqual(expect.any(String));
    for (const table of ['session', 'oauthAccessToken', 'oauthRefreshToken', 'oauthConsent', 'verification', 'one_time_token', 'jwks']) expect(count(restored, table), table).toBe(0);
  });

  it.each(['incomplete', 'checksum', 'traversal', 'sqlite'])('rejects %s backups and preserves the current database', async (damage) => {
    const { db, dataDir, create } = await world();
    const { dir } = await backups.runBackup(db, dataDir); create(); db.close();
    const file = join(dir, 'manifest.json'), manifest = JSON.parse(await readFile(file, 'utf8'));
    if (damage === 'incomplete') manifest.complete = false;
    if (damage === 'checksum') manifest.files[0].sha256 = '0'.repeat(64);
    if (damage === 'traversal') manifest.files[0].path = '../../boglya.sqlite';
    if (damage === 'sqlite') {
      await writeFile(join(dir, 'boglya.sqlite'), 'not sqlite');
      manifest.files[0].sha256 = createHash('sha256').update('not sqlite').digest('hex');
    }
    await writeFile(file, JSON.stringify(manifest));
    await expect(backups.restoreBackup(dataDir, dir)).rejects.toThrow();
    expect(count(reopened(dataDir), 'record')).toBe(2);
    if (damage !== 'sqlite') expect((await backups.listBackups(dataDir))[0]?.complete).toBe(false);
  });

  it('refuses to swap a live WAL database', async () => {
    const { db, dataDir, create } = await world();
    const { dir } = await backups.runBackup(db, dataDir); create();
    await expect(backups.restoreBackup(dataDir, dir)).rejects.toThrow(/stopped/);
    expect(count(db, 'record')).toBe(2);
  });

  it('does not publish a manifest when the copy fails', async () => {
    const { db, dataDir } = await world(); db.close();
    await expect(backups.runBackup(db, dataDir)).rejects.toThrow();
    expect((await backups.listBackups(dataDir)).every((b) => !b.complete)).toBe(true);
  });

  it('keeps seven complete backups and removes only stale incomplete directories', async () => {
    const { db, dataDir } = await world();
    const old = join(dataDir, 'backups', 'old-incomplete'), recent = join(dataDir, 'backups', 'recent-incomplete');
    await mkdir(old, { recursive: true }); await mkdir(recent);
    await utimes(old, new Date(0), new Date(0));
    const made: string[] = [];
    for (let i = 0; i < 9; i++) made.push((await backups.runBackup(db, dataDir)).dir);
    const listed = await backups.listBackups(dataDir);
    expect(listed.filter((b) => b.complete).map((b) => b.dir).sort()).toEqual(made.slice(-7).sort());
    expect(await readdir(join(dataDir, 'backups'))).toContain('recent-incomplete');
    expect(await readdir(join(dataDir, 'backups'))).not.toContain('old-incomplete');
  });

  it('coalesces overlapping backups for one database', async () => {
    const { db, dataDir } = await world();
    const [a, b] = await Promise.all([backups.runBackup(db, dataDir), backups.runBackup(db, dataDir)]);
    expect(a.dir).toBe(b.dir);
  });
});

it('CLI backs up without migrating a live database and restores only after a clean stop', async () => {
  const { spawnSync } = await import('node:child_process');
  const { db, dataDir, create } = await world();
  const env = { ...process.env, PUBLIC_URL: 'http://localhost', BETTER_AUTH_SECRET: 's'.repeat(32), DATA_DIR: dataDir };
  const cli = (...args: string[]) => spawnSync('node', [join(import.meta.dirname, '../src/cli.ts'), ...args], { env, encoding: 'utf8' });
  db.exec("DELETE FROM schema_migration WHERE name='004_oauth.sql'"); // A backup command must not apply pending migrations.
  const saved = cli('backup');
  expect(saved.status, saved.stderr).toBe(0);
  const dir = saved.stdout.trim();
  expect(JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')).complete).toBe(true);
  create();
  const running = cli('restore', dir);
  expect(running.status).toBe(1);
  expect(running.stderr).toMatch(/stopped/);
  expect(count(db, 'record')).toBe(2);
  db.close();
  const restored = cli('restore', dir);
  expect(restored.status, restored.stderr).toBe(0);
  expect(count(reopened(dataDir), 'record')).toBe(1);
}, 30_000); // spawns several CLI processes; slow CI runners need more than the 5 s default
