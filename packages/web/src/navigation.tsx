import { createContext, useCallback, useContext, useEffect, useId, useRef, useReducer, type ReactNode } from 'react';
import { useBlocker } from 'react-router';
import { Sheet } from './Sheet';
import { t } from './i18n';
import { Button } from '@/components/ui/button';

type Draft = { dirty: boolean; busy: boolean; discard?(): void; continuation?(path: string, state: unknown): boolean };
const Drafts = createContext<(id: string, state?: Draft) => void>(() => {});
export function DraftProvider({ children }: { children: ReactNode }) {
  const drafts = useRef(new Map<string, Draft>());
  const [, update] = useReducer((value: number) => value + 1, 0);
  const register = useCallback((id: string, state?: Draft) => { if (state) drafts.current.set(id, state); else drafts.current.delete(id); update(); }, []);
  const blocker = useBlocker(({ nextLocation }) => [...drafts.current.values()].some(draft => draft.busy || (draft.dirty && !draft.continuation?.(nextLocation.pathname, nextLocation.state))));
  const busy = [...drafts.current.values()].some(draft => draft.busy);
  return <Drafts.Provider value={register}>{children}<Sheet title={t('leave.title')} open={blocker.state === 'blocked'} onClose={() => blocker.state === 'blocked' && blocker.reset()}>
    <p>{t(busy ? 'leave.pending' : 'leave.description')}</p>
    <div className="sheet-actions"><Button onClick={() => blocker.state === 'blocked' && blocker.reset()}>{t('leave.stay')}</Button><Button variant="tonal" disabled={busy} onClick={() => { if (blocker.state === 'blocked') { for (const draft of drafts.current.values()) draft.discard?.(); drafts.current.clear(); blocker.proceed(); } }}>{t('leave.discard')}</Button></div>
  </Sheet></Drafts.Provider>;
}

/** A completion clears the blocker synchronously before success navigation. */
export function useDraft(dirty: boolean, busy = false, discard?: () => void, continuation?: Draft['continuation']) {
  const register = useContext(Drafts), id = useId();
  const continuationRef = useRef(continuation); continuationRef.current = continuation;
  const discardRef = useRef(discard); discardRef.current = discard;
  useEffect(() => { register(id, { dirty, busy, discard: () => discardRef.current?.(), continuation: (path, state) => continuationRef.current?.(path, state) ?? false }); return () => register(id); }, [register, id, dirty, busy]);
  useEffect(() => {
    if (!dirty && !busy) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, busy]);
  return useCallback(() => register(id), [register, id]);
}
