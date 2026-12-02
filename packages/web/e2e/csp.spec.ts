import type { Page } from '@playwright/test';
import { test, expect } from './acceptance-fixture.ts';

test.use({ expectViolations: true });

// ADR 0006: an inline script must be blocked and reported; an inline style must apply without a report.
async function probe(page: Page) {
  await page.evaluate(() => {
    const style = document.createElement('div');
    style.textContent = 'CSP positive control';
    document.body.append(style);
    style.setAttribute('style', 'color:red');
    if (getComputedStyle(style).color !== 'rgb(255, 0, 0)') throw new Error('Inline style was blocked');
    const script = document.createElement('script');
    script.textContent = 'window.__inlineScriptRan = true';
    document.body.append(script);
    if ((window as unknown as { __inlineScriptRan?: boolean }).__inlineScriptRan) throw new Error('Inline script was not blocked');
  });
}

test('CSP collector reports blocked inline scripts across navigation, pages and contexts; inline styles are allowed', async ({ world, context, page, newContext, cspViolations }) => {
  const response = await page.goto(`${world.url}/home/login`);
  const header = response!.headers()['content-security-policy']!;
  expect(header).toContain("default-src 'self'");
  expect(header.split(';').map(directive => directive.trim())).toContain("script-src 'self'");
  const meta = (await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content'))!.split(';').map(directive => directive.trim());
  expect(meta).toContain("script-src 'self'");
  expect(meta).toContain("style-src 'self' 'unsafe-inline'");
  const count = () => cspViolations.filter(event => event.effectiveDirective === 'script-src-elem' && event.blockedURI === 'inline' && event.disposition === 'enforce').length;
  await probe(page);
  await expect.poll(count).toBeGreaterThan(0);
  let before = count();
  await page.reload();
  await probe(page);
  await expect.poll(count).toBeGreaterThan(before);
  before = count();
  const other = await context.newPage();
  await other.goto(`${world.url}/home/login`);
  await probe(other);
  await expect.poll(count).toBeGreaterThan(before);
  before = count();
  const separate = await newContext();
  const separatePage = await separate.newPage();
  await separatePage.goto(`${world.url}/home/login`);
  await probe(separatePage);
  await expect.poll(count).toBeGreaterThan(before);
  expect(cspViolations.every(event => event.effectiveDirective === 'script-src-elem' && event.blockedURI === 'inline')).toBe(true);
});
