import { useEffect, useState } from 'react';
import type { App } from '../runtime';

/** A search text and the same text a quarter of a second after the last keystroke; at most 100 characters. */
export function useSearch(initial = '') {
  const [text, setText] = useState(initial), [query, setQuery] = useState(initial);
  useEffect(() => setText(initial), [initial]);
  useEffect(() => { const timer = setTimeout(() => setQuery(text), 250); return () => clearTimeout(timer); }, [text]);
  return { text, query, setText: (value: string) => setText(value.slice(0, 100)) };
}

/** Where a form that was opened to add the target of a Relation returns to: the form it came from. The origin is never echoed: every part is checked against this App. */
export function relationReturnPath(app: App, origin: unknown): string | undefined {
  if (!origin || typeof origin !== 'object' || !('appId' in origin) || origin.appId !== app.appId || !('entity' in origin) || !app.expanded.spec.entities.some(entity => entity.key === origin.entity)) return undefined;
  const params = new URLSearchParams();
  if ('from' in origin && typeof origin.from === 'string' && app.expanded.spec.views?.some(view => view.key === origin.from)) {
    // The View the first form came from, with its state; returnPath parses `fv` again when that form returns.
    params.set('from', origin.from);
    if ('fv' in origin && typeof origin.fv === 'string' && origin.fv.length <= 2000) params.set('fv', origin.fv);
  }
  if ('prefill' in origin && typeof origin.prefill === 'string' && /^[a-z][a-z0-9_]{0,39}:r_[0-9a-z]{16}$/.test(origin.prefill)) params.set('prefill', origin.prefill);
  if ('source' in origin && typeof origin.source === 'string' && origin.source.length <= 16000) params.set('source', origin.source);
  if ('day' in origin && typeof origin.day === 'string' && /^[a-z][a-z0-9_]{0,39}:\d{4}-\d{2}-\d{2}$/.test(origin.day)) params.set('day', origin.day);
  return `/a/${app.slug}/new/${origin.entity}${params.size ? `?${params}` : ''}`;
}
