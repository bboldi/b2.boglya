import type { Color } from '@boglya/app-spec';
import type { Database } from '../db/open.ts';
import { afterCommit, runCommitted } from '../db/tx.ts';
import { forbidden, notFound, validation } from '../errors.ts';
import { appHooks, getRole } from './apps.ts';
import { checkAppQuota, getSettings } from './circle.ts';
import { can, type Actor } from './policy.ts';
import { purgeApps } from './purge.ts';
import { reconcileAppReminders } from './reminders.ts';

/**
 * The App Trash (PRD §5.2, §9): deleted Apps per deployment. Only an App's Owner deletes, restores or purges it, and
 * only in the web app: no Agent Grant holds app.delete, and these calls also refuse any actor that is not the web.
 * A trashed App is invisible everywhere else (getRole and listApps skip it), its Reminders are inactive, and it is
 * purged with purgeApps once it has been in Trash for the Trash retention days.
 */

export type TrashedApp = { appId: string; slug: string; name: string; icon?: string; accentColor?: Color; deletedAt: string; purgeAt: string };

const DAY = 86400_000;
const webOnly = (actor: Actor) => { if (actor.via !== 'web') throw forbidden('App deletion happens only in the web app'); };
const members = (db: Database, appId: string) => (db.prepare('SELECT person_id FROM app_member WHERE app_id = ?').all(appId) as { person_id: string }[]).map((m) => m.person_id);
/** Every member's open Runtime and live stream re-checks access: the App is gone for them, or back. */
const accessChanged = (db: Database, appId: string) => { for (const p of members(db, appId)) afterCommit(() => appHooks.onAccessChanged(appId, p)); };

/** Moves a live App to the App Trash. `confirmName` must be the App's name exactly, as the person typed it. */
export function trashApp(db: Database, actor: Actor, appId: string, confirmName: string): void {
  webOnly(actor);
  runCommitted(db, () => {
    const role = getRole(db, actor, appId);
    if (!role) throw notFound();
    if (!can(actor, 'app.delete', role)) throw forbidden('Only an Owner can delete the App');
    const { name } = db.prepare('SELECT name FROM app WHERE id = ?').get(appId) as { name: string };
    if (confirmName !== name) throw validation('Type the App name exactly to confirm');
    db.prepare('UPDATE app SET deleted_at = ? WHERE id = ?').run(new Date().toISOString(), appId);
    reconcileAppReminders(db, appId);
    accessChanged(db, appId);
  });
}

/** A trashed App of which the actor is Owner; anything else is NOT_FOUND (it is not in their App Trash). */
function owned(db: Database, actor: Actor, appId: string): { created_by: string } {
  webOnly(actor);
  const row = db.prepare(`SELECT a.created_by, m.role FROM app a JOIN app_member m ON m.app_id = a.id AND m.person_id = ?
    WHERE a.id = ? AND a.deleted_at IS NOT NULL`).get(actor.personId, appId) as { created_by: string; role: 'owner' } | undefined;
  if (!row || !can(actor, 'app.delete', row.role)) throw notFound();
  return row;
}

/** The actor's App Trash: the trashed Apps they are Owner of, newest first, with the day each will be purged. */
export function listAppTrash(db: Database, actor: Actor, trashDays?: number): TrashedApp[] {
  webOnly(actor);
  const days = getSettings(db, trashDays).trashDays;
  const rows = db.prepare(`SELECT a.id AS appId, a.slug, a.name, a.deleted_at AS deletedAt,
      json_extract(v.spec, '$.icon') AS icon, json_extract(v.spec, '$.accentColor') AS accentColor
    FROM app a JOIN app_member m ON m.app_id = a.id AND m.person_id = ? AND m.role = 'owner'
    JOIN app_spec_version v ON v.app_id = a.id AND v.seq = a.current_seq
    WHERE a.deleted_at IS NOT NULL ORDER BY a.deleted_at DESC, a.name`).all(actor.personId) as (Omit<TrashedApp, 'purgeAt' | 'icon' | 'accentColor'> & { icon: string | null; accentColor: Color | null })[];
  return rows.map(({ icon, accentColor, ...a }) => ({ ...a, ...(icon != null && { icon }), ...(accentColor != null && { accentColor }),
    purgeAt: new Date(Date.parse(a.deletedAt) + days * DAY).toISOString() }));
}

/** Brings a trashed App back as it was: Records, members, Reminders. Counts against the creator's App quota again. */
export function restoreApp(db: Database, actor: Actor, appId: string): void {
  runCommitted(db, () => {
    const app = owned(db, actor, appId);
    checkAppQuota(db, app.created_by);
    db.prepare('UPDATE app SET deleted_at = NULL WHERE id = ?').run(appId);
    reconcileAppReminders(db, appId);
    accessChanged(db, appId);
  });
}

/**
 * Permanently deletes Apps from the actor's App Trash: exactly the listed ones (what the person confirmed), all or
 * nothing. One id is "Delete permanently"; every id the App Trash listed is "Empty Trash".
 */
export function purgeTrashedApps(db: Database, actor: Actor, appIds: string[]): { apps: number; records: number } {
  appIds = [...new Set(appIds)];
  if (!appIds.length || appIds.length > 100) throw validation('ids must hold 1 to 100 App ids');
  return runCommitted(db, () => {
    for (const id of appIds) owned(db, actor, id);
    return { apps: appIds.length, ...purgeApps(db, appIds) };
  });
}

/** Retention: purges every App that has been in Trash longer than the Trash retention days. Call inside a transaction. */
export function purgeExpiredApps(db: Database, cutoff: string): number {
  const ids = (db.prepare('SELECT id FROM app WHERE deleted_at < ?').all(cutoff) as { id: string }[]).map((r) => r.id);
  purgeApps(db, ids);
  return ids.length;
}
