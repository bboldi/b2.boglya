import type { Request } from '@playwright/test';
import { test, expect, signIn } from './phase-c-fixture.ts';
import { member, type RecordRow } from '../../server/test/acceptance/helpers.ts';

// Changing a Record in the web app: the Entity's form opened from the detail, and the switch of a yes/no Field there.
// One-Field editing from data Blocks is covered in field-editing.spec.ts; detail editing uses the Entity form.

test('detail: the form saves once while a save is pending, sends only what changed, and a switch writes one Field', async ({ world, sample: { app, record }, context, page }) => {
  await signIn(context, world.owner);
  const endpoint = `/api/apps/${app.appId}/records/${record.id}`;
  const patches: Request[] = [];
  page.on('request', request => { if (request.method() === 'PATCH' && request.url().endsWith(endpoint)) patches.push(request); });
  await page.goto(`${world.url}/a/${app.slug}/r/${record.id}`);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const input = page.getByLabel('Quantity', { exact: true });
  await input.fill('2');
  // Hold the real response so a second Enter exercises the pending guard.
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**${endpoint}`, async route => {
    if (route.request().method() !== 'PATCH') return route.continue();
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  try {
    await input.press('Enter');
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
    await input.press('Enter');
    expect(patches).toHaveLength(1);
  } finally { release(); }
  await expect(input).toHaveCount(0);
  await page.unroute(`**${endpoint}`);
  await expect(page.locator('.detail-row', { hasText: 'Quantity' })).toContainText('2');
  expect(patches[0]!.postDataJSON()).toEqual({ values: { quantity: 2 }, ifValues: { quantity: 1 } });

  // Cancel with a change asks first; Stay keeps the draft, Discard leaves it unsaved.
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await input.fill('9');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Stay here', exact: true }).click();
  await expect(input).toHaveValue('9');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Discard and leave', exact: true }).click();
  await expect(input).toHaveCount(0);
  expect((await world.owner.json<RecordRow>(endpoint)).values.quantity).toBe(2);
  // Saving a form nobody changed writes nothing.
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(input).toHaveValue('2');
  await input.press('Enter');
  await expect(input).toHaveCount(0);
  expect(patches).toHaveLength(1);

  const bought = page.getByRole('checkbox', { name: 'Bought', exact: true });
  await bought.click();
  await expect(bought).toBeChecked();
  await expect(page.getByTestId('announcer')).toHaveText('Saved');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByLabel('Store', { exact: true }).selectOption('lidl');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(async () => (await world.owner.json<RecordRow>(endpoint)).values).toMatchObject({ quantity: 2, bought: true, store: 'lidl' });
  expect(patches.map(request => request.postDataJSON())).toEqual([{ values: { quantity: 2 }, ifValues: { quantity: 1 } }, { values: { bought: true } }, { values: { store: 'lidl' }, ifValues: { store: null } }]);
});

test('detail: while the form is open, a Field changed elsewhere follows live unless it was changed here, where the person chooses before Save', async ({ world, sample: { app, record }, context, page, newContext }) => {
  await signIn(context, world.owner);
  const second = await newContext();
  await signIn(second, world.owner);
  const other = await second.newPage();
  const path = `${world.url}/a/${app.slug}/r/${record.id}`, endpoint = `/api/apps/${app.appId}/records/${record.id}`;
  await page.goto(path);
  await other.goto(path);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByLabel('Quantity', { exact: true }).fill('7');
  await other.getByRole('button', { name: 'Edit', exact: true }).click();
  await other.getByLabel('Quantity', { exact: true }).fill('3');
  await other.getByLabel('Price', { exact: true }).fill('1.50');
  await other.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(other.getByLabel('Quantity', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Price', { exact: true })).toHaveValue('1.50');
  await expect(page.getByLabel('Quantity', { exact: true })).toHaveValue('7');
  await expect(page.getByRole('alert')).toContainText('Quantity was changed elsewhere to: 3');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Choose which value to keep for each detail changed elsewhere.')).toBeVisible();
  expect((await world.owner.json<RecordRow>(endpoint)).values).toMatchObject({ quantity: 3 });
  await page.getByRole('button', { name: 'Keep mine', exact: true }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByLabel('Quantity', { exact: true })).toHaveCount(0);
  expect((await world.owner.json<RecordRow>(endpoint)).values).toMatchObject({ quantity: 7, price: '1.50' });
  await expect(other.locator('.detail-row', { hasText: 'Quantity' })).toContainText('7');
});

test('detail: a demotion in another context closes a dirty form, saves nothing and takes Edit away', async ({ world, sample: { app, record }, context, page, newContext }) => {
  const person = await world.invite('Editor');
  await member(world.owner, app.appId, person, 'editor');
  await signIn(context, person);
  const ownerContext = await newContext();
  await signIn(ownerContext, world.owner);
  const ownerPage = await ownerContext.newPage();
  await page.goto(`${world.url}/a/${app.slug}/r/${record.id}`);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const input = page.getByLabel('Quantity', { exact: true });
  await input.fill('99');
  await ownerPage.goto(`${world.url}/a/${app.slug}/members`);
  await ownerPage.getByRole('button', { name: 'Change Editor', exact: true }).click();
  await ownerPage.locator(`#member-${person.personId}`).selectOption('viewer');
  await ownerPage.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(input).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Bought', exact: true })).toHaveCount(0);
  expect((await world.owner.json<RecordRow>(`/api/apps/${app.appId}/records/${record.id}`)).values.quantity).toBe(1);
});

test('longText: Enter adds a newline in the form and does not save; Save sends it exactly once', async ({ world, sample: { app, record }, context, page }) => {
  await signIn(context, world.owner);
  const patches: Request[] = [];
  page.on('request', request => { if (request.method() === 'PATCH' && request.url().endsWith(`/records/${record.id}`)) patches.push(request); });
  await page.goto(`${world.url}/a/${app.slug}/r/${record.id}`);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const input = page.getByLabel('Notes', { exact: true });
  await input.fill('First line');
  await input.press('Enter');
  await input.pressSequentially('Second line');
  await expect(input).toHaveValue('First line\nSecond line');
  expect(patches).toHaveLength(0);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(input).toHaveCount(0);
  await expect(page.locator('.detail-row', { hasText: 'Notes' })).toContainText('First line');
  await expect(page.locator('.detail-row', { hasText: 'Notes' })).toContainText('Second line');
  expect(patches.map(request => request.postDataJSON())).toEqual([{ values: { notes: 'First line\nSecond line' }, ifValues: { notes: null } }]);
});
