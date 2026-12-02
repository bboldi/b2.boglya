import type { Locator, Page } from '@playwright/test';
import type { RecordRow } from '../../server/test/acceptance/helpers.ts';
import { createApp, expect, records, shoppingRecipe, signIn, test } from './v2-fixture.ts';

test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

/** Real touch events exercise native axis locking and pointer capture as well as the React handlers. */
async function swipe(page: Page, row: Locator, towardEnd: boolean, full = false) {
  await row.scrollIntoViewIfNeeded();
  const bounds = await row.boundingBox();
  if (!bounds) throw new Error('Row has no bounds');
  const from = towardEnd ? bounds.x + 24 : bounds.x + bounds.width - 24;
  const distance = full ? bounds.width - 48 : 90;
  const to = from + (towardEnd ? distance : -distance), y = bounds.y + bounds.height / 2;
  const touch = await page.context().newCDPSession(page);
  try {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from, y, id: 1 }] });
    for (let step = 1; step <= 8; step++) await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from + (to - from) * step / 8, y, id: 1 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await touch.detach(); }
}

test('full swipe completes a list row, delete requires reveal and tap, and Trash offers Undo', async ({ world, page, context }) => {
  const recipe = shoppingRecipe(), spec = recipe.spec;
  spec.entities[0].actions = [
    { key: 'complete', label: 'Complete', steps: [{ update: 'item', values: { bought: { value: true } } }] },
    { key: 'remove', label: 'Delete', steps: [{ trash: 'item' }] },
  ];
  spec.views[0].blocks[0].swipe = { start: [{ action: 'complete', icon: 'square-check', tone: 'success', full: true }], end: [{ action: 'remove', tone: 'danger' }] };
  const app = await createApp(world.owner, recipe), [id] = await records(world.owner, app.appId, 'item', [{ name: 'Milk', quantity: 1 }]);
  await signIn(context, world.owner);
  await page.goto(`${world.url}/a/${app.slug}`);
  const row = page.locator(`[data-record-id="${id}"]`);
  await expect(row.getByRole('checkbox', { name: 'Bought: Milk' })).not.toBeChecked();
  await swipe(page, row, true, true);
  await expect(row.getByRole('checkbox', { name: 'Bought: Milk' })).toBeChecked();
  expect((await world.owner.json<RecordRow>(`/api/apps/${app.appId}/records/${id}`)).values.bought).toBe(true);
  await expect(row.locator('.swipe-confirmation')).toHaveCount(0);
  await swipe(page, row, false, true);
  await expect(row).toBeVisible();
  const remove = row.getByRole('button', { name: 'Delete: Milk', exact: true });
  await expect(remove).toBeVisible();
  // A real tap: revealed buttons run on touch pointerup, so this passes even when Chromium drops the click of the first
  // tap after a swipe (seen on Android devices and after CDP-synthesized drags).
  await remove.tap();
  await expect(row).toHaveCount(0);
  const feedback = page.getByRole('region', { name: 'Action feedback' });
  await feedback.getByRole('button', { name: 'Undo', exact: true }).click(); // the snackbar is not a swipe button; see the note above
  await expect(row).toBeVisible();
  // The visible menu is the keyboard/desktop route to the same Action.
  await row.getByRole('button', { name: 'Actions: Milk' }).click();
  await expect(page.getByRole('dialog', { name: 'Actions: Milk' }).getByRole('button', { name: 'Delete: Milk' })).toBeVisible();
});
