import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { errorMessage, t } from './i18n';
import { XIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
/** `exact` ends the offer on any navigation away from `scope`, not only out of its subtree; `duration` is the visible time in ms; `done` is announced after `run` (default: "Restored"). */
type Action = { label: string; scope: string; run(): Promise<void>; exact?: boolean; duration?: number; done?: string };
/** One persistent live region; only confirmed mutations receive recovery actions. */
const ClearRecovery = createContext<() => void>(() => {});
const Announce = createContext<(message: string, action?: Action) => void>(() => {});
export function AnnouncerProvider({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState<{ text: string; n: number; action?: Action }>({ text: '', n: 0 });
  const [paused, setPaused] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<unknown>();
  const { pathname } = useLocation();
  const announce = useCallback((text: string, action?: Action) => { setError(undefined); if (!text) setPaused(false); setMessage(current => ({ text, n: current.n + 1, action })); }, []);
  const clearRecovery = useCallback(() => setMessage(current => current.action ? { text: '', n: current.n + 1 } : current), []);
  useEffect(() => { if (message.action && !(pathname === message.action.scope || (!message.action.exact && pathname.startsWith(`${message.action.scope}/`)))) setMessage(current => ({ ...current, text: '', action: undefined })); }, [pathname, message.action]);
  useEffect(() => {
    if (!message.text || paused || busy) return;
    const timer = setTimeout(() => setMessage(current => ({ ...current, text: '', action: undefined })), message.action?.duration ?? 10000);
    return () => clearTimeout(timer);
  }, [message.n, message.text, paused, busy]);
  async function act() {
    if (busy || !message.action) return;
    setBusy(true); setError(undefined);
    try { await message.action.run(); announce(message.action.done ?? t('restored')); }
    catch (cause) { setError(cause); }
    finally { setBusy(false); }
  }
  return <Announce.Provider value={announce}><ClearRecovery.Provider value={clearRecovery}>{children}</ClearRecovery.Provider>
    <div className="sr-only" aria-live="polite" aria-atomic="true" data-testid="announcer"><span key={message.n}>{message.text}</span></div>
    {message.text && <div className="snackbar" role="region" aria-label={t('feedback')} onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)} onFocus={() => setPaused(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setPaused(false); }}>
      <span>{message.text}</span>{message.action && <Button variant="ghost" size="sm" className="snackbar-action" disabled={busy} onClick={() => void act()}>{busy ? t('working') : message.action.label}</Button>}
      <Button variant="quiet" size="icon-sm" aria-label={t('close')} disabled={busy} onClick={() => announce('')}><XIcon aria-hidden="true" /></Button>
      {error !== undefined && <p role="alert">{errorMessage(error)}</p>}
    </div>}
  </Announce.Provider>;
}
export const useAnnounce = () => useContext(Announce);

export const useClearRecovery = () => useContext(ClearRecovery);
