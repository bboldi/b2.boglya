import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DataBlock, ListBlock, Swipe } from '@boglya/app-spec/types';
import { TestRouter } from '../test-router';
import { testApp, testBlock, testRecord } from '../test-app';
import { RuntimeContext, type App } from '../runtime';
import { AnnouncerProvider } from '../announce';
import { setLocale } from '../i18n';
import { DataBlockView } from './DataBlock';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api', async original => ({ ...await original<typeof import('../api')>(), api }));
const swipe: Swipe = { start: [{ action: 'finish', icon: 'square-check', tone: 'success', full: true }], end: [{ action: 'remove', label: 'Delete', tone: 'danger' }] };
let app: App, allowed: Record<string, boolean>, records = [testRecord('one', 'task', { title: 'Milk', done: false }), testRecord('two', 'task', { title: 'Bread', done: false })];
const calls = () => api.mock.calls.filter(([url]) => String(url).endsWith('/actions/run'));
beforeEach(() => {
  setLocale('en'); api.mockReset(); allowed = { finish: true, remove: true };
  records = [testRecord('one', 'task', { title: 'Milk', done: false }), testRecord('two', 'task', { title: 'Bread', done: false })];
  app = testApp({ dslVersion: '2', name: 'Tasks', entities: [{ key: 'task', label: 'Task', titleField: 'title', fields: [
    { key: 'title', label: 'Title', type: 'text' }, { key: 'done', label: 'Done', type: 'boolean' }, { key: 'day', label: 'Day', type: 'date' },
  ], actions: [
    { key: 'finish', label: 'Complete', steps: [{ update: 'task', values: { done: { value: true } } }] },
    { key: 'remove', label: 'Delete', steps: [{ trash: 'task' }] },
  ] }], views: [{ key: 'tasks', label: 'Tasks', blocks: [{ type: 'list', entity: 'task', swipe: structuredClone(swipe), leading: { control: 'check', field: 'done' } }] }] });
  api.mockImplementation(async (url: string, options?: RequestInit) => {
    const body = options?.body && JSON.parse(String(options.body));
    if (url.endsWith('/blocks/query')) { const result = testBlock(app, body, records); result.can.actions = allowed; return result; }
    if (url.endsWith('/actions/undo')) return { recordIds: ['one'] };
    if (url.endsWith('/actions/run')) return { subject: records[0], created: [], updated: [], trashed: body.action === 'remove' ? [body.recordId] : [], instruction: null, receipt: { id: 'receipt', expiresAt: new Date(Date.now() + 60_000).toISOString() } };
    throw new Error(`Unexpected request: ${url}`);
  });
});
afterEach(() => vi.unstubAllGlobals());
function show(values: Record<string, string> = {}) {
  const view = app.expanded.spec.views![0]!, block = view.blocks[0]!;
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter><AnnouncerProvider><RuntimeContext.Provider value={{ app, personId: 'me' }}>
    <DataBlockView view={view} block={block as DataBlock} path="/blocks/0" values={values} fab={false} onResolved={() => {}} onSelect={() => {}} />
  </RuntimeContext.Provider></AnnouncerProvider></TestRouter></QueryClientProvider>);
}
/** React gets the same pointer fields as the browser; jsdom has no native PointerEvent implementation. */
function pointer(el: Element, type: string, x: number, y = 100, fields: Record<string, unknown> = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
  Object.defineProperties(event, Object.fromEntries(Object.entries({ pointerId: 1, pointerType: 'touch', isPrimary: true, ...fields }).map(([key, value]) => [key, { value }])));
  fireEvent(el, event); return event;
}
async function row(name = 'Milk') { return (await screen.findByRole('link', { name })).closest('li')!; }
function drag(el: Element, from: number, to: number, y = 100) {
  const content = el.querySelector('.swipe-content')!;
  pointer(content, 'pointerdown', from); pointer(content, 'pointermove', to, y); pointer(content, 'pointerup', to, y);
}

it('reveals labelled buttons, suppresses the drag click, and a tap runs the shared row Action with Undo', async () => {
  show(); const milk = await row(), content = milk.querySelector('.swipe-content')!;
  expect(within(milk).queryByRole('button', { name: 'Delete: Milk' })).toBeNull();
  drag(milk, 250, 180);
  expect(milk.classList.contains('swipe-end-1')).toBe(true);
  fireEvent.click(content.querySelector('.record-title')!);
  expect(calls()).toHaveLength(0);
  const remove = within(milk).getByRole('button', { name: 'Delete: Milk' });
  expect(remove.textContent).toContain('Delete'); expect(remove.querySelector('svg')).toBeTruthy();
  fireEvent.click(remove);
  await waitFor(() => expect(calls()).toHaveLength(1));
  expect(JSON.parse(calls()[0]![1].body)).toEqual({ entity: 'task', action: 'remove', recordId: 'one' });
  expect(calls()[0]![1].headers.get('Idempotency-Key')).toBeTruthy();
  expect(milk.classList.contains('swipe-end-1')).toBe(false);
  await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(api).toHaveBeenCalledWith('/api/apps/app/actions/undo', expect.objectContaining({ body: JSON.stringify({ receipt: 'receipt' }) }));
  expect(api.mock.calls.filter(([url]) => String(url).endsWith('/blocks/query')).length).toBeGreaterThan(1);
});
it('full swipe commits only after release, shows brief feedback, and never full-runs a trash Action', async () => {
  (app.expanded.spec.views![0]!.blocks[0] as ListBlock).swipe!.end![0]!.full = true; // Defensive check even for a stale/invalid declaration.
  show(); const milk = await row(), content = milk.querySelector('.swipe-content')!;
  pointer(content, 'pointerdown', 40); pointer(content, 'pointermove', 300);
  expect(milk.classList.contains('swipe-armed')).toBe(true); expect(calls()).toHaveLength(0);
  pointer(content, 'pointerup', 300);
  await waitFor(() => expect(calls()).toHaveLength(1));
  expect(JSON.parse(calls()[0]![1].body).action).toBe('finish');
  expect(await within(milk).findByRole('status')).toHaveProperty('textContent', 'Complete');
  drag(milk, 350, 60);
  expect(calls()).toHaveLength(1); expect(milk.classList.contains('swipe-end-1')).toBe(true);
});
it('locks to vertical movement and leaves scrolling alone even when the pointer later moves horizontally', async () => {
  show(); const milk = await row(), content = milk.querySelector('.swipe-content')!;
  pointer(content, 'pointerdown', 100);
  expect(pointer(content, 'pointermove', 103, 125).defaultPrevented).toBe(false);
  expect(pointer(content, 'pointermove', 320, 140).defaultPrevented).toBe(false);
  pointer(content, 'pointerup', 320, 140);
  expect(milk.className).toBe('swipe-row'); expect(calls()).toHaveLength(0);
  pointer(content, 'pointerdown', 100);
  expect(pointer(content, 'pointermove', 170, 102).defaultPrevented).toBe(true);
  pointer(content, 'pointercancel', 170, 102);
  expect(milk.className).toBe('swipe-row');
});
it('ignores browser edges, multi-touch, mouse drags, and horizontal scrollers', async () => {
  show(); const milk = await row(), content = milk.querySelector('.swipe-content')!;
  for (const from of [8, window.innerWidth - 8]) drag(milk, from, 250);
  for (const fields of [{ pointerType: 'mouse' }, { isPrimary: false }]) {
    pointer(content, 'pointerdown', 100, 100, fields); pointer(content, 'pointermove', 300, 100, fields); pointer(content, 'pointerup', 300, 100, fields);
  }
  expect(milk.className).toBe('swipe-row');
  Object.defineProperties(content, { clientWidth: { value: 100 }, scrollWidth: { value: 200 } });
  (content as HTMLElement).style.overflowX = 'auto'; fireEvent(window, new Event('resize'));
  expect(content.classList.contains('swipe-enabled')).toBe(false);
  drag(milk, 100, 300);
  expect(milk.className).toBe('swipe-row'); expect(calls()).toHaveLength(0);
});
it('opens only one row and closes on elsewhere tap, scroll, Escape, or a reverse drag', async () => {
  show(); const milk = await row(), bread = await row('Bread');
  drag(milk, 100, 170); drag(bread, 100, 170);
  expect(milk.className).toBe('swipe-row'); expect(bread.className).toContain('swipe-start-1');
  fireEvent.keyDown(document, { key: 'Escape' }); expect(bread.className).toBe('swipe-row');
  drag(milk, 100, 170); fireEvent.pointerDown(document.body); expect(milk.className).toBe('swipe-row');
  drag(milk, 100, 170); fireEvent.scroll(document); expect(milk.className).toBe('swipe-row');
  drag(milk, 100, 170); drag(milk, 200, 130); expect(milk.className).toBe('swipe-row');
});
it('offers the same actions through the visible keyboard menu without swiping', async () => {
  show(); const milk = await row();
  const more = within(milk).getByRole('button', { name: 'Actions: Milk' });
  more.focus(); await userEvent.keyboard('{Enter}');
  const menu = screen.getByRole('dialog', { name: 'Actions: Milk' });
  expect(within(menu).getAllByRole('button').map(button => button.textContent)).toContain('Complete');
  await userEvent.click(within(menu).getByRole('button', { name: 'Complete: Milk' }));
  await waitFor(() => expect(calls()).toHaveLength(1));
  expect(JSON.parse(calls()[0]![1].body).action).toBe('finish');
  expect(screen.queryByRole('dialog')).toBeNull();
});
it.each(['viewer', 'denied', 'readonly', 'missing-context'] as const)('hides unavailable items and the menu for %s', async reason => {
  if (reason === 'viewer') app.role = 'viewer';
  if (reason === 'denied') allowed = {};
  if (reason === 'readonly') records.forEach(record => { record.visibility = 'private'; record.createdBy = 'other'; });
  if (reason === 'missing-context') app.expanded.spec.entities[0]!.actions!.forEach(action => { action.needs = [{ name: 'day', type: 'day' }]; });
  show(); const milk = await row();
  expect(milk.querySelector('.swipe-content')).toBeNull();
  expect(within(milk).queryByRole('button', { name: 'Actions: Milk' })).toBeNull(); expect(calls()).toHaveLength(0);
});
it('mirrors the drag direction in RTL and preserves outermost item order', async () => {
  const block = app.expanded.spec.views![0]!.blocks[0] as ListBlock;
  block.swipe!.start!.push({ action: 'remove' });
  const original = window.getComputedStyle;
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => { const style = original(el, pseudo); Object.defineProperty(style, 'direction', { value: 'rtl' }); return style; });
  show(); const milk = await row(); drag(milk, 250, 180);
  expect(milk.className).toContain('swipe-start-2');
  expect([...milk.querySelectorAll('.swipe-buttons-start button span')].map(el => el.textContent)).toEqual(['Complete', 'Delete']);
  vi.restoreAllMocks();
});
it('keeps full swipe and feedback usable with reduced motion and disables its transitions and animation in CSS', async () => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {} })));
  show(); const milk = await row(); drag(milk, 40, 300);
  expect(await within(milk).findByRole('status')).toHaveProperty('textContent', 'Complete');
  expect(readFileSync('src/styles.css', 'utf8')).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.swipe-content\s*\{ transition: none; \}\s*\.swipe-confirmation\s*\{ animation: none; \}/);
});
it('reports Action errors on the row and allows retry through the same menu', async () => {
  const base = api.getMockImplementation()!;
  api.mockImplementation(async (url, opts) => { if (String(url).endsWith('/actions/run')) throw new Error('Write failed'); return base(url, opts); });
  show(); const milk = await row(); drag(milk, 250, 180);
  fireEvent.click(within(milk).getByRole('button', { name: 'Delete: Milk' }));
  expect(await within(milk).findByRole('alert')).toBeTruthy();
  expect(within(milk).getByRole('button', { name: 'Actions: Milk' })).toBeTruthy();
});

it.each(['day', 'agenda'] as const)('offers swipe and menu actions on %s calendar rows', async mode => {
  const view = app.expanded.spec.views![0]!, block = view.blocks[0] as ListBlock;
  view.blocks[0] = { ...block, type: 'calendar', dateField: 'day', mode };
  records.forEach(record => { record.values.day = '2026-11-14'; });
  show(); const milk = await row(); drag(milk, 250, 180);
  fireEvent.click(within(milk).getByRole('button', { name: 'Delete: Milk' }));
  await waitFor(() => expect(calls()).toHaveLength(1));
  expect(within(milk).getByRole('button', { name: 'Actions: Milk' })).toBeTruthy();
});
it('passes the resolved View Variable values required by the Action', async () => {
  app.expanded.spec.entities[0]!.actions![0]!.needs = [{ name: 'day', type: 'day' }];
  show({ day: '2026-11-14' }); const milk = await row(); drag(milk, 40, 300);
  await waitFor(() => expect(calls()).toHaveLength(1));
  expect(JSON.parse(calls()[0]![1].body)).toEqual({ entity: 'task', action: 'finish', recordId: 'one', context: { day: '2026-11-14' } });
});
it('keeps the drag when moving capture to the row fires a bubbling lostpointercapture from the touched child', async () => {
  show(); const milk = await row(), content = milk.querySelector('.swipe-content')!, title = content.querySelector('.record-title')!;
  pointer(title, 'pointerdown', 40); pointer(title, 'pointermove', 80);
  fireEvent(title, new Event('lostpointercapture', { bubbles: true })); // the child's implicit touch capture moves to the row
  pointer(content, 'pointermove', 300); pointer(content, 'pointerup', 300);
  await waitFor(() => expect(calls()).toHaveLength(1));
  expect(JSON.parse(calls()[0]![1].body).action).toBe('finish');
});
it('starts a swipe on a button such as the row menu, and the drag does not open the menu', async () => {
  show(); const milk = await row(), more = within(milk).getByRole('button', { name: 'Actions: Milk' });
  pointer(more, 'pointerdown', 330); pointer(more, 'pointermove', 250); pointer(more, 'pointerup', 250); fireEvent.click(more);
  expect(milk.classList.contains('swipe-end-1')).toBe(true);
  expect(screen.queryByRole('dialog', { name: 'Actions: Milk' })).toBeNull();
});
it('runs a revealed button on a touch tap even when the browser swallows the click, and only once when the click follows', async () => {
  show(); const milk = await row();
  drag(milk, 250, 180);
  const remove = within(milk).getByRole('button', { name: 'Delete: Milk' });
  pointer(remove, 'pointerdown', 300); pointer(remove, 'pointerup', 302);
  await waitFor(() => expect(calls()).toHaveLength(1));
  fireEvent.click(remove);
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(calls()).toHaveLength(1);
});
it('does not run a revealed button when the touch moves off it, and mouse clicks still run it', async () => {
  show(); const milk = await row();
  drag(milk, 250, 180);
  const remove = within(milk).getByRole('button', { name: 'Delete: Milk' });
  pointer(remove, 'pointerdown', 300); pointer(remove, 'pointerup', 340);
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(calls()).toHaveLength(0);
  fireEvent.click(remove);
  await waitFor(() => expect(calls()).toHaveLength(1));
});
it('blocks native vertical scrolling once a swipe has locked to the horizontal axis', async () => {
  show(); const milk = await row(), content = milk.querySelector('.swipe-content')!;
  const touchmove = () => { const event = new Event('touchmove', { bubbles: true, cancelable: true }); content.dispatchEvent(event); return event.defaultPrevented; };
  pointer(content, 'pointerdown', 250); expect(touchmove()).toBe(false);
  pointer(content, 'pointermove', 200); expect(touchmove()).toBe(true);
  pointer(content, 'pointerup', 200); expect(touchmove()).toBe(false);
});

it('a recurring swipe Action sends the subject date baseline and announces its movement with Undo', async () => {
  const entity = app.expanded.spec.entities[0]!; entity.completedBy = 'done';
  entity.fields.push({ id: 'f_recurrence', key: 'recurrence', label: 'Recurrence', type: 'recurrence', of: 'day' });
  records[0]!.values.day = '2090-01-31'; records[0]!.values.recurrence = { every: 1, unit: 'day', basis: 'due', anchor: '2090-01-31' };
  const original = api.getMockImplementation()!;
  api.mockImplementation(async (url: string, options?: RequestInit) => {
    const result = await original(url, options);
    return url.endsWith('/actions/run') ? { ...result, recurrence: { recordId: 'one', field: 'day', previousDate: '2090-01-31', nextDate: '2090-02-01' } } : result;
  });
  show(); const milk = await row(); drag(milk, 40, 300);
  await waitFor(() => expect(calls()).toHaveLength(1));
  expect(JSON.parse(calls()[0]![1].body)).toMatchObject({ entity: 'task', action: 'finish', recordId: 'one', ifValues: { done: false, day: '2090-01-31' } });
  await screen.findByRole('button', { name: 'Undo' }); expect(screen.getByTestId('announcer').textContent).toBe('Moved to Feb 1, 2090');
});
