import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { ApiError } from './api';
import { clearDraft, clearDrafts } from './drafts';
import { recordUndo, useWriteIntent } from './writes';
import { setLocale } from './i18n';
const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('./api', async original => ({ ...await original<typeof import('./api')>(), api }));
beforeEach(() => { vi.clearAllMocks(); clearDrafts(); setLocale('en'); });
afterEach(() => { clearDrafts(); setLocale('en'); });
const path = '/api/apps/a/records';
const create = { method: 'POST', body: JSON.stringify({ entity: 'item', items: [{ values: { name: 'Milk' } }] }) };
const keys = () => api.mock.calls.map(([, init]) => new Headers(init.headers).get('Idempotency-Key'));

it.each([new ApiError('NETWORK_ERROR', 'offline'), new DOMException('timeout', 'TimeoutError'), new ApiError('INTERNAL_ERROR', 'gateway')])('retains an uncertain intent across retries, then gives a new intent its own key (%s)', async cause => {
  api.mockRejectedValueOnce(cause).mockResolvedValue({});
  const { result } = renderHook(() => useWriteIntent());
  await expect(result.current(path, create)).rejects.toBe(cause);
  await result.current(path, create);
  await result.current(path, create);
  expect(keys()[0]).toBeTruthy(); expect(keys()[1]).toBe(keys()[0]); expect(keys()[2]).not.toBe(keys()[0]);
});

it('binds keys to the body and path and preserves the intent when the server rejects a request', async () => {
  api.mockRejectedValueOnce(new ApiError('NETWORK_ERROR', 'offline')).mockRejectedValueOnce(new ApiError('VALIDATION_ERROR', 'bad')).mockResolvedValue({});
  const { result } = renderHook(() => useWriteIntent());
  await expect(result.current(path, create)).rejects.toThrow();
  await expect(result.current(path, { ...create, body: '{}' })).rejects.toThrow();
  await result.current(path, { ...create, body: '{}' });
  await result.current('/api/apps/b/records', create);
  expect(keys()[2]).toBe(keys()[1]); expect(new Set(keys()).size).toBe(3);
});

it('keeps a creation key with its draft across navigation and discards it with the draft', async () => {
  api.mockRejectedValue(new ApiError('NETWORK_ERROR', 'offline'));
  const first = renderHook(() => useWriteIntent('me/a/item/'));
  await expect(first.result.current(path, create)).rejects.toThrow(); first.unmount();
  const second = renderHook(() => useWriteIntent('me/a/item/'));
  await expect(second.result.current(path, create)).rejects.toThrow();
  expect(keys()[1]).toBe(keys()[0]);
  clearDraft('me/a/item/');
  await expect(second.result.current(path, create)).rejects.toThrow();
  expect(keys()[2]).not.toBe(keys()[0]);
});

it.each(['en', 'hu'] as const)('reports conditional Undo conflicts clearly in %s and retries with one key', async locale => {
  setLocale(locale);
  api.mockRejectedValue(new ApiError('CONFLICT', 'changed'));
  const refresh = vi.fn().mockResolvedValue(undefined), undo = recordUndo('a', 'r1', { revision: 7, specSeq: 1 }, refresh);
  const message = locale === 'en' ? 'Changed by someone else since; not undone.' : 'Közben valaki módosította, ezért nem vontuk vissza.';
  await expect(undo()).rejects.toMatchObject({ code: 'CLIENT_VALIDATION', message });
  await expect(undo()).rejects.toMatchObject({ message });
  expect(api.mock.calls[0]![0]).toBe('/api/apps/a/records/r1/undo');
  expect(JSON.parse(api.mock.calls[0]![1].body)).toEqual({ revision: 7, specSeq: 1 });
  expect(keys()[0]).toBe(keys()[1]); expect(refresh).toHaveBeenCalledTimes(2);
});

it('freezes a completion payload and its baseline across an uncertain response and an SSE refresh', async () => {
  api.mockRejectedValueOnce(new ApiError('NETWORK_ERROR', 'offline')).mockResolvedValue({});
  const { result, rerender } = renderHook(() => useWriteIntent(undefined, true));
  const url = '/api/apps/a/records/r1';
  const first = { method: 'PATCH', body: JSON.stringify({ values: { done: true }, ifValues: { done: false, due: '2026-11-15' } }) };
  await expect(result.current(url, first)).rejects.toThrow();
  rerender();
  const refreshed = { ...first, body: JSON.stringify({ values: { done: true }, ifValues: { done: false, due: '2026-11-16' } }) };
  await result.current(url, refreshed);
  expect(api.mock.calls[1]![1].body).toBe(first.body); expect(keys()[1]).toBe(keys()[0]);
  await result.current(url, refreshed);
  expect(api.mock.calls[2]![1].body).toBe(refreshed.body); expect(keys()[2]).not.toBe(keys()[0]);
});

it('keeps uncertain Action retries frozen without confusing a different Action on the same endpoint', async () => {
  api.mockRejectedValueOnce(new ApiError('NETWORK_ERROR', 'offline')).mockResolvedValue({});
  const { result } = renderHook(() => useWriteIntent(undefined, true));
  const url = '/api/apps/a/actions/run';
  const first = { method: 'POST', body: JSON.stringify({ action: 'complete', ifValues: { due: '2026-11-15' } }) };
  await expect(result.current(url, first, 'complete')).rejects.toThrow();
  const remove = { method: 'POST', body: JSON.stringify({ action: 'remove' }) };
  await result.current(url, remove, 'remove');
  expect(api.mock.calls[1]![1].body).toBe(remove.body); expect(keys()[1]).not.toBe(keys()[0]);
});
