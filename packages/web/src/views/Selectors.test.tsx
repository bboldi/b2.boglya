import { act, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ViewVariable } from '@boglya/app-spec/types';
import { setLocale } from '../i18n';
import { testApp } from '../test-app';
import { Selector } from './Selectors';

const app = testApp({ dslVersion: '2', name: 'Things', entities: [{ key: 'item', label: 'Item', titleField: 'name', fields: [
  { key: 'name', label: 'Name', type: 'text' },
  { key: 'state', label: 'Status', type: 'choice', options: [{ key: 'open', label: 'Open' }] },
] }] }, { members: [{ personId: 'me', name: 'Ada', role: 'owner' }] });
beforeEach(() => setLocale('en'));

it.each<ViewVariable>([
  { name: 'when', type: 'day', label: 'Watered on' },
  { name: 'when', type: 'period', unit: 'month', label: 'Spending period' },
  { name: 'who', type: 'person', label: 'Paid by' },
  { name: 'status', type: 'option', entity: 'item', field: 'state', label: 'Reading status' },
  { name: 'needle', type: 'text', label: 'Find a book' },
])('shows the label of a $type selector', variable => {
  const { container } = render(<Selector app={app} variable={variable} value={undefined} onChange={vi.fn()} />);
  expect(container.querySelector('.selector-label')?.textContent).toBe(variable.label);
  if (variable.type !== 'person' && variable.type !== 'text') expect(screen.getByRole('group', { name: variable.label })).toBeTruthy();
  if (variable.type === 'person') expect(screen.getByRole('combobox', { name: 'Paid by' })).toBeTruthy();
  if (variable.type === 'text') expect(screen.getByRole('searchbox', { name: 'Find a book' })).toBeTruthy();
});
it('derives visible labels from the referenced Field or translated type, and updates with UI language', () => {
  const { container, rerender } = render(<Selector app={app} variable={{ name: 'not_a_caption', type: 'person' }} value="me" onChange={vi.fn()} />);
  expect(container.querySelector('.selector-label')?.textContent).toBe('Person');
  act(() => setLocale('hu'));
  expect(container.querySelector('.selector-label')?.textContent).toBe('Személy');
  rerender(<Selector app={app} variable={{ name: 'not_a_caption', type: 'option', entity: 'item', field: 'state' }} value={undefined} onChange={vi.fn()} />);
  expect(container.querySelector('.selector-label')?.textContent).toBe('Status');
});
