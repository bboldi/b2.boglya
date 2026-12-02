import { test, expect, signIn } from './acceptance-fixture.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import { create, password, shopping } from '../../server/test/acceptance/helpers.ts';

test('signed-in visitors see setup, can defer it, and can always find notifications in Account', async ({ page, context, world }) => {
  await signIn(context, world.owner);
  // Model the browser's Ask state; this test does not contact a push provider.
  await context.addInitScript(() => Object.defineProperty(Notification, 'permission', { get: () => 'default' }));
  await page.route('**/api/notifications/config', route => route.fulfill({json:{publicKey:'test-public-key'}}));
  await page.goto(`${world.url}/home/`);
  await expect(page.getByRole('heading',{name:'Get reminders on this device'})).toBeVisible();
  await expect(page.getByRole('button',{name:'Enable notifications'})).toBeVisible();
  await page.getByRole('button',{name:'Not now'}).click();
  await page.reload();
  await expect(page.getByRole('link',{name:'Account',exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Get reminders on this device'})).toHaveCount(0);
  await page.getByRole('link',{name:'Account',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Notifications',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Enable notifications'})).toBeVisible();
});

test('a new service worker activates without closing or reloading an existing tab', async ({ page, context, world }) => {
  await signIn(context, world.owner);
  // Chromium bypasses Playwright routing for worker script updates; serve both versions from disk.
  const file=new URL('../dist/sw.js',import.meta.url), production=readFileSync(file);
  try {
    writeFileSync(file,'self.addEventListener("install", () => self.skipWaiting()); self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));');
    await page.goto(`${world.url}/home/`);
    await page.evaluate(async()=>{await navigator.serviceWorker.ready;});
    await expect.poll(()=>page.evaluate(()=>!!navigator.serviceWorker.controller)).toBe(true);
  } finally { writeFileSync(file,production); }
  await page.evaluate(async()=>{
    (window as any).keptOpen=true;
    const changed=new Promise<void>(resolve=>navigator.serviceWorker.addEventListener('controllerchange',()=>resolve(),{once:true}));
    await (await navigator.serviceWorker.getRegistration())!.update();
    await changed;
  });
  await expect.poll(()=>page.evaluate(async()=>{const r=await navigator.serviceWorker.getRegistration();return !r?.installing&&!r?.waiting&&r?.active?.state==='activated';})).toBe(true);
  expect(await page.evaluate(()=>(window as any).keptOpen)).toBe(true);
});

test('reminder settings persist, members can mute, and missing operator configuration is clear', async ({ page, context, world }) => {
  await signIn(context, world.owner);
  const agent = await world.owner.agent('build');
  const app = await shopping(agent);
  await world.owner.json(`/api/apps/${app.appId}`, 'PUT', { baseSeq: app.seq, spec: { ...app.spec, entities: app.spec.entities.map((e, i) => i ? e : { ...e, fields: [...e.fields, { key: 'due', label: 'Due', type: 'date' }] }) } });
  await page.goto(`${world.url}/home/account`);
  await expect(page.getByText('Notifications have not been configured by the server operator yet.')).toBeVisible();
  await page.goto(`${world.url}/a/${app.slug}/settings`);
  await page.getByRole('checkbox', { name: /Due/ }).check();
  await page.getByLabel('Remind before Due').selectOption('P1D');
  await page.getByRole('button', { name: 'Save reminders' }).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Remind before Due')).toHaveValue('P1D');
  await page.getByRole('button', { name: 'Mute this App' }).click();
  await expect(page.getByRole('button', { name: 'Unmute this App' })).toBeVisible();
  await page.reload(); await expect(page.getByRole('button', { name: 'Unmute this App' })).toBeVisible();
});

test('the production service worker tags repeated reminders with the same occurrence ID and confines clicks to Record routes', async ({ page, context, world }) => {
  await signIn(context, world.owner); await page.goto(`${world.url}/home/`);
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  const result = await worker.evaluate(async () => {
    const scope = globalThis as any;
    const shown: any[] = [], opened: string[] = [];
    scope.registration.showNotification = async (title: string, options: unknown) => { shown.push({title,options}); };
    scope.clients.matchAll = async () => [];
    scope.clients.openWindow = async (url: string) => { opened.push(url); return null; };
    const payload = { id:'a'.repeat(64),title:'Boglya',body:'You have a reminder in Tasks',url:'/a/tasks/r/r_123' };
    const push = async (data: unknown) => {
      let work: Promise<unknown> | undefined;
      const event = new scope.PushEvent('push', {data:JSON.stringify(data)});
      Object.defineProperty(event,'waitUntil',{value:(promise: Promise<unknown>)=>{work=promise;}});
      scope.dispatchEvent(event); await work;
    };
    await push(payload); await push(payload);
    await push({...payload,id:'b'.repeat(64),url:'https://evil.example/'});
    const click = async (url: string) => {
      let work: Promise<unknown> | undefined;
      const event = new Event('notificationclick');
      Object.defineProperties(event,{notification:{value:{close(){},data:{url}}},waitUntil:{value:(p:Promise<unknown>)=>{work=p;}}});
      scope.dispatchEvent(event); await work;
    };
    await click(payload.url); await click('https://evil.example/');
    return { shown, opened };
  });
  expect(result.shown).toHaveLength(2);
  expect(result.shown[1].options.tag).toBe(result.shown[0].options.tag);
  expect(result.shown[0].options.tag).toBe('a'.repeat(64));
  expect(result.opened).toEqual([`${world.url}/a/tasks/r/r_123`]);
});


test('a notification Record destination survives login and is still checked for access', async ({ page, world }) => {
  const agent=await world.owner.agent('build'), app=await shopping(agent), record=await create(world.owner,app.appId,'Reminder destination');
  const path=`/a/${app.slug}/r/${record.id}`;
  await page.goto(world.url+path);
  await expect(page).toHaveURL(world.url+'/home/login?next='+encodeURIComponent(path));
  await page.getByLabel('Email',{exact:true}).fill(world.owner.email);
  await page.getByLabel('Password',{exact:true}).fill(password);
  await page.getByRole('button',{name:'Sign in with password'}).click();
  await expect(page).toHaveURL(world.url+path);
  await expect(page.getByRole('heading',{name:'Reminder destination'})).toBeVisible();
});
