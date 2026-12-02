import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { clearViewState } from './view-state';
afterEach(() => { cleanup(); clearViewState(); });
// jsdom lacks native dialog methods; real focus containment is covered by Playwright.
Object.defineProperties(HTMLDialogElement.prototype, {
  showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
  close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
});
