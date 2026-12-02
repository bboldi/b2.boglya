// Test fixtures only: an App as the server returns it, and one Block of it as the Block route would answer.
import { isDateOnly, expandDefaults, reconcile, type AppSpec, type Block, type RowPart } from '@boglya/app-spec';
import type { App, RecordOut } from './runtime';
import type { BlockOut, Shown } from './views/model';

/** An App as `GET /api/apps/:id?expand=true` returns it: the stored App Spec with server ids, and the same with the defaults filled in. */
export function testApp(spec: AppSpec, base: Partial<App> = {}): App {
  const stored = reconcile(null, spec, new Set());
  if (!stored.ok) throw new Error(JSON.stringify(stored.issues));
  return { appId: 'app', slug: 'app', name: spec.name, seq: 1, role: 'owner', members: [], ...base, spec: stored.next, expanded: expandDefaults(stored.next) };
}
export const testRecord = (id: string, entity: string, values: Record<string, unknown>, base: Partial<RecordOut> = {}): RecordOut =>
  ({ id, entity, values, visibility: 'shared', createdBy: 'me', createdAt: '', updatedAt: '', flags: { grandfathered: [] }, ...base });

const NEUTRAL: Shown = { visible: true, emphasis: 'neutral' };
/**
 * What `POST /blocks/query` answers for a data Block and these Records, as far as a test needs it: no expression is evaluated; a Control
 * bound to a Field has that Field's value as its state, and every Action is allowed to everyone but a Viewer.
 */
export function testBlock(app: App, body: { view: string; block: string; variables?: Record<string, unknown> }, records: RecordOut[], personId = 'me', nextCursor: string | null = null): BlockOut {
  const view = app.expanded.spec.views?.find(candidate => candidate.key === body.view);
  let block: Block | undefined, blocks: Block[] = view?.blocks ?? [];
  for (const index of body.block.split('/').filter(part => /^\d+$/.test(part))) { block = blocks[Number(index)]; blocks = block?.type === 'section' ? block.blocks : []; }
  const part = (declared: RowPart, record: RecordOut): Shown => typeof declared === 'object' && 'control' in declared && 'field' in declared && declared.field ? { ...NEUTRAL, state: (record.values[declared.field] ?? null) as Shown['state'] } : NEUTRAL;
  const editable = (record: RecordOut) => app.role !== 'viewer' && (record.visibility === 'shared' || record.createdBy === personId);
  const data = block && 'entity' in block && block.type !== 'control' && block.type !== 'metric' && block.type !== 'chart' && block.type !== 'heatmap' ? block : undefined;
  return {
    seq: app.seq, asOf: new Date().toISOString(), variables: Object.fromEntries(Object.entries(body.variables ?? {})) as BlockOut['variables'], block: NEUTRAL,
    can: { create: app.role !== 'viewer', actions: new Proxy({}, { get: () => app.role !== 'viewer' }) as Record<string, boolean> },
    ...(data && { create: { values: {}, relations: [], missing: [], writable: true }, records, nextCursor, rows: records.map(record => ({
      id: record.id, editable: editable(record), emphasis: 'neutral' as const,
      ...(data.type === 'calendar' && { allDay: isDateOnly(record.values[data.dateField]) }),
      ...(data.leading !== undefined && { leading: part(data.leading, record) }), ...(data.trailing !== undefined && { trailing: part(data.trailing, record) }),
      ...(data.supporting && { supporting: data.supporting.map(declared => part(declared, record)) }),
    })) }),
  };
}
