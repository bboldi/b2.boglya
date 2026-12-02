import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { backup } from 'node:sqlite';
import { openDb, type Database } from '../db/open.ts';
import { tx } from '../db/tx.ts';
import { revokeAllConnections } from '../auth/connections.ts';

const databaseFile = 'boglya.sqlite';
type Manifest = { version: 1; createdAt: string; files: [{ path: typeof databaseFile; sha256: string }]; complete: true };
const active = new WeakMap<Database, Promise<{ dir: string }>>();

async function hash(file: string): Promise<string> {
  if (!(await lstat(file)).isFile()) throw new Error('Backup database must be a regular file');
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}

async function manifestAt(dir: string): Promise<Manifest> {
  const m = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as Manifest;
  if (!m || m.version !== 1 || m.complete !== true || typeof m.createdAt !== 'string' || !Number.isFinite(Date.parse(m.createdAt)) ||
    !Array.isArray(m.files) || m.files.length !== 1 || m.files[0]?.path !== databaseFile || !/^[a-f0-9]{64}$/.test(m.files[0]?.sha256))
    throw new Error('Invalid or incomplete backup manifest');
  return m;
}

export async function listBackups(dataDir: string): Promise<{ dir: string; createdAt: string; complete: boolean }[]> {
  const root = join(dataDir, 'backups');
  const entries = await readdir(root, { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => { if (err.code === 'ENOENT') return []; throw err; });
  const results = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    let createdAt = (await lstat(dir)).mtime.toISOString(), complete = false;
    try {
      const m = await manifestAt(dir);
      complete = await hash(join(dir, databaseFile)) === m.files[0].sha256;
      if (complete) createdAt = m.createdAt;
    } catch { /* An interrupted or damaged backup is never offered as complete. */ }
    results.push({ dir, createdAt, complete });
  }
  return results.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function retainBackups(dataDir: string) {
  let complete = 0;
  for (const b of await listBackups(dataDir)) {
    if (b.complete ? ++complete > 7 : Date.parse(b.createdAt) < Date.now() - 3600_000)
      await rm(b.dir, { recursive: true, force: true });
  }
}

export function runBackup(db: Database, dataDir: string): Promise<{ dir: string }> {
  const pending = active.get(db);
  if (pending) return pending;
  const work = (async () => {
    const root = resolve(dataDir, 'backups'), createdAt = new Date().toISOString();
    await mkdir(root, { recursive: true, mode: 0o700 });
    const dir = await mkdtemp(join(root, `${createdAt.replace(/[:.]/g, '-')}-`));
    const file = join(dir, databaseFile);
    // SQLite's online backup preserves transactions; M3 uploads will need coordinated file snapshots too.
    await backup(db, file);
    await chmod(file, 0o600);
    const manifest: Manifest = { version: 1, createdAt, files: [{ path: databaseFile, sha256: await hash(file) }], complete: true };
    await writeFile(join(dir, 'manifest.tmp'), JSON.stringify(manifest), { mode: 0o600 });
    await rename(join(dir, 'manifest.tmp'), join(dir, 'manifest.json'));
    await retainBackups(dataDir);
    return { dir };
  })().finally(() => active.delete(db));
  active.set(db, work);
  return work;
}

async function requireStopped(dataDir: string) {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    try { await lstat(join(dataDir, databaseFile + suffix)); }
    catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue; throw err; }
    throw new Error('Restore requires the server to be stopped cleanly (SQLite journal files still exist)');
  }
}

/** Caller must stop all processes using this data directory before restoring. */
export async function restoreBackup(dataDir: string, dir: string): Promise<void> {
  await requireStopped(dataDir);
  const manifest = await manifestAt(dir);
  const source = join(dir, databaseFile);
  if (!(await lstat(source)).isFile()) throw new Error('Backup database must be a regular file');
  const staging = await mkdtemp(join(dataDir, '.restore-'));
  const staged = join(staging, databaseFile);
  try {
    await copyFile(source, staged);
    await chmod(staged, 0o600);
    if (await hash(staged) !== manifest.files[0].sha256) throw new Error('Backup checksum mismatch');
    const db = openDb(staged);
    try {
      if (db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').all().length)
        throw new Error('Backup database integrity check failed');
      tx(db, () => {
        revokeAllConnections(db);
        for (const table of ['session', 'verification', 'one_time_token', 'jwks', 'idempotency']) db.exec(`DELETE FROM ${table}`);
      });
      // Fold every staged change into its main file before the one-file atomic replacement.
      db.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;');
    } finally { db.close(); }
    await requireStopped(dataDir);
    await rename(staged, join(dataDir, databaseFile));
  } finally { await rm(staging, { recursive: true, force: true }); }
}
