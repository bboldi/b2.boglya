import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import type { Action, Swipe, SwipeItem } from '@boglya/app-spec/types';
import { EllipsisVerticalIcon, Trash2Icon, ZapIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet } from '../Sheet';
import { ICONS, Icon } from '../icons';
import { t } from '../i18n';
import type { Scope } from './Controls';
import { useActionRunner } from './useActionRunner';

type Side = 'start' | 'end';
type Item = { item: SwipeItem; action: Action; full: boolean };
type Drag = { id: number; x: number; y: number; rtl: boolean; axis?: 'x' | 'y'; dx: number; initial?: Side };
const OPEN_EVENT = 'boglya:open-swipe-row';

const scrollsHorizontally = (el: HTMLElement) => el.scrollWidth > el.clientWidth && /auto|scroll/.test(getComputedStyle(el).overflowX);
/** Leave horizontal scrollers to the browser, including scrollers containing this row. */
function horizontalScroller(target: HTMLElement) {
  for (let el: HTMLElement | null = target; el; el = el.parentElement) {
    if (scrollsHorizontally(el)) return true;
  }
  return false;
}

/** Logical-edge reveal states use CSS classes; pointer coordinates never become inline styles. */
export function SwipeRow({ swipe, scope, recordId, editable, title, className, children, report }: {
  swipe?: Swipe; scope: Scope; recordId: string; editable: boolean; title: string; className: string; children: ReactNode; report(error: unknown): void;
}) {
  const root = useRef<HTMLLIElement>(null), drag = useRef<Drag | undefined>(undefined), suppressClick = useRef(false);
  const [open, setOpen] = useState<Side>(), [menu, setMenu] = useState(false), [armed, setArmed] = useState(false), [feedback, setFeedback] = useState<string>();
  const [gestures, setGestures] = useState(true);
  const runner = useActionRunner(scope, recordId, editable, title, report);
  const items = (side: Side): Item[] => (swipe?.[side] ?? []).flatMap((item, index) => {
    const action = scope.entity.actions?.find(action => action.key === item.action);
    return scope.app.role !== 'viewer' && runner.available(action) ? [{ item, action, full: index === 0 && item.full === true && !action.steps.some(step => 'trash' in step) }] : [];
  });
  const start = items('start'), end = items('end'), sides = { start, end };
  const all = [...new Map([...start, ...end].map(item => [item.action.key, item])).values()];
  const active = open && sides[open].length ? open : undefined;
  const close = () => { setOpen(undefined); setArmed(false); drag.current = undefined; };
  const reveal = (side: Side) => {
    window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: root.current }));
    setOpen(side);
  };
  const hasItems = all.length > 0;
  // touch-action is decided by the browser before pointerdown. Disable it before a gesture
  // when this row contains or belongs to a horizontal scroller, not just in the handler.
  // touch-action: pan-y still lets the browser scroll (and fling) on the vertical part of a horizontal swipe; a fling
  // turns the next tap into a fling stop. React touch listeners are passive, so block it natively once the axis is x.
  useEffect(() => {
    const content = root.current?.querySelector<HTMLElement>('.swipe-content');
    if (!hasItems || !content) return;
    const block = (event: TouchEvent) => { if (drag.current?.axis === 'x' && event.cancelable) event.preventDefault(); };
    content.addEventListener('touchmove', block, { passive: false });
    return () => content.removeEventListener('touchmove', block);
  }, [hasItems]);
  useLayoutEffect(() => {
    const content = root.current?.querySelector<HTMLElement>('.swipe-content');
    if (!hasItems || !content) return;
    const check = () => setGestures(!horizontalScroller(content) && !Array.from(content.querySelectorAll<HTMLElement>('*')).some(scrollsHorizontally));
    check();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(check);
    observer?.observe(content);
    window.addEventListener('resize', check);
    return () => { observer?.disconnect(); window.removeEventListener('resize', check); };
  }, [hasItems, children]);
  useEffect(() => {
    if (!hasItems) return;
    const elsewhere = (event: Event) => { if (!root.current?.contains(event.target as Node)) { close(); setMenu(false); } };
    const another = (event: Event) => { if ((event as CustomEvent).detail !== root.current) { close(); setMenu(false); } };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    const scroll = () => close();
    document.addEventListener('pointerdown', elsewhere, true);
    document.addEventListener('click', elsewhere, true);
    document.addEventListener('scroll', scroll, true);
    document.addEventListener('keydown', escape);
    window.addEventListener(OPEN_EVENT, another);
    return () => {
      document.removeEventListener('pointerdown', elsewhere, true);
      document.removeEventListener('click', elsewhere, true);
      document.removeEventListener('scroll', scroll, true);
      document.removeEventListener('keydown', escape);
      window.removeEventListener(OPEN_EVENT, another);
    };
  }, [hasItems]);
  // Android Chrome can swallow the click of the first tap after a swipe, so a touch tap on a revealed button runs on
  // pointerup; the click that may follow is ignored. Mouse and keyboard keep the ordinary click.
  const tap = useRef<{ id: number; x: number; y: number; key: string } | undefined>(undefined), tapped = useRef(0);
  const tapHandlers = (entry: Item) => ({
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => { tap.current = event.pointerType === 'touch' && !runner.busy ? { id: event.pointerId, x: event.clientX, y: event.clientY, key: entry.action.key } : undefined; },
    onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
      const t0 = tap.current; tap.current = undefined;
      if (!t0 || t0.id !== event.pointerId || t0.key !== entry.action.key || Math.hypot(event.clientX - t0.x, event.clientY - t0.y) > 10) return;
      tapped.current = Date.now(); void run(entry);
    },
    onPointerCancel: () => { tap.current = undefined; },
    onClick: () => { if (Date.now() - tapped.current < 800) return; void run(entry); },
  });
  useEffect(() => { if (feedback) { const timer = setTimeout(() => setFeedback(undefined), 650); return () => clearTimeout(timer); } }, [feedback]);
  async function run(entry: Item, full = false) {
    close(); setMenu(false);
    if (await runner.run(entry.action) && full) setFeedback(entry.item.label ?? entry.action.label);
  }
  function down(event: PointerEvent<HTMLDivElement>) {
    suppressClick.current = false;
    if (!all.length || !gestures || runner.busy || event.pointerType === 'mouse' || event.isPrimary === false || event.button > 0 || event.clientX <= 16 || event.clientX >= window.innerWidth - 16) return;
    const target = event.target as HTMLElement;
    // Buttons may start a swipe (the row's end edge holds the menu button); a horizontal drag suppresses their click.
    if (target.closest('input:not([type="checkbox"]):not([type="radio"]), select, textarea, [contenteditable="true"]') || horizontalScroller(target)) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, rtl: getComputedStyle(event.currentTarget).direction === 'rtl', dx: 0, initial: active };
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    const x = event.clientX - d.x, y = event.clientY - d.y;
    if (!d.axis && Math.max(Math.abs(x), Math.abs(y)) >= 8) {
      d.axis = Math.abs(x) > Math.abs(y) * 1.2 ? 'x' : 'y';
      if (d.axis === 'x') { event.currentTarget.setPointerCapture?.(event.pointerId); suppressClick.current = true; }
    }
    if (d.axis !== 'x') return;
    event.preventDefault();
    d.dx = d.rtl ? -x : x;
    const side = d.dx > 0 ? 'start' : 'end';
    if (Math.abs(d.dx) < 24 || !sides[side].length || (d.initial && d.initial !== side)) { setOpen(undefined); setArmed(false); return; }
    reveal(side);
    setArmed((!d.initial || d.initial === side) && sides[side][0]?.full === true && Math.abs(d.dx) >= Math.max(160, event.currentTarget.getBoundingClientRect().width * 0.7));
  }
  function up(event: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    drag.current = undefined;
    if (!d || d.id !== event.pointerId || d.axis !== 'x') return;
    const side = d.dx > 0 ? 'start' : 'end', first = sides[side][0];
    const full = (!d.initial || d.initial === side) && first?.full && Math.abs(d.dx) >= Math.max(160, event.currentTarget.getBoundingClientRect().width * 0.7);
    setArmed(false);
    if (full) void run(first, true);
  }
  const content = <div className={`${className}${all.length ? ` swipe-content${gestures ? ' swipe-enabled' : ''}` : ''}`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={close} onLostPointerCapture={event => {
    // Touch pointers start implicitly captured by the child under the finger; moving capture to this row fires a bubbling lostpointercapture from that child.
    if (event.target !== event.currentTarget) return;
    drag.current = undefined; setArmed(false);
  }} onClickCapture={event => {
    if (suppressClick.current) { event.preventDefault(); event.stopPropagation(); suppressClick.current = false; }
    else if (active) { close(); event.preventDefault(); event.stopPropagation(); }
  }}>
    {children}
    {all.length > 0 && <div className="record-trail swipe-more"><Button variant="quiet" size="icon" aria-label={t('row.actions', { title })} aria-haspopup="dialog" aria-expanded={menu} onClick={() => { close(); window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: root.current })); setMenu(true); }}><EllipsisVerticalIcon aria-hidden="true" /></Button></div>}
  </div>;
  if (!all.length) return <li className={className} data-record-id={recordId}>{children}</li>;
  const button = (entry: Item, menuItem = false) => <button key={entry.action.key} type="button" className={`swipe-action em-${entry.item.tone ?? 'neutral'}`} disabled={runner.busy} aria-label={`${entry.item.label ?? entry.action.label}: ${title}`} {...tapHandlers(entry)}>
    {entry.item.icon && Object.hasOwn(ICONS, entry.item.icon) ? <Icon name={entry.item.icon as keyof typeof ICONS} /> : entry.action.steps.some(step => 'trash' in step) ? <Trash2Icon aria-hidden="true" /> : <ZapIcon aria-hidden="true" />}
    <span>{entry.item.label ?? entry.action.label}</span>{!menuItem && entry.full && <ZapIcon className="swipe-full-icon" aria-hidden="true" />}
  </button>;
  return <li ref={root} className={`swipe-row${active ? ` swipe-${active}-${sides[active].length}` : ''}${armed ? ' swipe-armed' : ''}${feedback ? ' swipe-feedback' : ''}`} data-record-id={recordId}>
    {(['start', 'end'] as const).map(side => sides[side].length > 0 && <div key={side} className={`swipe-buttons swipe-buttons-${side}`} inert={active !== side} aria-hidden={active !== side}>{sides[side].map(entry => button(entry))}</div>)}
    {content}
    {feedback && <span className="swipe-confirmation" role="status">{feedback}</span>}
    <Sheet title={t('row.actions', { title })} open={menu} onClose={() => setMenu(false)}><div className="swipe-menu">{all.map(entry => button(entry, true))}</div></Sheet>
  </li>;
}
