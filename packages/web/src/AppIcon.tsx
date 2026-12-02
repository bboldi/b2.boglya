import type { Color } from '@boglya/app-spec';
import { ICONS } from './icons';
export const TILE: Record<Color, string> = { gray: 'app-tile-gray', red: 'app-tile-red', orange: 'app-tile-orange', yellow: 'app-tile-yellow', green: 'app-tile-green', teal: 'app-tile-teal', blue: 'app-tile-blue', purple: 'app-tile-purple', pink: 'app-tile-pink' };
/** Decorative App tile: platform icon, or the first letter of the name for unknown/missing icons. */
export function AppIcon({ name, icon, accentColor, size = 'lg' }: { name: string; icon?: string; accentColor?: string; size?: 'sm' | 'lg' }) {
  const glyph = icon && Object.hasOwn(ICONS, icon) ? ICONS[icon as keyof typeof ICONS] : undefined;
  const tile = TILE[(accentColor && Object.hasOwn(TILE, accentColor) ? accentColor : 'green') as Color];
  return <span aria-hidden="true" className={`app-icon app-icon-${size} ${tile}`} data-icon={glyph ? icon : 'letter'}>
    {glyph ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">{glyph}</svg> : <span className="app-icon-letter" data-letter={[...name.trim()][0]?.toUpperCase() ?? '?'} />}
  </span>;
}
