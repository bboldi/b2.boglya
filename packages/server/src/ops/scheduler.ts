import type { Config } from '../config.ts';
import type { Database } from '../db/open.ts';
import { tx } from '../db/tx.ts';
import { purgeExpiredApps } from '../domain/appTrash.ts';
import { getSettings } from '../domain/circle.ts';
import { internalFailure } from '../log.ts';
import { runBackup } from './backup.ts';

export function startScheduler(db: Database, cfg: Config, { timers = true } = {}) {
  let stopped = false, lastHour = -1, lastDay = '', pending: Promise<void> | undefined;
  const tick = (now = new Date()): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (pending) return pending;
    pending = (async () => {
      const settings = getSettings(db, cfg.trashDays);
      const hour = Math.floor(now.getTime() / 3600_000);
      if (hour !== lastHour) {
        const cutoff = new Date(now.getTime() - settings.trashDays * 86400_000).toISOString();
        tx(db, () => {
          // One retention for both Trashes (PRD §9): Apps in the App Trash, then Records in a Record Trash.
          purgeExpiredApps(db, cutoff);
          db.prepare('DELETE FROM record_event WHERE record_id IN (SELECT id FROM record WHERE deleted_at < ?)').run(cutoff);
          db.prepare('DELETE FROM record WHERE deleted_at < ?').run(cutoff);
          db.prepare('DELETE FROM idempotency WHERE created_at < ?').run(new Date(now.getTime() - 86400_000).toISOString());
        });
        lastHour = hour;
      }
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
        timeZone: settings.defaultTimezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
      }).formatToParts(now).map((p) => [p.type, p.value]));
      const day = `${parts.year}-${parts.month}-${parts.day}`;
      // Catch up after sleep/startup or a DST jump over 03:00, once per local date.
      if (Number(parts.hour) >= 3 && day !== lastDay) {
        await runBackup(db, cfg.dataDir);
        lastDay = day;
      }
    })().finally(() => { pending = undefined; });
    return pending;
  };
  const timer = timers ? setInterval(() => { void tick().catch(() => internalFailure('Scheduled maintenance failed')); }, 60_000) : undefined;
  timer?.unref();
  return {
    tick,
    async stop() { stopped = true; clearInterval(timer); await pending; },
  };
}
