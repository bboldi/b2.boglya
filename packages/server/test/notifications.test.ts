import { afterEach, expect, it, vi } from 'vitest';
import { createECDH } from 'node:crypto';
import webpush from 'web-push';
import type { AppSpec } from '@boglya/app-spec';
import { testDb } from './helpers.ts';
import { describeApp, restoreVersion, setMember } from '../src/domain/apps.ts';
import { create as createApp, update as updateSpec } from './fixtures.ts';
import { createRecords, deleteRecords, restoreRecords, setVisibility, updateRecord, __testHooks } from '../src/domain/records.ts';
import { reminderInstant } from '../src/domain/reminders.ts';
import { parseSubscription, pushConfig, subscribe } from '../src/domain/push.ts';
import { startPushWorker } from '../src/ops/push.ts';
import type { Actor } from '../src/domain/policy.ts';

const cfg = { ...webpush.generateVAPIDKeys(), subject: 'mailto:operator@example.com' };
const key = createECDH('prime256v1'); key.generateKeys();
const sub = (id = 'one') => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, keys: { p256dh: key.getPublicKey().toString('base64url'), auth: Buffer.alloc(16, 1).toString('base64url') } });
const actor = (personId: string): Actor => ({ personId, via: 'web', isBuilder: true, isOperator: false });
const now = new Date('2030-03-31T07:00:00.000Z');
const close: (() => Promise<void>)[] = [];
afterEach(async () => { for (const fn of close.splice(0)) await fn(); vi.useRealTimers(); vi.restoreAllMocks(); __testHooks.afterUpdate = undefined; });
async function world() {
  vi.useFakeTimers(); vi.setSystemTime(now);
  const db = await testDb();
  for (const id of ['owner','editor','viewer']) {
    db.prepare('INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,1,?,?)').run(id,id,`${id}@example.com`,now.toISOString(),now.toISOString());
    db.prepare('INSERT INTO session(id,token,userId,expiresAt,createdAt,updatedAt) VALUES(?,?,?,?,?,?)').run(id,id,id,now.getTime()+7*86400_000,now.getTime(),now.getTime());
  }
  const spec = { dslVersion: '2', name: 'Tasks', timezone: 'Europe/Budapest', entities: [{ key:'task',label:'Task',titleField:'title',assigneeField:'who',allowPrivate:true,
    fields:[{key:'title',label:'Title',type:'text'}, {key:'due',label:'Due',type:'date',remind:{before:'P0D',unless:{field:'done',op:'eq',value:true}}}, {key:'who',label:'Who',type:'person'}, {key:'done',label:'Done',type:'boolean'}] }],
    views:[{key:'all',label:'All',blocks:[{type:'list',entity:'task',create:true,leading:{control:'check',field:'done'}}]}] };
  const { appId } = createApp(db,actor('owner'),spec);
  setMember(db,actor('owner'),appId,'editor','editor'); setMember(db,actor('owner'),appId,'viewer','viewer');
  for (const id of ['owner','editor']) subscribe(db,id,id,sub(id),cfg.publicKey);
  const send = vi.fn().mockResolvedValue({ statusCode:201 });
  const worker = startPushWorker(db,cfg,send);
  close.push(async () => { await worker.stop(); db.close(); });
  const record = (values: Record<string,unknown> = {}, visibility: 'shared'|'private' = 'shared') => createRecords(db,actor('editor'),appId,'task',[{values:{title:'secret title',due:'2030-03-31',...values},visibility}])[0]!;
  return { db,appId,spec,send,worker,record };
}
it('uses calendar days across DST; time offsets are elapsed; handles spring gap and autumn overlap deterministically', () => {
  expect(reminderInstant('2030-03-31','date','P1D','Europe/Budapest')).toBe('2030-03-30T08:00:00.000Z');
  expect(reminderInstant('2030-03-31','date','PT24H','Europe/Budapest')).toBe('2030-03-30T07:00:00.000Z');
  expect(reminderInstant('2030-03-31T07:00:00Z','dateTime','PT2H','Europe/Budapest')).toBe('2030-03-31T05:00:00.000Z');
  expect(reminderInstant('2030-03-31','date','P0D','Europe/Budapest','02:30')).toBe('2030-03-31T01:30:00.000Z');
  expect(reminderInstant('2030-10-27','date','P0D','Europe/Budapest','02:30')).toBe('2030-10-27T00:30:00.000Z');
  expect(reminderInstant('2030-03-31','date','P999999999999999999999D','UTC')).toBeNull();
});
it('validates VAPID configuration and blocks SSRF, credentials and malformed subscription keys', () => {
  expect(pushConfig({})).toBeUndefined();
  expect(() => pushConfig({ VAPID_SUBJECT:cfg.subject })).toThrow(/VAPID/);
  expect(pushConfig({ VAPID_SUBJECT:cfg.subject,VAPID_PUBLIC_KEY:cfg.publicKey,VAPID_PRIVATE_KEY:cfg.privateKey })).toEqual(cfg);
  expect(parseSubscription(sub())).toEqual(sub());
  expect(parseSubscription({ ...sub(), endpoint: 'https://%66cm.googleapis.com/push' }).endpoint).toBe('https://fcm.googleapis.com/push');
  for (const endpoint of ['https://127.0.0.1/a','http://fcm.googleapis.com/a','https://fcm.googleapis.com.evil.com/a','https://user:pass@fcm.googleapis.com/a','https://fcm.googleapis.com:444/a','https://web.push.apple.com@localhost/a']) expect(() => parseSubscription({...sub(),endpoint})).toThrow();
  expect(() => parseSubscription({...sub(),keys:{...sub().keys,p256dh:Buffer.alloc(65).toString('base64url')}})).toThrow();
});
it('delivers the App and Record titles to creator or assignee with high urgency, and persists dedupe across worker restart', async () => {
  const { db,appId,worker,send,record } = await world();
  const r = record(); await worker.tick(now);
  expect(send).toHaveBeenCalledTimes(1); expect(send.mock.calls[0]![0].endpoint).toBe(sub('editor').endpoint);
  const payload = JSON.parse(send.mock.calls[0]![1]);
  expect(payload).toEqual({ id: expect.stringMatching(/^[a-f0-9]{64}$/), title: 'Tasks', body: 'secret title', url: `/a/tasks/r/${r.id}` });
  expect(send.mock.calls[0]![2]).toEqual({ TTL: 86400, topic: payload.id.slice(0,32), urgency: 'high' });
  await worker.stop(); const restarted = startPushWorker(db,cfg,send); close.unshift(() => restarted.stop());
  await restarted.tick(now); expect(send).toHaveBeenCalledTimes(1);
  record({ who:'owner' }); await restarted.tick(now); expect(send).toHaveBeenCalledTimes(2); expect(send.mock.calls[1]![0].endpoint).toBe(sub('owner').endpoint);
  expect(describeApp(db,actor('owner'),appId).spec.entities[0]!.fields[1]).toHaveProperty('remind');
});
it('shows a private Record title to its creator alone', async () => {
  const { worker,send,record } = await world(); const r = record({},'private');
  await worker.tick(now);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]![0].endpoint).toBe(sub('editor').endpoint);
  expect(JSON.parse(send.mock.calls[0]![1])).toMatchObject({ title: 'Tasks', body: 'secret title', url: `/a/tasks/r/${r.id}` });
});
it.each(['en','hu'])('uses the existing %s wording when the Record title is missing, empty or blank', async locale => {
  const { db,worker,send,record } = await world();
  db.prepare('UPDATE "user" SET locale=? WHERE id=?').run(locale,'editor');
  for (const title of [undefined,'','   ']) record({title});
  await worker.tick(now);
  expect(send).toHaveBeenCalledTimes(3);
  for (const [,payload] of send.mock.calls) expect(JSON.parse(payload)).toMatchObject({ title: 'Tasks', body: locale === 'hu' ? 'Emlékeztetőd van itt: Tasks' : 'You have a reminder in Tasks' });
});
it('uses generic wording when a computed title cannot resolve, and Boglya if the App name is empty', async () => {
  const { db,appId,worker,send,record } = await world();
  const s: AppSpec = describeApp(db,actor('owner'),appId).spec;
  s.entities[0]!.fields.push({ key:'display',label:'Display',type:'computed',resultType:'text',expression:{fn:'upper',args:[{field:'title'}]} });
  s.entities[0]!.titleField = 'display'; updateSpec(db,actor('owner'),appId,1,s);
  record({title:undefined}); db.prepare('UPDATE app SET name=? WHERE id=?').run('',appId);
  await worker.tick(now);
  expect(send).toHaveBeenCalledTimes(1);
  expect(JSON.parse(send.mock.calls[0]![1])).toMatchObject({ title: 'Boglya', body: 'You have a reminder in Boglya' });
});
it.each(['choice','computed'] as const)('re-reads the App name, titleField and values before each send for a %s title', async type => {
  const { db,appId,worker,send,record } = await world(); const r = record();
  subscribe(db,'editor','editor',sub('second-device'),cfg.publicKey);
  send.mockImplementationOnce(async () => {
    const s: AppSpec = describeApp(db,actor('owner'),appId).spec;
    s.name = 'Current App'; s.entities[0]!.titleField = 'display';
    s.entities[0]!.fields.push(type === 'choice'
      ? { key:'display',label:'Display',type:'choice',options:[{key:'open',label:'Open task'}] }
      : { key:'display',label:'Display',type:'computed',resultType:'text',expression:{fn:'upper',args:[{field:'title'}]} });
    updateSpec(db,actor('owner'),appId,1,s);
    updateRecord(db,actor('editor'),appId,r.id,{title:'current title',...(type === 'choice' ? {display:'open'} : {})});
    return {statusCode:201};
  });
  await worker.tick(now);
  expect(send).toHaveBeenCalledTimes(2);
  expect(JSON.parse(send.mock.calls[0]![1])).toMatchObject({ title: 'Tasks', body: 'secret title' });
  expect(JSON.parse(send.mock.calls[1]![1])).toMatchObject({ title: 'Current App', body: type === 'choice' ? 'Open task' : 'CURRENT TITLE' });
});
it('truncates long Record titles to 120 characters with an ellipsis without splitting Unicode characters', async () => {
  const { worker,send,record } = await world(); record({title:'x'.repeat(118)+'😀'+'x'.repeat(30)});
  await worker.tick(now);
  expect(send).toHaveBeenCalledTimes(1);
  const payload = JSON.parse(send.mock.calls[0]![1]);
  expect(payload.body).toBe('x'.repeat(118)+'😀…'); expect([...payload.body]).toHaveLength(120);
  const boundaryTitle = 'x'.repeat(120); record({title:boundaryTitle}); await worker.tick(now);
  expect(send).toHaveBeenCalledTimes(2); expect(JSON.parse(send.mock.calls[1]![1]).body).toBe(boundaryTitle);
});
it('clips App names over 80 characters so the service worker still shows the reminder', async () => {
  const { db,appId,worker,send,record } = await world(); db.prepare('UPDATE app SET name=? WHERE id=?').run('A'.repeat(200),appId); record();
  await worker.tick(now);
  const payload = JSON.parse(send.mock.calls[0]![1]);
  expect(payload.title).toBe('A'.repeat(79)+'…'); expect([...payload.title]).toHaveLength(80); // web reminderPayload accepts at most 80
});
it('passes high urgency through the default web-push sender', async () => {
  const { db,worker,record } = await world(); record(); await worker.stop();
  const send = vi.spyOn(webpush,'sendNotification').mockResolvedValue({statusCode:201,body:'',headers:{}});
  const defaultWorker = startPushWorker(db,cfg); close.unshift(() => defaultWorker.stop());
  await defaultWorker.tick(now);
  expect(send).toHaveBeenCalledTimes(1);
  const payload = JSON.parse(send.mock.calls[0]![1] as string);
  expect(send.mock.calls[0]![2]).toEqual({ TTL:86400,topic:payload.id.slice(0,32),urgency:'high',vapidDetails:cfg,timeout:5000 });
});
it('reconciles edits, trash, restore, finished tasks and Spec restore in the same transaction', async () => {
  const { db,appId,record,worker,send } = await world(); const r = record();
  const active = () => db.prepare('SELECT due_at FROM reminder_occurrence WHERE active=1').all();
  updateRecord(db,actor('editor'),appId,r.id,{due:'2030-04-01'}); expect(active()).toEqual([{due_at:'2030-04-01T07:00:00.000Z'}]);
  deleteRecords(db,actor('editor'),appId,[r.id]); expect(active()).toEqual([]);
  restoreRecords(db,actor('editor'),appId,[r.id]); expect(active()).toHaveLength(1);
  updateRecord(db,actor('editor'),appId,r.id,{done:true}); expect(active()).toEqual([]);
  updateRecord(db,actor('editor'),appId,r.id,{done:false,due:'2030-03-31'});
  const s = describeApp(db,actor('owner'),appId).spec;
  updateSpec(db,actor('owner'),appId,1,{...s,reminderTime:'10:00'}); expect(active()).toEqual([{due_at:'2030-03-31T08:00:00.000Z'}]);
  restoreVersion(db,actor('owner'),appId,1,2); await worker.tick(now); expect(send).toHaveBeenCalledTimes(1);
});
it('rolls back queue changes with a failed Record write', async () => {
  const { db,appId,record } = await world(); const r = record();
  __testHooks.afterUpdate = () => { throw Error('rollback'); };
  expect(() => updateRecord(db,actor('editor'),appId,r.id,{due:'2030-04-01'})).toThrow('rollback');
  expect(db.prepare('SELECT due_at FROM reminder_occurrence WHERE active=1').get()).toEqual({due_at:now.toISOString()});
});
it.each(['mute','remove','private','session','expired','person'] as const)('checks %s again at send time', async mode => {
  const { db,appId,record,worker,send } = await world(); const r=record({who:'editor'});
  if (mode==='mute') db.prepare('UPDATE app_member SET notifications_muted=1 WHERE person_id=?').run('editor');
  if (mode==='remove') setMember(db,actor('owner'),appId,'editor',null);
  if (mode==='private') { updateRecord(db,actor('editor'),appId,r.id,{who:'viewer'}); subscribe(db,'viewer','viewer',sub('viewer'),cfg.publicKey); setVisibility(db,actor('editor'),appId,r.id,'private'); }
  if (mode==='session') db.prepare('DELETE FROM session WHERE id=?').run('editor');
  if (mode==='expired') db.prepare('UPDATE session SET expiresAt=? WHERE id=?').run(now.getTime()-1,'editor');
  if (mode==='person') db.prepare('UPDATE "user" SET removedAt=? WHERE id=?').run(now.toISOString(),'editor');
  await worker.tick(now); expect(send).not.toHaveBeenCalled();
});
it('retries transient failure with the same ID; cancels stale attempts; expires at 24 hours', async () => {
  const { db,appId,record,worker,send } = await world(); const r=record(); send.mockRejectedValueOnce({statusCode:503});
  await worker.tick(now); expect(send).toHaveBeenCalledTimes(1);
  await worker.tick(now); expect(send).toHaveBeenCalledTimes(1);
  vi.setSystemTime(new Date(now.getTime()+120_000)); await worker.tick(new Date()); expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0]![1]).toBe(send.mock.calls[1]![1]);
  updateRecord(db,actor('editor'),appId,r.id,{due:'2030-04-01'});
  vi.setSystemTime(new Date('2030-04-02T07:00:00.000Z')); await worker.tick(new Date()); expect(send).toHaveBeenCalledTimes(2);
  expect(db.prepare("SELECT count(*) AS n FROM push_delivery WHERE state='sent'").get()!.n).toBe(1);
});
it('cancels a queued retry on trash and reschedules on restore without repeating successful sends', async () => {
  const { db,appId,record,worker,send }=await world(); const r=record(); send.mockRejectedValueOnce({statusCode:429}); await worker.tick(now);
  deleteRecords(db,actor('editor'),appId,[r.id]); vi.setSystemTime(new Date(now.getTime()+120_000)); await worker.tick(new Date()); expect(send).toHaveBeenCalledTimes(1);
  restoreRecords(db,actor('editor'),appId,[r.id]); await worker.tick(new Date()); expect(send).toHaveBeenCalledTimes(2);
  deleteRecords(db,actor('editor'),appId,[r.id]); restoreRecords(db,actor('editor'),appId,[r.id]); await worker.tick(new Date()); expect(send).toHaveBeenCalledTimes(2);
  db.prepare('DELETE FROM record WHERE id=?').run(r.id); expect(db.prepare('SELECT * FROM push_delivery').all()).toEqual([]);
});
it('drops expired provider endpoints and rejects cross-account subscription takeover', async () => {
  const { db,record,worker,send }=await world();
  expect(() => subscribe(db,'owner','owner',sub('editor'),cfg.publicKey)).toThrow(/Subscribe again/);
  record(); send.mockRejectedValueOnce({statusCode:410}); await worker.tick(now);
  expect(db.prepare('SELECT * FROM push_subscription WHERE person_id=?').all('editor')).toEqual([]);
});
it('a Reminder without unless is sent whatever else the Record says', async () => {
  const { appId,db,record,worker,send }=await world();
  const s=structuredClone(describeApp(db,actor('owner'),appId).spec) as any; delete s.entities[0].fields[1].remind.unless; updateSpec(db,actor('owner'),appId,1,s);
  record({done:true}); await worker.tick(now); expect(send).toHaveBeenCalledTimes(1);
});
it('unless: a finished Record does not remind; taking the tick back reminds again, once', async () => {
  const { db,appId,record,worker,send }=await world();
  const pending = () => db.prepare("SELECT state FROM push_delivery ORDER BY rowid").all().map(r => r.state);
  // Never ticked: an empty yes/no Field is not "done".
  const open = record(); const finished = record({done:true});
  expect(db.prepare('SELECT record_id FROM reminder_occurrence WHERE active=1').all()).toEqual([{record_id:open.id}]);
  await worker.tick(now); expect(send).toHaveBeenCalledTimes(1);
  // Ticked after the Reminder went out, and unticked again: nothing is sent twice.
  updateRecord(db,actor('editor'),appId,open.id,{done:true}); updateRecord(db,actor('editor'),appId,open.id,{done:false});
  await worker.tick(now); expect(send).toHaveBeenCalledTimes(1);
  // The finished one is reminded of as soon as its tick is taken back, if its time has not passed.
  updateRecord(db,actor('editor'),appId,finished.id,{done:false}); await worker.tick(now); expect(send).toHaveBeenCalledTimes(2);
  expect(pending()).toEqual(['sent','sent']);
  // A queued Reminder is cancelled by the tick and comes back with it.
  const queued = record({due:'2030-04-01'}); send.mockRejectedValueOnce({statusCode:503});
  vi.setSystemTime(new Date('2030-04-01T07:00:00.000Z')); await worker.tick(new Date()); expect(send).toHaveBeenCalledTimes(3);
  updateRecord(db,actor('editor'),appId,queued.id,{done:true}); expect(pending().at(-1)).toBe('cancelled');
  vi.setSystemTime(new Date('2030-04-01T07:05:00.000Z')); await worker.tick(new Date()); expect(send).toHaveBeenCalledTimes(3);
  updateRecord(db,actor('editor'),appId,queued.id,{done:false}); await worker.tick(new Date()); expect(send).toHaveBeenCalledTimes(4);
});
it('unless: adding it to the App Spec cancels the Reminders of Records that are finished already', async () => {
  const { db,appId,record,worker,send }=await world();
  const s=structuredClone(describeApp(db,actor('owner'),appId).spec) as any; const unless=s.entities[0].fields[1].remind.unless;
  delete s.entities[0].fields[1].remind.unless; updateSpec(db,actor('owner'),appId,1,s);
  record({done:true}); record({done:false,title:'open'});
  expect(db.prepare('SELECT count(*) AS n FROM reminder_occurrence WHERE active=1').get()!.n).toBe(2);
  s.entities[0].fields[1].remind.unless=unless; updateSpec(db,actor('owner'),appId,2,s);
  expect(db.prepare('SELECT count(*) AS n FROM reminder_occurrence WHERE active=1').get()!.n).toBe(1);
  await worker.tick(now); expect(send).toHaveBeenCalledTimes(1);
});
it('unless: a group of conditions over several Fields, each remindable Field with its own', async () => {
  const { db,appId,record,worker,send }=await world(); const s=structuredClone(describeApp(db,actor('owner'),appId).spec) as any;
  s.entities[0].fields.push({key:'n',label:'N',type:'number'}, {key:'at',label:'At',type:'dateTime',remind:{before:'PT1H'}});
  s.entities[0].fields[1].remind.unless={or:[{field:'done',op:'eq',value:true},{and:[{field:'n',op:'gte',value:3},{not:{field:'title',op:'contains',value:'URGENT'}}]}]};
  updateSpec(db,actor('owner'),appId,1,s);
  const at=new Date(now.getTime()+3600_000).toISOString();
  record({n:3}); record({n:3,title:'urgent thing'}); record({n:2}); record({done:true,at});
  // due reminds for "urgent thing" and n=2; at has no unless, so it reminds although the Record is done.
  expect(db.prepare('SELECT count(*) AS n FROM reminder_occurrence WHERE active=1').get()!.n).toBe(3);
  await worker.tick(now); expect(send).toHaveBeenCalledTimes(3);
});

it('preserves exact dateTime instants in a DST overlap and supports early calendar years', () => {
  expect(reminderInstant('2030-10-27T01:30:00Z','dateTime','P0D','Europe/Budapest')).toBe('2030-10-27T01:30:00.000Z');
  expect(reminderInstant('0001-01-01','date','P0D','UTC')).toBe('0001-01-01T09:00:00.000Z');
});
it('does not revive a muted occurrence on an unrelated edit after unmuting', async () => {
  const { db,appId,record,worker,send }=await world(); const r=record();
  db.prepare('UPDATE app_member SET notifications_muted=1 WHERE person_id=?').run('editor'); await worker.tick(now);
  db.prepare('UPDATE app_member SET notifications_muted=0 WHERE person_id=?').run('editor');
  updateRecord(db,actor('editor'),appId,r.id,{title:'new title'}); await worker.tick(now); expect(send).not.toHaveBeenCalled();
});
it('does not duplicate a dateTime reminder when only date-only reminderTime changes', async () => {
  const { db,appId,record,worker,send }=await world();
  const s=describeApp(db,actor('owner'),appId).spec;
  s.entities[0]!.fields[1] = {...s.entities[0]!.fields[1]!,type:'dateTime',remind:{before:'P0D'}};
  updateSpec(db,actor('owner'),appId,1,s); record({due:now.toISOString()}); await worker.tick(now);
  updateSpec(db,actor('owner'),appId,2,{...describeApp(db,actor('owner'),appId).spec,reminderTime:'10:00'});
  await worker.tick(now); expect(send).toHaveBeenCalledTimes(1);
});
it('unless on a choice Field compares the option, whatever its Key is called later', async () => {
  const {db,appId,record,worker,send}=await world(); const s=structuredClone(describeApp(db,actor('owner'),appId).spec) as any;
  s.entities[0].fields.push({key:'status',label:'Status',type:'choice',options:[{key:'done',label:'Done'},{key:'open',label:'Open'}]});
  s.entities[0].fields[1].remind.unless={field:'status',op:'in',value:['done']};
  updateSpec(db,actor('owner'),appId,1,s); record({status:'done'}); await worker.tick(now); expect(send).not.toHaveBeenCalled();
  record({status:'open'}); await worker.tick(now); expect(send).toHaveBeenCalledTimes(1);
  // The option is renamed (same id): the stored value still means it.
  const t=structuredClone(describeApp(db,actor('owner'),appId).spec) as any;
  t.entities[0].fields.at(-1).options[0].key='finished'; t.entities[0].fields[1].remind.unless={field:'status',op:'eq',value:'finished'};
  updateSpec(db,actor('owner'),appId,2,t);
  expect(db.prepare('SELECT count(*) AS n FROM reminder_occurrence WHERE active=1').get()!.n).toBe(1);
});

it.each(['UTC', 'Europe/Belgrade', 'America/Los_Angeles'])('chooses the same overlap instant on a %s host', host => {
  vi.stubEnv('TZ',host);
  try {
    expect(reminderInstant('2030-10-27','date','P0D','Europe/Budapest','02:30')).toBe('2030-10-27T00:30:00.000Z');
    expect(reminderInstant('2030-10-27','date','P0D','Europe/Budapest','09:00')).toBe('2030-10-27T08:00:00.000Z');
    expect(reminderInstant('2030-10-28T01:30:00Z','dateTime','P1D','Europe/Budapest')).toBe('2030-10-27T00:30:00.000Z');
    expect(reminderInstant('2030-10-27T01:30:00Z','dateTime','P0D','Europe/Budapest')).toBe('2030-10-27T01:30:00.000Z');
  } finally { vi.unstubAllEnvs(); }
});

it('date-only dateTime never schedules; adding a time schedules, done cancels, and clearing the time cancels again', async () => {
  const { db, appId, record, worker, send } = await world();
  const spec = structuredClone(describeApp(db, actor('owner'), appId).spec) as any;
  spec.entities[0].fields[1].type = 'dateTime';
  spec.entities[0].fields[1].time = 'optional';
  updateSpec(db, actor('owner'), appId, 1, spec);
  const r = record();
  const active = () => db.prepare('SELECT count(*) AS n FROM reminder_occurrence WHERE record_id=? AND active=1').get(r.id)!.n;
  const states = () => db.prepare('SELECT state FROM push_delivery').all().map(r => r.state);
  expect(active()).toBe(0);
  await worker.tick(now); expect(send).not.toHaveBeenCalled();
  updateRecord(db, actor('editor'), appId, r.id, { due: now.toISOString() });
  expect(active()).toBe(1);
  send.mockRejectedValue({ statusCode: 503 });
  await worker.tick(now); expect(states()).toEqual(['pending']);
  updateRecord(db, actor('editor'), appId, r.id, { done: true });
  expect(active()).toBe(0); expect(states()).toEqual(['cancelled']);
  updateRecord(db, actor('editor'), appId, r.id, { done: false });
  expect(active()).toBe(1); expect(states()).toEqual(['pending']);
  updateRecord(db, actor('editor'), appId, r.id, { due: '2030-03-31' });
  expect(active()).toBe(0); expect(states()).toEqual(['cancelled']);
  expect(reminderInstant('2030-03-31', 'dateTime', 'P0D', 'Europe/Budapest')).toBeNull();
});

it('recurring completion cancels the old pending delivery, Undo rearms it, and sent deliveries stay sent', async () => {
  const { db, appId, record, worker, send } = await world();
  const s = structuredClone(describeApp(db, actor('owner'), appId).spec) as any;
  s.entities[0].completedBy = 'done'; s.entities[0].fields.push({ key: 'recurrence', label: 'Recurrence', type: 'recurrence', of: 'due' });
  updateSpec(db, actor('owner'), appId, 1, s);
  const r = record({ recurrence: { every: 1, unit: 'day' } });
  const { patchRecord, undoRecord } = await import('../src/domain/record-patch.ts');
  send.mockRejectedValueOnce({ statusCode: 503 }); await worker.tick(now);
  const delivery = db.prepare('SELECT occurrence_id FROM push_delivery').get()!.occurrence_id as string;
  const out = patchRecord(db, actor('editor'), appId, r.id, { values: { done: true }, ifValues: { due: '2030-03-31' } });
  expect(db.prepare('SELECT state FROM push_delivery WHERE occurrence_id=?').get(delivery)!.state).toBe('cancelled');
  undoRecord(db, actor('editor'), appId, r.id, out.undo!);
  expect(db.prepare('SELECT state FROM push_delivery WHERE occurrence_id=?').get(delivery)!.state).toBe('pending');
  await worker.tick(now); expect(send).toHaveBeenCalledTimes(2);
  const again = patchRecord(db, actor('editor'), appId, r.id, { values: { done: true }, ifValues: { due: '2030-03-31' } });
  undoRecord(db, actor('editor'), appId, r.id, again.undo!);
  await worker.tick(now); expect(send).toHaveBeenCalledTimes(2);
  expect(db.prepare('SELECT state FROM push_delivery WHERE occurrence_id=?').get(delivery)!.state).toBe('sent');
});
