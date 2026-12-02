import { test, expect, signIn } from './acceptance-fixture.ts';
import { member, type App, type RecordRow } from '../../server/test/acceptance/helpers.ts';
import { corpus, seedApp } from '../../server/test/acceptance/ten-apps/corpus.ts';

test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

test('a rating supports touch, keyboard, Undo and read-only Viewer presentation', async ({ world, page, context }) => {
  const fixture = corpus.find(app => app.key === '04-reading')!, agent = await world.owner.agent();
  const { appId } = await agent.call<{ appId: string }>('app_create', { spec: fixture.spec, brief: fixture.brief });
  const app = await agent.call<App>('apps_describe', { appId });
  const contributor = await world.invite('contributor'), viewer = await world.invite('viewer');
  await member(world.owner, appId, contributor, 'contributor'); await member(world.owner, appId, viewer, 'viewer');
  const { ids } = await seedApp(contributor, app, fixture.seeds), id = ids.book!['the-silent-patient']!;
  await signIn(context, contributor);
  await page.goto(`${world.url}/a/${app.slug}/v/shelf`);
  // A phone board shows one column at a time; the book is finished.
  await page.getByRole('combobox', { name: /column$/ }).selectOption('done');
  const group = page.locator(`[data-record-id="${id}"]`).getByRole('radiogroup', { name: 'Rating: The Silent Patient' });
  await expect(group.getByRole('radio', { name: '3 of 5' })).toHaveAttribute('aria-checked', 'true');
  await group.getByRole('radio', { name: '5 of 5' }).tap();
  await expect(group).not.toHaveAttribute('aria-busy', 'true');
  await expect(group.getByRole('radio', { name: '5 of 5' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).tap();
  await expect(group.getByRole('radio', { name: '3 of 5' })).toHaveAttribute('aria-checked', 'true');
  await group.getByRole('radio', { name: '3 of 5' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(group).not.toHaveAttribute('aria-busy', 'true');
  await expect(group.getByRole('radio', { name: '4 of 5' })).toBeFocused();
  await expect(group.getByRole('radio', { name: '4 of 5' })).toHaveAttribute('aria-checked', 'true');
  expect((await contributor.json<RecordRow>(`/api/apps/${appId}/records/${id}`)).values.rating).toBe(4);
  await page.reload();
  // The selected column lives with the page, like a calendar's day.
  await page.getByRole('combobox', { name: /column$/ }).selectOption('done');
  await expect(group.getByRole('radio', { name: '4 of 5' })).toHaveAttribute('aria-checked', 'true');
  await page.goto(`${world.url}/home/login`); await context.clearCookies(); await signIn(context, viewer);
  await page.goto(`${world.url}/a/${app.slug}/v/shelf`);
  // The shelf follows its reader; the Viewer looks at the contributor's books.
  const person = page.getByRole('combobox', { name: 'Person' });
  await expect(person).toHaveValue(viewer.personId);
  await person.selectOption({ label: 'contributor' });
  await expect(person).toHaveValue(contributor.personId);
  await page.getByRole('combobox', { name: /column$/ }).selectOption('done');
  await expect(page.locator(`[data-record-id="${id}"]`).getByRole('img', { name: 'Rating: The Silent Patient: 4 of 5' })).toBeVisible();
  await expect(page.getByRole('radio')).toHaveCount(0);
  await page.goto(`${world.url}/a/${app.slug}/v/all`);
  await expect(page.locator(`[data-record-id="${id}"]`).getByRole('img', { name: 'Rating: 4 of 5' })).toBeVisible();
});

test('Clients exposes contact links and contact input hints on a phone', async ({ world, page, context }) => {
  const fixture = corpus.find(app => app.key === '06-crm')!, agent = await world.owner.agent();
  const { appId } = await agent.call<{ appId: string }>('app_create', { spec: fixture.spec, brief: fixture.brief });
  const app = await agent.call<App>('apps_describe', { appId }), { ids } = await seedApp(world.owner, app, fixture.seeds);
  await signIn(context, world.owner);
  await page.goto(`${world.url}/a/${app.slug}/v/clients`);
  const row = page.locator(`[data-record-id="${ids.client!['kave-bar']!}"]`).first();
  await expect(row.getByRole('link', { name: 'anna@kave.example' })).toHaveAttribute('href', 'mailto:anna@kave.example');
  await expect(row.getByRole('link', { name: '+36 (30) 123-4567' })).toHaveAttribute('href', 'tel:+36301234567');
  await row.getByRole('link', { name: 'Kávé Bár', exact: true }).tap();
  // The detail's definition list only: the View's list can still be leaving the page.
  await expect(page.getByRole('definition').getByRole('link', { name: 'anna@kave.example' })).toBeVisible();
  await page.getByRole('button', { name: 'Edit', exact: true }).tap();
  await expect(page.getByLabel('Email', { exact: true })).toHaveAttribute('type', 'email');
  await expect(page.getByLabel('Phone', { exact: true })).toHaveAttribute('inputmode', 'tel');
});
