import { bindFilter, blocksOf, isDataBlock, settingKey, settingValue, viewsOf, type DataBlock, type Filter, type View } from '@boglya/app-spec';
import { notFound, validation, conflict } from '../errors.ts';
import { blockContext, type Variables } from './evaluate.ts';
import { canEditRecord } from './policy.ts';
import { queryPage } from './query.ts';
import { resolveRelation, visibleRow, type Ctx } from './records.ts';

export type CreateSource = { view: string; block: string; seq: number; variables: Record<string, unknown> };
export type CreateContext = { values: Record<string, unknown>; relations: { field: string; id: string; title: string }[]; missing: string[]; writable: boolean };

/** Defaults select from the first selecting Block's visible query, in that Block's order. Explicit empty stays empty. */
export function selectFirst(c: Ctx, view: View, variables: Variables, input: unknown) {
  for (const variable of view.variables ?? []) {
    if (variable.type !== 'record' || !variable.selectFirst || (input && Object.hasOwn(input, variable.name))) continue;
    const block = blocksOf(view, '').map(b => b.block).find(b => isDataBlock(b) && b.select === variable.name);
    if (!block || !isDataBlock(block)) continue;
    const bound = block.filter ? bindFilter(block.filter, blockContext({ c, now: new Date(), variables })) as Filter | undefined : undefined;
    const page = queryPage(c, { entity: block.entity, sort: block.sort, limit: 1 }, { bound });
    variables[variable.name] = { type: 'record', value: page.records[0]?.id };
  }
}

/** A stale or hidden record selection reads as empty, without disclosing why it is unavailable. */
export function visibleSelections(c: Ctx, view: View, input: unknown): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const given = { ...input } as Record<string, unknown>;
  for (const v of view.variables ?? []) if (v.type === 'record' && typeof given[v.name] === 'string' && /^r_[0-9a-z]{16}$/.test(given[v.name] as string)) {
    try {
      visibleRow(c, String(given[v.name]));
    } catch { given[v.name] = null; }
  }
  return given;
}

/** Only explicit values supply context. An empty record variable gates the whole dependent Block. */
export function createContext(c: Ctx, view: View, block: DataBlock, variables: Variables, writing = false): CreateContext {
  const out: CreateContext = { values: {}, relations: [], missing: [], writable: true };
  if (typeof block.create !== 'object') return out;
  const entity = c.spec.entities.find(e => e.key === block.entity)!;
  for (const [key, declared] of Object.entries(block.create.values)) {
    const setting = settingKey(declared);
    // An App Setting gives its current value; an empty one adds nothing, like an empty View Variable.
    const value = setting !== undefined ? settingValue(c.appValues, setting) ?? undefined
      : typeof declared === 'object' && !Array.isArray(declared) ? variables[declared.var.slice(5)]?.value : declared;
    if (setting === undefined && typeof declared === 'object' && !Array.isArray(declared)) {
      const variable = view.variables?.find(v => `view.${v.name}` === declared.var);
      if (variable?.type === 'record' && value === undefined) out.missing.push(variable.entity);
    }
    if (value === undefined) continue;
    out.values[key] = value;
    const field = entity.fields.find(f => f.key === key);
    if (field?.type !== 'relation') continue;
    const row = visibleRow(c, String(value));
    if (row.entity_id !== c.spec.entities.find(e => e.key === field.target)?.id) throw notFound();
    const editable = canEditRecord(c.actor, c.role, { visibility: row.visibility, createdBy: row.created_by });
    out.writable &&= editable;
    if (writing && !editable) throw notFound();
    const resolved = resolveRelation(c, field, row.id);
    if (!resolved || !('id' in resolved)) throw notFound();
    out.relations.push({ field: key, id: row.id, title: resolved.title });
  }
  if (writing && out.missing.length) throw validation('Choose a Record before adding here');
  return out;
}

export function createSite(c: Ctx, source: CreateSource) {
  if (source.seq !== c.seq) throw conflict(c.seq);
  const view = viewsOf(c.spec).find(v => v.key === source.view);
  const block = view && blocksOf(view, '').find(b => b.path === source.block)?.block;
  if (!view || !block || !isDataBlock(block) || (!block.create && !block.quickAdd)) throw validation('This Block does not offer creation');
  return { view, block };
}
