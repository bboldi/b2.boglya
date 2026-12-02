import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect, signIn } from './acceptance-fixture.ts';
import { appFrom, member, type RecordRow, type World } from '../../server/test/acceptance/helpers.ts';

async function sample(world: World) {
  const agent = await world.owner.agent();
  const search = (name: string) => ({ or: [{ field: 'name', op: 'contains', value: { var: `view.${name}` } }, { field: 'notes', op: 'contains', value: { var: `view.${name}` } }] });
  const app = await appFrom(agent, {
    dslVersion: '2', name: 'QA views', entities: [
      { key: 'project', label: 'Project', titleField: 'name', allowPrivate: true, fields: [{ key: 'name', label: 'Name', type: 'text', required: true }] },
      { key: 'exercise', label: 'Exercise', titleField: 'name', allowPrivate: false, fields: [{ key: 'name', label: 'Name', type: 'text', required: true }] },
      { key: 'entry', label: 'Entry', titleField: 'name', allowPrivate: true, fields: [
        { key: 'name', label: 'Name', type: 'text', required: true }, { key: 'notes', label: 'Notes', type: 'longText' },
        { key: 'project', label: 'Project', type: 'relation', target: 'project', required: true }, { key: 'exercise', label: 'Exercise', type: 'relation', target: 'exercise' },
        { key: 'quantity', label: 'Quantity', type: 'number', unit: 'kg' }, { key: 'amount', label: 'Amount', type: 'decimal', scale: 2, currency: 'EUR' },
        { key: 'done', label: 'Done', type: 'boolean', default: false },
        { key: 'state', label: 'State', type: 'choice', options: [{ key: 'ready', label: 'Ready', color: 'green' }, { key: 'waiting', label: 'Waiting', color: 'orange' }] },
      ] },
    ], views: [
      { key: 'projects', label: 'Projects', blocks: [{ type: 'list', entity: 'project', create: true }] },
      { key: 'open', label: 'Open entries', variables: [{ name: 'q', type: 'text' }], blocks: [{ type: 'table', entity: 'entry', leading: { control: 'check', field: 'done' }, fields: ['project', 'exercise', 'quantity', 'amount', 'state'],
        filter: { and: [{ field: 'done', op: 'eq', value: false }, search('q')] }, sort: [{ field: 'name', direction: 'asc' }], create: true, refine: true }] },
      { key: 'entries', label: 'All entries', variables: [{ name: 'q', type: 'text' }], blocks: [{ type: 'list', entity: 'entry', fields: ['amount', 'state'], filter: search('q') }] },
    ],
  });
  const appId = app.appId;
  const create = async (entity: string, values: Record<string, unknown>, visibility = 'shared') => (await world.owner.json<RecordRow[]>(`/api/apps/${appId}/records`, 'POST', { entity, items: [{ values, visibility }] }, 201))[0]!;
  const project = await create('project', { name: 'Home' });
  const exercise = await create('exercise', { name: 'Squat' });
  await create('entry', { name: 'Alpha', project: project.id, exercise: exercise.id, notes: 'needle in omitted field', amount: '0.10', quantity: 2, state: 'ready' });
  await create('entry', { name: 'Beta', project: project.id, amount: '0.20', quantity: 3, state: 'waiting' });
  await create('entry', { name: 'Excluded needle', project: project.id, done: true, amount: '100.00' });
  return { app, project, create };
}
/** The person's own order in "Filter and sort": Name, descending. */
async function sortByNameDescending(page: Page) {
  await page.getByRole('button', { name: 'Filter and sort', exact: true }).click();
  await page.getByLabel('Sort by', { exact: true }).selectOption({ label: 'Name' });
  await page.getByLabel('Direction for Name', { exact: true }).selectOption({ label: 'Descending' });
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
}

// dslVersion 1 tables also sorted by a click on a column header and summed the number columns of the loaded rows; dslVersion 2 has neither.
test('view search, privacy, the person\'s sort, and Save returning to the filtered second view', async ({ world, page, context }) => {
  const { app, project, create } = await sample(world);
  const contributor = await world.invite('Contributor');
  await member(world.owner, app.appId, contributor, 'contributor');
  await create('entry', { name: 'Private needle', project: project.id, amount: '900.00' }, 'private');
  await signIn(context, contributor);
  await page.goto(`${world.url}/a/${app.slug}/v/open`);
  const rows = page.locator('tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Alpha');
  await expect(page.getByRole('columnheader', { name: 'Name' }).getByRole('button')).toHaveCount(0);
  await sortByNameDescending(page);
  await expect(rows.first()).toContainText('Beta');
  await page.getByRole('searchbox', { name: 'Search' }).fill('needle');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Alpha');
  await expect(page.getByText('Private needle')).toHaveCount(0);
  await expect(page.getByText('Excluded needle')).toHaveCount(0);
  await expect(page).toHaveURL(/[?&]q=needle/);
  await page.getByRole('searchbox', { name: 'Search' }).fill('');
  await expect(rows).toHaveCount(2);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.getByRole('link', { name: 'Add Entry', exact: true }).click();
  await expect(page).toHaveURL(/\/new\/entry\?from=open/);
  await expect(page.getByRole('combobox', { name: 'Project', exact: true })).toHaveValue(project.id);
  await page.getByLabel('Name', { exact: true }).fill('Created from second');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/a/${app.slug}/v/open`));
  await expect(page.getByRole('link', { name: 'Created from second', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'All entries', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'All entries', exact: true })).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search' }).fill('Beta');
  await expect(page.getByRole('link', { name: 'Beta', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Alpha', exact: true })).toHaveCount(0);
});

test('390px: the table keeps its Relations and fits; a check takes the row out; the related Records of a detail show their Relations', async ({ world, page, context }) => {
  const { app, project } = await sample(world);
  await signIn(context, world.owner);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${world.url}/a/${app.slug}/v/open`);
  await expect(page.getByRole('link', { name: 'Alpha', exact: true })).toBeVisible();
  const row = page.locator('tbody tr').filter({ has: page.getByRole('link', { name: 'Alpha', exact: true }) });
  await expect(row.getByRole('link', { name: 'Squat' })).toBeVisible();
  await expect(row).toContainText('2 kg');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await row.getByRole('checkbox', { name: 'Done: Alpha' }).click();
  await expect(page.getByRole('link', { name: 'Alpha', exact: true })).toHaveCount(0);
  await page.goto(`${world.url}/a/${app.slug}/r/${project.id}`);
  const related = page.getByRole('region', { name: 'Entry — Project' });
  const entry = related.getByRole('listitem').filter({ has: page.getByRole('link', { name: 'Alpha', exact: true }) });
  await expect(entry.getByRole('link', { name: 'Squat' })).toBeVisible();
  await expect(entry).toContainText('Quantity: 2 kg');
  await expect(entry).not.toContainText('Project:');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await entry.getByRole('link', { name: 'Alpha', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Alpha', exact: true })).toBeVisible();
});

test('picker searches server titles, preserves selection, distinguishes empty results and returns from Add', async ({ world, page, context }) => {
  const { app, project, create } = await sample(world);
  await signIn(context, world.owner);
  await page.goto(`${world.url}/a/${app.slug}/new/entry?from=open`);
  await expect(page.getByRole('combobox', { name: 'Project', exact: true })).toHaveValue(project.id);
  await create('project', { name: 'Office' });
  const picker = page.getByRole('combobox', { name: 'Project', exact: true });
  await page.getByRole('searchbox', { name: 'Search Project' }).fill('Office');
  await expect(picker.getByRole('option', { name: 'Office' })).toHaveCount(1);
  await expect(picker).toHaveValue(project.id);
  await expect(picker.getByRole('option', { name: 'Home' })).toHaveCount(1);
  await page.getByRole('searchbox', { name: 'Search Project' }).fill('unmatched');
  await expect(page.getByText('No matches.', { exact: true })).toBeVisible();
  await expect(picker).toHaveValue(project.id);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.getByLabel('Name', { exact: true }).fill('Unsent entry');
  await page.getByLabel('Visibility', { exact: true }).selectOption('private');
  await page.getByRole('link', { name: 'Add Project', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'New Project', exact: true })).toBeVisible();
  await page.getByLabel('Name', { exact: true }).fill('Garden');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/a/${app.slug}/new/entry\\?from=open$`));
  await expect(page.getByRole('combobox', { name: 'Project', exact: true }).getByRole('option', { name: 'Garden' })).toHaveCount(1);
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Unsent entry');
  await expect(page.getByLabel('Visibility', { exact: true })).toHaveValue('private');
});

test('search and sort start new cursor chains after loading multiple pages', async ({ world, page, context }) => {
  const { app, project } = await sample(world);
  await world.owner.json(`/api/apps/${app.appId}/records`, 'POST', { entity: 'entry', items: Array.from({ length: 51 }, (_, index) => ({ values: { name: `Row ${String(index).padStart(2, '0')}`, project: project.id, amount: '0.01' } })) }, 201);
  await signIn(context, world.owner);
  const queries: { cursor?: string; variables?: { q?: string }; sort?: unknown }[] = [];
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/blocks/query')) queries.push(request.postDataJSON()); });
  await page.goto(`${world.url}/a/${app.slug}/v/open`);
  await expect(page.getByRole('button', { name: 'Load more', exact: true })).toBeVisible();
  await expect(page.locator('tbody tr')).toHaveCount(50);
  await page.getByRole('button', { name: 'Load more', exact: true }).click();
  await expect(page.locator('tbody tr')).toHaveCount(53);
  expect(queries.at(-1)?.cursor).toBeTruthy();
  await page.getByRole('searchbox', { name: 'Search' }).fill('Row 50');
  await expect(page.locator('tbody tr')).toHaveCount(1);
  expect(queries.at(-1)).toMatchObject({ variables: { q: 'Row 50' } });
  expect(queries.at(-1)?.cursor).toBeUndefined();
  await expect(page.locator('tbody tr')).toContainText('Row 50');
  await page.getByRole('searchbox', { name: 'Search' }).fill('');
  // Leaving a search starts paging again from page one instead of reviving cached later pages.
  await expect(page.locator('tbody tr')).toHaveCount(50);
  expect(queries.at(-1)?.cursor).toBeUndefined();
  await sortByNameDescending(page);
  await expect(page.locator('tbody tr').first()).toContainText('Row 50');
  await expect(page.locator('tbody tr')).toHaveCount(50);
  expect(queries.at(-1)?.cursor).toBeUndefined();
  expect(queries.at(-1)?.sort).toEqual([{ field: 'name', direction: 'desc' }]);
});
