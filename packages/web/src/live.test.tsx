import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useLive } from './live';
const { invalidate, cancel } = vi.hoisted(() => ({ invalidate: vi.fn(), cancel: vi.fn() }));
const queries = { invalidateQueries: invalidate, cancelQueries: cancel };
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => queries }));

class Source extends EventTarget {
  static OPEN = 1; static current: Source;
  readyState = 0; close = vi.fn();
  constructor(readonly url: string) { super(); Source.current = this; }
}
const recordKeys = [['records', 'app'], ['record'], ['trash', 'app'], ['history', 'app']];
const accessKeys = [...recordKeys, ['app', 'app'], ['me'], ['apps']];
const keys = (mock = invalidate) => mock.mock.calls.map(([args]) => args.queryKey);
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(yes => { resolve = yes; });
  return { promise, resolve };
}
const emit = (type: string, data?: string, source = Source.current) => act(() => { source.dispatchEvent(data === undefined ? new Event(type) : new MessageEvent(type, { data })); });
const ordinary = () => emit('record', '{"recordId":"r1","accessChanged":false}');
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const flush = () => advance(0);
beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal('EventSource', Source);
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  invalidate.mockReset().mockResolvedValue(undefined); cancel.mockReset().mockResolvedValue(undefined);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('reports live only after fresh reads succeed and reports offline immediately', async () => {
  const held = deferred(); invalidate.mockReturnValue(held.promise);
  const { result, unmount } = renderHook(() => useLive('app'));
  Source.current.readyState = 1; emit('open'); await flush();
  expect(result.current).toBe('connecting');
  await act(async () => { held.resolve(); });
  expect(result.current).toBe('live');
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => window.dispatchEvent(new Event('offline')));
  expect(result.current).toBe('offline');
  unmount(); expect(Source.current.close).toHaveBeenCalledOnce();
});

it('coalesces 100 ordinary Record events into one cycle covering cross-Entity reads, detail, Trash and History', async () => {
  renderHook(() => useLive('app'));
  for (let n = 0; n < 100; n++) ordinary();
  await advance(49); expect(cancel).not.toHaveBeenCalled(); expect(invalidate).not.toHaveBeenCalled();
  await advance(1);
  expect(keys(cancel)).toEqual(recordKeys); expect(keys()).toEqual(recordKeys);
  expect(invalidate.mock.calls.every(([, options]) => options.throwOnError)).toBe(true);
  await advance(200); expect(invalidate).toHaveBeenCalledTimes(4);
});

it('uses the first event deadline and keeps refreshing under continuous traffic', async () => {
  renderHook(() => useLive('app'));
  for (let n = 0; n < 20; n++) {
    ordinary(); await advance(10);
    expect(invalidate).toHaveBeenCalledTimes(Math.floor((n + 1) / 5) * 4);
  }
});

it('serializes cycles and holds only one trailing cycle for events during a refresh', async () => {
  const held = deferred(); invalidate.mockReturnValue(held.promise);
  renderHook(() => useLive('app')); ordinary(); await advance(50);
  for (let n = 0; n < 100; n++) ordinary();
  await advance(100); expect(invalidate).toHaveBeenCalledTimes(4);
  invalidate.mockResolvedValue(undefined);
  await act(async () => { held.resolve(); });
  expect(keys()).toEqual([...recordKeys, ...recordKeys]);
  await advance(200); expect(invalidate).toHaveBeenCalledTimes(8);
});

it('keeps the trailing window when the current refresh finishes before its deadline', async () => {
  const held = deferred(); invalidate.mockReturnValue(held.promise);
  renderHook(() => useLive('app')); ordinary(); await advance(50);
  ordinary(); await advance(10);
  invalidate.mockResolvedValue(undefined); await act(async () => { held.resolve(); });
  await advance(39); expect(invalidate).toHaveBeenCalledTimes(4);
  await advance(1); expect(invalidate).toHaveBeenCalledTimes(8);
});

it.each(['settings', 'spec', 'reload', 'open', 'error'])('%s bypasses the window and reauthorizes all affected reads', async event => {
  renderHook(() => useLive('app')); ordinary(); await advance(20);
  emit(event);
  // Cancellation must start synchronously, before a cancellation promise or the window settles.
  expect(keys(cancel)).toEqual(accessKeys);
  await flush(); expect(keys()).toEqual(accessKeys);
  await advance(100); expect(invalidate).toHaveBeenCalledTimes(7);
});

it.each([
  '{"recordId":"r1","accessChanged":true}', '{"accessChanged":true}',
  '{"recordId":"r1"}', '{}', '{"accessChanged":null}', '{"accessChanged":"false"}',
  '{"accessChanged":0}', 'null', '[]', 'false', 'malformed',
])('treats an urgent, old or malformed Record event as immediate: %s', async data => {
  renderHook(() => useLive('app')); ordinary(); emit('record', data);
  expect(keys(cancel)).toEqual(accessKeys);
  await flush(); expect(keys()).toEqual(accessKeys);
  await advance(50); expect(invalidate).toHaveBeenCalledTimes(7);
});

it('accepts an id-free ordinary event without inferring a Record identity', async () => {
  renderHook(() => useLive('app')); emit('record', '{"accessChanged":false}');
  await advance(50); expect(keys()).toEqual(recordKeys);
});

it('cancels immediately during a running cycle, ignores its obsolete completion, then serializes fresh authorization', async () => {
  const old = deferred(), fresh = deferred();
  invalidate.mockReturnValue(old.promise);
  const { result } = renderHook(() => useLive('app'));
  Source.current.readyState = 1; emit('open'); await flush();
  ordinary(); emit('reload');
  expect(cancel).toHaveBeenCalledTimes(14);
  invalidate.mockReturnValue(fresh.promise);
  await act(async () => { old.resolve(); });
  expect(result.current).toBe('connecting');
  expect(invalidate).toHaveBeenCalledTimes(14);
  await act(async () => { fresh.resolve(); }); expect(result.current).toBe('live');
  await advance(100); expect(invalidate).toHaveBeenCalledTimes(14);
});

it('does not start invalidations after an obsolete cancellation, and coalesces pending urgent cycles', async () => {
  const held = deferred(); cancel.mockReturnValue(held.promise);
  renderHook(() => useLive('app'));
  emit('open'); emit('reload'); emit('settings'); await flush();
  expect(invalidate).not.toHaveBeenCalled();
  await act(async () => { held.resolve(); });
  expect(keys()).toEqual(accessKeys);
});

it('waits for every read after a failure, reports reconnecting, and recovers on a successful cycle', async () => {
  const old = deferred(), fresh = deferred();
  invalidate.mockImplementation(({ queryKey }) => queryKey[0] === 'record' ? Promise.reject(new Error('read failed')) : old.promise);
  const { result } = renderHook(() => useLive('app'));
  Source.current.readyState = 1; emit('open'); await flush();
  ordinary(); await advance(50); expect(invalidate).toHaveBeenCalledTimes(7);
  invalidate.mockReturnValue(fresh.promise);
  await act(async () => { old.resolve(); });
  expect(result.current).toBe('reconnecting'); expect(invalidate).toHaveBeenCalledTimes(11);
  await act(async () => { fresh.resolve(); }); expect(result.current).toBe('live');
});

it('a failed refresh cannot report live and a transport error stays reconnecting until open', async () => {
  invalidate.mockRejectedValue(new Error('read failed'));
  const { result } = renderHook(() => useLive('app'));
  Source.current.readyState = 1; emit('open'); await flush();
  expect(result.current).toBe('reconnecting');
  invalidate.mockResolvedValue(undefined);
  Source.current.readyState = 0; emit('error'); await flush();
  expect(result.current).toBe('reconnecting');
  Source.current.readyState = 1; emit('open'); await flush();
  expect(result.current).toBe('live');
});

it('a successful read cannot report live while offline', async () => {
  const held = deferred(); invalidate.mockReturnValue(held.promise);
  const { result } = renderHook(() => useLive('app'));
  Source.current.readyState = 1; emit('open'); await flush();
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => window.dispatchEvent(new Event('offline')));
  await act(async () => { held.resolve(); }); expect(result.current).toBe('offline');
});

it('drops pending and trailing work on unmount and ignores completions and events from a disposed source', async () => {
  const held = deferred(); invalidate.mockReturnValue(held.promise);
  const { result, unmount } = renderHook(() => useLive('app'));
  Source.current.readyState = 1; emit('open'); await flush();
  ordinary(); emit('reload'); ordinary(); unmount();
  await act(async () => { held.resolve(); });
  ordinary(); emit('open'); await advance(200);
  expect(invalidate).toHaveBeenCalledTimes(7); expect(cancel).toHaveBeenCalledTimes(14);
  expect(result.current).toBe('connecting'); expect(Source.current.close).toHaveBeenCalledOnce();
});

it('clears a pending timer on App change and keeps the previous App completion from changing status', async () => {
  const held = deferred(); invalidate.mockReturnValue(held.promise);
  const { result, rerender } = renderHook(({ app }) => useLive(app), { initialProps: { app: 'app' } });
  const previous = Source.current; previous.readyState = 1; emit('open'); await flush(); ordinary();
  rerender({ app: 'next' }); expect(previous.close).toHaveBeenCalledOnce();
  expect(Source.current.url).toBe('/api/apps/next/events');
  await act(async () => { held.resolve(); }); await advance(100);
  expect(result.current).toBe('connecting'); expect(invalidate).toHaveBeenCalledTimes(7);
  emit('record', '{"accessChanged":false}', previous); emit('open', undefined, previous); await advance(50);
  expect(invalidate).toHaveBeenCalledTimes(7);
  ordinary(); await advance(50);
  expect(keys().slice(7)).toEqual([['records', 'next'], ['record'], ['trash', 'next'], ['history', 'next']]);
});
