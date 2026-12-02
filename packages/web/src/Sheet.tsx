import { useEffect, useId, useRef, type ReactNode } from 'react';
import { t } from './i18n';
import { XIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** Native modal semantics and one mounted child tree, including when the viewport changes. */
export function Sheet({ title, open, onClose, children, busy = false, className = '', responsive = false }: { title: string; open: boolean; onClose(): void; children: ReactNode; busy?: boolean; className?: string; responsive?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null), titleId = useId();
  useEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    const trigger = document.activeElement;
    const media = responsive ? window.matchMedia?.('(width < 48rem)') : undefined;
    const show = () => {
      const focused = document.activeElement;
      element.close();
      if (!responsive || media?.matches) element.showModal(); else element.open = true;
      if (focused instanceof HTMLElement && element.contains(focused)) focused.focus();
    };
    show(); media?.addEventListener('change', show);
    return () => {
      media?.removeEventListener('change', show);
      element.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
      else (document.querySelector<HTMLElement>('[data-view-heading]') ?? document.getElementById('main'))?.focus();
    };
  }, [open, responsive]);
  if (!open) return null;
  return <dialog ref={dialog} className={`sheet ${responsive ? 'responsive-sheet' : ''} ${className}`} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }} onClick={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <div className="sheet-content"><header className="sheet-header"><h2 id={titleId}>{title}</h2><Button variant="quiet" size="icon" className="shrink-0" aria-label={t('close')} disabled={busy} onClick={onClose}><XIcon aria-hidden="true" /></Button></header>{open && children}</div>
  </dialog>;
}
