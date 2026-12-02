import { describe, expect, it } from 'vitest';
import { TILE } from './AppIcon';
import { DEFAULT_THEME, THEMES, THEME_COLOR, type Theme } from './appearance';
import en from './i18n/en.json';
import hu from './i18n/hu.json';
import themesCss from './themes.css?raw';
import shell from '../index.html?raw';
import manifestText from '../public/manifest.webmanifest?raw';
/** Reads the shipped tokens from themes.css itself, so what is tested is what the browser gets. */
const css = themesCss.replace(/\/\*[\s\S]*?\*\//g, '');
type Scheme = 'light' | 'dark';
type Tokens = Record<Scheme, Record<string, string>>;
function block(selector: string): Tokens {
  const match = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].find(([, selectors]) => selectors!.split(',').map((part: string) => part.trim()).includes(selector));
  if (!match) throw new Error(`themes.css has no rule for ${selector}`);
  const tokens: Tokens = { light: {}, dark: {} };
  for (const [, name, light, dark] of match[2]!.matchAll(/--([\w-]+):\s*light-dark\((#[0-9a-f]{6}),\s*(#[0-9a-f]{6})\)/gi)) { tokens.light[name!] = light!; tokens.dark[name!] = dark!; }
  return tokens;
}
const shared = (() => { const rules = [...css.matchAll(/(^|\})\s*:root\s*\{([^}]*)\}/g)]; const tokens: Tokens = { light: {}, dark: {} }; for (const rule of rules) for (const [, name, light, dark] of rule[2]!.matchAll(/--([\w-]+):\s*light-dark\((#[0-9a-f]{6}),\s*(#[0-9a-f]{6})\)/gi)) { tokens.light[name!] = light!; tokens.dark[name!] = dark!; } return tokens; })();
const COLORS = Object.keys(TILE);
const theme = (key: Theme) => block(`[data-palette="${key}"]`);
const tile = (color: string) => block(`.app-tile-${color}`);
function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
export function contrast(a: string, b: string) { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); }
const SURFACES = ['surface', 'surface-bright', 'surface-container', 'surface-container-high', 'surface-container-highest'];
/** Text pairs (4.5:1) as the stylesheet uses them. */
const TEXT: [string, string][] = [
  ...SURFACES.flatMap(bg => [['on-surface', bg], ['on-surface-variant', bg]] as [string, string][]),
  ['primary', 'surface'], ['primary', 'surface-bright'], ['primary', 'surface-container'],
  ['error', 'surface'], ['error', 'surface-bright'], ['error', 'surface-container'],
  ['on-primary', 'primary'], ['on-primary-container', 'primary-container'], ['on-secondary-container', 'secondary-container'],
  ['on-error', 'error'], ['on-error-container', 'error-container'],
  ['on-warning-container', 'warning-container'], ['on-success-container', 'success-container'],
  ['surface-bright', 'on-surface'], ['primary-container', 'on-surface'],
];
/** Outline and other meaningful non-text pairs (3:1): control borders, focus rings, the selected theme card and check. */
const OUTLINE: [string, string][] = [
  ['outline', 'surface'], ['outline', 'surface-bright'], ['outline', 'surface-container'],
  ['primary', 'surface'], ['primary', 'surface-bright'], ['primary', 'surface-container'], ['primary', 'secondary-container'],
];
describe.each(THEMES)('theme %s', key => {
  const tokens = theme(key);
  it.each(['light', 'dark'] as const)('%s scheme meets WCAG AA', scheme => {
    const value = (name: string) => tokens[scheme][name] ?? shared[scheme][name] ?? expect.fail(`${key} ${scheme} has no --${name}`);
    const failures = [...TEXT.map(([fg, bg]) => [fg, bg, 4.5] as const), ...OUTLINE.map(([fg, bg]) => [fg, bg, 3] as const)]
      .map(([fg, bg, target]) => ({ pair: `${fg} on ${bg}`, ratio: Math.round(contrast(value(fg), value(bg)) * 100) / 100, target }))
      .filter(({ ratio, target }) => ratio < target);
    expect(failures).toEqual([]);
  });
  it.each(['light', 'dark'] as const)('every App accent tile stays legible in the %s scheme', scheme => {
    const failures = COLORS.flatMap(color => {
      const { bg, fg } = { bg: tile(color)[scheme]['tile-bg']!, fg: tile(color)[scheme]['tile-fg']! };
      // The glyph or letter on its tile (text, 4.5:1), and against the theme's surfaces where a tile sits on them.
      return [[fg, bg, 'tile'], ...['surface', 'surface-bright', 'surface-container'].map(surface => [fg, tokens[scheme][surface]!, surface])]
        .map(([a, b, on]) => ({ color, on, ratio: contrast(a!, b!) })).filter(({ ratio }) => ratio < 4.5);
    });
    expect(failures).toEqual([]);
  });
  it('has a name in both languages and the same --surface as the browser chrome colour', () => {
    expect(en[`theme.${key}`]).toBeTruthy(); expect(hu[`theme.${key}`]).toBeTruthy();
    expect({ light: tokens.light.surface, dark: tokens.dark.surface }).toEqual(THEME_COLOR[key]);
  });
});
it('defines every token for every theme, and pine is the :root default', () => {
  const names = Object.keys(theme('pine').light);
  expect(names).toContain('surface');
  for (const key of THEMES) expect(Object.keys(theme(key).light).sort()).toEqual([...names].sort());
  expect(block(':root')).toEqual(theme(DEFAULT_THEME));
  expect(css, 'green is the accent of an App without one').toMatch(/:root, \.app-tile-green \{/);
  for (const color of COLORS) expect(Object.keys(tile(color).light).sort()).toEqual(['tile-bg', 'tile-fg']);
});
it('the shell follows the system scheme; the manifest leaves toolbar colour to the browser and uses a dark splash', () => {
  const html = shell, manifest = JSON.parse(manifestText);
  expect(html).toContain(`media="(prefers-color-scheme: light)" content="${THEME_COLOR.pine.light}"`);
  expect(html).toContain(`media="(prefers-color-scheme: dark)" content="${THEME_COLOR.pine.dark}"`);
  expect(manifest).not.toHaveProperty('theme_color');
  expect(manifest.background_color).toBe(THEME_COLOR.pine.dark);
});
