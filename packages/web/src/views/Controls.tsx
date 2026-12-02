import { useState } from 'react';
import { useLocation } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import type { Action, Control } from '@boglya/app-spec/types';
import { Rating } from '../fields/Rating';
import { recordUndo, useWriteIntent, movedMessage, type RecordWrite } from '../writes';
import { useAnnounce } from '../announce';
import { t } from '../i18n';
import { ICONS, Icon } from '../icons';
import type { App, StoredEntity, StoredView, RecordOut } from '../runtime';
import { emphasisClass, type BlockOut, type Shown } from './model';
import { useActionRunner } from './useActionRunner';
import { CheckIcon, MinusIcon, PlusIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';

/** What a Control needs from the Block it stands in: the Entity whose Actions it runs, the View Variable values the server used, and what this person's role allows. */
export type Scope = { record?: RecordOut; app: App; entity: StoredEntity; view: StoredView; variables: BlockOut['variables']; can: BlockOut['can'];
  /** In a row of a data Block: after a change of these Fields of the Record, whether the Record is no longer among the Block's rows. */
  left?(recordId: string, fields: string[]): Promise<boolean> };
const number = (value: unknown) => typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : 0;
/**
 * A Control as the Spec declares it. The state is the server's; an event is applied optimistically, run through the server and the state is read again.
 * An event this person may not run is not offered. `needsRecord`: the Control works on a selected Record and none is selected.
 */
export function ControlView({ scope, control, shown, recordId, editable, title, needsRecord = false, report }: { scope: Scope; control: Control; shown: Shown; recordId?: string | null; editable: boolean; title?: string; needsRecord?: boolean; report(error: unknown): void }) {
  const { app, entity } = scope;
  const announce = useAnnounce(), queries = useQueryClient(), { pathname } = useLocation();
  const [busy, setBusy] = useState(false), [pending, setPending] = useState<boolean | number>();
  const write = useWriteIntent(undefined, true);
  const bound = 'field' in control && control.field ? entity.fields.find(field => field.key === control.field) : undefined;
  const actionOf = (event: string): Action | undefined => { const key = 'on' in control && control.on ? (control.on as Record<string, string | undefined>)[event] : undefined; return key ? entity.actions?.find(action => action.key === key) : undefined; };
  const actions = useActionRunner(scope, recordId, editable, title, report);
  const available = (event: string) => {
    if (needsRecord && !recordId) return false;
    if (bound) return editable && !!recordId;
    const action = actionOf(event);
    return actions.available(action);
  };
  const refresh = () => Promise.all([queries.invalidateQueries({ queryKey: ['records', app.appId] }), queries.invalidateQueries({ queryKey: ['record'] })]);
  async function fire(event: string, optimistic?: boolean | number) {
    if (busy) return;
    setBusy(true); setPending(optimistic); report(undefined);
    const operated = document.activeElement;
    // A Record that leaves the Block under the filter that applies says so, with the same Undo; focus moves to the View's heading when its row is gone.
    const gone = async (fields: string[]) => !!recordId && fields.length > 0 && await scope.left?.(recordId, fields) === true;
    const refocus = () => { if (operated && !operated.isConnected) (document.querySelector<HTMLElement>('[data-view-heading]') ?? document.getElementById('main'))?.focus(); };
    try {
      if (bound) {
        const recurring = entity.fields.find(f => f.type === 'recurrence');
        const ifValues = bound.key === entity.completedBy && recurring?.type === 'recurrence' && scope.record ? { [bound.key]: scope.record.values[bound.key] ?? null, [recurring.of]: scope.record.values[recurring.of] ?? null } : undefined;
        const patch = control.control === 'counter' ? { op: 'increment', field: bound.key, by: event === 'increment' ? 1 : -1 } : { values: { [bound.key]: optimistic }, ...(ifValues && { ifValues }) };
        const out = await write<RecordWrite>(`/api/apps/${app.appId}/records/${recordId}`, { method: 'PATCH', body: JSON.stringify(patch) }, `${bound.key}/${event}`);
        await refresh();
        const left = await gone([bound.key, ...(out.recurrence ? [out.recurrence.field] : [])]);
        announce(movedMessage(out.recurrence, app.expanded.spec.timezone) ?? (left ? t('view.left', { title: title ?? '' }) : t('saved')), out.undo ? { label: t('undo'), scope: pathname, exact: true, duration: 8000, done: t('undone'), run: recordUndo(app.appId, recordId!, out.undo, refresh) } : undefined);
        if (left) refocus();
      } else {
        const action = actionOf(event);
        if (action) await actions.run(action);
      }
    } catch (cause) { await refresh().catch(() => {}); report(cause); } finally { setBusy(false); setPending(undefined); }
  }
  const named = (base: string) => title ? `${base}: ${title}` : base;
  const emphasis = emphasisClass(shown.emphasis);
  if (control.control === 'rating') {
    const base = control.label ?? bound?.label ?? t('rating.name');
    return <span className={`control rating ${emphasis}`}>
      {title !== undefined && <span className="control-caption" aria-hidden="true">{base}</span>}
      <Rating value={pending ?? shown.state} label={named(base)} disabled={busy} onChange={available('rate') ? value => void fire('rate', value) : undefined} />
    </span>;
  }
  if (control.control === 'check' || control.control === 'switch') {
    const check = control.control === 'check', on = pending !== undefined ? pending === true : shown.state === true;
    const [turnOn, turnOff] = check ? ['check', 'uncheck'] : ['on', 'off'], event = on ? turnOff : turnOn;
    const name = named(control.label ?? bound?.label ?? actionOf(turnOn)?.label ?? actionOf(turnOff)?.label ?? t('control.name'));
    const caption = title !== undefined ? control.label ?? (!check ? bound?.label ?? actionOf(turnOn)?.label ?? actionOf(turnOff)?.label : undefined) : undefined;
    const captionText = caption && <span className="control-caption" aria-hidden="true">{caption}</span>;
    if (busy || available(event)) return <span className={`control ${emphasis}`}>{captionText}<Checkbox round={check} toggle={!check} aria-label={name} checked={on} disabled={busy} onCheckedChange={() => void fire(event, !on)} /></span>;
    // No event to offer: the state is shown, not operated. A switch reads as text, a check as its mark.
    return check ? <span className={`control static-check ${emphasis}`} role="img" aria-label={`${name}: ${t(on ? 'yes' : 'no')}`} data-on={on || undefined}>{captionText}<span aria-hidden="true">{on && <CheckIcon strokeWidth={3} />}</span></span>
      : <span className={`control ${emphasis}`}>{captionText}<span className="sr-only">{name}: </span><Badge variant={on ? 'default' : 'outline'}>{t(on ? 'yes' : 'no')}</Badge></span>;
  }
  if (control.control === 'counter') {
    const value = typeof pending === 'number' ? pending : number(shown.state), target = shown.target === undefined || shown.target === null ? undefined : number(shown.target);
    const limits = bound as { min?: number; max?: number } | undefined, less = actionOf('decrement'), more = actionOf('increment');
    const base = control.label ?? bound?.label ?? more?.label ?? t('control.name');
    return <span className={`control counter ${emphasis}`} role="group" aria-label={named(base)}>
      {title !== undefined && <span className="control-caption" aria-hidden="true">{base}</span>}
      {available('decrement') && <Button variant="tonal" size="icon-sm" disabled={busy || (limits?.min !== undefined && value - 1 < limits.min)} aria-label={named(less?.label ?? t('counter.less', { label: base }))} onClick={() => void fire('decrement', value - 1)}><MinusIcon aria-hidden="true" /></Button>}
      <span className="counter-value">{value}{target !== undefined && <span className="counter-target"> / {target}</span>}</span>
      {available('increment') && <Button variant="tonal" size="icon-sm" disabled={busy || (limits?.max !== undefined && value + 1 > limits.max)} aria-label={named(more?.label ?? t('counter.more', { label: base }))} onClick={() => void fire('increment', value + 1)}><PlusIcon aria-hidden="true" /></Button>}
    </span>;
  }
  if (control.control === 'button') {
    const action = actionOf('press'), text = control.label ?? action?.label ?? '';
    if (!action || !(busy || available('press'))) return null;
    return <span className={`control ${emphasis}`}><Button variant="tonal" size="sm" disabled={busy} aria-label={title ? named(text) : undefined} onClick={() => void fire('press')}>{control.icon && Object.hasOwn(ICONS, control.icon) && <Icon name={control.icon as keyof typeof ICONS} />}{text}</Button></span>;
  }
  const value = number(shown.state), target = number(shown.target), ratio = target > 0 ? Math.min(1, Math.max(0, value / target)) : 0, text = `${value} / ${target}`;
  // A progress that shows exactly one Field takes that Field's label, so the number says what it counts ("This week 3 / 7").
  const label = control.label ?? (control.state && 'field' in control.state ? entity.fields.find(field => field.key === (control.state as { field: string }).field)?.label : undefined);
  const name = named(label ?? t('progress.name'));
  // The only inline style: a length computed from two numbers the server evaluated, never text from the App Spec.
  return <span className={`control progress ${emphasis}`} data-complete={ratio >= 1 || undefined}>{label && <span className="progress-label">{label}</span>}
    {control.shape === 'ring'
      ? <svg className="progress-ring" viewBox="0 0 36 36" role="progressbar" aria-label={name} aria-valuemin={0} aria-valuemax={target} aria-valuenow={Math.min(value, target)} aria-valuetext={text}><circle className="progress-ring-track" cx="18" cy="18" r="15" /><circle className="progress-ring-fill" cx="18" cy="18" r="15" pathLength={100} strokeDasharray={`${ratio * 100} 100`} /></svg>
      : <span className="progress-track" role="progressbar" aria-label={name} aria-valuemin={0} aria-valuemax={target} aria-valuenow={Math.min(value, target)} aria-valuetext={text}><span className="progress-fill" style={{ width: `${ratio * 100}%` }} /></span>}
    <span className="progress-text" aria-hidden="true">{text}</span></span>;
}
