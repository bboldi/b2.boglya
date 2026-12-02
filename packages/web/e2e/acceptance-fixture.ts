import type { BrowserContext } from '@playwright/test';
import { test as base, expect } from './csp-fixture.ts';
import type { McpObserver } from '../../server/src/observation.ts';
import { world, type BrowserSession, type World } from '../../server/test/acceptance/helpers.ts';

// One production server per test, one Playwright worker: startServer owns process-global live hooks.
export const test = base.extend<{ world: World; mcpObserver: McpObserver | undefined }>({
  mcpObserver: [undefined, { option: true }],
  world: async ({ mcpObserver }, use) => {
    const fixture = await world(mcpObserver);
    try { await use(fixture); } finally { await fixture.close(); }
  },
});
export { expect };
export async function signIn(context: BrowserContext, person: BrowserSession) {
  await context.addCookies([...person.cookies].map(([name, value]) => ({ name, value, url: person.url })));
}
