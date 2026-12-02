import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { App } from './runtime';
import { t } from './i18n';

/** Page links keep native keyboard behaviour; only the row scrolls when the active View changes. */
export function ViewTabs({ app, selected }: { app: App; selected?: string }) {
  const row = useRef<HTMLElement>(null), [hidden, setHidden] = useState(false);
  const [edges, setEdges] = useState({ start: false, end: false });
  const views = app.expanded.spec.views;
  useLayoutEffect(() => {
    const element = row.current;
    if (!element) return;
    const measure = () => setEdges({ start: element.scrollLeft > 1, end: element.scrollWidth - element.clientWidth - element.scrollLeft > 1 });
    const reveal = () => {
      const active = element.querySelector<HTMLElement>('[aria-current="page"]');
      if (active && element.clientWidth) {
        const bounds = element.getBoundingClientRect(), tab = active.getBoundingClientRect();
        if (tab.left < bounds.left + 4) element.scrollLeft -= bounds.left + 4 - tab.left;
        else if (tab.right > bounds.right - 4) element.scrollLeft += tab.right - bounds.right + 4;
      }
      measure();
    };
    reveal();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(reveal);
    observer?.observe(element);
    window.addEventListener('resize', reveal); element.addEventListener('scroll', measure, { passive: true });
    return () => { observer?.disconnect(); window.removeEventListener('resize', reveal); element.removeEventListener('scroll', measure); };
  }, [selected, views]);
  useEffect(() => {
    setHidden(false);
    let previous = Math.max(0, window.scrollY), travel = 0;
    const scroll = () => {
      const y = Math.max(0, window.scrollY), delta = y - previous;
      previous = y;
      if (y <= 48 || row.current?.contains(document.activeElement)) { travel = 0; setHidden(false); return; }
      if (!delta) return;
      travel = Math.sign(delta) === Math.sign(travel) ? travel + delta : delta;
      if (travel >= 24) setHidden(true);
      else if (travel <= -8) setHidden(false);
    };
    window.addEventListener('scroll', scroll, { passive: true });
    return () => window.removeEventListener('scroll', scroll);
  }, [selected]);
  return <div className="mobile-view-tabs" data-hidden={hidden} inert={hidden} aria-hidden={hidden || undefined} onFocusCapture={() => setHidden(false)}>
    <div className="view-tabs-frame" data-start={edges.start} data-end={edges.end}>
      <nav ref={row} className="view-tabs" aria-label={t('nav.views')}>
        {(views ?? []).map(view => <Link key={view.id} aria-current={selected === view.key ? 'page' : undefined} to={`/a/${app.slug}/v/${view.key}`}>{view.label}</Link>)}
      </nav>
    </div>
  </div>;
}
