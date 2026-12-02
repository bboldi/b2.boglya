// What the Runtime reads of a View's Blocks: the Block query response, the row layout and the closed class sets.
import type { Block, BlockWidth, Control, DataBlock, EmphasisValue, FieldRef, RowPart, TableTotal, Theme } from '@boglya/app-spec/types';
import type { NumberDisplay } from '@boglya/app-spec/display';
import type { RecordOut, StoredEntity, StoredField, StoredView } from '../runtime';
export type Scalar = string | number | boolean | string[];
/** A row part, a Field reference or a Block as the server evaluated it for this person. */
export type Shown = { visible: boolean; emphasis: EmphasisValue; labels?: string[]; state?: Scalar | null; target?: Scalar | null };
export type RowOut = { allDay?: boolean; id: string; editable: boolean; emphasis: EmphasisValue; labels?: string[]; leading?: Shown; supporting?: Shown[]; trailing?: Shown; fields?: Record<string, Shown> };
export type VariableValue = Scalar | { start: string; end: string } | null;
export type BlockOut = { seq: number; asOf: string; variables: Record<string, VariableValue>; block: Shown; can: { create: boolean; actions: Record<string, boolean> }; records?: RecordOut[]; nextCursor?: string | null; rows?: RowOut[]; control?: { recordId: string | null; editable: boolean; record?: RecordOut };
  create?: import('./creation').CreateContext;
  metric?: { value: unknown; records: number; compare?: { label: string; value: unknown } }; chart?: { groups: Group[]; truncated: boolean; omitted?: number };
  board?: { groups: Group[] }; calendar?: { day: string; from: string; to: string; days: { day: string; count: number }[] };
  totals?: Record<string, { agg: TableTotal; value: Scalar | null; records: number; display: NumberDisplay }>;
  heatmap?: { from: string; to: string; days: { day: string; count: number }[] } };
/** One group of a chart (docs/dsl-v2-server.md §6): key null is the group of Records with the Field empty. */
export type Group = { key: string | boolean | null; label: string; value: unknown; records: number };
export type ActionOut = { recurrence?: import('../writes').RecurrenceEffect & { recordId: string }; subject: RecordOut | null; created: RecordOut[]; updated: RecordOut[]; trashed: string[]; instruction: null | { open: 'form' | 'detail'; recordId: string } | { navigate: string }; receipt: null | { id: string; expiresAt: string };
  changes?: { created: string[]; updated: string[]; trashed: string[] }; presentation?: { available: true } | { available: false; code: 'EVALUATION_BUDGET_EXCEEDED'; message: string } };
const NEUTRAL: Shown = { visible: true, emphasis: 'neutral' };

export const isControl = (part: RowPart): part is Control => typeof part === 'object' && 'control' in part;
export const isData = (block: Block): block is DataBlock => block.type === 'list' || block.type === 'cards' || block.type === 'table' || block.type === 'board' || block.type === 'calendar';
export const refKey = (ref: FieldRef) => typeof ref === 'string' ? ref : ref.field;
/** Every Block of a View with its JSON Pointer inside the View, sections included (their children follow them). */
export function blocksOf(view: StoredView): { block: Block; path: string }[] {
  return view.blocks.flatMap((block, index) => [{ block, path: `/blocks/${index}` }, ...(block.type === 'section' ? block.blocks.map((child, inner) => ({ block: child as Block, path: `/blocks/${index}/blocks/${inner}` })) : [])]);
}

// ---- Layout: consecutive Blocks whose widths fit share a row (README.md §5.1). ----
const SPAN: Record<BlockWidth, number> = { full: 6, half: 3, third: 2 };
export const widthOf = (block: { width?: unknown }): BlockWidth => block.width === 'half' || block.width === 'third' ? block.width : 'full';
export type Placed<B extends Block = Block> = { block: B; path: string; width: BlockWidth };
export function layoutRows<B extends Block>(blocks: B[], base = ''): Placed<B>[][] {
  const rows: Placed<B>[][] = []; let used = 6;
  blocks.forEach((block, index) => {
    const width = widthOf(block), placed = { block, path: `${base}/blocks/${index}`, width };
    if (used + SPAN[width] > 6) { rows.push([placed]); used = SPAN[width]; } else { rows.at(-1)!.push(placed); used += SPAN[width]; }
  });
  return rows;
}

// ---- Closed class sets: nothing from an App Spec reaches a class name or a style value verbatim. ----
const EMPHASIS: Record<EmphasisValue, string> = { neutral: '', emphasised: 'em-emphasised', success: 'em-success', warning: 'em-warning', danger: 'em-danger', subdued: 'em-subdued' };
export const emphasisClass = (value: unknown): string => typeof value === 'string' && Object.hasOwn(EMPHASIS, value) ? EMPHASIS[value as EmphasisValue] : '';
const WIDTH: Record<BlockWidth, string> = { full: 'block-full', half: 'block-half', third: 'block-third' };
export const widthClass = (width: BlockWidth) => WIDTH[width];
const THEME = { density: { comfortable: '', compact: 'density-compact' }, shape: { round: '', soft: 'shape-soft', square: 'shape-square' }, mode: { auto: '', light: 'mode-light', dark: 'mode-dark' }, rows: { list: '', divided: 'rows-divided', cards: 'rows-cards' } } as const;
/** The theme tokens of an App Spec as classes of the Runtime root; an unknown token or value adds nothing. */
export function themeClasses(theme: unknown): string {
  if (typeof theme !== 'object' || theme === null) return '';
  const tokens = theme as Theme & Record<string, unknown>;
  return (Object.keys(THEME) as (keyof typeof THEME)[]).map(token => { const set: Record<string, string> = THEME[token], value = tokens[token]; return typeof value === 'string' && Object.hasOwn(set, value) ? set[value]! : ''; }).filter(Boolean).join(' ');
}

// ---- Rows: the Block query response joined with what the Block declares. ----
export type Part = { key: string; shown: Shown; editable?: boolean } & ({ field: StoredField; control?: undefined } | { control: Control; field?: undefined });
export type RowModel = { allDay?: boolean; record: RecordOut; editable: boolean; emphasis: EmphasisValue; labels?: string[]; title?: Part; leading?: Part; supporting: Part[]; trailing?: Part; fields: Part[] };
/** One row per Record of the loaded pages, in server order. A part or Field the server hides is left out; a Field the Entity no longer has is skipped. */
export function toRows(block: DataBlock, entity: StoredEntity, pages: BlockOut[]): RowModel[] {
  const part = (declared: RowPart | undefined, shown: Shown | undefined, key: string): Part | undefined => {
    if (declared === undefined || shown?.visible === false) return undefined;
    if (isControl(declared)) return { key, control: declared, shown: shown ?? NEUTRAL };
    const field = entity.fields.find(candidate => candidate.key === refKey(declared));
    return field && { key, field, shown: shown ?? NEUTRAL, editable: typeof declared === 'object' && declared.editable === true };
  };
  const present = (parts: (Part | undefined)[]) => parts.filter((candidate): candidate is Part => !!candidate);
  return pages.flatMap(page => {
    const byId = new Map((page.rows ?? []).map(row => [row.id, row]));
    return (page.records ?? []).map(record => {
      const row = byId.get(record.id);
      const titleRef = block.fields?.find(ref => refKey(ref) === entity.titleField);
      const leading = part(block.leading, row?.leading, 'leading'), trailing = part(block.trailing, row?.trailing, 'trailing');
      const supporting = present((block.supporting ?? []).map((declared, index) => part(declared, row?.supporting?.[index], `supporting-${index}`)));
      return {
        record, allDay: row?.allDay, editable: row?.editable ?? false, emphasis: row?.emphasis ?? 'neutral', labels: row?.labels,
        title: part(titleRef, row?.fields?.[entity.titleField], 'title') ?? [leading, ...supporting, trailing].find(p => p?.field?.key === entity.titleField),
        leading, trailing, supporting,
        fields: present((block.fields ?? []).filter(ref => refKey(ref) !== entity.titleField).map(ref => part(ref, row?.fields?.[refKey(ref)], `field-${refKey(ref)}`))),
      };
    });
  });
}
