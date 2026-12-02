import AxeBuilder from '@axe-core/playwright';
import { mock } from 'node:test';
import { test, expect, signIn } from './acceptance-fixture.ts';
import { member, type App } from '../../server/test/acceptance/helpers.ts';
import { NOW, TIMEZONE, corpus, seedApp } from '../../server/test/acceptance/ten-apps/corpus.ts';

test.use({ timezoneId: TIMEZONE });

for (const fixture of corpus) test(`ten-App acceptance: ${fixture.key}, every View fits and passes axe`, async ({ world, context, page }) => {
  test.setTimeout(240_000);
  // Date only: HTTP, SSE, animation and Playwright timers must keep running.
  mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) });
  try {
    await page.clock.setFixedTime(new Date(NOW));
    const contributor = await world.invite('contributor'), viewer = await world.invite('viewer');
    const agent = await world.owner.agent();
    const { appId } = await agent.call<{ appId: string }>('app_create', { spec: fixture.spec, brief: fixture.brief });
    const app = await agent.call<App>('apps_describe', { appId });
    await member(world.owner, appId, contributor, 'contributor');
    await member(world.owner, appId, viewer, 'viewer');
    const pageErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(error.message));

    for (const state of ['empty', 'seeded'] as const) {
      if (state === 'seeded') {
        const { ids } = await seedApp(contributor, app, fixture.seeds);
        if (fixture.key === '01-family-budget') await contributor.json(`/api/apps/${appId}/records`, 'POST', {
          entity: 'expense', items: [{ values: { title: 'Private acceptance present', amount: '9.99', category: ids.category!.fun }, visibility: 'private' }],
        }, 201);
        if (fixture.key === '04-reading') await contributor.json(`/api/apps/${appId}/records`, 'POST', {
          entity: 'book', items: Array.from({ length: 55 }, (_, i) => ({ values: { title: `Extra book ${String(i).padStart(2, '0')}`, status: 'want' } })),
        }, 201);
      }
      for (const [role, person] of [['contributor', contributor], ['viewer', viewer]] as const) {
        // Close the old App's SSE connection before switching the signed-in person.
        await page.goto(`${world.url}/home/login`);
        await context.clearCookies();
        await signIn(context, person);
        for (const [width, height] of [[390, 844], [1280, 900]] as const) {
          await page.setViewportSize({ width, height });
          for (const view of app.spec.views ?? []) await test.step(`${state}, ${role}, ${width}px, ${view.key}`, async () => {
            const failedQueries: string[] = [];
            const response = (response: import('@playwright/test').Response) => {
              if (response.url().includes(`/api/apps/${appId}/blocks/query`) && !response.ok()) failedQueries.push(`${response.status()} ${response.url()}`);
            };
            page.on('response', response);
            try {
              const navigation = await page.goto(`${world.url}/a/${app.slug}/v/${view.key}`);
              expect(navigation?.ok()).toBe(true);
              await expect(page.getByRole('heading', { name: view.label, exact: true }).first()).toBeVisible();
              await expect(page.locator('.spinner')).toHaveCount(0);
              await expect(page.getByRole('alert')).toHaveCount(0);
              if (state === 'empty') await expect(page.locator('.empty-state, .board-empty, .block-chart .muted').first()).toBeVisible();
              if (state === 'seeded' && fixture.key === '01-family-budget' && view.key === 'month')
                await expect(page.getByRole('link', { name: 'Private acceptance present', exact: true })).toHaveCount(role === 'contributor' ? 1 : 0);
              if (fixture.key === '01-family-budget' && (view.key === 'trend' || view.key === 'limits')) {
                const table = page.locator('.block-table');
                const total = state === 'empty' ? '€0.00' : view.key === 'trend'
                  ? role === 'contributor' ? '€683.73' : '€673.74'
                  : role === 'contributor' ? '€120.49' : '€110.50';
                if (width < 640) {
                  await expect(table.locator('tfoot')).toBeHidden();
                  await expect(table.locator('.table-totals-summary')).toBeVisible();
                  await expect(table.locator('.table-totals-summary')).toContainText(total);
                  expect(await table.locator('tbody').evaluate(node => getComputedStyle(node).display)).toBe('block');
                } else {
                  await expect(table.getByRole('rowheader', { name: 'Total', exact: true })).toBeVisible();
                  await expect(table.locator('tfoot')).toContainText(total);
                  await expect(table.locator('.table-totals-summary')).toBeHidden();
                  expect(await table.locator('thead th.numeric').first().evaluate(node => getComputedStyle(node).textAlign)).toBe('right');
                  expect(await table.locator('tfoot').evaluate(node => getComputedStyle(node).position)).toBe('static');
                }
              }

              if (state === 'seeded') {
                const derived = fixture.key === '09-plants' && view.key === 'today' ? ['Need water', 2]
                  : fixture.key === '01-family-budget' && view.key === 'limits' ? ['Over their limit', 1]
                  : fixture.key === '05-maintenance' && view.key === 'assets' ? ['Assets with open jobs', 3]
                  : fixture.key === '06-crm' && view.key === 'clients' ? ['With unpaid invoices', 2] : undefined;
                if (derived) {
                  const [label, count] = derived;
                  const list = page.locator('.data-block').filter({ has: page.getByRole('heading', { name: String(label), exact: true }) });
                  await expect(list.locator('[data-record-id]')).toHaveCount(Number(count));
                  const metric = page.getByRole('region', { name: String(label), exact: true });
                  await expect(metric.locator('.metric-value')).toHaveText(String(count));
                }
              }

              const results = await new AxeBuilder({ page }).analyze();
              await test.info().attach(`${state}-${role}-${width}-${view.key}-axe`, { body: JSON.stringify(results, null, 2), contentType: 'application/json' });
              expect.soft(results.violations.filter(violation => violation.impact === 'serious' || violation.impact === 'critical')).toEqual([]);
              expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), 'No page-wide horizontal overflow').toBeLessThanOrEqual(width);
              expect(failedQueries, 'Every Block query succeeds').toEqual([]);
              expect(pageErrors, 'No browser exceptions').toEqual([]);
            } finally { page.off('response', response); }
          });
        }
      }
    }
  } finally { mock.timers.reset(); }
});

for (const key of ['07-event', '10-trip']) test(`explicit context: ${key} waits for selection and captures the parent`, async ({ world, context, page }) => {
  const fixture = corpus.find(fixture => fixture.key === key)!, agent = await world.owner.agent();
  const { appId } = await agent.call<{ appId: string }>('app_create', { spec: fixture.spec, brief: fixture.brief });
  const app = await agent.call<App>('apps_describe', { appId });
  const { ids } = await seedApp(world.owner, app, fixture.seeds);
  await signIn(context, world.owner);
  await page.setViewportSize({ width: 390, height: 844 });
  const party = key === '07-event', variable = party ? 'event' : 'trip', view = party ? 'events' : 'packing';
  const parentId = ids[variable]![party ? 'lili-s-7th-birthday' : 'vienna-weekend']!;
  await page.goto(`${world.url}/a/${app.slug}/v/${view}?${variable}=`);
  const dependent = page.locator(party ? '.block-board' : '.data-block').last();
  const target = party ? page.locator('.block-board') : dependent;
  await expect(target.getByRole('status')).toContainText(party ? 'Choose Event' : 'Choose Trip');
  await expect(target.getByRole('link', { name: /Add / })).toHaveCount(0);
  await expect(target.locator('.record-row, .record-card')).toHaveCount(0);
  await page.locator(`[data-record-id="${parentId}"] .record-title`).click();
  await expect(page.locator(`[data-record-id="${parentId}"] .record-title`)).toHaveAttribute('aria-pressed', 'true');
  const create = target.getByRole('link', { name: /Add / }).and(target.locator('.block-head a, a.fab'));
  await expect(create).toBeVisible();
  if (party) {
    // The phone primary create control has its own space and cannot cover board cards.
    const fab = await page.locator('.fab').boundingBox(), board = await page.locator('.board').boundingBox();
    expect(fab && board && fab.y + fab.height <= board.y).toBeTruthy();
  }
  await create.click();
  await expect(page.getByText(party ? "Adding to: Lili's 7th birthday" : 'Adding to: Vienna weekend')).toBeVisible();
  const captured = JSON.parse(new URL(page.url()).searchParams.get('source')!);
  expect(captured.variables[variable]).toBe(parentId);
  await expect(page.getByRole('combobox', { name: party ? 'Event' : 'Trip', exact: true })).toHaveCount(0);
});
