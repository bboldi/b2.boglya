import { AppSettingValues } from './AppSettingValues';
import { AppExport } from './AppArchive';
import { ReminderSettings } from './ReminderSettings';
import { AppNotifications } from './Notifications';
import { InstallApp } from './InstallApp';
import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Color } from '@boglya/app-spec/types';
import { api, ApiError } from '../api';
import { t, type TranslationKey } from '../i18n';
import type { App, AppSummary } from '../runtime';
import { AppIcon, TILE } from '../AppIcon';
import { ICONS } from '../icons';
import { ErrorNotice } from './Feedback';
import { Link, useNavigate } from 'react-router';
import { Sheet } from '../Sheet';
import { CopyIcon, Trash2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { Textarea } from '@/components/ui/textarea';
import { HOME } from '../paths';
import { setAppTheme, useAppTheme, useTheme } from '../appearance';
import { ThemeOptions } from './ThemeOptions';
import { resolveNavigation, setAppNavigation, useAppNavigation, type NavigationMode } from '../navigation-mode';
import { NativeSelect } from '@/components/ui/native-select';

const COLORS = Object.keys(TILE) as Color[];
const ICON_NAMES = Object.keys(ICONS).sort();
type Draft = { name: string; description: string; icon: string; accentColor: string };
const draftOf = (app: App): Draft => ({ name: app.spec.name, description: app.spec.description ?? '', icon: app.spec.icon ?? '', accentColor: app.spec.accentColor ?? '' });

export function AppSettings({ app, summary }: { app: App; summary: AppSummary }) {
  const canEdit = app.role === 'owner' || app.role === 'editor';
  return <>
    <h2 className="screen-title">{t('settings.title')}</h2>
    {!!app.spec.settings?.length && <AppSettingValues app={app} />}
    <h3 className="section-title">{t('settings.general')}</h3>
    {canEdit && <Link className="text-link" to={`/a/${app.slug}/history`}>{t('history.title')}</Link>}
    {canEdit && <Details app={app} />}
    {canEdit && <ReminderSettings app={app} />}
    <AppTheme app={app} />
    <AppNavigation app={app} />
    <AppNotifications appId={app.appId} />
    <InstallApp app={app} />
    <Hide app={app} hidden={!!summary.hidden} />
    <SpecJson app={app} />
    <AppExport app={app} />
    {app.role === 'owner' && <DeleteApp app={app} />}
  </>;
}

/** Every role: this App's phone navigation on this device. */
function AppNavigation({ app }: { app: App }) {
  const own = useAppNavigation(app.appId), defaultMode = resolveNavigation(app.spec.navigation);
  return <section className="panel"><div className="panel-body"><Field>
    <FieldLabel htmlFor="app-navigation" label={t('nav.title')} />
    <NativeSelect id="app-navigation" value={own ?? ''} aria-describedby="app-navigation-help" onChange={event => setAppNavigation(app.appId, (event.target.value || undefined) as NavigationMode | undefined)}>
      <option value="">{t('nav.default', { mode: t(`nav.${defaultMode}`) })}</option>
      <option value="tabs">{t('nav.tabs')}</option><option value="menu">{t('nav.menu')}</option>
    </NativeSelect>
    <FieldDescription id="app-navigation-help">{t('nav.help')}</FieldDescription>
  </Field></div></section>;
}

/** Every role: this App's own theme on this device, or Boglya's. Nothing is stored on the server. */
function AppTheme({ app }: { app: App }) {
  const own = useAppTheme(app.appId), theme = useTheme();
  return <section className="panel" aria-labelledby="app-theme-title"><div className="panel-body">
    <h3 id="app-theme-title">{t('theme.app')}</h3>
    <p className="muted">{t('theme.appHelp')}</p>
    <ThemeOptions name="app-theme" legend={t('theme.title')} value={own} follow={theme} onChange={key => setAppTheme(app.appId, app.slug, key)} />
  </div></section>;
}

/** Owner only: moves the App to the App Trash after the person types its name, then returns Home with an offer to undo. */
function DeleteApp({ app }: { app: App }) {
  const queries = useQueryClient(), navigate = useNavigate();
  const [open, setOpen] = useState(false), [typed, setTyped] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<unknown>();
  const close = () => { setOpen(false); setTyped(''); setError(undefined); };
  async function remove(event: FormEvent) {
    event.preventDefault();
    if (typed !== app.name) return;
    setBusy(true); setError(undefined);
    try {
      await api(`/api/apps/${app.appId}`, { method: 'DELETE', body: JSON.stringify({ name: typed }) });
      // Home is a different PWA document. Carry the confirmed deletion through its load so its undo offer survives.
      setOpen(false); navigate(HOME, { state: { deletedApp: { appId: app.appId, name: app.name, expiresAt: Date.now() + 10000 } } });
      await Promise.all([queries.invalidateQueries({ queryKey: ['apps'] }), queries.invalidateQueries({ queryKey: ['app-trash'] })]);
      queries.removeQueries({ queryKey: ['app', app.appId] });
    } catch (cause) { setError(cause); setBusy(false); }
  }
  return <section className="panel" aria-labelledby="delete-app-title"><div className="panel-body">
    <h3 id="delete-app-title">{t('deleteApp')}</h3>
    <p className="muted">{t('deleteApp.note')}</p>
    <Button variant="danger" size="sm" className="self-start" onClick={() => setOpen(true)}><Trash2Icon aria-hidden="true" />{t('deleteApp')}</Button>
    <Sheet title={t('deleteApp.title', { name: app.name })} open={open} onClose={close} busy={busy}>
      <form className="form-stack" onSubmit={e => void remove(e)}>
        <p>{t('deleteApp.note')}</p>
        <Field><FieldLabel htmlFor="delete-app-name" label={t('deleteApp.label')} /><Input id="delete-app-name" autoComplete="off" spellCheck={false} value={typed} disabled={busy} onChange={e => setTyped(e.target.value)} aria-describedby="delete-app-help" /><FieldDescription id="delete-app-help">{t('deleteApp.help', { name: app.name })}</FieldDescription></Field>
        <ErrorNotice error={error} />
        <div className="sheet-actions"><Button type="button" variant="ghost" disabled={busy} onClick={close}>{t('cancel')}</Button><Button type="submit" variant="destructive" disabled={busy || typed !== app.name}>{t('deleteApp.confirm')}</Button></div>
      </form>
    </Sheet>
  </div></section>;
}

function Details({ app }: { app: App }) {
  const queries = useQueryClient();
  // Kept across refetches: a CONFLICT reload must not discard the user's edits.
  const [draft, setDraft] = useState(() => draftOf(app));
  const [busy, setBusy] = useState(false), [error, setError] = useState<unknown>(), [saved, setSaved] = useState(false);
  const conflict = error instanceof ApiError && error.code === 'CONFLICT';
  const set = (key: keyof Draft) => (e: { target: { value: string } }) => { setDraft(d => ({ ...d, [key]: e.target.value })); setSaved(false); };
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(undefined); setSaved(false);
    const { description: _d, icon: _i, accentColor: _a, ...rest } = app.spec;
    const spec = { ...rest, name: draft.name.trim(), ...(draft.description.trim() && { description: draft.description.trim() }), ...(draft.icon && { icon: draft.icon }), ...(draft.accentColor && { accentColor: draft.accentColor }) };
    try {
      await api(`/api/apps/${app.appId}`, { method: 'PUT', body: JSON.stringify({ baseSeq: app.seq, spec }) });
      await Promise.all([queries.invalidateQueries({ queryKey: ['app', app.appId] }), queries.invalidateQueries({ queryKey: ['apps'] })]);
      setSaved(true);
    } catch (cause) { setError(cause); } finally { setBusy(false); }
  }
  async function reload() { await queries.invalidateQueries({ queryKey: ['app', app.appId] }); setError(undefined); }
  return <form className="panel" onSubmit={e => void save(e)} aria-busy={busy}><div className="panel-body"><fieldset className="form-stack wide" disabled={busy}>
    <legend className="section-title">{t('settings.details')}</legend>
    <div className="flex items-center gap-4"><AppIcon name={draft.name || app.name} icon={draft.icon || undefined} accentColor={draft.accentColor || undefined} /><span className="hint">{t('settings.preview')}</span></div>
    <Field><FieldLabel htmlFor="app-name" label={t('name')} /><Input id="app-name" required maxLength={200} value={draft.name} onChange={set('name')} /></Field>
    <Field><FieldLabel htmlFor="app-description" label={t('settings.description')} /><Textarea id="app-description" maxLength={2000} value={draft.description} onChange={set('description')} /></Field>
    <fieldset className="appearance-options"><legend>{t('settings.icon')}</legend><div className="icon-grid">{['', ...ICON_NAMES].map(icon => <label key={icon} className="icon-option"><input type="radio" name="app-icon" value={icon} checked={draft.icon === icon} onChange={set('icon')} /><AppIcon name={draft.name || app.name} icon={icon || undefined} accentColor={draft.accentColor || undefined} size="sm" /><span>{icon ? icon.replaceAll('-', ' ') : t('settings.iconLetter')}</span></label>)}</div></fieldset>
    <fieldset className="appearance-options"><legend>{t('settings.color')}</legend><div className="color-grid">{['', ...COLORS].map(color => <label key={color} className="icon-option"><input type="radio" name="app-color" value={color} checked={draft.accentColor === color} onChange={set('accentColor')} /><AppIcon name={draft.name || app.name} icon={draft.icon || undefined} accentColor={color || undefined} size="sm" /><span>{color ? t(`color.${color}` as TranslationKey) : t('settings.colorDefault')}</span></label>)}</div></fieldset>
    <FieldDescription>{t('settings.slugKept', { slug: app.slug })}</FieldDescription>
    {conflict ? <Notice variant="warning" role="alert"><span>{t('settings.conflict')}</span><Button variant="outline" size="xs" onClick={() => void reload()}>{t('settings.reload')}</Button></Notice>
      : <ErrorNotice error={error} />}
    {saved && <Notice variant="success" role="status">{t('settings.saved')}</Notice>}
    <Button type="submit" className="self-start" disabled={conflict}>{t('save')}</Button>
  </fieldset></div></form>;
}

function Hide({ app, hidden }: { app: App; hidden: boolean }) {
  const queries = useQueryClient(), [busy, setBusy] = useState(false), [error, setError] = useState<unknown>();
  async function toggle() {
    setBusy(true); setError(undefined);
    try { await setHidden(app.appId, !hidden); await queries.invalidateQueries({ queryKey: ['apps'] }); }
    catch (cause) { setError(cause); } finally { setBusy(false); }
  }
  return <section className="panel" aria-labelledby="hide-title"><div className="panel-body">
    <h3 id="hide-title">{t('settings.home')}</h3>
    <p className="muted">{hidden ? t('settings.isHidden') : t('settings.isShown')} {t('settings.hideNote')}</p>
    <Button variant="tonal" size="sm" className="self-start" disabled={busy} onClick={() => void toggle()}>{hidden ? t('settings.unhide') : t('settings.hide')}</Button>
    <ErrorNotice error={error} />
  </div></section>;
}

export const setHidden = (appId: string, hidden: boolean) => api(`/api/apps/${appId}/hidden`, { method: 'PUT', body: JSON.stringify({ hidden }) });

function SpecJson({ app }: { app: App }) {
  const json = JSON.stringify(app.spec, null, 2);
  const [copy, setCopy] = useState<'ok' | 'failed'>();
  async function doCopy() {
    try { await navigator.clipboard.writeText(json); setCopy('ok'); } catch { setCopy('failed'); }
  }
  return <section className="panel" aria-labelledby="json-title"><div className="panel-body">
    <h3 id="json-title">{t('settings.json')}</h3>
    <p className="muted">{t('settings.jsonNote', { seq: app.seq })}</p>
    <Button variant="tonal" size="sm" className="self-start" onClick={() => void doCopy()}><CopyIcon aria-hidden="true" />{t('copy')}</Button>
    {copy === 'ok' && <Notice variant="success" role="status">{t('copied')}</Notice>}
    {copy === 'failed' && <Notice variant="error" role="alert">{t('settings.copyFailed')}</Notice>}
    <details className="disclosure"><summary>{t('settings.jsonShow')}</summary>
      <pre className="code-block" tabIndex={0} aria-labelledby="json-title">{json}</pre>
    </details>
  </div></section>;
}
