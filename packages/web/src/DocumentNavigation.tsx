import { useEffect, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { slugOfPath } from './install';
import { t } from './i18n';

/**
 * A document belongs to Boglya or one App. Browser install menus read the manifest of that document, even after SPA
 * navigation changes its URL. Crossing an App boundary therefore loads the server's HTML with the destination's
 * manifest and icons. Navigation within Boglya or within one App remains client-side.
 *
 * Run after the router commits: draft blockers have already allowed the navigation, and the current history entry
 * already has the destination URL and state. Reloading it keeps Back/Forward, query, hash and navigation state intact.
 * Compare paths, rather than membership-dependent manifest links, so a signed-out or forbidden App page cannot loop.
 */
export function DocumentNavigation({ children }: { children: ReactNode }) {
  const [documentApp] = useState(() => slugOfPath(window.location.pathname));
  const { pathname } = useLocation();
  const crossing = slugOfPath(pathname) !== documentApp;
  useEffect(() => {
    if (crossing) window.location.reload();
  }, [crossing]);
  return crossing ? <p role="status">{t('loading')}</p> : children;
}
