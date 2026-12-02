import { interpolateSettings, mapBlockTexts, settingValue } from '@boglya/app-spec/settings';
import { formatSetting } from '../format';
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import type { Block, ControlBlock, HeadingBlock, SectionBlock, TextBlock } from '@boglya/app-spec/types';
import { primaryCreate } from './creation';
import { FirstAction } from './FirstAction';
import { EmphasisLabels } from './EmphasisLabels';
import { t, useLocale } from '../i18n';
import { ErrorNotice, QueryFailure } from '../screens/Feedback';
import { useNow } from './days';
import { ControlView } from './ControlDisplay';
import { useRuntime, type StoredView } from '../runtime';
import { DataBlockView, useBlock } from './DataBlock';
import { ChartBlockView, HeatmapBlockView, MetricBlockView } from './Numbers';
import { Selector, clampedStart, todayOf } from './Selectors';
import { blocksOf, emphasisClass, isData, layoutRows, widthClass, widthOf, type BlockOut, type Shown } from './model';
import { boundDays, knownOf, readVariables, writeVariable, type Period, type Values } from './variables';

/** A View whose Blocks all take the full width and are read line by line keeps the narrow reading column; one with a row layout, a table or a board uses the whole width. */
export const isFocusedView = (view: StoredView) => view.blocks.every(block => widthOf(block) === 'full' && block.type !== 'table' && block.type !== 'board');

type Shared = { view: StoredView; values: Values; fabPath?: string; onResolved(variables: BlockOut['variables']): void; onSelect(name: string, recordId: string | undefined): void };

/** One View: its title, the selectors of its View Variables in declaration order, then its Blocks in rows. Variable values live in the URL. */
export function ViewScreen({ view }: { view: StoredView }) {
  const locale = useLocale();
  const { app } = useRuntime(), [params, setParams] = useSearchParams(), today = todayOf(app, useNow());
  const declared = view.variables ?? [], values: Values = readVariables(declared, params, knownOf(app));
  for (const variable of declared) if (variable.type === 'day') {
    // The server does not clamp a day to the variable's bounds; the Runtime does, for the start value and for a linked day alike.
    const day = values[variable.name], first = boundDays(variable.min, today)?.first, last = boundDays(variable.max, today)?.last, start = clampedStart(variable, today);
    if (typeof day === 'string' && ((first && day < first) || (last && day > last))) delete values[variable.name];
    if (values[variable.name] === undefined && start) values[variable.name] = start;
  }
  const [resolved, setResolved] = useState<BlockOut['variables']>({});
  const onResolved = useCallback((next: BlockOut['variables']) => setResolved(current => JSON.stringify(current) === JSON.stringify(next) ? current : next), []);
  useEffect(() => {
    setParams(current => {
      const next = new URLSearchParams(current);
      for (const v of declared) if (v.type === 'record' && v.selectFirst && !current.has(v.name) && typeof resolved[v.name] === 'string') next.set(v.name, resolved[v.name] as string);
      return next.toString() === current.toString() ? current : next;
    }, { replace: true });
  }, [resolved]);
  const set = (name: string, value: string | Period | undefined) => setParams(current => {
    if (value === undefined && declared.some(v => v.name === name && v.type === 'record')) { const next = new URLSearchParams(current); next.set(name, ''); return next; }
    return writeVariable(current, name, value);
  }, { replace: true });
  const used = (name: string) => { const value = values[name] ?? resolved[name]; return typeof value === 'string' || (typeof value === 'object' && value !== null && !Array.isArray(value)) ? value : undefined; };
  // A day a calendar shows has its selector in that calendar, not again at the top.
  const inCalendar = new Set(blocksOf(view).flatMap(({ block }) => block.type === 'calendar' && block.day ? [block.day] : []));
  const selectors = declared.filter(variable => variable.type !== 'record' && !inCalendar.has(variable.name));
  const shared: Shared = { view, values, fabPath: primaryCreate(view), onResolved, onSelect: set };
  return <>
    <div className="collection-heading"><h2 className="mb-0" tabIndex={-1} data-view-heading>{view.label}</h2></div>
    {selectors.length > 0 && <div className="view-selectors">{selectors.map(variable => <Selector key={variable.name} app={app} variable={variable} value={used(variable.name)} onChange={value => set(variable.name, value)} />)}</div>}
    <FirstAction />
    <Blocks blocks={view.blocks.map(b => mapBlockTexts(b, text => interpolateSettings(text, key => {
      const setting = app.spec.settings?.find(s => s.key === key);
      return setting ? formatSetting(setting, settingValue(app.settings?.values, key), locale, app.members) : '—';
    })))} base="" shared={shared} />
  </>;
}

function Blocks({ blocks, base, shared }: { blocks: Block[]; base: string; shared: Shared }) {
  return <div className="view-blocks">{layoutRows(blocks, base).map((row, index) => <div className="block-row" key={index}>{row.map(placed => <div key={placed.path} className={`block-cell ${widthClass(placed.width)}`}><BlockView block={placed.block} path={placed.path} shared={shared} /></div>)}</div>)}</div>;
}
function BlockView({ block, path, shared }: { block: Block; path: string; shared: Shared }) {
  if (isData(block)) return <DataBlockView view={shared.view} block={block} path={path} values={shared.values} fab={path === shared.fabPath} onResolved={shared.onResolved} onSelect={shared.onSelect} />;
  if (block.type === 'control') return <ControlBlockView block={block} path={path} shared={shared} />;
  const numbers = { path, viewKey: shared.view.key, values: shared.values, onResolved: shared.onResolved };
  if (block.type === 'metric') return <MetricBlockView block={block} {...numbers} />;
  if (block.type === 'chart') return <ChartBlockView block={block} {...numbers} />;
  if (block.type === 'heatmap') return <HeatmapBlockView block={block} {...numbers} />;
  return <StructureBlock block={block} path={path} shared={shared} />;
}
/** heading, text and section. The server is asked only when the Block's presentation depends on an expression. */
function StructureBlock({ block, path, shared }: { block: HeadingBlock | TextBlock | SectionBlock; path: string; shared: Shared }) {
  const { app } = useRuntime(), dynamic = block.visibleWhen !== undefined || Array.isArray(block.emphasis);
  const query = useBlock(app, shared.view.key, path, shared.values, {}, dynamic), out = query.data?.pages[0];
  useEffect(() => { if (out && !query.isPlaceholderData) shared.onResolved(out.variables); }, [out, query.isPlaceholderData]);
  if (dynamic && query.error) return <QueryFailure error={query.error} retry={() => void query.refetch()} />;
  const shown: Shown | undefined = dynamic ? out?.block : { visible: true, emphasis: typeof block.emphasis === 'string' ? block.emphasis : 'neutral' };
  if (!shown?.visible) return null;
  const tone = emphasisClass(shown.emphasis);
  if (block.type === 'heading') return <h3 className={`block-heading ${tone}`}>{block.text}<EmphasisLabels labels={shown.labels} /></h3>;
  if (block.type === 'text') return <p className={`block-text ${tone}`}>{block.text}<EmphasisLabels labels={shown.labels} /></p>;
  return <section className={`block-section ${tone}`} aria-label={block.label}><h3 className="section-label">{block.label}</h3><EmphasisLabels labels={shown.labels} /><Blocks blocks={block.blocks} base={path} shared={shared} /></section>;
}
/** A stand-alone Control: on the Record a `record` variable holds, or on none. */
function ControlBlockView({ block, path, shared }: { block: ControlBlock; path: string; shared: Shared }) {
  const { app } = useRuntime(), [error, setError] = useState<unknown>();
  const query = useBlock(app, shared.view.key, path, shared.values), out = query.data?.pages[0];
  useEffect(() => { if (out && !query.isPlaceholderData) shared.onResolved(out.variables); }, [out, query.isPlaceholderData]);
  const entity = app.expanded.spec.entities.find(candidate => candidate.key === block.entity);
  if (query.error) return <QueryFailure error={query.error} retry={() => void query.refetch()} />;
  if (!out || !entity || !out.block.visible) return null;
  const action = 'on' in block && block.on ? entity.actions?.find(candidate => Object.values(block.on as Record<string, string>).includes(candidate.key)) : undefined;
  const caption = block.control === 'button' || block.control === 'progress' ? undefined : block.label ?? ('field' in block && block.field ? entity.fields.find(field => field.key === block.field)?.label : undefined) ?? action?.label;
  return <div className={`control-block${block.control === 'button' ? ' plain' : ''}`} inert={query.isPlaceholderData}>{caption && <span className="control-block-label" aria-hidden="true">{caption}</span>}
    <ControlView scope={{ app, entity, view: shared.view, variables: out.variables, can: out.can, record: out.control?.record }} control={block} shown={out.block} recordId={out.control?.recordId} editable={out.control?.editable ?? false} needsRecord={block.record !== undefined} report={setError} />
    <ErrorNotice error={error} /></div>;
}
