import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { MemoryRouter, useNavigate } from 'react-router';
import { AnnouncerProvider, useAnnounce } from './announce';
import { setLocale } from './i18n';

it('pauses recovery dismissal on focus, reports restore failure and expires afterwards', async () => {
  vi.useFakeTimers(); setLocale('en');
  const restore = vi.fn().mockRejectedValue({ code: 'NETWORK_ERROR' });
  function Trigger() {
    const announce = useAnnounce();
    return <button onClick={() => announce('Moved to Trash', { label: 'Undo', scope: '/a/notes', run: restore })}>Move</button>;
  }
  try {
    render(<MemoryRouter initialEntries={['/a/notes']}><AnnouncerProvider><Trigger /></AnnouncerProvider></MemoryRouter>);
    fireEvent.click(screen.getByText('Move'));
    const undo = screen.getByRole('button', { name: 'Undo' });
    fireEvent.focus(undo);
    act(() => vi.advanceTimersByTime(11000));
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDefined();
    await act(async () => { fireEvent.click(undo); });
    expect(restore).toHaveBeenCalledOnce();
    expect(screen.getByRole('alert').textContent).toBeTruthy();
    fireEvent.blur(undo);
    act(() => vi.advanceTimersByTime(11000));
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  } finally { vi.useRealTimers(); }
});

it('an exact, timed offer ends after its duration and on navigation into the scope subtree', () => {
  vi.useFakeTimers(); setLocale('en');
  function Trigger() {
    const announce = useAnnounce(), navigate = useNavigate();
    return <><button onClick={() => announce('Milk no longer matches this view', { label: 'Undo', scope: '/a/notes', exact: true, duration: 8000, run: async () => {} })}>Toggle</button><button onClick={() => void navigate('/a/notes/r/r1')}>Open</button></>;
  }
  try {
    render(<MemoryRouter initialEntries={['/a/notes']}><AnnouncerProvider><Trigger /></AnnouncerProvider></MemoryRouter>);
    fireEvent.click(screen.getByText('Toggle'));
    expect(screen.getByTestId('announcer').textContent).toBe('Milk no longer matches this view');
    act(() => vi.advanceTimersByTime(7900));
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDefined();
    act(() => vi.advanceTimersByTime(200));
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    fireEvent.click(screen.getByText('Toggle'));
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDefined();
    act(() => { fireEvent.click(screen.getByText('Open')); });
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  } finally { vi.useRealTimers(); }
});
