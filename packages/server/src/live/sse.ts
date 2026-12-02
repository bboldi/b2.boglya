import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { Database } from '../db/open.ts';
import { getRole, specOf } from '../domain/apps.ts';
import { fieldSql } from '../domain/query.ts';
import { canSeeRecord, type Actor, type Role } from '../domain/policy.ts';
import type { Visibility } from '../domain/records.ts';
import { notFound } from '../errors.ts';
import { bus, type LiveEvent } from './bus.ts';

const RING = 500, MAX_QUEUE = 100, HEARTBEAT_MS = 25_000;
const PROCESS_START = Date.now();

type Ringed = Extract<LiveEvent, { kind: 'record' | 'spec' | 'settings' }>;
/** sawBefore: members who could see the Record just before this change (snapshot at emit time). */
type Entry = { n: number; ev: Ringed; sawBefore: ReadonlySet<string> };
type Sub = { personId: string; push(e: Entry): void; recheck(): void; close(): void };
type AppLive = { n: number; ring: Entry[]; subs: Set<Sub> };

export type ResolveActor = (c: Context) => Actor | null | Promise<Actor | null>;

/** GET /api/apps/:appId/events. Holds a per-App ring of the last 500 events with ids `<epoch>-<n>`. */
export function sseHandler(db: Database, resolveActor: ResolveActor, opts: { epoch?: number; heartbeatMs?: number } = {}) {
  const epoch = opts.epoch ?? PROCESS_START, heartbeatMs = opts.heartbeatMs ?? HEARTBEAT_MS;
  const apps = new Map<string, AppLive>();
  const live = (appId: string) => apps.get(appId) ?? apps.set(appId, { n: 0, ring: [], subs: new Set() }).get(appId)!;

  // Only matters when the change could take visibility away; with no subscribers nobody is left to tell.
  const sawBefore = (e: Extract<LiveEvent, { kind: 'record' }>, subscribed: boolean) => {
    if (!subscribed || e.visibilityBefore !== 'shared' || e.visibilityAfter !== 'private') return new Set<string>();
    const members = db.prepare('SELECT person_id, role FROM app_member WHERE app_id = ?').all(e.appId) as { person_id: string; role: Role }[];
    const rec = { visibility: e.visibilityBefore, createdBy: e.createdBy };
    return new Set(members.filter((m) => canSeeRecord(m.person_id, m.role, rec)).map((m) => m.person_id));
  };

  const unsubscribe = bus.on((e) => {
    if (e.kind === 'personRemoved') {
      for (const a of apps.values()) for (const s of a.subs) if (s.personId === e.personId) s.close();
    } else if (e.kind === 'access') {
      for (const s of apps.get(e.appId)?.subs ?? []) if (s.personId === e.personId) s.recheck();
    } else {
      const a = live(e.appId);
      const entry: Entry = { n: ++a.n, ev: e, sawBefore: e.kind === 'record' ? sawBefore(e, a.subs.size > 0) : new Set() };
      a.ring.push(entry);
      if (a.ring.length > RING) a.ring.shift();
      for (const s of a.subs) s.push(entry);
    }
  });

  /**
   * One decision for delivery and payload, at send and replay: `full` when the subscriber can see the Record now or
   * saw it before this change; `source` (id-free) when a Trash move changed how a Relation the subscriber can read
   * resolves (hidden <-> empty) although the target itself is invisible to them; otherwise `none`.
   */
  const delivery = (e: Entry, personId: string, role: Role): 'full' | 'source' | 'none' => {
    if (e.ev.kind === 'spec' || e.ev.kind === 'settings') return 'full';
    const row = db.prepare('SELECT visibility, created_by, entity_id FROM record WHERE id = ? AND app_id = ?').get(e.ev.recordId, e.ev.appId) as { visibility: Visibility; created_by: string; entity_id: string } | undefined;
    if ((!!row && canSeeRecord(personId, role, { visibility: row.visibility, createdBy: row.created_by })) || e.sawBefore.has(personId)) return 'full';
    if (!row || !e.ev.liveChanged) return 'none';
    const spec = specOf(db, e.ev.appId, (db.prepare('SELECT current_seq FROM app WHERE id = ?').get(e.ev.appId) as { current_seq: number }).current_seq);
    const target = spec.entities.find((x) => x.id === row.entity_id);
    if (!target) return 'none';
    for (const source of spec.entities) for (const f of source.fields) {
      if (f.type !== 'relation' || f.target !== target.key) continue;
      const sources = db.prepare(`SELECT visibility, created_by FROM record WHERE app_id = ? AND entity_id = ? AND deleted_at IS NULL AND ${fieldSql(f).replaceAll('r.data', 'data')} = ?`).all(e.ev.appId, source.id, e.ev.recordId) as { visibility: Visibility; created_by: string }[];
      if (sources.some((x) => canSeeRecord(personId, role, { visibility: x.visibility, createdBy: x.created_by }))) return 'source';
    }
    return 'none';
  };

  const handler = async (c: Context) => {
    const appId = c.req.param('appId')!;
    const actor = await resolveActor(c);
    if (!actor) return c.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in required' } }, 401);
    if (!getRole(db, actor, appId)) return c.json({ error: { code: 'NOT_FOUND', message: notFound().message } }, 404);
    const { personId } = actor;

    return streamSSE(c, async (s) => {
      const a = live(appId);
      const queue: Entry[] = [];
      let accessReload = false;
      let done = false, wake = () => {}, hb: NodeJS.Timeout | undefined;
      const sub: Sub = {
        personId,
        // Counted after the visibility filter, so events this subscriber will never get cannot fill its buffer.
        push(e) {
          const role = getRole(db, actor, appId);
          if (!role) return sub.close();
          if (delivery(e, personId, role) === 'none') return;
          if (queue.length >= MAX_QUEUE) return sub.close();
          queue.push(e); wake();
        },
        recheck() {
          if (!getRole(db, actor, appId)) return sub.close();
          accessReload = true; wake();
        },
        close() {
          if (done) return;
          done = true; queue.length = 0; clearInterval(hb); a.subs.delete(sub); wake();
          // Abort blocked writes too: close alone waits for the client to drain them.
          s.abort();
          void s.close();
        },
      };
      // Register and snapshot the ring in the same tick so nothing is missed or sent twice.
      a.subs.add(sub);
      s.onAbort(sub.close);
      let replay: Entry[] = [], reload: string | null = null;
      const lastId = c.req.header('last-event-id');
      if (lastId !== undefined) {
        const m = /^(\d+)-(\d+)$/.exec(lastId), n = Number(m?.[2]), oldest = a.ring[0]?.n ?? a.n + 1;
        if (!m || Number(m[1]) !== epoch || n > a.n || n < oldest - 1) reload = `${epoch}-${a.n}`;
        else replay = a.ring.filter((e) => e.n > n);
      }
      // pending = ticks the current heartbeat has been in flight; a stuck write for 2 ticks means a dead client.
      let pending = 0;
      hb = setInterval(() => {
        if (pending) { if (++pending > 2) sub.close(); return; }
        pending = 1;
        void (async () => {
          const now = await resolveActor(c);
          if (done) return;
          if (!now || now.personId !== personId || !getRole(db, now, appId)) return sub.close();
          await s.write(': heartbeat\n\n');
        })().catch(sub.close).finally(() => { pending = 0; });
      }, heartbeatMs);

      const send = async (e: Entry) => {
        const role = getRole(db, actor, appId);
        if (!role) return sub.close();
        const d = delivery(e, personId, role);
        if (d === 'none') return;
        const data = e.ev.kind === 'settings' ? {} : e.ev.kind === 'spec' ? { seq: e.ev.seq } : {
          ...(d === 'full' ? { recordId: e.ev.recordId } : {}),
          accessChanged: e.ev.liveChanged === true || (e.ev.visibilityBefore !== null && e.ev.visibilityBefore !== e.ev.visibilityAfter),
        };
        await s.writeSSE({ id: `${epoch}-${e.n}`, event: e.ev.kind, data: JSON.stringify(data) });
      };
      try {
        // The reload id lets the client resume from here instead of looping on the stale id.
        if (reload) await s.writeSSE({ event: 'reload', data: '', id: reload });
        for (const e of replay) { if (done) break; await send(e); }
        while (!done) {
          // Role changes can revoke cached private records without a deliverable record event.
          if (accessReload) { accessReload = false; await s.writeSSE({ event: 'reload', data: '' }); continue; }
          const e = queue.shift();
          if (e) await send(e);
          else await new Promise<void>((r) => { wake = r; });
        }
      } finally { sub.close(); }
    });
  };
  /** dispose unsubscribes this handler from the bus (tests; the server keeps one handler for its lifetime). */
  return Object.assign(handler, { dispose() { unsubscribe(); for (const a of apps.values()) for (const s of a.subs) s.close(); apps.clear(); } });
}
