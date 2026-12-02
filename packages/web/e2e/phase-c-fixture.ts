import { test as base } from './acceptance-fixture.ts';
import { allItems, create, shopping, type App, type RecordRow } from '../../server/test/acceptance/helpers.ts';

export { expect, signIn } from './acceptance-fixture.ts';
/** The Shopping List with Private Records, a Notes Field in its form and detail, and the "All items" table View; one Item, Milk. */
export const test = base.extend<{ sample: { app: App; record: RecordRow } }>({
  sample: async ({ world }, use) => {
    const app = await shopping(await world.owner.agent(), true, (spec, brief) => {
      const item = spec.entities[0]!;
      item.fields.push({ key: 'notes', label: 'Notes', type: 'longText' });
      item.form!.fields!.push('notes');
      item.detail!.fields!.push('notes');
      allItems(spec, brief);
    });
    const record = await create(world.owner, app.appId, 'Milk');
    await use({ app, record });
  },
});
