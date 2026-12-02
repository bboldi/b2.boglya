import { useRef } from 'react';
import { api, ApiError } from './api';
import { readIntent, writeIntent, type WriteIntent } from './drafts';
import { formatDate } from './format';
import { currentLocale, t } from './i18n';
import type { RecordOut } from './runtime';

export type RecordUndo = { revision: number; specSeq: number };
export type RecurrenceEffect = { field: string; previousDate: string; nextDate: string | null };
export const movedMessage = (effect: RecurrenceEffect | undefined, timezone?: string) => effect?.nextDate ? t('recurrence.moved', { date: formatDate(effect.nextDate, effect.nextDate.includes('T') ? 'dateTime' : 'date', currentLocale(), timezone) }) : undefined;
export type RecordWrite = (RecordOut | { id: string; presentation: { available: false; code: 'EVALUATION_BUDGET_EXCEEDED'; message: string } }) & { undo: RecordUndo | null; recurrence?: RecurrenceEffect };

/** Uncertain completions freeze their key and payload through live refreshes; confirmed results start the next intent. */
export function useWriteIntent(draft?: string, freezeUncertain = false) {
  const pending = useRef<WriteIntent | undefined>(undefined);
  return async function write<T>(path: string, init: RequestInit, operation?: string): Promise<T> {
    const method = init.method ?? 'POST', body = String(init.body ?? ''), previous = draft ? readIntent(draft) : pending.current;
    const intent = previous?.path === path && previous.method === method && previous.operation === operation && (previous.body === body || freezeUncertain) ? previous : { path, method, body, key: crypto.randomUUID(), ...(operation && { operation }) };
    const keep = (value?: WriteIntent) => { pending.current = value; if (draft) writeIntent(draft, value); };
    keep(intent);
    const headers = new Headers(init.headers); headers.set('Idempotency-Key', intent.key);
    try {
      const result = await api<T>(path, { ...init, body: intent.body, headers });
      keep();
      return result;
    } catch (cause) {
      // A definite rejection permits a corrected request; an uncertain result retains the exact completion intent.
      if (freezeUncertain && cause instanceof ApiError && !['NETWORK_ERROR', 'INTERNAL_ERROR'].includes(cause.code)) keep();
      throw cause;
    }
  };
}

/** The token names the server's actual edit, including its previous value; the phone never reconstructs it. */
export function recordUndo(appId: string, recordId: string, undo: RecordUndo, refresh: () => Promise<unknown>) {
  const key = crypto.randomUUID();
  return async () => {
    try { await api(`/api/apps/${appId}/records/${recordId}/undo`, { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(undo) }); }
    catch (cause) {
      await refresh();
      if (cause instanceof ApiError && cause.code === 'CONFLICT') {
        const expired = (cause.details as { reason?: string } | undefined)?.reason === 'expired-or-spec';
        throw new ApiError('CLIENT_VALIDATION', t(expired ? 'undo.conflict' : 'undo.changed'));
      }
      throw cause;
    }
    await refresh();
  };
}
