import { afterEach, expect, it } from 'vitest';
import { create, shopping, world, type App, type World } from './helpers.ts';
let w: World;
afterEach(async () => { await w?.close(); });

it('PRD 14: forged and inaccessible App/Record IDs return indistinguishable NOT_FOUND', async () => {
  w = await world();
  const agent = await w.owner.agent(), app = await shopping(agent), record = await create(w.owner, app.appId, 'Milk');
  const outsider = await w.invite('outsider'), outsiderAgent = await outsider.agent();
  for (const appId of [app.appId, 'a_forged']) {
    expect((await outsider.request(`/api/apps/${appId}`)).status).toBe(404);
    await outsiderAgent.error('apps_describe', { appId }, 'NOT_FOUND');
    await outsiderAgent.error('records_get', { appId, recordId: record.id }, 'NOT_FOUND');
  }
  expect(await outsider.json('/api/apps')).toEqual([]);
  expect((await outsiderAgent.call<{ apps: App[] }>('apps_list')).apps).toEqual([]);
  await agent.error('apps_describe', { appId: 'a_forged' }, 'NOT_FOUND');
  await agent.error('records_get', { appId: app.appId, recordId: 'r_forged' }, 'NOT_FOUND');
  expect((await w.owner.request(`/api/apps/${app.appId}/records/r_forged`)).status).toBe(404);
}, 30000);
