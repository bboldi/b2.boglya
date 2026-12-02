import AxeBuilder from '@axe-core/playwright';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { member } from '../../server/test/acceptance/helpers.ts';
import { HABITS, addDays, completions, createApp, expect, habitRecipe, records, run, sameWeek, shoppingRecipe, signIn, test, today } from './v2-fixture.ts';

// The Runtime of dslVersion 2: Recipe 2 in its slice 2 form and Recipe 1. V2_SHOTS=<dir> also saves viewport screenshots.
const shots = process.env.V2_SHOTS;
const check = (page: Page, habit: string) => page.getByRole('checkbox', { name: `Done: ${habit}`, exact: true });
const progress = (page: Page, id: string) => page.locator(`[data-record-id="${id}"]`).getByRole('progressbar');
const strip = (page: Page) => page.getByRole('group', { name: 'Week', exact: true }).getByRole('button');

test('habit Today View: tick, Undo, untick, weekly progress, an earlier day on the strip, reload and return keep the day', async ({ world, context, page }) => {
  test.setTimeout(60_000);
  const app = await createApp(world.owner, habitRecipe()), day = today(), yesterday = addDays(day, -1);
  const [runId] = await records(world.owner, app.appId, 'habit', HABITS);
  await signIn(context, world.owner);
  await page.goto(`${world.url}/a/${app.slug}`);
  await expect(page.getByRole('heading', { name: 'Today', exact: true, level: 2 })).toBeVisible();
  // Navigation lists Views only: the form is not a destination.
  await expect(page.getByRole('navigation', { name: 'Habit Tracker' }).getByRole('link')).toHaveText([/^\s*Today$/, /^\s*Habits$/, 'Trash', 'Sharing', 'Settings']);
  const box = check(page, 'Morning run'), bar = progress(page, runId!);
  await expect(box).not.toBeChecked();
  await expect(bar).toHaveAttribute('aria-valuetext', '0 / 3');
  // Tick: a completion for today, the weekly progress follows, and the snackbar offers Undo.
  await box.click();
  await expect(box).toBeChecked();
  await expect(bar).toHaveAttribute('aria-valuetext', '1 / 3');
  expect(await completions(world.owner, app.appId)).toEqual([day]);
  const snackbar = page.getByRole('region', { name: 'Action feedback' });
  await expect(snackbar).toContainText('Done: Morning run');
  await snackbar.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(box).not.toBeChecked();
  await expect(bar).toHaveAttribute('aria-valuetext', '0 / 3');
  await expect(snackbar).toContainText('Undone');
  expect(await completions(world.owner, app.appId)).toEqual([]);
  // Tapping again removes the completion.
  await box.click();
  await expect(box).toBeChecked();
  await box.click();
  await expect(box).not.toBeChecked();
  await expect(snackbar).toContainText('Not done: Morning run');
  expect(await completions(world.owner, app.appId)).toEqual([]);
  // The strip ends today (max: today); the day before it records an earlier day.
  await expect(strip(page)).toHaveCount(7);
  await expect(strip(page).nth(6)).toHaveAttribute('aria-pressed', 'true');
  await strip(page).nth(5).click();
  await expect(page).toHaveURL(new RegExp(`[?&]day=${yesterday}$`));
  await expect(strip(page).nth(5)).toHaveAttribute('aria-pressed', 'true');
  await expect(box).not.toBeChecked();
  await box.click();
  await expect(box).toBeChecked();
  expect(await completions(world.owner, app.appId)).toEqual([yesterday]);
  await expect(bar).toHaveAttribute('aria-valuetext', `${sameWeek(day, yesterday) ? 1 : 0} / 3`);
  // Reload keeps the selected day.
  await page.reload();
  await expect(strip(page).nth(5)).toHaveAttribute('aria-pressed', 'true');
  await expect(check(page, 'Morning run')).toBeChecked();
  // A Record's detail returns to the View on the same day.
  await page.getByRole('link', { name: 'Morning run', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Morning run', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Back to App', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/v/today\\?day=${yesterday}$`));
  await expect(check(page, 'Morning run')).toBeChecked();
  // Back on today the habit is not ticked.
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await expect(page).not.toHaveURL(/day=/);
  await expect(strip(page).nth(6)).toHaveAttribute('aria-pressed', 'true');
  await expect(check(page, 'Morning run')).not.toBeChecked();
});

test('each member sees their own ticks, another browser follows live, and a Viewer is offered no check event', async ({ world, context, page, newContext }) => {
  test.setTimeout(60_000);
  const app = await createApp(world.owner, habitRecipe()), day = today();
  const [runId, readId] = await records(world.owner, app.appId, 'habit', HABITS);
  const kim = await world.invite('kim'), vera = await world.invite('vera');
  await member(world.owner, app.appId, kim, 'contributor'); await member(world.owner, app.appId, vera, 'viewer');
  await run(world.owner, app.appId, 'log_day', runId!, day);
  await signIn(context, world.owner);
  await page.goto(`${world.url}/a/${app.slug}`);
  await expect(check(page, 'Morning run')).toBeChecked();
  const kimContext = await newContext(); await signIn(kimContext, kim);
  const kimPage = await kimContext.newPage();
  await kimPage.goto(`${world.url}/a/${app.slug}`);
  await expect(check(kimPage, 'Morning run')).not.toBeChecked();
  await expect(progress(kimPage, runId!)).toHaveAttribute('aria-valuetext', '0 / 3');
  await check(kimPage, 'Read 20 pages').click();
  await expect(check(kimPage, 'Read 20 pages')).toBeChecked();
  await expect(progress(kimPage, readId!)).toHaveAttribute('aria-valuetext', '1 / 5');
  // The Owner's open View is queried again on the Record event, and still shows the Owner's own state.
  await run(world.owner, app.appId, 'log_day', readId!, addDays(day, 0));
  await expect(check(page, 'Read 20 pages')).toBeChecked();
  await run(world.owner, app.appId, 'unlog_day', readId!, day);
  await expect(check(page, 'Read 20 pages')).not.toBeChecked();
  await expect(check(kimPage, 'Read 20 pages')).toBeChecked();
  const veraContext = await newContext(); await signIn(veraContext, vera);
  const veraPage = await veraContext.newPage();
  await veraPage.goto(`${world.url}/a/${app.slug}`);
  await expect(veraPage.getByRole('link', { name: 'Morning run', exact: true })).toBeVisible();
  await expect(veraPage.getByRole('checkbox')).toHaveCount(0);
  await expect(veraPage.getByRole('img', { name: 'Done: Morning run: No', exact: true })).toBeVisible();
  // A switch bound to a Field is text for someone who cannot change it, and nothing offers to add a habit.
  await veraPage.goto(`${world.url}/a/${app.slug}/v/habits`);
  await expect(veraPage.getByRole('link', { name: 'Morning run', exact: true })).toBeVisible();
  await expect(veraPage.getByRole('checkbox')).toHaveCount(0);
  await expect(veraPage.getByRole('link', { name: 'Add Habit' })).toHaveCount(0);
  await expect(veraPage.locator('[data-record-id]').first()).toContainText('Yes');
});

test('Recipe 1: a check bound to a Field, quick add, done rows subdued and last; and the habit list, detail and form', async ({ world, context, page }) => {
  test.setTimeout(60_000);
  const shopping = await createApp(world.owner, shoppingRecipe());
  const [milk] = await records(world.owner, shopping.appId, 'item', [{ name: 'Milk', quantity: 2 }, { name: 'Bread' }]);
  await signIn(context, world.owner);
  await page.goto(`${world.url}/a/${shopping.slug}`);
  const rows = page.locator('.record-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Milk');
  await page.getByRole('checkbox', { name: 'Bought: Milk', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Bought: Milk', exact: true })).toBeChecked();
  await expect(rows.last()).toContainText('Milk');
  await expect(page.locator(`[data-record-id="${milk}"]`)).toHaveClass(/em-subdued/);
  await page.getByRole('region', { name: 'Action feedback' }).getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Bought: Milk', exact: true })).not.toBeChecked();
  await page.getByRole('textbox', { name: 'Quick add', exact: true }).fill('Eggs');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Eggs', exact: true })).toBeVisible();
  // The primary create control opens the Entity's form, which holds the Fields of `form` only, and returns to the View.
  await page.getByRole('link', { name: 'Add Item' }).click();
  await expect(page.getByRole('heading', { name: 'New Item', exact: true })).toBeVisible();
  await expect(page.getByLabel('Bought', { exact: true })).toHaveCount(0);
  await page.getByLabel('Name', { exact: true }).fill('Butter');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/a/${shopping.slug}/v/list$`));
  await expect(page.getByRole('link', { name: 'Butter', exact: true })).toBeVisible();

  const habits = await createApp(world.owner, habitRecipe());
  await records(world.owner, habits.appId, 'habit', HABITS);
  await page.goto(`${world.url}/a/${habits.slug}/v/habits`);
  // A switch Control bound to a yes/no Field writes it; the paused habit leaves the Today View.
  const active = page.getByRole('checkbox', { name: 'Active: Call grandma', exact: true });
  await expect(active).toBeChecked();
  await active.click();
  await expect(active).not.toBeChecked();
  await page.goto(`${world.url}/a/${habits.slug}`);
  await expect(page.getByRole('link', { name: 'Morning run', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Call grandma', exact: true })).toHaveCount(0);
  // Detail: the Rollup Field is shown read-only, the yes/no Field is a switch, completions are reachable.
  await page.getByRole('link', { name: 'Morning run', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Morning run', exact: true })).toBeVisible();
  await expect(page.locator('.detail-row', { hasText: 'This week' })).toContainText('0');
  await expect(page.getByRole('checkbox', { name: 'Active', exact: true })).toBeChecked();
  await expect(page.getByRole('region', { name: /Completion/ })).toBeVisible();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByLabel('Weekly target', { exact: true })).toHaveValue('3');
  await expect(page.getByLabel('This week', { exact: true })).toHaveCount(0);
  await page.getByLabel('Weekly target', { exact: true }).fill('4');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.detail-row', { hasText: 'Weekly target' })).toContainText('4');
});

for (const [width, height] of [[390, 844], [1280, 800]] as const) for (const colorScheme of ['light', 'dark'] as const) {
  test(`dslVersion 2 screens at ${width}px, ${colorScheme}: fit, axe and zero CSP violations`, async ({ world, context, page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme });
    const habits = await createApp(world.owner, habitRecipe()), shopping = await createApp(world.owner, shoppingRecipe()), day = today();
    const ids = await records(world.owner, habits.appId, 'habit', HABITS);
    for (const [index, days] of [[0, [0, -1, -2]], [1, [0, -1]], [2, [-1, -3]], [4, [0]]] as const) for (const offset of days) await run(world.owner, habits.appId, 'log_day', ids[index]!, addDays(day, offset));
    const items = await records(world.owner, shopping.appId, 'item', [{ name: 'Milk', quantity: 2 }, { name: 'Sourdough bread' }, { name: 'Eggs', quantity: 10 }, { name: 'Coffee beans' }, { name: 'Apples', quantity: 6 }, { name: 'Olive oil' }]);
    for (const id of items.slice(0, 2)) await world.owner.json(`/api/apps/${shopping.appId}/records/${id}`, 'PATCH', { values: { bought: true } });
    await signIn(context, world.owner);
    async function capture(name: string) {
      await expect(page.locator('.spinner')).toHaveCount(0);
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), `${name} fits viewport`).toBeLessThanOrEqual(width);
      const results = await new AxeBuilder({ page }).analyze();
      await test.info().attach(`${name}-axe`, { body: JSON.stringify(results, null, 2), contentType: 'application/json' });
      expect.soft(results.violations.filter(violation => violation.impact === 'serious' || violation.impact === 'critical').map(violation => `${violation.id}: ${violation.nodes.map(node => node.target.join(' ')).join(' | ')}`), `${name}: no serious/critical axe violations`).toEqual([]);
      if (shots) await page.screenshot({ path: join(shots, `${name}-${width}-${colorScheme}.png`) });
    }
    await page.goto(`${world.url}/a/${habits.slug}`);
    await expect(check(page, 'Morning run')).toBeChecked();
    await expect(check(page, 'Water the plants')).not.toBeChecked();
    await capture('today');
    await strip(page).nth(4).click();
    await expect(check(page, 'Read 20 pages')).not.toBeChecked();
    await expect(check(page, 'Morning run')).toBeChecked();
    await capture('earlier-day');
    await page.goto(`${world.url}/a/${habits.slug}/v/habits`);
    await expect(page.getByRole('checkbox', { name: 'Active: Morning run', exact: true })).toBeChecked();
    await capture('habits');
    await page.getByRole('link', { name: 'Morning run', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Morning run', exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: /Completion/ }).locator('.record-row')).toHaveCount(3);
    await capture('detail');
    await page.goto(`${world.url}/a/${habits.slug}/new/habit?from=habits`);
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
    await page.getByLabel('Habit', { exact: true }).fill('Evening walk');
    await capture('form');
    await page.goto(`${world.url}/a/${shopping.slug}`);
    await expect(page.getByRole('checkbox', { name: 'Bought: Milk', exact: true })).toBeChecked();
    await capture('shopping');
  });
}
