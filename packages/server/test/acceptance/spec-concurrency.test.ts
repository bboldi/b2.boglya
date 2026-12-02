import { afterEach, expect, it } from 'vitest';
import { shopping, world, type App, type World } from './helpers.ts';
let w: World;
afterEach(async () => { await w?.close(); });

it('PRD 14: simultaneous same-base app_update_spec calls produce one success and one CONFLICT', async () => {
  w = await world();
  const agent = await w.owner.agent(), app = await shopping(agent);
  const results = await Promise.all(['First', 'Second'].map(name => agent.result('app_update_spec', { appId: app.appId, baseSeq: 1, spec: { ...app.spec, name } })));
  expect(results.filter(result => !result.isError)).toHaveLength(1);
  expect(JSON.parse(results.find(result => result.isError)!.content[0]!.text)).toMatchObject({ code: 'CONFLICT' });
  expect((await agent.call<App>('apps_describe', { appId: app.appId })).seq).toBe(2);
  expect((await w.owner.json<{ seq: number }[]>(`/api/apps/${app.appId}/versions`)).map(v => v.seq)).toEqual([2, 1]);
}, 30000);
