import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import type { App } from './runtime';
import { ViewNavigation } from './ViewNavigation';
import { ViewTabs } from './ViewTabs';
import { initNavigation, setAppNavigation } from './navigation-mode';
import { setLocale } from './i18n';

const install = vi.hoisted(() => ({ state: 'ready', done: false, start: vi.fn() }));
vi.mock('./screens/InstallApp', () => ({ useInstallFlow: () => install }));
const spec: App['spec'] = { dslVersion: '2', name: 'Habits', entities: [], views: [
  { id: 'v_today', key: 'today', label: 'Today', blocks: [] }, { id: 'v_habits', key: 'habits', label: 'Habits', blocks: [] },
] };
const app: App = { appId: 'a1', name: 'Habits', slug: 'habits', seq: 1, role: 'owner', members: [], spec, expanded: { spec, derived: [] } };
const tabsApp = { ...app, spec: { ...spec, navigation: 'tabs' as const }, expanded: { spec: { ...spec, navigation: 'tabs' as const }, derived: [] } };
beforeEach(() => { setLocale('en'); localStorage.clear(); initNavigation(); install.start.mockClear(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); initNavigation(); });
const show = (value: App = tabsApp, selected = 'today') => render(<MemoryRouter><header className="app-bar"><ViewNavigation app={value} selected={selected} /></header></MemoryRouter>);
const scroll = (y: number) => { vi.stubGlobal('scrollY', y); fireEvent.scroll(window); };

it('keeps the full sidebar in tabs mode and puts only management destinations in the phone menu', async () => {
  const { container } = show();
  const sidebar = within(container.querySelector('aside')!);
  expect(sidebar.getByRole('link', { name: 'Today' }).getAttribute('aria-current')).toBe('page');
  expect(sidebar.getByRole('link', { name: 'Settings' })).toBeTruthy();
  const tabs = within(container.querySelector('.view-tabs')!);
  expect(tabs.getAllByRole('link').map(link => link.textContent)).toEqual(['Today', 'Habits']);
  expect(tabs.getByRole('link', { name: 'Habits' }).getAttribute('href')).toBe('/a/habits/v/habits');
  const trigger = screen.getByRole('button', { name: 'App management' });
  await userEvent.click(trigger);
  const menu = within(screen.getByRole('dialog', { name: 'App management' }));
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  expect(menu.queryByRole('link', { name: 'Today' })).toBeNull();
  for (const name of ['Trash', 'Sharing', 'Settings']) expect(menu.getByRole('link', { name })).toBeTruthy();
  await userEvent.click(menu.getByRole('link', { name: 'Settings' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});
it('keeps install reachable in the management menu and preserves role restrictions', async () => {
  show({ ...tabsApp, role: 'viewer' });
  await userEvent.click(screen.getByRole('button', { name: 'App management' }));
  const menu = within(screen.getByRole('dialog'));
  expect(menu.queryByRole('link', { name: 'Sharing' })).toBeNull();
  await userEvent.click(menu.getByRole('button', { name: 'Install this App' }));
  expect(install.start).toHaveBeenCalledOnce(); expect(screen.queryByRole('dialog')).toBeNull();
});
it('old Specs keep the Views sheet; device changes apply without remounting', async () => {
  const { container } = show(app);
  expect(container.querySelector('.mobile-view-tabs')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Views' }));
  expect(within(screen.getByRole('dialog')).getByRole('link', { name: 'Today' })).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Close' }));
  act(() => setAppNavigation('a1', 'tabs'));
  expect(container.querySelector('.mobile-view-tabs')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'App management' })).toBeTruthy();
  act(() => setAppNavigation('a1', 'menu'));
  expect(container.querySelector('.mobile-view-tabs')).toBeNull();
  expect(screen.getByRole('button', { name: 'Views' })).toBeTruthy();
});
it('hides after scrolling down, returns on a small upward movement, and ignores jitter and horizontal scrolling', () => {
  const { container } = show(); const row = container.querySelector('.mobile-view-tabs')!;
  scroll(60); expect(row.getAttribute('data-hidden')).toBe('true');
  expect(row.hasAttribute('inert')).toBe(true); expect(row.getAttribute('aria-hidden')).toBe('true');
  scroll(57); expect(row.getAttribute('data-hidden')).toBe('true');
  scroll(52); expect(row.getAttribute('data-hidden')).toBe('false');
  scroll(53); fireEvent.scroll(container.querySelector('.view-tabs')!);
  expect(row.getAttribute('data-hidden')).toBe('false');
  scroll(90); expect(row.getAttribute('data-hidden')).toBe('true');
  scroll(0); expect(row.getAttribute('data-hidden')).toBe('false');
});
it('never hides while focus is in the row, and resets visibility and selection on navigation', () => {
  const { container, rerender } = render(<MemoryRouter><ViewTabs app={tabsApp} selected="today" /></MemoryRouter>);
  const row = container.querySelector('.mobile-view-tabs')!, link = screen.getByRole('link', { name: 'Today' });
  act(() => link.focus()); scroll(100); expect(row.getAttribute('data-hidden')).toBe('false');
  act(() => link.blur()); scroll(150); expect(row.getAttribute('data-hidden')).toBe('true');
  rerender(<MemoryRouter><ViewTabs app={tabsApp} selected="habits" /></MemoryRouter>);
  expect(row.getAttribute('data-hidden')).toBe('false');
  expect(screen.getByRole('link', { name: 'Habits' }).getAttribute('aria-current')).toBe('page');
  expect(screen.getByRole('link', { name: 'Today' }).hasAttribute('aria-current')).toBe(false);
});
it('reveals the active tab using only horizontal scroll, and updates both edge hints after scroll and resize', () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(500);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
    const left = this.matches('.view-tabs') ? 0 : this.getAttribute('aria-current') ? 300 : 0;
    return { left, right: left + 200 } as DOMRect;
  });
  const { container } = render(<MemoryRouter><ViewTabs app={tabsApp} selected="habits" /></MemoryRouter>);
  const nav = screen.getByRole('navigation', { name: 'Views' }), frame = container.querySelector('.view-tabs-frame')!;
  expect(nav.scrollLeft).toBe(304); expect(nav.scrollTop).toBe(0);
  expect(frame.getAttribute('data-start')).toBe('true'); expect(frame.getAttribute('data-end')).toBe('false');
  nav.scrollLeft = 0; fireEvent.scroll(nav);
  expect(frame.getAttribute('data-start')).toBe('false'); expect(frame.getAttribute('data-end')).toBe('true');
  fireEvent(window, new Event('resize'));
  expect(nav.scrollLeft).toBe(304);
});
