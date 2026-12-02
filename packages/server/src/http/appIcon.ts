import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { PLATFORM_ICON_SVG, type Color } from '@boglya/app-spec';
import { initWasm, Resvg } from '@resvg/resvg-wasm';

/** The WASM file ships inside the package (an exported path); Node resolution finds it the same way in dev and in the image. */
const WASM = createRequire(import.meta.url).resolve('@resvg/resvg-wasm/index_bg.wasm');
/** Part of every icon ETag: a renderer upgrade may change pixels, so cached PNGs must not survive it. */
export const RENDERER_VERSION = `resvg-wasm@${(JSON.parse(readFileSync(join(dirname(WASM), 'package.json'), 'utf8')) as { version: string }).version}`;

/** The light-scheme App tile pairs from web `themes.css` (`--tile-bg` / `--tile-fg`; a test keeps them equal). Green is the default accent. */
export const TILE_COLORS: Record<Color, { bg: string; fg: string }> = {
  gray: { bg: '#e6e9e6', fg: '#444945' },
  red: { bg: '#fee0dd', fg: '#7c2524' },
  orange: { bg: '#fee2cf', fg: '#6e3602' },
  yellow: { bg: '#f4e7c4', fg: '#584503' },
  green: { bg: '#d2f2d7', fg: '#005725' },
  teal: { bg: '#c4f3ef', fg: '#035350' },
  blue: { bg: '#d7eafe', fg: '#024981' },
  purple: { bg: '#ebe3fe', fg: '#53347e' },
  pink: { bg: '#fedeec', fg: '#742651' },
};
/** A dark splash avoids a bright flash before the device-local theme loads (docs/install.md). */
export const PINE_DARK_SURFACE = '#0c0f0d';
/**
 * The letter tile's font, bundled because the WASM renderer has no system fonts: Noto Sans Bold (SIL OFL 1.1, licence in
 * the same folder), subset to Basic Latin, Latin-1 and Latin Extended-A and -B, so Hungarian capitals (Á É Í Ó Ö Ő Ú Ü Ű) draw.
 */
const FONT = readFileSync(new URL('../../assets/fonts/NotoSans-Bold-latin.ttf', import.meta.url));
const FONT_FAMILY = 'Noto Sans';
/** Part of every icon ETag, like the renderer version: a different font file changes the pixels of letter tiles. */
export const FONT_VERSION = createHash('sha256').update(FONT).digest('base64url').slice(0, 12);
/** What the subset font covers; a first letter outside it (another script, an emoji) gets this neutral glyph instead. */
const IN_FONT = /^[\u0021-\u007e\u00a1-\u024f]+$/u;
export const FALLBACK_ICON = 'folder';
export const ICON_SIZES = [180, 192, 512] as const;
export type IconSize = (typeof ICON_SIZES)[number];
/** `name` is the App name: only its first letter is drawn, and only when there is no platform icon. */
export type IconRequest = { icon?: string | null; accentColor?: string | null; name?: string | null; size: IconSize; maskable: boolean };

export const tileOf = (accentColor?: string | null) => TILE_COLORS[(accentColor && Object.hasOwn(TILE_COLORS, accentColor) ? accentColor : 'green') as Color];
const glyphOf = (icon?: string | null) => PLATFORM_ICON_SVG[(icon && Object.hasOwn(PLATFORM_ICON_SVG, icon) ? icon : FALLBACK_ICON) as keyof typeof PLATFORM_ICON_SVG];
const hasGlyph = (icon?: string | null) => !!icon && Object.hasOwn(PLATFORM_ICON_SVG, icon);
/** The web AppIcon's monogram rule: the first character of the trimmed name, upper-cased (it may become two, as ß → SS). */
export const tileLetter = (name?: string | null) => [...(name ?? '').trim()][0]?.toUpperCase() ?? '?';
const escapeXml = (text: string) => text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
/** Noto Sans: 1000 units per em, capital height 714. */
const CAP_HEIGHT = 0.714;

/**
 * Full-bleed tile: the accent background covers the whole square (no corner rounding, so the platform applies its own
 * mask), and the 24-unit glyph sits in the middle. A maskable icon keeps the glyph inside the central 80 % safe circle
 * with room to spare; a plain icon draws it a little larger.
 */
export function appIconSvg({ icon, accentColor, name, size, maskable }: IconRequest): string {
  const { bg, fg } = tileOf(accentColor), letter = tileLetter(name);
  const head = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" fill="${bg}"/>`;
  if (!hasGlyph(icon) && IN_FONT.test(letter)) {
    // The capital height is centred, so accents rise above it as they do in text; a maskable letter stays inside the safe circle.
    const fontSize = size * (maskable ? 0.42 : 0.5), baseline = (size + fontSize * CAP_HEIGHT) / 2;
    return `${head}<text x="${size / 2}" y="${baseline}" text-anchor="middle" font-family="${FONT_FAMILY}" font-weight="700" font-size="${fontSize}" fill="${fg}">${escapeXml(letter)}</text></svg>`;
  }
  const glyph = size * (maskable ? 0.5 : 0.58), scale = glyph / 24, offset = (size - glyph) / 2;
  return `${head}<g transform="translate(${offset} ${offset}) scale(${scale})" fill="none" stroke="${fg}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${glyphOf(icon)}</g></svg>`;
}
/** Derived from the drawn SVG (icon or letter, colours, size, shape), the renderer version and the font. */
export const appIconEtag = (request: IconRequest) => `"${createHash('sha256').update(RENDERER_VERSION).update('\0').update(FONT_VERSION).update('\0').update(appIconSvg(request)).digest('base64url').slice(0, 27)}"`;

let ready: Promise<void> | undefined;
const init = () => ready ??= initWasm(readFileSync(WASM)).catch((e: unknown) => { ready = undefined; throw e; });
const rendered = new Map<string, Uint8Array>();
const MAX_CACHED = 256;
export async function renderAppIcon(request: IconRequest): Promise<{ png: Uint8Array; etag: string }> {
  const etag = appIconEtag(request);
  let png = rendered.get(etag);
  if (!png) {
    await init();
    const resvg = new Resvg(appIconSvg(request), { font: { fontBuffers: [FONT], defaultFontFamily: FONT_FAMILY } });
    const image = resvg.render();
    try { png = image.asPng(); } finally { image.free(); resvg.free(); }
    if (rendered.size >= MAX_CACHED) rendered.delete(rendered.keys().next().value!);
    rendered.set(etag, png);
  }
  return { png, etag };
}
