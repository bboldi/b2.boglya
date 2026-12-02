import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { initNavigation, resolveNavigation, setAppNavigation, useAppNavigation, type NavigationMode } from './navigation-mode';

beforeEach(() => { localStorage.clear(); initNavigation(); });
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); initNavigation(); });
it.each([undefined, 'menu', 'tabs'] as const)('resolves Spec %s against every device choice', spec => {
  expect(resolveNavigation(spec)).toBe(spec ?? 'menu');
  for (const own of ['menu', 'tabs'] as const) expect(resolveNavigation(spec, own)).toBe(own);
});
function Choice({ appId, spec }: { appId: string; spec?: NavigationMode }) {
  return <output aria-label={appId}>{resolveNavigation(spec, useAppNavigation(appId))}</output>;
}
it('applies immediately, persists by App id, restores after initialization, and removes the override for App default', () => {
  render(<><Choice appId="a1" /><Choice appId="a2" spec="tabs" /></>);
  act(() => setAppNavigation('a1', 'tabs'));
  act(() => setAppNavigation('a2', 'menu'));
  expect(screen.getByLabelText('a1').textContent).toBe('tabs');
  expect(screen.getByLabelText('a2').textContent).toBe('menu');
  expect(JSON.parse(localStorage.getItem('boglya-app-navigation')!)).toEqual({ a1: 'tabs', a2: 'menu' });
  act(() => initNavigation());
  expect(screen.getByLabelText('a1').textContent).toBe('tabs');
  act(() => setAppNavigation('a1', undefined));
  expect(screen.getByLabelText('a1').textContent).toBe('menu');
  expect(JSON.parse(localStorage.getItem('boglya-app-navigation')!)).toEqual({ a2: 'menu' });
});
it.each(['not json', 'null', '[]', '42', '{"a1":"other","a2":{"mode":"tabs"}}'])('ignores malformed preferences: %s', value => {
  localStorage.setItem('boglya-app-navigation', value); initNavigation();
  render(<Choice appId="a1" />);
  expect(screen.getByLabelText('a1').textContent).toBe('menu');
});
it('follows other tabs and clearing storage, and never lets blocked storage prevent a change', () => {
  render(<Choice appId="a1" />);
  act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'boglya-app-navigation', newValue: '{"a1":"tabs","other":"invalid"}' })));
  expect(screen.getByLabelText('a1').textContent).toBe('tabs');
  act(() => window.dispatchEvent(new StorageEvent('storage', { key: null })));
  expect(screen.getByLabelText('a1').textContent).toBe('menu');
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
  act(() => initNavigation());
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  act(() => setAppNavigation('a1', 'tabs'));
  expect(screen.getByLabelText('a1').textContent).toBe('tabs');
});
