import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { DownloadIcon } from 'lucide-react';
import { t } from '../i18n';
import { documentAppSlug, installState, isIos, isIosSafari, isStandalone, loadSuggestion, promptInstall, saveSuggestion, suggestInstall, useAppMode, useInstallPrompt, wasInstalled, withDismissal, withSnooze, withVisit, type InstallState, type Suggestion } from '../install';
import type { App } from '../runtime';
import { Sheet } from '../Sheet';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';

const RELOAD_MARK = 'install';
type Outcome = 'hidden' | 'reload' | 'accepted' | 'dismissed' | 'instructions';
type Flow = { state: InstallState; done: boolean; start(): Promise<Outcome> };
const FlowContext = createContext<Flow | null>(null);
/** "Install this App", shared by App Settings, the App's menu and the suggestion card. Null outside an App. */
export const useInstallFlow = () => useContext(FlowContext);

/**
 * The install flow of one App: the browser's own dialog where there is one (Chrome, Edge, Android), else the steps
 * (Share › Add to Home Screen on iOS). The page must have been loaded as this App's page, as only that HTML links its
 * manifest; when it was not, starting reloads the current page with a mark, and the steps open after the load.
 */
export function InstallFlow({ app, children }: { app: App; children: ReactNode }) {
  const appMode = useAppMode(), prompt = useInstallPrompt(), [params, setParams] = useSearchParams(), location = useLocation();
  const state = installState({ slug: app.slug, appMode, documentSlug: documentAppSlug(), prompt: !!prompt });
  const [open, setOpen] = useState(false), [done, setDone] = useState(wasInstalled);
  const reloaded = params.has(RELOAD_MARK);
  useEffect(() => {
    if (!reloaded) return;
    setParams(next => { next.delete(RELOAD_MARK); return next; }, { replace: true });
    if (state === 'instructions') setOpen(true);
  }, [reloaded]); // Once, right after the load.
  async function start(): Promise<Outcome> {
    if (state === 'hidden') return 'hidden';
    if (state === 'reload') {
      const search = new URLSearchParams(location.search); search.set(RELOAD_MARK, '1');
      window.location.assign(`${location.pathname}?${search}`);
      return 'reload';
    }
    if (state === 'prompt') { const accepted = await promptInstall(); if (accepted) setDone(true); return accepted ? 'accepted' : 'dismissed'; }
    setOpen(true);
    return 'instructions';
  }
  return <FlowContext.Provider value={{ state, done, start }}>
    {children}
    <Sheet title={t('install.dialogTitle', { name: app.name })} open={open} onClose={() => setOpen(false)}>
      <div className="form-stack">
        <p>{isIos() ? t('install.ios') : t('install.other')}</p>
        <p className="muted">{t('install.installed', { name: app.name })}</p>
        <div className="sheet-actions"><Button type="button" onClick={() => setOpen(false)}>{t('close')}</Button></div>
      </div>
    </Sheet>
  </FlowContext.Provider>;
}

/** The App Settings panel. Hidden inside the installed App itself. */
export function InstallApp({ app }: { app: App }) {
  const flow = useInstallFlow();
  if (!flow || flow.state === 'hidden') return null;
  return <section className="panel" aria-labelledby="install-title"><div className="panel-body">
    <h3 id="install-title">{t('install.title')}</h3>
    <p className="muted">{t('install.note')}</p>
    {flow.done ? <Notice variant="success" role="status">{t('install.done', { name: app.name })}</Notice>
      : <Button variant="tonal" size="sm" className="self-start" data-install-state={flow.state} onClick={() => void flow.start()}><DownloadIcon aria-hidden="true" />{t('install.button')}</Button>}
  </div></section>;
}

/** True when a form or a dialog has the person's attention: then the suggestion waits. */
function busyWithForm(): boolean {
  if (document.querySelector('dialog[open]')) return true;
  return !!document.activeElement?.closest('input, textarea, select, [contenteditable="true"], form');
}

/**
 * The install suggestion (rules in `suggestInstall`, docs/install.md): a card at the top of the App's Views, in the page
 * flow, so it never covers the add button or the undo bar. It does not take focus when it appears; after "Not now" focus
 * moves to the View's heading.
 */
export function InstallSuggestion({ app, onView }: { app: App; onView: boolean }) {
  const flow = useInstallFlow(), { pathname, search } = useLocation();
  // Each opening of the App counts its day once (StrictMode's second call finds the day already counted).
  const [suggestion, setSuggestion] = useState<Suggestion | null>(() => {
    const loaded = loadSuggestion(app.appId);
    if (!loaded) return null;
    const visited = withVisit(loaded, new Date());
    if (visited !== loaded) saveSuggestion(app.appId, visited);
    return visited;
  });
  const [formOpen, setFormOpen] = useState(true), [gone, setGone] = useState(false);
  const card = useRef<HTMLElement>(null);
  // Right after a reload for the install steps, the steps' dialog is about to open: no card behind it.
  useEffect(() => { setFormOpen(!onView || busyWithForm() || new URLSearchParams(search).has(RELOAD_MARK)); }, [onView, pathname]);
  if (!flow || gone) return null;
  const show = suggestInstall({ suggestion, now: new Date(), state: flow.state, iosSafari: isIosSafari(), standalone: isStandalone(), formOpen: formOpen || !onView });
  if (!show || !suggestion) return null;
  const update = (next: Suggestion) => { saveSuggestion(app.appId, next); setSuggestion(next); };
  function later() {
    const hadFocus = card.current?.contains(document.activeElement);
    update(withDismissal(suggestion!, new Date())); setGone(true);
    if (hadFocus) (document.querySelector<HTMLElement>('[data-view-heading]') ?? document.getElementById('main'))?.focus();
  }
  async function install() {
    setGone(true);
    // Showing the steps (iOS, possibly after loading the App's page) is as far as a page can go, and it cannot tell
    // whether they were followed: the suggestion rests for SNOOZE_DAYS, without counting as "Not now". A refused
    // browser dialog counts as "Not now".
    if (flow!.state !== 'prompt') update(withSnooze(suggestion!, new Date()));
    const outcome = await flow!.start();
    if (outcome === 'accepted') update({ ...suggestion!, installed: true });
    else if (outcome === 'dismissed') update(withDismissal(suggestion!, new Date()));
  }
  return <section ref={card} className="banner install-suggestion" aria-labelledby="install-suggestion-title">
    <span className="banner-icon" aria-hidden="true"><DownloadIcon className="size-5" /></span>
    <div className="banner-text"><h2 id="install-suggestion-title">{t('install.suggestTitle', { name: app.name })}</h2><p>{t('install.suggestNote')}</p></div>
    <div className="actions">
      <Button variant="quiet" size="sm" className="text-inherit" onClick={later}>{t('install.suggestLater')}</Button>
      <Button size="sm" onClick={() => void install()}>{t('install.suggestInstall')}</Button>
    </div>
  </section>;
}
