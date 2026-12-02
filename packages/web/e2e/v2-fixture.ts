import { RECIPES } from '@boglya/app-spec';
import { test as base, expect } from './csp-fixture.ts';
import { world, type App, type BrowserSession, type World } from '../../server/test/acceptance/helpers.ts';

export { expect };
export { signIn } from './acceptance-fixture.ts';
// The same production server as the other suites.
export const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const fixture = await world();
    try { await use(fixture); } finally { await fixture.close(); }
  },
});
type Recipe = { spec: any; brief: any };
/** Recipe 2 in its slice 2 form: without the streak Field and the metric Block. "today" then holds one list Block at /blocks/0. */
export function habitRecipe(change: (spec: any, brief: any) => void = () => {}): Recipe {
  const { spec, brief } = structuredClone(RECIPES[1]!) as Recipe;
  spec.entities[0].fields = spec.entities[0].fields.filter((field: { key: string }) => field.key !== 'streak');
  spec.views[0].blocks = spec.views[0].blocks.filter((block: { type: string }) => block.type !== 'metric');
  spec.views[0].blocks[0].supporting = spec.views[0].blocks[0].supporting.filter((part: unknown) => part !== 'streak');
  change(spec, brief);
  return { spec, brief };
}
export const shoppingRecipe = (): Recipe => { const { spec, brief } = structuredClone(RECIPES[0]!) as Recipe; return { spec, brief }; };
export async function createApp(owner: BrowserSession, recipe: Recipe) {
  const agent = await owner.agent();
  recipe.spec.timezone ??= 'UTC';
  const { appId } = await agent.call<{ appId: string }>('app_create', recipe);
  return agent.call<App>('apps_describe', { appId });
}
/** One request per Record, a few milliseconds apart, so creation order (the default order of a Block) is the order given. */
export async function records(person: BrowserSession, appId: string, entity: string, items: object[]) {
  const ids: string[] = [];
  for (const values of items) { ids.push((await person.json<{ id: string }[]>(`/api/apps/${appId}/records`, 'POST', { entity, items: [{ values }] }, 201))[0]!.id); await new Promise(resolve => setTimeout(resolve, 3)); }
  return ids;
}
export const run = (person: BrowserSession, appId: string, action: string, recordId: string, day: string) =>
  person.json(`/api/apps/${appId}/actions/run`, 'POST', { entity: 'habit', action, recordId, context: { day } });
export const completions = async (person: BrowserSession, appId: string) =>
  (await person.json<{ records: { createdBy: string; values: { day: string } }[] }>(`/api/apps/${appId}/records/query`, 'POST', { entity: 'entry' })).records.map(record => record.values.day).sort();
/** The current day in the App's timezone (UTC unless the Spec names one), and days counted from it. */
export const today = () => new Date().toISOString().slice(0, 10);
export const addDays = (day: string, n: number) => { const date = new Date(`${day}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + n); return date.toISOString().slice(0, 10); };
export const sameWeek = (a: string, b: string) => { const monday = (day: string) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7)); return monday(a) === monday(b); };
export const HABITS = [{ name: 'Morning run', target: 3 }, { name: 'Read 20 pages', target: 5 }, { name: 'Meditate for ten minutes before the day starts', target: 7 }, { name: 'Water the plants', target: 2 }, { name: 'Call grandma', target: 1 }];
