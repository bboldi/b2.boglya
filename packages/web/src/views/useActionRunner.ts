import { useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import type { Action } from '@boglya/app-spec/types';
import { api, ApiError } from '../api';
import { useWriteIntent, movedMessage } from '../writes';
import { useAnnounce } from '../announce';
import { t } from '../i18n';
import type { Scope } from './Controls';
import type { ActionOut } from './model';
import { writtenFields } from './refine';
import { knownOf, originParams, readVariables, viewPath } from './variables';

/** Undefined until every View Variable the Action requires has a value. */
export function actionContext(action: Action, variables: Scope['variables']) {
  const context: Record<string, unknown> = {};
  for (const need of action.needs ?? []) {
    const value = variables[need.name];
    if (value === null || value === undefined || value === '') return undefined;
    context[need.name] = value;
  }
  return context;
}
const lifetime = (expiresAt: string) => { const left = Date.parse(expiresAt) - Date.now(); return Number.isFinite(left) ? Math.min(60_000, Math.max(5_000, left)) : 60_000; };

/** Shared by button Controls, revealed swipe buttons, full swipe and the visible row menu. */
export function useActionRunner(scope: Scope, recordId: string | null | undefined, editable: boolean, title: string | undefined, report: (error: unknown) => void) {
  const { app, entity, view } = scope;
  const announce = useAnnounce(), navigate = useNavigate(), queries = useQueryClient(), { pathname, search } = useLocation();
  const write = useWriteIntent(undefined, true), running = useRef(false), [busy, setBusy] = useState(false);
  const available = (action: Action | undefined): action is Action => !!action && scope.can.actions[action.key] === true && (!recordId || editable) && actionContext(action, scope.variables) !== undefined;
  const refresh = () => Promise.all([queries.invalidateQueries({ queryKey: ['records', app.appId] }), queries.invalidateQueries({ queryKey: ['record'] })]);
  async function run(action: Action) {
    if (running.current || !available(action)) return false;
    running.current = true; setBusy(true); report(undefined);
    const operated = document.activeElement;
    const gone = async (fields: string[]) => !!recordId && fields.length > 0 && await scope.left?.(recordId, fields) === true;
    const refocus = () => { if (operated && !operated.isConnected) (document.querySelector<HTMLElement>('[data-view-heading]') ?? document.getElementById('main'))?.focus(); };
    try {
      const recurring = entity.fields.find(f => f.type === 'recurrence');
      const ifValues = recurring?.type === 'recurrence' && scope.record && entity.completedBy ? { [entity.completedBy]: scope.record.values[entity.completedBy] ?? null, [recurring.of]: scope.record.values[recurring.of] ?? null } : undefined;
      const out = await write<ActionOut>(`/api/apps/${app.appId}/actions/run`, { method: 'POST', body: JSON.stringify({ entity: entity.key, action: action.key, ...(ifValues && { ifValues }), ...(recordId && { recordId }), ...(action.needs?.length && { context: actionContext(action, scope.variables) }) }) }, action.key);
      await refresh();
      const receipt = out.receipt, unavailable = out.presentation?.available === false;
      const left = !unavailable && !out.trashed.includes(recordId ?? '') && await gone([...writtenFields(action, entity.key), ...(out.recurrence ? [out.recurrence.field] : [])]);
      announce(movedMessage(out.recurrence, app.expanded.spec.timezone) ?? (unavailable ? t('action.presentationUnavailable') : left ? t('view.left', { title: title ?? '' }) : title ? `${action.label}: ${title}` : action.label), receipt ? { label: t('undo'), scope: pathname, exact: true, duration: lifetime(receipt.expiresAt), done: t('undone'), run: async () => {
        try { await api(`/api/apps/${app.appId}/actions/undo`, { method: 'POST', body: JSON.stringify({ receipt: receipt.id }) }); }
        catch (cause) { await refresh(); throw cause instanceof ApiError && cause.code === 'CONFLICT' ? new ApiError('CLIENT_VALIDATION', t('undo.conflict')) : cause; }
        await refresh();
      } } : undefined);
      if (left) refocus();
      const target = out.instruction && 'navigate' in out.instruction ? app.expanded.spec.views?.find(candidate => candidate.key === (out.instruction as { navigate: string }).navigate) : undefined;
      if (out.instruction && 'open' in out.instruction) {
        const params = new URLSearchParams(search), known = knownOf(app);
        const origin = originParams(view, readVariables(view.variables ?? [], params, known), known.refine?.(view, params));
        navigate(`/a/${app.slug}/r/${out.instruction.recordId}?${new URLSearchParams({ ...origin, ...(out.instruction.open === 'form' && { edit: '1' }) })}`);
      }
      else if (target) navigate(viewPath(app.slug, target));
      return true;
    } catch (cause) { await refresh().catch(() => {}); report(cause); return false; }
    finally { running.current = false; setBusy(false); }
  }
  return { available, run, busy };
}
