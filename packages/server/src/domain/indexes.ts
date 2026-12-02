import { blocksOf, conditionsOf, linkOf, specExprs, walkExpr, type StoredSpec } from '@boglya/app-spec';
import { createHash } from 'node:crypto';
import type { Database } from '../db/open.ts';
import { fire } from '../db/tx.ts';
import { appHooks, specOf } from './apps.ts';
import { fieldSql } from './query.ts';

const PER_ENTITY = 8, PER_APP = 32;
const SAFE = /^[a-z0-9_]+$/;

type Uses = { entity: string; uses: { key: string; sort: boolean }[] };

/**
 * What an App reads by: first the Relation every aggregate counts through (the batched per-page counts join on it), then
 * what the Blocks filter and sort on, then what the aggregates filter on. The caps keep the earlier ones.
 */
function usesOf(spec: StoredSpec): Uses[] {
  const via: Uses[] = [], blocks: Uses[] = [], where: Uses[] = [];
  for (const { expr } of specExprs(spec)) walkExpr(expr, (n) => {
    const link = linkOf(n);
    if (!link) return;
    via.push({ entity: link.from, uses: [{ key: link.via, sort: false }] });
    where.push({ entity: link.from, uses: conditionsOf(link.where).map(({ condition }) => ({ key: condition.field, sort: false })) });
  });
  (spec.views ?? []).forEach((v) => {
    for (const { block } of blocksOf(v, '')) {
      if (!('entity' in block) || block.type === 'control') continue;
      blocks.push({ entity: block.entity, uses: [
        ...conditionsOf(block.filter).map(({ condition }) => ({ key: condition.field, sort: false })),
        ...('sort' in block ? block.sort ?? [] : []).map((s) => ({ key: s.field, sort: true })),
      ] });
    }
  });
  return [...via, ...blocks, ...where];
}

/** Makes the App's expression indexes match the Fields its Blocks and aggregates filter and sort on (8 per Entity, 32 per App). */
export function syncIndexes(db: Database, appId: string): void {
  const app = db.prepare('SELECT current_seq FROM app WHERE id = ?').get(appId) as { current_seq: number } | undefined;
  if (!app) return;
  if (!SAFE.test(appId)) throw new Error(`unsafe app id: ${appId}`);
  const spec = specOf(db, appId, app.current_seq);
  const want = new Map<string, string>(), perEntity = new Map<string, number>();
  for (const { entity, uses } of usesOf(spec)) {
    const e = spec.entities.find((x) => x.key === entity);
    if (!e) continue;
    for (const { key, sort } of uses) {
      const f = e.fields.find((x) => x.key === key); // $-fields are columns, not indexed here
      // The query wraps decimals and number sort keys in CAST and choice sort keys in CASE; a raw-value index cannot serve them.
      if (!f || f.type === 'computed' || f.type === 'rollup' || f.type === 'decimal' || (sort && (f.type === 'choice' || f.type === 'number'))) continue;
      // The suffix names the comparison expression: a dateTime is indexed as its normalised instant, not as the raw value.
      const name = `ix_${appId}_${f.id}${f.type === 'dateTime' ? `_datetime_${createHash('sha256').update(spec.timezone ?? 'UTC').digest('hex').slice(0, 10)}` : ''}`;
      if (want.has(name) || want.size >= PER_APP || (perEntity.get(e.id) ?? 0) >= PER_ENTITY) continue;
      if (!SAFE.test(name)) throw new Error(`unsafe index name: ${name}`);
      want.set(name, `CREATE INDEX IF NOT EXISTS ${name} ON record (app_id, entity_id, ${fieldSql(f, { tz: spec.timezone ?? 'UTC' }).replaceAll('r.data', 'data')}) WHERE deleted_at IS NULL`);
      perEntity.set(e.id, (perEntity.get(e.id) ?? 0) + 1);
    }
  }
  const prefix = `ix_${appId}_`;
  const have = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'record' AND substr(name, 1, ?) = ?").all(prefix.length, prefix) as { name: string }[]).map((r) => r.name);
  for (const name of have) if (!want.has(name) && SAFE.test(name)) db.exec(`DROP INDEX IF EXISTS ${name}`);
  for (const ddl of want.values()) db.exec(ddl);
}

/** Runs syncIndexes off the request path; failures are logged, never thrown. */
export function scheduleIndexes(db: Database, appId: string): void {
  setImmediate(() => fire(() => syncIndexes(db, appId)));
}

/** Connects index scheduling to Spec changes. ponytail: call from the server entry once it composes services (Task 15+). */
export function wireIndexes(db: Database): void {
  const prev = appHooks.onSpecChanged;
  appHooks.onSpecChanged = (appId) => { fire(() => prev(appId)); scheduleIndexes(db, appId); };
}
