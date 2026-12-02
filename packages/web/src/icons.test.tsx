import { expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { PLATFORM_ICONS } from '@boglya/app-spec';
import { ICONS } from './icons';
import { AppIcon, TILE } from './AppIcon';
it('the web icon map covers exactly PLATFORM_ICONS', () => { expect(Object.keys(ICONS).sort()).toEqual([...PLATFORM_ICONS].sort()); });
it('unknown or missing icons fall back to a letter tile; every accent maps to a fixed class', () => {
  const { container, rerender } = render(<AppIcon name="szokás" icon="no-such-icon" />);
  expect(container.querySelector('[data-icon="letter"] [data-letter]')?.getAttribute('data-letter')).toBe('S');
  for (const color of Object.keys(TILE)) { rerender(<AppIcon name="X" icon="activity" accentColor={color} />); expect(container.firstElementChild?.className).toContain(TILE[color as keyof typeof TILE]); }
  rerender(<AppIcon name="X" accentColor="not-a-color" />); expect(container.firstElementChild?.className).toContain('app-tile-green');
  expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
});
