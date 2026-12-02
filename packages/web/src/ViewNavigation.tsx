import { useState } from 'react';
import { Link } from 'react-router';
import type { App } from './runtime';
import { t } from './i18n';
import { Sheet } from './Sheet';
import { Icon } from './icons';
import { ChevronDownIcon, DownloadIcon, EllipsisVerticalIcon, SettingsIcon, Trash2Icon, UsersIcon } from 'lucide-react';
import { useInstallFlow } from './screens/InstallApp';
import { Button } from '@/components/ui/button';
import { resolveNavigation, useAppNavigation } from './navigation-mode';
import { ViewTabs } from './ViewTabs';

export function ViewNavigation({ app, selected }: { app: App; selected?: string }) {
  const [open, setOpen] = useState(false), install = useInstallFlow();
  const spec = app.expanded.spec;
  const mode = resolveNavigation(spec.navigation, useAppNavigation(app.appId));
  const links = (manageOnly = false) => <nav aria-label={manageOnly ? t('nav.manage') : app.name} onClick={event => { if ((event.target as HTMLElement).closest('a')) setOpen(false); }}>
    {!manageOnly && <>{(spec.views ?? []).map(view => <Link key={view.id} aria-current={selected === view.key ? 'page' : undefined} to={`/a/${app.slug}/v/${view.key}`}><Icon name="list" />{view.label}</Link>)}
    <p className="nav-section">{t('nav.manage')}</p></>}
    <Link aria-current={selected === '$trash' ? 'page' : undefined} to={`/a/${app.slug}/trash`}><Trash2Icon aria-hidden="true" />{t('trash')}</Link>
    {app.role === 'owner' && <Link aria-current={selected === '$members' ? 'page' : undefined} to={`/a/${app.slug}/members`}><UsersIcon aria-hidden="true" />{t('members')}</Link>}
    <Link aria-current={selected === '$settings' ? 'page' : undefined} to={`/a/${app.slug}/settings`}><SettingsIcon aria-hidden="true" />{t('settings.title')}</Link>
    {install && install.state !== 'hidden' && !install.done && <button type="button" className="nav-action" data-install-state={install.state} onClick={() => { setOpen(false); void install.start(); }}><DownloadIcon aria-hidden="true" />{t('install.button')}</button>}
    {!manageOnly && spec.description && <p className="nav-description">{spec.description}</p>}
  </nav>;
  return <>
    <aside className="app-sidebar">{links()}</aside>
    <div className="mobile-view-selector">{mode === 'tabs'
      ? <Button variant="quiet" size="icon" aria-label={t('nav.manage')} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}><EllipsisVerticalIcon aria-hidden="true" /></Button>
      : <Button variant="tonal" size="sm" className="gap-1 pr-3" aria-label={t('nav.views')} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>{t('nav.views')}<ChevronDownIcon aria-hidden="true" /></Button>}</div>
    <Sheet title={t(mode === 'tabs' ? 'nav.manage' : 'nav.views')} open={open} onClose={() => setOpen(false)}><div className="view-sheet">{links(mode === 'tabs')}</div></Sheet>
    {mode === 'tabs' && <ViewTabs key={app.appId} app={app} selected={selected} />}
  </>;
}
