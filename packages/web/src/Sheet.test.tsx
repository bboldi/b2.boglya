import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Sheet } from './Sheet';
it('uses a labelled modal, suppresses pending dismissal, and restores focus', () => {
  const show = vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) { this.open = true; });
  const close = vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (this: HTMLDialogElement) { this.open = false; });
  const trigger = document.createElement('button'); document.body.append(trigger); trigger.focus();
  const onClose = vi.fn();
  const ui = (busy: boolean) => <Sheet open title="Edit quantity" onClose={onClose} busy={busy}><input aria-label="Quantity" /></Sheet>;
  const { rerender, unmount } = render(ui(true));
  const modal = screen.getByRole('dialog', { name: 'Edit quantity' });
  fireEvent(modal, new Event('cancel', { bubbles: true, cancelable: true })); expect(onClose).not.toHaveBeenCalled();
  rerender(ui(false)); fireEvent(modal, new Event('cancel', { bubbles: true, cancelable: true })); expect(onClose).toHaveBeenCalledOnce();
  unmount(); expect(document.activeElement).toBe(trigger);
  trigger.remove(); show.mockRestore(); close.mockRestore();
});
