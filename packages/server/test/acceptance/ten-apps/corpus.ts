import { readFileSync, readdirSync } from 'node:fs';
import type { AppSpec, Brief } from '@boglya/app-spec';
import type { ActionOut } from '../../../src/domain/actions.ts';
import type { App, BrowserSession, RecordRow } from '../helpers.ts';

// 00:30 in Budapest, still the previous UTC day. Keep timers real for HTTP, auth and live updates.
export const NOW = '2026-11-12T23:30:00.000Z';
export const TODAY = '2026-11-13';
export const TIMEZONE = 'Europe/Budapest';
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

type Seed = { key: string; values: Record<string, unknown> };
export type SeedAction = { entity: string; key: string; action: string; context: Record<string, unknown> };
export type Seeds = { records: Record<string, Seed[]>; actions?: SeedAction[] };
export type CorpusApp = { key: string; spec: AppSpec; brief: Brief; seeds: Seeds };
export type SeedIds = Record<string, Record<string, string>>;
const dir = new URL('./', import.meta.url);
const seeds = JSON.parse(readFileSync(new URL('seeds.json', dir), 'utf8')) as Record<string, Seeds>;
export const corpus: CorpusApp[] = readdirSync(new URL('specs/', dir)).filter(file => file.endsWith('.json')).sort().map(file => {
  const key = file.slice(0, -5);
  const { spec, brief } = JSON.parse(readFileSync(new URL(`specs/${file}`, dir), 'utf8')) as { spec: AppSpec; brief: Brief };
  if (!seeds[key]) throw new Error(`Missing seeds for ${key}`);
  return { key, spec, brief, seeds: seeds[key] };
});

export function seedValue(value: unknown, ids: SeedIds): unknown {
  if (Array.isArray(value)) return value.map(item => seedValue(item, ids));
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, seedValue(item, ids)]));
  if (typeof value !== 'string') return value;
  if (value.startsWith('@')) {
    const [entity, key] = value.slice(1).split(':');
    const id = ids[entity!]?.[key!];
    if (!id) throw new Error(`Unresolved seed reference ${value}`);
    return id;
  }
  const day = /^\{today([+-]\d+)?\}$/.exec(value);
  if (day) return addDays(TODAY, Number(day[1] ?? 0));
  const now = /^\{now\+([0-9]+)h\}$/.exec(value);
  if (now) return new Date(Date.parse(NOW) + Number(now[1]) * 3_600_000).toISOString().replace('.000Z', 'Z');
  if (value.startsWith('{')) throw new Error(`Unknown seed clock placeholder ${value}`);
  return value;
}

function references(value: unknown): string[] {
  if (typeof value === 'string') return value.startsWith('@') ? [value.slice(1)] : [];
  if (value === null || typeof value !== 'object') return [];
  return Object.values(value).flatMap(references);
}

/** Resolve dependencies before writing anything. Titles may repeat; only explicit seed keys identify Records. */
export function seedPlan(seeds: Seeds): { entity: string; seed: Seed }[] {
  const pending = Object.entries(seeds.records).flatMap(([entity, items]) => items.map(seed => ({ entity, seed })));
  const names = pending.map(({ entity, seed }) => `${entity}:${seed.key}`);
  if (new Set(names).size !== names.length) throw new Error('Duplicate seed key');
  const all = new Set(names), done = new Set<string>(), plan: typeof pending = [];
  for (const { seed } of pending) for (const ref of references(seed.values))
    if (!all.has(ref)) throw new Error(`Unknown seed reference @${ref}`);
  for (const action of seeds.actions ?? []) {
    if (!all.has(`${action.entity}:${action.key}`)) throw new Error(`Unknown Action seed ${action.entity}:${action.key}`);
    for (const ref of references(action.context)) if (!all.has(ref)) throw new Error(`Unknown seed reference @${ref}`);
  }
  while (pending.length) {
    const index = pending.findIndex(({ seed }) => references(seed.values).every(ref => done.has(ref)));
    if (index === -1) throw new Error(`Cyclic seed references: ${pending.map(({ entity, seed }) => `${entity}:${seed.key}`).join(', ')}`);
    const [item] = pending.splice(index, 1);
    plan.push(item!); done.add(`${item!.entity}:${item!.seed.key}`);
  }
  return plan;
}

/** The same HTTP seed path for Vitest and Playwright; no database writes or title-based lookup. */
export async function seedApp(person: BrowserSession, app: App, seeds: Seeds) {
  const ids: SeedIds = {}, actions: { input: SeedAction; result: ActionOut }[] = [];
  for (const { entity, seed } of seedPlan(seeds)) {
    const records = await person.json<RecordRow[]>(`/api/apps/${app.appId}/records`, 'POST', {
      entity, items: [{ values: seedValue(seed.values, ids) }],
    }, 201);
    (ids[entity] ??= {})[seed.key] = records[0]!.id;
  }
  for (const input of seeds.actions ?? []) {
    const result = await person.json<ActionOut>(`/api/apps/${app.appId}/actions/run`, 'POST', {
      entity: input.entity, action: input.action, recordId: ids[input.entity]![input.key], context: seedValue(input.context, ids),
    });
    actions.push({ input, result });
  }
  return { ids, actions };
}
