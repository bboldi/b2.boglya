import { useSyncExternalStore } from 'react';

/** YYYY-MM-DD of an instant in a timezone. */
export function localDay(tz: string, at: Date | number = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}
/** Calendar arithmetic on YYYY-MM-DD (never "midnight + 24 h", which breaks across DST). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + n)).toISOString().slice(0, 10);
}
const offsetMs = (tz: string, at: number) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(at).map(x => [x.type, Number(x.value)]));
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - Math.floor(at / 1000) * 1000;
};
/** The instant when `day` starts in `tz` (ISO, UTC). */
export function dayStart(day: string, tz: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const guess = Date.UTC(y!, m! - 1, d!);
  let at = guess - offsetMs(tz, guess);
  at = guess - offsetMs(tz, at); // second pass: the offset at the result, not at the guess
  return new Date(at).toISOString();
}

// One shared clock, stable within a minute: "today" moves on while the page stays open.
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
const notify = () => listeners.forEach(listener => listener());
function tick() { notify(); timer = setTimeout(tick, 60_000 - Date.now() % 60_000); }
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!timer) {
    timer = setTimeout(tick, 60_000 - Date.now() % 60_000);
    document.addEventListener('visibilitychange', notify);
  }
  return () => { listeners.delete(listener); if (!listeners.size && timer) { clearTimeout(timer); timer = undefined; document.removeEventListener('visibilitychange', notify); } };
}
const minute = () => Math.floor(Date.now() / 60_000) * 60_000;
export function useNow(): number { return useSyncExternalStore(subscribe, minute); }

/** Possible instants for a local wall time: none during a DST gap, two when clocks turn back. */
export function timeInstants(day: string, time: string, tz: string): string[] {
  if (!/^\d{2}:\d{2}$/.test(time)) return [];
  const wall = Date.parse(`${day}T${time}:00Z`);
  if (!Number.isFinite(wall)) return [];
  const offsets = new Set([-86400000, 0, 86400000].map(delta => offsetMs(tz, wall + delta)));
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  return [...offsets].map(offset => wall - offset).filter(at => {
    const p = Object.fromEntries(format.formatToParts(at).map(part => [part.type, part.value]));
    return `${p.year}-${p.month}-${p.day}` === day && `${p.hour}:${p.minute}` === time;
  }).sort((a, b) => a - b).map(at => new Date(at).toISOString());
}
