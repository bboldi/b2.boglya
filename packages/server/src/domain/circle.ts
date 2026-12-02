import { revokeAllConnections } from '../auth/connections.ts';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DEFAULT_LIMITS, type Limits } from '@boglya/app-spec';
import type { Auth } from '../auth/auth.ts';
import type { Database } from '../db/open.ts';
import { forbidden, notFound, validation } from '../errors.ts';
import type { Actor } from './policy.ts';
import { log } from '../log.ts';
import { tx } from '../db/tx.ts';

export { tx };

export type TokenPurpose = 'setup' | 'invite' | 'operator_recovery' | 'account_recovery';
export const SETUP_TTL_MS = 24 * 3600_000;
export const RECOVERY_TTL_MS = 3600_000;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function issueToken(db: Database, purpose: TokenPurpose, opts: { personId?: string; ttlMs: number; createdBy?: string }): string {
  const token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO one_time_token (hash, purpose, person_id, expires_at, created_by) VALUES (?, ?, ?, ?, ?)')
    .run(sha256(token), purpose, opts.personId ?? null, new Date(Date.now() + opts.ttlMs).toISOString(), opts.createdBy ?? null);
  return token;
}

export const hasOperator = (db: Database) => db.prepare('SELECT 1 FROM "user" WHERE isOperator = 1 LIMIT 1').get() !== undefined;

/** Issues and logs a setup token when there is no Operator and no live setup token; otherwise null. */
export function ensureSetupToken(db: Database): string | null {
  if (hasOperator(db)) return null;
  const live = db.prepare("SELECT 1 FROM one_time_token WHERE purpose = 'setup' AND used_at IS NULL AND expires_at > ?").get(new Date().toISOString());
  if (live) return null;
  const token = issueToken(db, 'setup', { ttlMs: SETUP_TTL_MS });
  log.info({ setupToken: token }, 'No Operator yet: use this setup token once (valid 24 h)');
  return token;
}

type Creds = { name: string; email: string; password: string };

function checkPassword(password: string) {
  if (password.length < 8 || password.length > 128) throw validation('Password must be 8 to 128 characters');
}
function checkCreds(c: Creds) {
  if (!c.name.trim()) throw validation('Name is required');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) throw validation('Email is invalid');
  checkPassword(c.password);
}

/** Consumes the token with one conditional UPDATE, runs fn, and releases the token if fn throws (mapErr may translate the error). */
async function withToken<T>(db: Database, token: string, purpose: TokenPurpose, fn: (personId: string | null) => Promise<T>, mapErr: (e: unknown) => unknown = (e) => e): Promise<T> {
  const hash = sha256(token);
  const now = new Date().toISOString();
  const row = db.prepare('UPDATE one_time_token SET used_at = ? WHERE hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > ? RETURNING person_id').get(now, hash, purpose, now) as { person_id: string | null } | undefined;
  if (!row) throw forbidden(`${purpose === 'setup' ? 'Setup' : purpose === 'invite' ? 'Invite' : 'Recovery'} token is invalid, used or expired`);
  try {
    return await fn(row.person_id);
  } catch (e) {
    db.prepare('UPDATE one_time_token SET used_at = NULL WHERE hash = ?').run(hash);
    throw mapErr(e);
  }
}

async function createPerson(db: Database, auth: Auth, c: Creds, flags: { isOperator: boolean; isBuilder: boolean }, method: string): Promise<string> {
  let personId: string | undefined;
  try {
    const ctx = await auth.$context;
    const user = await ctx.internalAdapter.createUser({ name: c.name.trim(), email: c.email.toLowerCase(), emailVerified: true, ...flags }, { method });
    personId = user.id;
    await ctx.internalAdapter.linkAccount({ userId: personId, providerId: 'credential', accountId: personId, password: await ctx.password.hash(c.password) });
    return personId;
  } catch (e) {
    if (personId) db.prepare('DELETE FROM "user" WHERE id = ?').run(personId); // cascades to account
    throw e;
  }
}

export async function redeemSetup(db: Database, auth: Auth, token: string, creds: Creds): Promise<{ personId: string }> {
  if (hasOperator(db)) throw forbidden('An Operator already exists');
  checkCreds(creds);
  // The unique index user_one_operator is the atomic guard against a second Operator.
  const personId = await withToken(db, token, 'setup', () => createPerson(db, auth, creds, { isOperator: true, isBuilder: true }, 'setup'),
    (e) => (hasOperator(db) ? forbidden('An Operator already exists') : e));
  return { personId };
}

export const INVITE_TTL_MS = 7 * 24 * 3600_000;
export const DEFAULT_SETTINGS = { defaultTimezone: 'UTC', appQuotaPerBuilder: 20, trashDays: 30, recordsPerApp: 50000, mcpCallsPerMinute: 60 };

const requireOperator = (actor: Actor) => { if (!actor.isOperator) throw forbidden('Operator only'); };
const activePerson = (db: Database, personId: string) =>
  db.prepare('SELECT id, isOperator FROM "user" WHERE id = ? AND removedAt IS NULL').get(personId) as { id: string; isOperator: number | null } | undefined;

const revokeAccess = (db: Database, personId: string) => {
  db.prepare('DELETE FROM session WHERE userId = ?').run(personId);
  revokeAllConnections(db, personId);
};

export function createInvite(db: Database, actor: Actor, ttlMs = INVITE_TTL_MS): string {
  requireOperator(actor);
  return issueToken(db, 'invite', { ttlMs, createdBy: actor.personId });
}

export function inspectInvite(db: Database, token: string): void {
  if (!db.prepare("SELECT 1 FROM one_time_token WHERE hash = ? AND purpose = 'invite' AND used_at IS NULL AND expires_at > ?").get(sha256(token), new Date().toISOString())) throw forbidden('Invite token is invalid, used or expired');
}

export async function redeemInvite(db: Database, auth: Auth, token: string, creds: Creds): Promise<{ personId: string }> {
  checkCreds(creds);
  return { personId: await withToken(db, token, 'invite', () => createPerson(db, auth, creds, { isOperator: false, isBuilder: false }, 'invite')) };
}

export function issueAccountRecovery(db: Database, actor: Actor, personId: string): string {
  requireOperator(actor);
  if (!activePerson(db, personId)) throw forbidden('Person is not in the Circle');
  return issueToken(db, 'account_recovery', { personId, ttlMs: RECOVERY_TTL_MS, createdBy: actor.personId });
}

export async function redeemRecovery(db: Database, auth: Auth, token: string, newCreds: { password: string }): Promise<void> {
  checkPassword(newCreds.password);
  const row = db.prepare("SELECT purpose FROM one_time_token WHERE hash = ? AND purpose IN ('account_recovery', 'operator_recovery')").get(sha256(token)) as { purpose: 'account_recovery' | 'operator_recovery' } | undefined;
  if (!row) throw forbidden('Recovery token is invalid, used or expired');
  await withToken(db, token, row.purpose, async (personId) => {
    if (row.purpose === 'operator_recovery' && (!personId || !activePerson(db, personId)?.isOperator)) throw forbidden('Operator recovery requires the Operator');
    if (!personId || !activePerson(db, personId)) throw forbidden('Person is not in the Circle');
    const password = await (await auth.$context).password.hash(newCreds.password);
    const now = new Date().toISOString();
    tx(db, () => {
      if (!activePerson(db, personId)) throw forbidden('Person is not in the Circle'); // removed while hashing
      db.prepare("UPDATE one_time_token SET used_at = ? WHERE purpose IN ('account_recovery', 'operator_recovery') AND person_id = ? AND used_at IS NULL").run(now, personId);
      db.prepare('DELETE FROM passkey WHERE userId = ?').run(personId);
      db.prepare("DELETE FROM account WHERE userId = ? AND providerId = 'credential'").run(personId);
      revokeAccess(db, personId);
      db.prepare("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (?, ?, 'credential', ?, ?, ?, ?)").run(randomUUID(), personId, personId, password, now, now);
    });
  });
}

/** onRemoved stands in for the Task 13 event bus (circle.personRemoved). */
export function removePerson(db: Database, actor: Actor, personId: string, onRemoved?: (personId: string) => void): void {
  requireOperator(actor);
  const p = activePerson(db, personId);
  if (!p) throw notFound();
  if (p.isOperator) throw forbidden('The Operator cannot be removed');
  const op = db.prepare('SELECT id FROM "user" WHERE isOperator = 1').get() as { id: string };
  const now = new Date().toISOString();
  tx(db, () => {
    const sole = db.prepare(`SELECT m.app_id FROM app_member m WHERE m.person_id = ? AND m.role = 'owner'
      AND NOT EXISTS (SELECT 1 FROM app_member o WHERE o.app_id = m.app_id AND o.role = 'owner' AND o.person_id <> m.person_id)`).all(personId) as { app_id: string }[];
    db.prepare('UPDATE "user" SET removedAt = ? WHERE id = ?').run(now, personId);
    revokeAccess(db, personId);
    db.prepare('DELETE FROM app_member WHERE person_id = ?').run(personId);
    for (const { app_id } of sole) db.prepare("INSERT OR REPLACE INTO app_member (app_id, person_id, role) VALUES (?, ?, 'owner')").run(app_id, op.id);
  });
  onRemoved?.(personId);
}

export function setBuilder(db: Database, actor: Actor, personId: string, value: boolean): void {
  requireOperator(actor);
  if (db.prepare('UPDATE "user" SET isBuilder = ? WHERE id = ? AND removedAt IS NULL').run(value ? 1 : 0, personId).changes !== 1) throw notFound();
}

export type Settings = typeof DEFAULT_SETTINGS & { limits: Limits };

export function getSettings(db: Database, trashDays = DEFAULT_SETTINGS.trashDays): Settings {
  const stored: Record<string, unknown> = {};
  for (const r of db.prepare('SELECT key, value FROM setting').all() as { key: string; value: string }[]) stored[r.key] = JSON.parse(r.value);
  return { ...DEFAULT_SETTINGS, trashDays, ...stored, limits: { ...DEFAULT_LIMITS, ...(stored.limits as object) } } as Settings;
}

/** Returns the resolved IANA name; throws VALIDATION_ERROR otherwise. */
export function resolveTimezone(name: string): string {
  let tz: string | undefined;
  try { tz = new Intl.DateTimeFormat(undefined, { timeZone: name }).resolvedOptions().timeZone; } catch { /* rejected below */ }
  // Intl also accepts offsets such as +01:00; only IANA names (and UTC) are allowed.
  if (!tz || (tz !== 'UTC' && !Intl.supportedValuesOf('timeZone').includes(tz))) throw validation('timezone is not a valid IANA time zone');
  return tz;
}

const isPosInt = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1;

export function updateSettings(db: Database, actor: Actor, patch: Partial<Omit<Settings, 'limits'>> & { limits?: Partial<Limits> }): void {
  requireOperator(actor);
  const { limits, defaultTimezone, ...ints } = patch;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(ints)) {
    if (!Object.hasOwn(DEFAULT_SETTINGS, k) || k === 'defaultTimezone') throw validation(`Unknown setting ${k}`);
    if (!isPosInt(v)) throw validation(`${k} must be a positive integer`);
    out[k] = v;
  }
  if (defaultTimezone !== undefined) {
    out.defaultTimezone = resolveTimezone(defaultTimezone);
  }
  if (limits) {
    for (const [k, v] of Object.entries(limits)) {
      if (!Object.hasOwn(DEFAULT_LIMITS, k)) throw validation(`Unknown limit ${k}`);
      if (!isPosInt(v) || v > DEFAULT_LIMITS[k as keyof Limits]) throw validation(`limits.${k} must be a positive integer of at most ${DEFAULT_LIMITS[k as keyof Limits]}`);
    }
    out.limits = { ...getSettings(db).limits, ...limits };
  }
  tx(db, () => { for (const [k, v] of Object.entries(out)) db.prepare('INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(v)); });
}

// Call inside the write transaction that inserts the Record (Task 11).
export function checkRecordQuota(db: Database, appId: string, adding = 1): void {
  const max = getSettings(db).recordsPerApp;
  const n = (db.prepare('SELECT count(*) AS n FROM record WHERE app_id = ? AND deleted_at IS NULL').get(appId) as { n: number }).n;
  if (n + adding > max) throw validation(`recordsPerApp limit reached (${max})`);
}

// Call inside the write transaction that inserts the App (Task 9+).
export function checkAppQuota(db: Database, personId: string): void {
  const max = getSettings(db).appQuotaPerBuilder;
  const n = (db.prepare('SELECT count(*) AS n FROM app WHERE created_by = ? AND deleted_at IS NULL').get(personId) as { n: number }).n;
  if (n >= max) throw validation(`appQuotaPerBuilder limit reached (${max})`);
}
