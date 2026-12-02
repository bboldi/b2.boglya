#!/usr/bin/env node
import { serve } from './main.ts';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { loadConfig } from './config.ts';
import { homePath } from './paths.ts';
import { openDb, type Database } from './db/open.ts';
import { migrate } from './db/migrate.ts';
import { hasOperator, issueToken, RECOVERY_TTL_MS, SETUP_TTL_MS } from './domain/circle.ts';
import { restoreBackup, runBackup } from './ops/backup.ts';

const cmd = process.argv[2];
if (!['serve', 'setup', 'recover-operator', 'backup', 'restore'].includes(cmd ?? '') || (cmd === 'restore' && !process.argv[3])) {
  console.error('usage: boglya serve | setup | recover-operator | backup | restore <dir> (server must be stopped)');
  process.exit(2);
}
let db: Database | undefined;
try {
  const cfg = loadConfig();
  if (cmd === 'serve') await serve();
  else if (cmd === 'restore') {
    await restoreBackup(cfg.dataDir, process.argv[3]!);
    console.log('Backup restored. Sessions and Agent credentials revoked; the server can now be started.');
  } else {
    const path = join(cfg.dataDir, 'boglya.sqlite');
    if (cmd === 'backup') await access(path);
    db = openDb(path);
    if (cmd === 'backup') console.log((await runBackup(db, cfg.dataDir)).dir);
    else {
      await migrate(db, { backupDir: join(cfg.dataDir, 'backups') });
      if (cmd === 'setup') {
        if (hasOperator(db)) throw new Error('An Operator already exists; use `boglya recover-operator` instead.');
        console.log(issueToken(db, 'setup', { ttlMs: SETUP_TTL_MS }));
      } else {
        const op = db.prepare('SELECT id FROM "user" WHERE isOperator = 1 LIMIT 1').get();
        if (!op) throw new Error('No Operator exists; run `boglya setup` instead.');
        console.log(`${cfg.publicUrl.origin}${homePath('recover')}/${issueToken(db, 'operator_recovery', { personId: op.id as string, ttlMs: RECOVERY_TTL_MS })}`);
      }
    }
  }
} catch (err) {
  console.error(cmd === 'serve' ? 'Server failed to start; check configuration and data directory permissions.' : err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
} finally { db?.close(); }
