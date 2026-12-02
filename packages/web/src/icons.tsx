// Icon geometry: PLATFORM_ICON_SVG in @boglya/app-spec (lucide-static@1.61.0, ISC; licence next to it). The server renders the same markup into App icon PNGs.
import { createElement, type ReactNode } from 'react';
// The subpath, not the package index: the index would bring the App Spec validator (Ajv compiles code at load, which the CSP forbids).
import { PLATFORM_ICON_SVG } from '@boglya/app-spec/icons';
import type { PlatformIcon } from '@boglya/app-spec';
/** The markup is a fixed list of self-closing shape elements with plain attributes (iconSvg.ts), so a pattern reads it fully. */
function glyph(markup: string): ReactNode {
  return [...markup.matchAll(/<(path|circle|rect|line)((?:\s+[a-z0-9]+="[^"]*")*)\s*\/>/g)].map(([, tag, attributes], key) =>
    createElement(tag!, { key, ...Object.fromEntries([...attributes!.matchAll(/([a-z0-9]+)="([^"]*)"/g)].map(([, name, value]) => [name, value])) }));
}
export const ICONS = Object.fromEntries(Object.entries(PLATFORM_ICON_SVG).map(([name, markup]) => [name, glyph(markup)])) as Record<PlatformIcon, ReactNode>;

export function Icon({ name }: { name: keyof typeof ICONS }) { return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="ui-icon">{ICONS[name]}</svg>; }
