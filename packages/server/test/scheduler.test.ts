import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testDb } from './helpers.ts';
import type { Database } from '../src/db/open.ts';
import { startScheduler } from '../src/ops/scheduler.ts';
import { listBackups } from '../src/ops/backup.ts';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db/open.ts';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const clean of cleanups.reverse()) await clean(); cleanups.length = 0; vi.useRealTimers(); });
async function world() {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(new Date('2026-01-02T00:59:00.000Z'));
  const dataDir = await mkdtemp(join(tmpdir(), 'boglya-schedule-'));
  cleanups.push(() => rm(dataDir, { recursive: true, force: true }));
  const db = await testDb(); cleanups.push(() => db.close());
  const cfg = loadConfig({ PUBLIC_URL: 'http://localhost', BETTER_AUTH_SECRET: 's'.repeat(32), DATA_DIR: dataDir, TRASH_DAYS: '7' });
  const scheduler = startScheduler(db, cfg); cleanups.push(() => scheduler.stop());
  return { db, dataDir, scheduler };
}
function seed(db: Database) {
  db.exec(`INSERT INTO app (id,slug,name,timezone,created_by,created_at) VALUES ('a','a','A','UTC','p','2025');`);
  for (const [id, deleted] of [['old', '2025-12-01T00:00:00.000Z'], ['boundary', '2025-12-26T01:00:00.000Z'], ['recent', '2026-01-01T00:00:00.000Z'], ['active', null]]) {
    db.prepare("INSERT INTO record (id,app_id,entity_id,visibility,created_by,created_at,updated_at,deleted_at,data) VALUES (?,'a','e','shared','p','2025','2025',?,'{}')").run(id!, deleted!);
    db.prepare("INSERT INTO record_event (app_id,record_id,kind,actor_id,at) VALUES ('a',?,'create','p','2025')").run(id!);
  }
  for (const [id, date] of [['old', '2026-01-01T00:59:59.999Z'], ['boundary', '2026-01-01T01:00:00.000Z'], ['new', '2026-01-02T01:00:00.000Z']])
    db.prepare("INSERT INTO idempotency (connection_id,tool,key,request_hash,response,created_at) VALUES ('c','t',?,'h','[]',?)").run(id!, date!);
}

it('purges old Records and their history hourly, expires idempotency after 24h, and uses ENV until overridden', async () => {
  const { db, scheduler } = await world(); seed(db);
  await scheduler.tick(new Date('2026-01-02T01:00:00.000Z'));
  expect(db.prepare('SELECT id FROM record ORDER BY id').all().map((r) => r.id)).toEqual(['active', 'boundary', 'recent']);
  expect(db.prepare('SELECT record_id FROM record_event ORDER BY record_id').all().map((r) => r.record_id)).toEqual(['active', 'boundary', 'recent']);
  expect(db.prepare('SELECT key FROM idempotency ORDER BY key').all().map((r) => r.key)).toEqual(['boundary', 'new']);
  db.exec("INSERT INTO setting VALUES ('trashDays','1')");
  await scheduler.tick(new Date('2026-01-02T01:30:00.000Z'));
  expect(db.prepare('SELECT id FROM record').all()).toHaveLength(3);
  await scheduler.tick(new Date('2026-01-02T02:00:00.000Z'));
  expect(db.prepare('SELECT id FROM record').all()).toEqual([{ id: 'active' }]);
  expect(db.prepare('SELECT record_id FROM record_event').all()).toEqual([{ record_id: 'active' }]);
});

it('runs once per day at 03:00 in the current Circle timezone and drains an active backup on stop', async () => {
  const { db, dataDir, scheduler } = await world();
  db.exec(`INSERT INTO setting VALUES ('defaultTimezone','"Europe/Budapest"')`);
  await scheduler.tick(new Date('2026-01-02T01:59:00.000Z'));
  expect(await listBackups(dataDir)).toEqual([]);
  const work = scheduler.tick(new Date('2026-01-02T02:00:00.000Z'));
  await scheduler.stop(); await work;
  expect((await listBackups(dataDir)).filter((b) => b.complete)).toHaveLength(1);
  await scheduler.tick(new Date('2026-01-03T02:00:00.000Z'));
  expect(await listBackups(dataDir)).toHaveLength(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('handles repeated local hours, daily boundaries, runtime timezone changes, and a skipped 03:00', async () => {
  const { db, dataDir, scheduler } = await world();
  db.exec(`INSERT INTO setting VALUES ('defaultTimezone','"Europe/Helsinki"')`);
  await scheduler.tick(new Date('2026-10-25T00:00:00Z')); // First 03:00, summer time.
  await scheduler.tick(new Date('2026-10-25T01:00:00Z')); // Second 03:00, winter time.
  expect(await listBackups(dataDir)).toHaveLength(1);
  await scheduler.tick(new Date('2026-10-26T00:59:00Z'));
  expect(await listBackups(dataDir)).toHaveLength(1);
  db.exec(`UPDATE setting SET value='"Asia/Tokyo"' WHERE key='defaultTimezone'`);
  await scheduler.tick(new Date('2026-10-26T01:00:00Z'));
  expect(await listBackups(dataDir)).toHaveLength(2);
  db.exec(`UPDATE setting SET value='"Europe/Helsinki"' WHERE key='defaultTimezone'`);
  await scheduler.tick(new Date('2027-03-28T01:00:00Z')); // 03:00 skipped; run at 04:00.
  expect(await listBackups(dataDir)).toHaveLength(3);
});

it('runs timer work and stops without leaving timers or touching a closed database', async () => {
  const { db, scheduler } = await world(); seed(db);
  await vi.advanceTimersByTimeAsync(60_000);
  await scheduler.stop();
  expect(db.prepare("SELECT id FROM record WHERE id='old'").get()).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

it('production server starts maintenance and awaits its running backup before closing SQLite', async () => {
  const { dataDir, scheduler } = await world(); await scheduler.stop();
  vi.setSystemTime(new Date('2026-01-02T02:59:00.000Z'));
  const cfg = loadConfig({ PUBLIC_URL: 'http://localhost', BETTER_AUTH_SECRET: 's'.repeat(32), DATA_DIR: dataDir });
  const { startServer } = await import('../src/main.ts');
  const server = await startServer({ ...cfg, port: 0 }, { mcp: async (_req, res) => { res.end(); } });
  cleanups.push(() => server.close());
  vi.advanceTimersByTime(60_000);
  await server.close();
  const backups = await listBackups(dataDir);
  expect(backups).toHaveLength(1);
  expect(backups[0]?.complete).toBe(true);
});

it('manual server maintenance leaves both workers idle until an awaited pass', async () => {
  const { dataDir, scheduler } = await world(); await scheduler.stop();
  vi.setSystemTime(new Date('2026-01-02T02:59:00.000Z'));
  const cfg = loadConfig({ PUBLIC_URL: 'http://localhost', BETTER_AUTH_SECRET: 's'.repeat(32), DATA_DIR: dataDir, TRASH_DAYS: '7' });
  const { startServer } = await import('../src/main.ts');
  const server = await startServer({ ...cfg, port: 0, push: { subject: 'mailto:operator@example.com', publicKey: 'current', privateKey: 'unused' } }, { maintenance: 'manual' });
  cleanups.push(() => server.close());
  const db = openDb(join(dataDir, 'boglya.sqlite')); cleanups.push(() => db.close());
  seed(db);
  db.exec(`INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES ('p','P','p@example.com',1,'2025','2025');
    INSERT INTO session (id,token,userId,expiresAt,createdAt,updatedAt) VALUES ('s','token','p','2027','2025','2025');
    INSERT INTO push_subscription VALUES ('s','p','s','endpoint','key','auth','stale','2025');`);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(db.prepare("SELECT id FROM record WHERE id='old'").get()).toBeDefined();
  expect(db.prepare('SELECT id FROM push_subscription').get()).toBeDefined();
  expect(await listBackups(dataDir)).toEqual([]);
  await server.runMaintenance();
  expect(db.prepare("SELECT id FROM record WHERE id='old'").get()).toBeUndefined();
  expect(db.prepare('SELECT id FROM push_subscription').get()).toBeUndefined();
  expect((await listBackups(dataDir)).map(b => b.complete)).toEqual([true]);
  await server.close();
  await server.runMaintenance();
});
