import { test as base, expect, type BrowserContext, type BrowserContextOptions } from '@playwright/test';

type Violation = { documentURI: string; effectiveDirective: string; blockedURI: string; disposition: string; originalPolicy: string };
type Fixtures = {
  expectViolations: boolean;
  cspViolations: Violation[];
  newContext(options?: BrowserContextOptions): Promise<BrowserContext>;
};

async function collect(context: BrowserContext, violations: Violation[]) {
  await context.exposeBinding('__cspViolation', (_source, violation: Violation) => { violations.push(violation); });
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', event => {
      const report = (window as unknown as { __cspViolation(violation: Violation): Promise<void> }).__cspViolation;
      void report({ documentURI: event.documentURI, effectiveDirective: event.effectiveDirective, blockedURI: event.blockedURI, disposition: event.disposition, originalPolicy: event.originalPolicy });
    });
  });
}

async function drain(context: BrowserContext) {
  // CSP events are queued tasks; let the last action report before checking or closing its page.
  for (const page of context.pages()) {
    if (!page.isClosed()) await page.evaluate(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
  }
}

export const test = base.extend<Fixtures>({
  bypassCSP: false,
  expectViolations: [false, { option: true }],
  cspViolations: [async ({ expectViolations }, use) => {
    const violations: Violation[] = [];
    await use(violations);
    if (expectViolations) expect(violations.length, 'The positive control must report a CSP violation').toBeGreaterThan(0);
    else expect(violations, 'Unexpected CSP violations').toEqual([]);
  }, { auto: true }],
  context: async ({ context, bypassCSP, cspViolations }, use) => {
    expect(bypassCSP, 'CSP enforcement must stay enabled').toBe(false);
    await collect(context, cspViolations);
    await use(context);
    await drain(context);
  },
  newContext: async ({ browser, contextOptions, cspViolations }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async (options = {}) => {
      const context = await browser.newContext({ ...contextOptions, ...options, bypassCSP: false });
      contexts.push(context);
      await collect(context, cspViolations);
      return context;
    });
    for (const context of contexts) { await drain(context); await context.close(); }
  },
});
export { expect };
