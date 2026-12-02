import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { Notifications, AppNotifications } from './screens/Notifications';
import { enablePush, disablePush, notificationDestination } from './notifications';
import { reminderPayload } from './push-payload';
import { ReminderSettings } from './screens/ReminderSettings';
import { setLocale } from './i18n';
import type { App } from './runtime';
const { api }=vi.hoisted(() => ({api:vi.fn()}));
vi.mock('./api',async original => ({...await original<typeof import('./api')>(),api}));
let subscription: any, permission: string, registration: any, requestPermission: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.clearAllMocks(); sessionStorage.clear(); setLocale('en'); permission='default'; subscription=null;
  requestPermission=vi.fn(async () => permission);
  vi.stubGlobal('isSecureContext',true); vi.stubGlobal('PushManager',class {});
  vi.stubGlobal('Notification',{get permission(){return permission;},requestPermission});
  registration={active:{},pushManager:{getSubscription:vi.fn(async()=>subscription),subscribe:vi.fn(async()=>({endpoint:'https://fcm.googleapis.com/new',unsubscribe:vi.fn().mockResolvedValue(true),toJSON:()=>({endpoint:'https://fcm.googleapis.com/new',keys:{p256dh:'key',auth:'auth'}})}))}};
  vi.stubGlobal('navigator',{serviceWorker:{getRegistration:vi.fn(async()=>registration)}});
  api.mockImplementation(async (url:string) => url.endsWith('/config') ? {publicKey:'test-public-key'} : url.endsWith('/status') ? {enabled:true} : {muted:false});
});
afterEach(()=>vi.unstubAllGlobals());
function show(node:React.ReactNode){return render(<MemoryRouter><QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>{node}</QueryClientProvider></MemoryRouter>);}
it('never prompts on mount, and denied permission never subscribes',async()=>{
  show(<Notifications/>); await screen.findByRole('button',{name:'Enable notifications'}); expect(requestPermission).not.toHaveBeenCalled();
  permission='denied'; await userEvent.click(screen.getByRole('button',{name:'Enable notifications'}));
  await screen.findByText(/Notifications are blocked/); expect(registration.pushManager.subscribe).not.toHaveBeenCalled();
});
it('offers notification setup on arrival but requests browser permission only from the enable button',async()=>{
  api.mockImplementation(async url => url.endsWith('/config') ? {publicKey:'test-public-key'} : url.endsWith('/status') ? {enabled:true} : undefined);
  show(<Notifications invitationFor="ada"/>);
  await screen.findByRole('heading',{name:'Get reminders on this device'});
  expect(requestPermission).not.toHaveBeenCalled();
  permission='granted';
  registration.pushManager.subscribe.mockImplementationOnce(async()=>subscription={endpoint:'https://fcm.googleapis.com/new',unsubscribe:vi.fn()});
  await userEvent.click(screen.getByRole('button',{name:'Enable notifications'}));
  await waitFor(()=>expect(screen.queryByRole('heading',{name:'Get reminders on this device'})).toBeNull());
  expect(requestPermission).toHaveBeenCalledOnce();
  expect(api).toHaveBeenCalledWith('/api/notifications/subscriptions',expect.objectContaining({method:'POST'}));
});
it('keeps Not now for this person and tab session while Account still offers setup',async()=>{
  const first=show(<Notifications invitationFor="ada"/>);
  await userEvent.click(await screen.findByRole('button',{name:'Not now'})); first.unmount();
  const again=show(<Notifications invitationFor="ada"/>);
  expect(screen.queryByRole('button',{name:'Enable notifications'})).toBeNull(); again.unmount();
  const other=show(<Notifications invitationFor="ben"/>);
  await screen.findByRole('button',{name:'Enable notifications'}); other.unmount();
  show(<Notifications/>); await screen.findByRole('button',{name:'Enable notifications'});
  expect(requestPermission).not.toHaveBeenCalled();
});
it.each(['denied','unsupported','unconfigured','enabled'])('does not invite when notifications are %s',async status=>{
  if(status==='denied') permission='denied';
  if(status==='unsupported') vi.stubGlobal('isSecureContext',false);
  if(status==='unconfigured') api.mockResolvedValue({publicKey:null});
  if(status==='enabled') { permission='granted'; subscription={endpoint:'existing'}; }
  show(<Notifications invitationFor="ada"/>);
  await waitFor(()=>expect(api).toHaveBeenCalled());
  expect(screen.queryByRole('heading',{name:'Get reminders on this device'})).toBeNull();
  expect(requestPermission).not.toHaveBeenCalled();
});
it('requests permission before awaiting device APIs and unregisters a new subscription when server persistence fails',async()=>{
  permission='granted'; api.mockRejectedValue(new Error('network')); const work=enablePush('public-key'); expect(requestPermission).toHaveBeenCalledOnce();
  await expect(work).rejects.toThrow('network'); const fresh=await registration.pushManager.subscribe.mock.results[0].value; expect(fresh.unsubscribe).toHaveBeenCalledOnce();
});
it('replaces browser subscriptions before associating a new account; disables server before browser',async()=>{
  permission='granted'; subscription={endpoint:'old',unsubscribe:vi.fn().mockResolvedValue(true)};
  expect(await enablePush('key')).toBe(true); expect(subscription.unsubscribe).toHaveBeenCalledOnce();
  expect(api.mock.calls[0]).toEqual(['/api/notifications/subscriptions',{method:'DELETE',body:JSON.stringify({endpoint:'old'})}]);
  expect(registration.pushManager.subscribe).toHaveBeenCalledWith({userVisibleOnly:true,applicationServerKey:'key'});
  await disablePush(); expect(api.mock.calls.at(-1)?.[1].method).toBe('DELETE');
});
it('shows missing configuration and persists a per-App mute',async()=>{
  api.mockResolvedValue({publicKey:null}); const {unmount}=show(<Notifications/>); await screen.findByText(/not been configured/); expect(screen.queryByRole('button',{name:'Enable notifications'})).toBeNull(); unmount();
  api.mockImplementation(async (_url,init)=>init?.method==='PUT'?undefined:{muted:api.mock.calls.some(([,i])=>i?.method==='PUT')});
  show(<AppNotifications appId="a_123"/>); await userEvent.click(await screen.findByRole('button',{name:'Mute this App'})); await screen.findByRole('button',{name:'Unmute this App'});
  expect(api).toHaveBeenCalledWith('/api/apps/a_123/notifications',{method:'PUT',body:'{"muted":true}'});
});
it('only accepts notification record paths, never arbitrary redirects or malformed payloads',()=>{
  const url='/a/tasks/r/r_123'; expect(notificationDestination(url)).toBe(url);
  for(const bad of ['//evil.test','https://evil.test','/api/auth/sign-out','/a/tasks/r/r_123?next=https://evil.test','/a/../r/r_123']) expect(notificationDestination(bad)).toBeNull();
  const payload={id:'a'.repeat(64),title:'Tasks',body:'secret title',url}; expect(reminderPayload(payload)).toEqual(payload);
  expect(reminderPayload({...payload,title:'Boglya',body:'You have a reminder in Tasks'})).not.toBeNull();
  expect(reminderPayload({...payload,title:'😀'.repeat(80)})).not.toBeNull();
  for (const title of [undefined,null,42,'','   ','x'.repeat(81)]) expect(reminderPayload({...payload,title})).toBeNull();
  expect(reminderPayload({...payload,body:'x'.repeat(401)})).toBeNull();
  expect(reminderPayload({...payload,url:'//evil.test'})).toBeNull(); expect(reminderPayload({...payload,id:'bad'})).toBeNull();
});
it('saves reminder choices without changing other fields and exposes Spec conflicts',async()=>{
  const app={appId:'a_123',seq:1,spec:{name:'Tasks',timezone:'Europe/Budapest',entities:[{id:'e_1',key:'task',label:'Task',fields:[{id:'f_1',key:'due',label:'Due',type:'date'},{id:'f_2',key:'title',label:'Title',type:'text'},{id:'f_3',key:'on',label:'On',type:'date',remind:{before:'P0D',unless:{field:'done',op:'eq',value:true}}}]}]}} as unknown as App;
  api.mockRejectedValue({code:'CONFLICT'}); show(<ReminderSettings app={app}/>);
  await userEvent.click(screen.getByRole('checkbox',{name:'Task: Due'})); const input=screen.getByLabelText('Remind before Due'); await userEvent.selectOptions(input,'P1D');
  await userEvent.click(screen.getByRole('button',{name:'Save reminders'})); await screen.findByRole('alert');
  const sent=JSON.parse(api.mock.calls[0]![1].body); expect(sent.baseSeq).toBe(1); expect(sent.spec.entities[0].fields[0].remind).toEqual({before:'P1D'}); expect(sent.spec.entities[0].fields[1]).toEqual(app.spec.entities[0]!.fields[1]);
  // A Reminder that is left as it is keeps the condition under which it is not sent.
  expect(sent.spec.entities[0].fields[2]).toEqual(app.spec.entities[0]!.fields[2]);
  expect((screen.getByLabelText('Remind before Due') as HTMLSelectElement).value).toBe('P1D');
});
