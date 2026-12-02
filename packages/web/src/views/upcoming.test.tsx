import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TestRouter } from '../test-router';
import { testApp, testBlock, testRecord } from '../test-app';
import { RuntimeContext } from '../runtime';
import { setLocale } from '../i18n';
import { DataBlockView, useBlock } from './DataBlock';
import { DayPicker } from './Selectors';
import { FieldValue } from '../fields/FieldValue';
import { timeInstants } from './days';
import type { DataBlock } from '@boglya/app-spec/types';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api', () => ({ api }));
const app = testApp({ dslVersion: '2', name: 'Work', timezone: 'Europe/Budapest', entities: [{ key: 'job', label: 'Job', titleField: 'title', fields: [
  { key: 'title', label: 'Title', type: 'text' }, { key: 'day', label: 'Day', type: 'date' }, { key: 'amount', label: 'Amount', type: 'decimal', currency: 'EUR' },
  { key: 'stage', label: 'Stage', type: 'choice', options: [{ key: 'open', label: 'Open' }, { key: 'done', label: 'Done' }] },
] }], views: [{ key: 'work', label: 'Work', blocks: [{ type: 'calendar', entity: 'job', dateField: 'day', mode: 'agenda', create: true }] }] });
const entity = app.expanded.spec.entities[0]!, view = app.expanded.spec.views![0]!;
function show(child: React.ReactNode) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter><RuntimeContext.Provider value={{ app, personId: 'me' }}>{child}</RuntimeContext.Provider></TestRouter></QueryClientProvider>);
}
beforeEach(() => { setLocale('en'); api.mockReset(); });
afterEach(() => vi.useRealTimers());
const props = { view, path: '/blocks/0', values: {}, fab: false, onResolved: vi.fn(), onSelect: vi.fn() };
it('groups an agenda by nonempty days, keeps selected day separate, and loads more without losing earlier groups', async () => {
  const records = [testRecord('a', 'job', { title: 'First', day: '2026-11-13' }), testRecord('b', 'job', { title: 'Next', day: '2026-11-16' })];
  api.mockImplementation((_url, options) => {
    const body = JSON.parse(options.body);
    return { ...testBlock(app, body, body.cursor ? [records[1]!] : [records[0]!], 'me', body.cursor ? null : 'next'), calendar: { day: body.calendar.day, from: '2026-11-13', to: '2026-11-27', days: [{ day: '2026-11-13', count: 1 }, { day: '2026-11-16', count: 1 }] } };
  });
  const { container } = show(<DataBlockView {...props} block={view.blocks[0] as DataBlock} />);
  await screen.findByRole('link', { name: 'First' });
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await screen.findByRole('link', { name: 'Next' });
  expect(container.querySelectorAll('.agenda-days > section')).toHaveLength(2);
  fireEvent.change(container.querySelector('input.var-day-input')!, { target: { value: '2026-12-20' } });
  await waitFor(() => expect(JSON.parse(api.mock.calls.at(-1)![1].body).calendar).toMatchObject({ day: '2026-12-20' }));
  const bodies = api.mock.calls.map(call => JSON.parse(call[1].body));
  expect(new Set(bodies.map(body => body.calendar.start)).size).toBe(1);
  expect(screen.getByRole('link', { name: 'Add Job' }).getAttribute('href')).toContain('day=day%3A2026-12-20');
});
it('uses full-query board totals instead of loaded cards, including unloaded empty-choice entries', async () => {
  const block: DataBlock = { type: 'board', entity: 'job', groupBy: 'stage', sum: 'amount' };
  api.mockResolvedValue({ ...testBlock(app, { view: 'work', block: '/blocks/0' }, [testRecord('a', 'job', { title: 'First', stage: 'open' })]), board: { groups: [
    { key: 'open', value: '100.01', records: 123 }, { key: 'done', value: '-2.50', records: 5 }, { key: null, value: '1.00', records: 1 },
  ] } });
  show(<DataBlockView {...props} block={block} />);
  const open = await screen.findByRole('region', { name: 'Open (123)' });
  expect(open.querySelector('.board-count')?.textContent).toBe('123'); expect(open.querySelector('.board-sum')?.textContent).toBe('€100.01');
  expect(screen.getByRole('region', { name: 'Done (5)' }).textContent).toContain('Load more');
  expect(screen.getByRole('region', { name: 'Not set (1)' })).toBeTruthy();
});
it('shows server day markers in the strip and the month picker', () => {
  const pick = vi.fn(), onMonth = vi.fn();
  const { container } = render(<DayPicker day="2026-11-13" today="2026-11-13" strip markers={[{ day: '2026-11-15', count: 2 }]} onPick={pick} onMonth={onMonth} />);
  expect(container.querySelectorAll('.agenda-today-dot')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Go to day' }));
  const month = screen.getByRole('group', { name: 'Choose a day' });
  expect(within(month).getByRole('button', { name: /November 15.*Has entries/ })).toBeTruthy();
  fireEvent.click(within(month).getByRole('button', { name: /November 15.*Has entries/ }));
  expect(pick).toHaveBeenCalledWith('2026-11-15');
});
it('finds no instant in a DST gap and both instants in a repeated hour', () => {
  expect(timeInstants('2026-03-29', '02:30', 'Europe/Budapest')).toEqual([]);
  expect(timeInstants('2026-10-25', '02:30', 'Europe/Budapest')).toEqual(['2026-10-25T00:30:00.000Z', '2026-10-25T01:30:00.000Z']);
});
it('uses relative row dates in both languages and keeps the absolute date available', () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime('2026-11-12T23:30:00Z');
  const { container, rerender } = show(<FieldValue field={entity.fields[1]!} value="2026-11-13" app={app} dates="relative" />);
  expect(container.querySelector('time')?.textContent).toContain('Today'); expect(container.querySelector('time')?.title).toBe('Nov 13, 2026');
  act(() => setLocale('hu')); expect(container.querySelector('time')?.textContent).toContain('Ma');
  rerender(<FieldValue field={entity.fields[1]!} value="2026-11-10" app={app} dates="relative" overdue />);
  expect(container.querySelector('time')?.textContent).toContain('3 napja késik');
  act(() => setLocale('en'));
  rerender(<FieldValue field={entity.fields[1]!} value="2026-11-13" app={app} dates="absolute" />);
  expect(container.querySelector('time')?.textContent).toBe('Nov 13, 2026');
});
function Mounted() { const query = useBlock(app, 'work', '/blocks/0', {}); return <span>{query.data?.pages[0]?.asOf}</span>; }
it.each(['timer', 'visibility'] as const)('re-queries a mounted Block after App midnight via %s, retaining its variables', async source => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); vi.setSystemTime('2026-03-28T22:59:59Z');
  api.mockResolvedValue({ variables: {}, asOf: 'Before', nextCursor: null });
  show(<Mounted />);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(api).toHaveBeenCalledTimes(1);
  api.mockResolvedValue({ variables: {}, asOf: 'After', nextCursor: null });
  await act(async () => {
    if (source === 'timer') await vi.advanceTimersByTimeAsync(1000);
    else { vi.setSystemTime('2026-03-29T22:30:00Z'); document.dispatchEvent(new Event('visibilitychange')); }
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(api).toHaveBeenCalledTimes(2);
  expect(JSON.parse(api.mock.calls[1]![1].body).variables).toEqual({});
});

it.each(['day', 'agenda'] as const)('calendar %s shows all-day dateTime rows first without shifting their day or adding a time', async mode => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime('2026-11-13T12:00:00Z');
  const dated = testApp({ dslVersion: '2', name: 'Work', timezone: 'America/Los_Angeles', entities: [{ key: 'job', label: 'Job', titleField: 'title', fields: [
    { key: 'title', label: 'Title', type: 'text' }, { key: 'at', label: 'At', type: 'dateTime', time: 'optional' },
  ] }], views: [{ key: 'work', label: 'Work', blocks: [{ type: 'calendar', entity: 'job', dateField: 'at', mode, fields: ['at'] }] }] });
  const records = [testRecord('b', 'job', { title: 'Timed', at: '2026-11-13T08:00:00Z' }), testRecord('a', 'job', { title: 'All day', at: '2026-11-13' })];
  api.mockImplementation((_url, options) => ({ ...testBlock(dated, JSON.parse(options.body), records), calendar: { day: '2026-11-13', from: '2026-11-13', to: '2026-11-14', days: [{ day: '2026-11-13', count: 2 }] } }));
  const { container } = show(<RuntimeContext.Provider value={{ app: dated, personId: 'me' }}><DataBlockView {...props} view={dated.expanded.spec.views![0]!} block={dated.expanded.spec.views![0]!.blocks[0] as DataBlock} /></RuntimeContext.Provider>);
  await screen.findByRole('link', { name: 'All day' });
  expect([...container.querySelectorAll('[data-record-id]')].map(node => node.getAttribute('data-record-id'))).toEqual(['a', 'b']);
  expect(container.querySelector('[data-record-id="a"] time')?.textContent).toBe('Nov 13, 2026');
  if (mode === 'agenda') expect(screen.getByRole('region', { name: '2026-11-13' })).toBeTruthy();
});
