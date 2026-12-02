import { expect, it } from 'vitest';
import type { Block, DataBlock } from '@boglya/app-spec';
import type { RecordOut } from '../runtime';
import type { StoredEntity, StoredView } from '../runtime';
import { blocksOf, emphasisClass, layoutRows, themeClasses, toRows, type BlockOut } from './model';

const block = (width?: string): Block => ({ type: 'text', text: 'x', ...(width && { width }) }) as Block;
const widths = (blocks: Block[]) => layoutRows(blocks).map(row => row.map(placed => placed.width));
it('puts consecutive Blocks whose widths fit into one row, in order', () => {
  expect(widths([block(), block('half'), block('half'), block('third'), block('third'), block('third'), block('third')])).toEqual([['full'], ['half', 'half'], ['third', 'third', 'third'], ['third']]);
  expect(widths([block('half'), block('third'), block('third'), block('half'), block()])).toEqual([['half', 'third'], ['third', 'half'], ['full']]);
  expect(widths([block('third'), block(), block('half')])).toEqual([['third'], ['full'], ['half']]);
  expect(widths([block('wide'), block('half')])).toEqual([['full'], ['half']]);
  expect(widths([])).toEqual([]);
});
it('addresses every Block by its JSON Pointer inside the View, also inside a section', () => {
  expect(layoutRows([block('half'), block('half'), block()]).flat().map(placed => placed.path)).toEqual(['/blocks/0', '/blocks/1', '/blocks/2']);
  expect(layoutRows([block(), block()], '/blocks/3').flat().map(placed => placed.path)).toEqual(['/blocks/3/blocks/0', '/blocks/3/blocks/1']);
  const view = { id: 'v_1', key: 'v', label: 'V', blocks: [block(), { type: 'section', label: 'S', blocks: [block(), block()] }] } as StoredView;
  expect(blocksOf(view).map(entry => entry.path)).toEqual(['/blocks/0', '/blocks/1', '/blocks/1/blocks/0', '/blocks/1/blocks/1']);
});
it('maps emphasis and theme tokens to closed class sets and ignores anything else', () => {
  expect(['neutral', 'emphasised', 'success', 'warning', 'danger', 'subdued'].map(emphasisClass)).toEqual(['', 'em-emphasised', 'em-success', 'em-warning', 'em-danger', 'em-subdued']);
  expect([emphasisClass('x" onload="'), emphasisClass(undefined), emphasisClass('constructor'), emphasisClass(['danger'])]).toEqual(['', '', '', '']);
  expect(themeClasses({ density: 'compact', shape: 'soft', mode: 'dark', rows: 'divided' })).toBe('density-compact shape-soft mode-dark rows-divided');
  expect(themeClasses({ density: 'comfortable', shape: 'round', mode: 'auto', rows: 'list' })).toBe('');
  expect(themeClasses({ shape: 'square', rows: 'cards', mode: 'light' })).toBe('shape-square mode-light rows-cards');
  expect(themeClasses({ density: 'huge', shape: 'url(x)', mode: 'toString', rows: 3, colour: 'red' })).toBe('');
  expect([themeClasses(undefined), themeClasses('dark')]).toEqual(['', '']);
});

const entity = { id: 'e_1', key: 'habit', label: 'Habit', titleField: 'name', fields: [
  { id: 'f_1', key: 'name', label: 'Name', type: 'text' }, { id: 'f_2', key: 'target', label: 'Target', type: 'number' }, { id: 'f_3', key: 'active', label: 'Active', type: 'boolean' },
  { id: 'f_4', key: 'week', label: 'This week', type: 'rollup', resultType: 'number', expression: { agg: 'count', from: 'entry', via: 'habit' } },
] } as unknown as StoredEntity;
const record = (id: string): RecordOut => ({ id, entity: 'habit', visibility: 'shared', createdBy: 'p', createdAt: '', updatedAt: '', values: { name: id }, flags: { grandfathered: [] } });
const out = (page: Partial<BlockOut>): BlockOut => ({ seq: 1, asOf: '', variables: {}, block: { visible: true, emphasis: 'neutral' }, can: { create: true, actions: {} }, ...page });
it('keeps an explicit title edit beside navigation in every reference location, respecting hidden presentation', () => {
  for (const location of ['fields', 'leading', 'supporting', 'trailing']) {
    const ref = { field: 'name', editable: true }, list = { type: 'list', entity: 'habit', [location]: location === 'fields' || location === 'supporting' ? [ref] : ref } as DataBlock;
    const visible = { visible: true, emphasis: 'warning' as const, labels: ['Attention'] };
    const row = { id: 'a', editable: true, emphasis: 'neutral' as const, [location]: location === 'fields' ? { name: visible } : location === 'supporting' ? [visible] : visible };
    const result = toRows(list, entity, [out({ records: [record('a')], rows: [row] })])[0]!;
    expect(result.title).toMatchObject({ field: { key: 'name' }, editable: true, shown: visible });
    expect([result.leading, result.trailing, ...result.supporting, ...result.fields].filter(Boolean)).toHaveLength(location === 'fields' ? 0 : 1);
    visible.visible = false;
    expect(toRows(list, entity, [out({ records: [record('a')], rows: [row] })])[0]!.title).toBeUndefined();
  }
});
it('joins the Block query response with the declared row parts', () => {
  const list = { type: 'list', entity: 'habit', fields: ['name', { field: 'target', emphasis: 'danger' }, 'gone'],
    leading: { control: 'check', state: { value: true }, on: { check: 'log' } }, supporting: ['week', { control: 'progress', state: { field: 'week' }, target: { field: 'target' } }], trailing: { control: 'switch', field: 'active' } } as unknown as DataBlock;
  const pages = [out({ records: [record('a'), record('b')], rows: [
    { id: 'a', editable: true, emphasis: 'success', leading: { visible: true, emphasis: 'neutral', state: true }, supporting: [{ visible: true, emphasis: 'neutral' }, { visible: true, emphasis: 'warning', state: 2, target: 7 }], trailing: { visible: true, emphasis: 'neutral', state: false }, fields: { target: { visible: true, emphasis: 'danger' } } },
    { id: 'b', editable: false, emphasis: 'neutral', leading: { visible: false, emphasis: 'neutral', state: false }, supporting: [{ visible: false, emphasis: 'neutral' }, { visible: true, emphasis: 'neutral', state: 0, target: 7 }], trailing: { visible: true, emphasis: 'neutral', state: true }, fields: { target: { visible: false, emphasis: 'neutral' } } },
  ] }), out({ records: [record('c')], rows: [] })];
  const [a, b, c] = toRows(list, entity, pages);
  expect([a!.record.id, a!.editable, a!.emphasis]).toEqual(['a', true, 'success']);
  expect(a!.leading).toMatchObject({ key: 'leading', control: { control: 'check' }, shown: { state: true } });
  expect(a!.supporting.map(part => [part.key, part.field?.key ?? part.control?.control, part.shown.emphasis])).toEqual([['supporting-0', 'week', 'neutral'], ['supporting-1', 'progress', 'warning']]);
  expect(a!.supporting[1]!.shown).toMatchObject({ state: 2, target: 7 });
  // The title is never repeated, a Field the Entity does not have is skipped, and the server's emphasis is carried.
  expect(a!.fields.map(part => [part.key, part.shown.emphasis])).toEqual([['field-target', 'danger']]);
  // What the server hides is left out; the order of what remains is the declared order.
  expect([b!.leading, b!.fields, b!.supporting.map(part => part.key), b!.trailing?.shown.state]).toEqual([undefined, [], ['supporting-1'], true]);
  // A Record without its row entry is still listed, read-only and neutral.
  expect([c!.record.id, c!.editable, c!.emphasis, c!.trailing?.shown]).toEqual(['c', false, 'neutral', { visible: true, emphasis: 'neutral' }]);
  expect(toRows(list, entity, [])).toEqual([]);
});
