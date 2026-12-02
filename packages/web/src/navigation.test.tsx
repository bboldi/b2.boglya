import { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, Route, Routes } from 'react-router';
import { expect, it, vi } from 'vitest';
import { TestRouter } from './test-router';
import { DraftProvider, useDraft } from './navigation';
import { setLocale } from './i18n';

it('keeps drafts on Stay, waits for pending writes, and discards only on explicit leave', async () => {
  setLocale('en');
  const discard = vi.fn();
  function Editor() {
    const [busy, setBusy] = useState(false);
    useDraft(true, busy, discard);
    return <><button onClick={() => setBusy(!busy)}>Toggle pending</button><Link to="/away">Away</Link></>;
  }
  render(<TestRouter initialEntries={['/']}><DraftProvider><Routes><Route path="/" element={<Editor />} /><Route path="/away" element={<h1>Destination</h1>} /></Routes></DraftProvider></TestRouter>);
  await userEvent.click(screen.getByText('Away'));
  await userEvent.click(screen.getByRole('button', { name: 'Stay here' }));
  expect(discard).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText('Toggle pending'));
  await userEvent.click(screen.getByText('Away'));
  expect((screen.getByRole('button', { name: 'Discard and leave' }) as HTMLButtonElement).disabled).toBe(true);
  // A pending request can settle while the leave decision is open.
  await userEvent.click(screen.getByText('Toggle pending'));
  await waitFor(() => expect((screen.getByRole('button', { name: 'Discard and leave' }) as HTMLButtonElement).disabled).toBe(false));
  await userEvent.click(screen.getByRole('button', { name: 'Discard and leave' }));
  expect(await screen.findByText('Destination')).toBeTruthy();
  expect(discard).toHaveBeenCalledOnce();
});
