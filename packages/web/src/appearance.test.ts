import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_THEME, THEMES, THEME_COLOR, enterApp, initAppearance, leaveApp, setAppTheme, setAppearance, setTheme, validTheme } from './appearance';
import shell from '../index.html?raw';
const html = document.documentElement;
const metas = () => [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')].map(meta => meta.content);
const loadMetas = () => { document.head.innerHTML = shell.match(/<head>([\s\S]*?)<\/head>/)![1]!; };
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); leaveApp('a1'); leaveApp('a2'); initAppearance('/home/'); setAppearance('system'); setTheme(DEFAULT_THEME); document.head.replaceChildren(); });
it('restores a validated preference, follows another tab, and works without storage', () => {
  localStorage.setItem('boglya-appearance', 'dark'); initAppearance();
  expect(html.dataset.theme).toBe('boglya-dark');
  window.dispatchEvent(new StorageEvent('storage', { key: 'boglya-appearance', newValue: 'light' }));
  expect(html.dataset.theme).toBe('boglya');
  window.dispatchEvent(new StorageEvent('storage', { key: 'boglya-appearance', newValue: 'arbitrary' }));
  expect(html.hasAttribute('data-theme')).toBe(false);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  setAppearance('dark'); expect(html.dataset.theme).toBe('boglya-dark');
});
it('defaults to pine, and an unknown or missing stored theme falls back to pine', () => {
  expect(DEFAULT_THEME).toBe('pine');
  initAppearance(); expect(html.dataset.palette).toBe('pine');
  localStorage.setItem('boglya-theme', 'neon'); initAppearance(); expect(html.dataset.palette).toBe('pine');
  expect(validTheme('constructor')).toBe('pine'); expect(validTheme(undefined)).toBe('pine'); expect(validTheme('plum')).toBe('plum');
});
it('stores the chosen theme on this device, restores it, and follows another tab', () => {
  setTheme('plum');
  expect(localStorage.getItem('boglya-theme')).toBe('plum'); expect(html.dataset.palette).toBe('plum');
  html.removeAttribute('data-palette'); initAppearance(); expect(html.dataset.palette).toBe('plum');
  window.dispatchEvent(new StorageEvent('storage', { key: 'boglya-theme', newValue: 'ocean' }));
  expect(html.dataset.palette).toBe('ocean');
  window.dispatchEvent(new StorageEvent('storage', { key: 'boglya-theme', newValue: 'nonsense' }));
  expect(html.dataset.palette).toBe('pine');
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  setTheme('sand'); expect(html.dataset.palette).toBe('sand');
});
it('points the browser chrome at the chosen theme and scheme', () => {
  loadMetas();
  setTheme('pine'); expect(metas()).toEqual([THEME_COLOR.pine.light, THEME_COLOR.pine.dark]);
  setTheme('plum'); expect(metas()).toEqual([THEME_COLOR.plum.light, THEME_COLOR.plum.dark]);
  setAppearance('dark'); expect(metas()).toEqual([THEME_COLOR.plum.dark, THEME_COLOR.plum.dark]);
  setAppearance('light'); expect(metas()).toEqual([THEME_COLOR.plum.light, THEME_COLOR.plum.light]);
  setAppearance('system'); expect(metas()).toEqual([THEME_COLOR.plum.light, THEME_COLOR.plum.dark]);
});
describe.each(['Account', 'App'] as const)('%s theme before the App loads', source => {
  it.each(THEMES)('%s supplies the initial system, light and dark meta colours', palette => {
    for (const [appearance, schemes] of [
      ['system', ['light', 'dark']], ['light', ['light', 'light']], ['dark', ['dark', 'dark']],
    ] as const) {
      loadMetas();
      localStorage.setItem('boglya-appearance', appearance);
      localStorage.setItem('boglya-theme', source === 'Account' ? palette : 'graphite');
      localStorage.setItem('boglya-app-themes', source === 'App' ? JSON.stringify({ a1: { theme: palette, slug: 'shop' } }) : '{}');
      // A new App document, before enterApp: the stored slug selects the override or falls back to Account.
      initAppearance('/a/shop/v/list');
      expect(html.dataset.palette).toBe(palette);
      expect(metas()).toEqual(schemes.map(scheme => THEME_COLOR[palette][scheme]));
      expect([...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')].map(meta => meta.getAttribute('media')))
        .toEqual(['(prefers-color-scheme: light)', '(prefers-color-scheme: dark)']);
      initAppearance('/home/');
      const home = THEME_COLOR[source === 'Account' ? palette : 'graphite'];
      expect(metas()).toEqual(schemes.map(scheme => home[scheme]));
    }
  });
});
it('an App can have its own theme on this device: shown inside that App only, and already on the first paint of its pages', () => {
  loadMetas();
  setTheme('plum');
  enterApp('a1', 'shop'); expect(html.dataset.palette).toBe('plum');
  setAppTheme('a1', 'shop', 'ocean'); expect(html.dataset.palette).toBe('ocean');
  expect(metas()).toEqual([THEME_COLOR.ocean.light, THEME_COLOR.ocean.dark]);
  expect(JSON.parse(localStorage.getItem('boglya-app-themes')!)).toEqual({ a1: { theme: 'ocean', slug: 'shop' } });
  // The person's own theme still changes Home and the Apps without one, not this App.
  setTheme('sand'); expect(html.dataset.palette).toBe('ocean');
  expect(metas()).toEqual([THEME_COLOR.ocean.light, THEME_COLOR.ocean.dark]);
  leaveApp('a1'); expect(html.dataset.palette).toBe('sand');
  expect(metas()).toEqual([THEME_COLOR.sand.light, THEME_COLOR.sand.dark]);
  enterApp('a2', 'chores'); expect(html.dataset.palette).toBe('sand'); leaveApp('a2');
  // A new document on an App page, before the App loads: found by slug.
  initAppearance('/a/shop/v/list'); expect(html.dataset.palette).toBe('ocean');
  initAppearance('/home/'); expect(html.dataset.palette).toBe('sand');
  // A renamed slug is remembered; "Same as Boglya" removes the App's theme.
  enterApp('a1', 'groceries'); expect(JSON.parse(localStorage.getItem('boglya-app-themes')!).a1.slug).toBe('groceries');
  setAppTheme('a1', 'groceries', undefined); expect(html.dataset.palette).toBe('sand');
  expect(metas()).toEqual([THEME_COLOR.sand.light, THEME_COLOR.sand.dark]);
  expect(JSON.parse(localStorage.getItem('boglya-app-themes')!)).toEqual({});
});
it('ignores malformed stored App themes and follows another tab', () => {
  localStorage.setItem('boglya-app-themes', '{"a1":{"theme":"neon","slug":"shop"},"a2":"x"}'); initAppearance('/a/shop/');
  expect(html.dataset.palette).toBe('pine');
  localStorage.setItem('boglya-app-themes', 'not json'); initAppearance('/a/shop/'); expect(html.dataset.palette).toBe('pine');
  enterApp('a1', 'shop');
  window.dispatchEvent(new StorageEvent('storage', { key: 'boglya-app-themes', newValue: '{"a1":{"theme":"graphite","slug":"shop"}}' }));
  expect(html.dataset.palette).toBe('graphite');
});
