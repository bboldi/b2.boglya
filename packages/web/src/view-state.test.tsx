import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { clearViewState, useViewState } from './view-state';

it('restores only the same person/App/View and resets after Spec changes or access cleanup', () => {
  const first = renderHook(() => useViewState('person/app/view/search', 1, ''));
  act(() => first.result.current[1]('private search')); first.unmount();
  const other = renderHook(() => useViewState('other/app/view/search', 1, ''));
  expect(other.result.current[0]).toBe(''); other.unmount();
  const restored = renderHook(({ seq }) => useViewState('person/app/view/search', seq, ''), { initialProps: { seq: 1 } });
  expect(restored.result.current[0]).toBe('private search');
  restored.rerender({ seq: 2 }); expect(restored.result.current[0]).toBe('');
  act(() => restored.result.current[1]('another search')); restored.unmount();
  clearViewState('person/app/');
  const cleared = renderHook(() => useViewState('person/app/view/search', 2, ''));
  expect(cleared.result.current[0]).toBe('');
});
