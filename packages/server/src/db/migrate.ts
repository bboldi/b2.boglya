import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { backup } from 'node:sqlite';
import type { Logger } from 'pino';
import { log as serverLog } from '../log.ts';
import type { Database } from './open.ts';

const defaultDir = join(import.meta.dirname, 'migrations');

/** A migration that needs more than SQL: a `.ts` file next to the `.sql` ones whose default export does the work. */
type Step = (db: Database, log: Logger) => void;

/**
 * Applies the pending migrations in name order, each in its own transaction: a `.sql` file is executed, a `.ts`
 * file is imported and its default export called. A non-empty database is backed up first.
 */
export async function migrate(db: Database, opts: { backupDir: string; migrationsDir?: string; log?: Logger }): Promise<{ applied: string[] }> {
  const dir = opts.migrationsDir ?? defaultDir;
  const nonEmpty = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' LIMIT 1").get() !== undefined;
  db.exec('CREATE TABLE IF NOT EXISTS schema_migration (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const done = new Set(db.prepare('SELECT name FROM schema_migration').all().map((r) => r.name as string));
  const pending = readdirSync(dir).filter((f) => (f.endsWith('.sql') || f.endsWith('.ts')) && !done.has(f)).sort();
  if (pending.length === 0) return { applied: [] };

  if (nonEmpty) {
    mkdirSync(opts.backupDir, { recursive: true });
    await backup(db, join(opts.backupDir, `pre-migration-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`));
  }
  for (const f of pending) {
    const step = f.endsWith('.ts') ? ((await import(pathToFileURL(join(dir, f)).href)) as { default: Step }).default : undefined;
    db.exec('BEGIN');
    try {
      if (step) step(db, opts.log ?? serverLog); else db.exec(readFileSync(join(dir, f), 'utf8'));
      db.prepare('INSERT INTO schema_migration (name, applied_at) VALUES (?, ?)').run(f, new Date().toISOString());
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  return { applied: pending };
}
