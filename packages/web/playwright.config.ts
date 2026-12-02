import { defineConfig } from '@playwright/test';
// Reduced motion: axe samples colours at an instant, and an entrance animation (the FAB fades in) made contrast checks fail at random on slow runners.
export default defineConfig({ testDir: './e2e', workers: 1, use: { browserName: 'chromium', headless: true, contextOptions: { reducedMotion: 'reduce' } }, reporter: 'list' });
