import { mkdirSync, writeFileSync } from 'node:fs';
import { type DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { familyPantry } from './family.ts';
import { appFrom, create, member, readMcpResult, world, type Agent, type App, type BrowserSession, type Grant, type RecordRow, type World } from './helpers.ts';
import { appSnapshot, openAcceptanceDb } from './snapshot.ts';

const roles = ['owner', 'editor', 'contributor', 'viewer', 'non-member'] as const;
const grants = ['read', 'read+write', 'build'] as const;
type AppRole = typeof roles[number];
type Surface = 'HTTP session' | 'MCP' | 'HTTP bearer' | 'HTTP session + bearer';
type Result = 'ALLOW' | 'NOT_FOUND' | 'FORBIDDEN' | 'INSUFFICIENT_GRANT' | 'UNAUTHORIZED';
type Observation = { result: string; status: number; payload: unknown };
type Request = () => Promise<Observation>;
type Case = { role: AppRole; grant: Grant };
type ReportRow = Case & { operation: string; surface: Surface; expected: Result; observed: string; verdict: 'PASS' | 'FAIL' };
const report: ReportRow[] = [];
const reportDir = fileURLToPath(new URL('../../test-results/', import.meta.url));
const reportPath = `${reportDir}conformance-report.md`;
const missingRecord = 'r_missing_conformance';
const missingApp = 'a_missing_conformance';

type Fixture = { person: BrowserSession; own: RecordRow; privateEdits: [RecordRow, RecordRow][] };
let w: World, db: DatabaseSync, app: App, path: string, builder: Agent, shared: RecordRow, other: RecordRow, related: RecordRow, quantityId: string;
const fixtures = new Map<AppRole, Fixture>();
const readFilter = { field: 'name', op: 'contains', value: 'Read fixture' } as const;

async function createItems(person: BrowserSession, items: { name: string; quantity: number; visibility?: 'private' }[]) {
  return person.json<RecordRow[]>(`${path}/records`, 'POST', { entity: 'item', items: items.map(({ visibility, ...values }) => ({ values, visibility })) }, 201);
}

beforeAll(async () => {
  w = await world();
  builder = await w.owner.agent();
  const spec = familyPantry();
  spec.entities[0]!.actions!.push({ key: 'stamp', label: 'Stamp', steps: [{ update: 'item', values: { quantity: { value: 21 } } }] });
  spec.entities[1]!.fields.push({ key: 'sample', label: 'Sample', type: 'relation', target: 'item' });
  const blocks = spec.views![0]!.blocks;
  blocks.push({ type: 'metric', label: 'Conformance sum', entity: 'item', filter: readFilter, value: { agg: 'sum', field: 'quantity' } });
  app = await appFrom(builder, spec);
  path = `/api/apps/${app.appId}`;
  quantityId = app.spec.entities[0]!.fields.find(field => field.key === 'quantity')!.id!;
  db = openAcceptanceDb(w.dataDir);

  for (const role of roles) {
    const person = await w.invite(`conformance-${role}`);
    // Seed each person's Private Records before setting their final role, including the former App Member.
    await member(w.owner, app.appId, person, role === 'owner' ? 'owner' : 'contributor');
    const [own, ...edits] = await createItems(person, [
      { name: `Read fixture private ${role}`, quantity: 3, visibility: 'private' },
      ...grants.flatMap(grant => ['HTTP', 'MCP'].map(surface => ({ name: `Private edit ${grant} ${surface}`, quantity: 1, visibility: 'private' as const }))),
    ]);
    fixtures.set(role, { person, own: own!, privateEdits: grants.map((_, i) => [edits[i * 2]!, edits[i * 2 + 1]!]) });
  }
  [shared, other] = await createItems(w.owner, [
    { name: 'Read fixture shared', quantity: 2 },
    { name: 'Read fixture PRIVATE SENTINEL', quantity: 101, visibility: 'private' },
  ]) as [RecordRow, RecordRow];
  [related] = await w.owner.json<[RecordRow]>(`${path}/records`, 'POST', { entity: 'cupboard', items: [{ values: { name: 'Shared relation', sample: other.id } }] }, 201);
  for (const [role, { person }] of fixtures) await member(w.owner, app.appId, person, role === 'non-member' ? null : role);
}, 30_000);

afterAll(async () => {
  try {
    mkdirSync(reportDir, { recursive: true });
    const cell = (value: string) => value.replaceAll('|', '\\|').replaceAll('\n', ' ');
    writeFileSync(reportPath, [
      '# HTTP and MCP conformance', '',
      `${report.filter(row => row.verdict === 'PASS').length} passed / ${report.length} observed.`, '',
      'Agent Grants apply to MCP. The HTTP session column uses the same person and App role.', '',
      '| Operation | App role | Agent Grant | Surface | Expected | Observed | Result |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      ...report.map(row => `| ${[row.operation, row.role, row.grant, row.surface, row.expected, row.observed, row.verdict].map(cell).join(' | ')} |`),
      '',
    ].join('\n'));
  } finally { db?.close(); await w?.close(); }
}, 30_000);

async function http(response: Promise<Response>): Promise<Observation> {
  const r = await response;
  const body = r.status === 204 ? undefined : await r.json();
  return r.ok ? { result: 'ALLOW', status: r.status, payload: body }
    : { result: body.error.code, status: r.status, payload: body.error };
}

async function mcp(agent: Agent, tool: string, args: object): Promise<Observation> {
  const r = await agent.request(tool, args), challenge = r.headers.get('www-authenticate');
  if (!r.ok) {
    const result = r.status === 403 && challenge?.includes('error="insufficient_scope"') ? 'INSUFFICIENT_GRANT'
      : r.status === 401 && challenge?.startsWith('Bearer ') ? 'UNAUTHORIZED' : `HTTP ${r.status}`;
    return { result, status: r.status, payload: await r.text() };
  }
  const result = await readMcpResult(r);
  const payload = result.isError ? JSON.parse(result.content[0]!.text) : result.structuredContent;
  return { result: result.isError ? payload.code : 'ALLOW', status: r.status, payload };
}

const statuses = { NOT_FOUND: 404, FORBIDDEN: 403, INSUFFICIENT_GRANT: 403, UNAUTHORIZED: 401 };
const secret = () => [other.id, String(other.values.name)];
const appSecret = () => [app.appId, app.spec.name];

async function check(
  identity: Case, operation: string, surface: Surface, expected: Result, request: Request,
  verify?: (value: unknown) => unknown | Promise<unknown>, absent?: Request, forbiddenValues = secret(),
) {
  const row: ReportRow = { ...identity, operation, surface, expected, observed: 'request failed', verdict: 'FAIL' };
  try {
    const before = expected === 'ALLOW' ? undefined : appSnapshot(db, app.appId);
    const observed = await request();
    row.observed = `${observed.result} (HTTP ${observed.status}${surface === 'MCP' && observed.status === 200 ? ' / MCP result' : ''})`;
    expect(observed.result).toBe(expected);
    if (expected === 'ALLOW') {
      const effect = await verify?.(observed.payload);
      if (effect !== undefined) row.observed += ` · ${String(effect)}`;
    } else {
      const transportDenial = expected === 'INSUFFICIENT_GRANT' || expected === 'UNAUTHORIZED';
      expect(observed.status).toBe(surface === 'MCP' && !transportDenial ? 200 : statuses[expected]);
      const payload = JSON.stringify(observed.payload) ?? '';
      for (const value of forbiddenValues) expect(payload).not.toContain(value);
      if (absent) expect(observed).toEqual(await absent());
      expect(appSnapshot(db, app.appId)).toEqual(before);
    }
    row.verdict = 'PASS';
  } catch (error) {
    // Keep observing the other surface and the rest of the matrix if an assertion fails.
    expect.soft(error, `${operation} / ${identity.role} / ${identity.grant} / ${surface}`).toBeUndefined();
  } finally { report.push(row); }
}

function recordEffect(recordId: string, personId: string, previous: number, quantity: number, action: string | null) {
  const saved = db.prepare('SELECT data FROM record WHERE id = ?').get(recordId) as { data: string };
  const last = db.prepare('SELECT kind, actor_id, action_key, spec_seq, before, after FROM record_event WHERE record_id = ? ORDER BY seq DESC LIMIT 1').get(recordId) as { before: string; after: string };
  expect(last).toMatchObject({ kind: 'update', actor_id: personId, action_key: action, spec_seq: currentSeq() });
  expect(JSON.parse(last.before)).toEqual({ [quantityId]: previous });
  expect(JSON.parse(last.after)).toEqual({ [quantityId]: quantity });
  const initial = db.prepare("SELECT after FROM record_event WHERE record_id = ? AND kind = 'create'").get(recordId) as { after: string };
  expect(JSON.parse(saved.data)).toEqual({ ...JSON.parse(initial.after), [quantityId]: quantity });
}

const currentSeq = () => (db.prepare('SELECT current_seq FROM app WHERE id = ?').get(app.appId) as { current_seq: number }).current_seq;
const historyCount = (id: string) => (db.prepare('SELECT count(*) AS n FROM record_event WHERE record_id = ?').get(id) as { n: number }).n;
const edit = (recordId: string, quantity: number) => ({ recordId, values: { quantity } });
const action = (recordId: string) => ({ entity: 'item', action: 'stamp', recordId });
const valueOf = (value: unknown) => value as RecordRow;
const recordsOf = (value: unknown) => (value as { records: RecordRow[] }).records;

// Each pair uses identical read inputs or separate Records with equal starting values for writes.
it.each(roles.flatMap(role => grants.map(grant => ({ role, grant }))))('$role / $grant uses the same App through HTTP and MCP', async identity => {
  const { role, grant } = identity, { person, own, privateEdits } = fixtures.get(role)!;
  const agent = await person.agent(grant);
  const read: Result = role === 'non-member' ? 'NOT_FOUND' : 'ALLOW';
  const write: Result = role === 'non-member' ? 'NOT_FOUND' : role === 'viewer' ? 'FORBIDDEN' : 'ALLOW';
  const specWrite: Result = role === 'owner' || role === 'editor' ? 'ALLOW' : role === 'non-member' ? 'NOT_FOUND' : 'FORBIDDEN';
  const otherRead = role === 'owner' ? 'ALLOW' : 'NOT_FOUND';
  const call = (tool: string, args: object, appId = app.appId) => mcp(agent, tool, { appId, ...args });
  const send = (suffix: string, method = 'GET', body?: unknown, key?: string) =>
    http(person.request(path + suffix, method, body, key ? { 'Idempotency-Key': key } : {}));

  async function pair(operation: string, expected: Result, web: Request, viaAgent: Request, options: {
    need?: 'read+write' | 'build';
    view?: (value: unknown, index: 0 | 1) => unknown | Promise<unknown>;
    absent?: [Request, Request];
  } = {}) {
    const mcpExpected = (options.need === 'build' && grant !== 'build') || (options.need === 'read+write' && grant === 'read')
      ? 'INSUFFICIENT_GRANT' : expected;
    const hidden = role === 'non-member' ? [...secret(), ...appSecret(), own.id, String(own.values.name)] : secret();
    await check(identity, operation, 'HTTP session', expected, web, options.view && (value => options.view!(value, 0)), options.absent?.[0], hidden);
    await check(identity, operation, 'MCP', mcpExpected, viaAgent, options.view && (value => options.view!(value, 1)), options.absent?.[1], hidden);
  }

  await pair('Describe App', read, () => send(''), () => call('apps_describe', {}), {
    view: value => { expect(value).toMatchObject({ appId: app.appId, role }); return role; },
    absent: role === 'non-member' ? [() => http(person.request(`/api/apps/${missingApp}`)), () => call('apps_describe', {}, missingApp)] : undefined,
  });
  for (const [label, record, expected] of [['Shared Record', shared, read], ['Own Private Record', own, read], ['Other Private Record', other, otherRead]] as const) {
    await pair(`Get ${label}`, expected, () => send(`/records/${record.id}`), () => call('records_get', { recordId: record.id }), {
      view: value => { expect(value).toMatchObject({ id: record.id, visibility: record.visibility, values: { name: record.values.name, quantity: record.values.quantity } }); return record.visibility; },
      absent: expected === 'NOT_FOUND' ? [() => send(`/records/${missingRecord}`), () => call('records_get', { recordId: missingRecord })] : undefined,
    });
    await pair(`History for ${label}`, expected, () => send(`/records/${record.id}/history`), () => call('record_history', { recordId: record.id }), {
      view: value => {
        expect(value).toMatchObject({ events: [expect.objectContaining({
          recordId: record.id, kind: 'create', title: record.values.name,
          changes: expect.arrayContaining([expect.objectContaining({ key: 'quantity', after: record.values.quantity })]),
        })], nextCursor: null });
        return 'one visible creation event';
      },
      absent: expected === 'NOT_FOUND' ? [() => send(`/records/${missingRecord}/history`), () => call('record_history', { recordId: missingRecord })] : undefined,
    });
  }

  const aggregate = { agg: 'sum', field: 'quantity' };
  const visible = role === 'owner' ? [shared, other, ...[...fixtures.values()].map(f => f.own)] : [shared, own];
  const query = { entity: 'item', filter: readFilter };
  await pair('Query visible Records', read, () => send('/records/query', 'POST', query), () => call('records_query', query), {
    view: value => { expect(recordsOf(value).map(r => r.id).sort()).toEqual(visible.map(r => r.id).sort()); return `${visible.length} visible Records`; },
  });
  await pair('Sum visible quantity', read, () => send('/blocks/query', 'POST', { view: 'stock', block: '/blocks/8' }), () => call('records_query', { ...query, aggregate }), {
    view: (value, index) => {
      const sum = visible.reduce((total, r) => total + Number(r.values.quantity), 0);
      expect(index === 0 ? (value as { metric: unknown }).metric : value).toMatchObject({ value: sum, records: visible.length });
      return `sum ${sum} across ${visible.length} Records`;
    },
  });
  await pair('Read App History', read, () => send('/history?limit=200'), () => call('record_history', { limit: 200 }), {
    view: value => {
      const history = value as { events: { recordId: string }[]; nextCursor: string | null };
      const ids = new Set(history.events.map(event => event.recordId));
      for (const record of visible) expect(ids.has(record.id)).toBe(true);
      expect(history.nextCursor).toBeNull();
      if (role !== 'owner') {
        const otherPrivate = [...fixtures.values()].flatMap(f => [f.own, ...f.privateEdits.flat()]).filter(record => record.createdBy !== person.personId);
        const output = JSON.stringify(value);
        for (const record of [other, ...otherPrivate]) expect(output).not.toContain(record.id);
        expect(output).not.toContain(String(other.values.name));
      }
      return 'only visible events';
    },
  });
  await pair('Resolve Relation to Private Record', read, () => send(`/records/${related.id}`), () => call('records_get', { recordId: related.id }), {
    view: value => {
      expect(valueOf(value).values.sample).toEqual(role === 'owner' ? { id: other.id, title: other.values.name } : { hidden: true });
      if (role !== 'owner') for (const token of secret()) expect(JSON.stringify(value)).not.toContain(token);
      return role === 'owner' ? 'resolved' : 'hidden';
    },
  });

  const privatePair = privateEdits[grants.indexOf(grant)]!;
  const writeRecord = (record: RecordRow, quantity: number) => send(`/records/${record.id}`, 'PATCH', { values: { quantity } });
  const exactEdit = (recordId: string, quantity: number, value: unknown) => {
    expect(value).toMatchObject({ id: recordId, values: { quantity } });
    recordEffect(recordId, person.personId, 1, quantity, null);
    expect(historyCount(recordId)).toBe(2);
    return `quantity ${quantity}, one update event`;
  };
  await pair('Update Own Private Record', write, () => writeRecord(privatePair[0], 11), () => call('records_update', edit(privatePair[1].id, 11)), {
    need: 'read+write', view: (value, index) => exactEdit(privatePair[index].id, 11, value),
  });
  const otherWrite = role === 'owner' ? 'FORBIDDEN' : 'NOT_FOUND';
  await pair('Update Other Private Record', otherWrite, () => writeRecord(other, 12), () => call('records_update', edit(other.id, 12)), {
    need: 'read+write',
    absent: otherWrite === 'NOT_FOUND' ? [() => send(`/records/${missingRecord}`, 'PATCH', { values: { quantity: 12 } }), () => call('records_update', edit(missingRecord, 12))] : undefined,
  });

  const targets = await createItems(w.owner, Array.from({ length: 4 }, (_, i) => ({ name: `Write fixture ${i + 1}`, quantity: 1 })));
  const ids = [targets.slice(0, 2), targets.slice(2)].map(rows => rows.map(r => r.id));
  const run = (id: string) => send('/actions/run', 'POST', action(id));
  await pair('Run Action on Shared Record', write, () => run(ids[0]![0]!), () => call('action_run', action(ids[1]![0]!)), {
    need: 'read+write',
    view: (value, index) => {
      const id = ids[index]![0]!;
      expect(value).toMatchObject({ changes: { updated: [id], created: [], trashed: [] }, subject: { id, values: { quantity: 21 } } });
      recordEffect(id, person.personId, 1, 21, 'stamp');
      expect(historyCount(id)).toBe(2);
      return 'quantity 21, one Action history event';
    },
  });
  const otherAction = role === 'viewer' ? 'FORBIDDEN' : otherWrite;
  await pair('Run Action on Other Private Record', otherAction, () => run(other.id), () => call('action_run', action(other.id)), {
    need: 'read+write',
    absent: otherAction === 'NOT_FOUND' ? [() => run(missingRecord), () => call('action_run', action(missingRecord))] : undefined,
  });

  const bulk = (items: ReturnType<typeof edit>[]) => send('/records', 'PATCH', { items });
  const bulkAgent = (items: ReturnType<typeof edit>[]) => call('records_update_many', { items });
  await pair('Bulk update Shared Records', write, () => bulk(ids[0]!.map(id => edit(id, 31))), () => bulkAgent(ids[1]!.map(id => edit(id, 31))), {
    need: 'read+write',
    view: (value, index) => {
      expect(recordsOf(value).map(r => [r.id, r.values.quantity])).toEqual(ids[index]!.map(id => [id, 31]));
      ids[index]!.forEach((id, i) => { recordEffect(id, person.personId, i === 0 ? 21 : 1, 31, null); expect(historyCount(id)).toBe(i === 0 ? 3 : 2); });
      return 'two quantities set to 31, two update events';
    },
  });
  const mixed = (index: number, target: string) => [edit(ids[index]![0]!, 99), edit(target, 99)];
  const mixedExpected = write === 'ALLOW' ? otherWrite : write;
  await pair('Bulk update with Other Private Record', mixedExpected, () => bulk(mixed(0, other.id)), () => bulkAgent(mixed(1, other.id)), {
    need: 'read+write',
    absent: mixedExpected === 'NOT_FOUND' ? [() => bulk(mixed(0, missingRecord)), () => bulkAgent(mixed(1, missingRecord))] : undefined,
  });

  // Spec Version sequences advance independently for each allowed change.
  const updateSpec = async (surface: 'HTTP' | 'MCP') => {
    const baseSeq = currentSeq();
    const spec = { ...app.spec, description: `Conformance ${role} ${grant}` };
    const args = { baseSeq, spec };
    const result = surface === 'HTTP' ? await send('', 'PUT', args) : await call('app_update_spec', args);
    if (result.result === 'ALLOW') {
      expect(result.payload).toMatchObject({ seq: baseSeq + 1 });
      expect(currentSeq()).toBe(baseSeq + 1);
      const stored = db.prepare('SELECT spec FROM app_spec_version WHERE app_id = ? AND seq = ?').get(app.appId, baseSeq + 1) as { spec: string };
      expect(JSON.parse(stored.spec)).toEqual(spec);
    }
    return result;
  };
  await pair('Update App Spec', specWrite, () => updateSpec('HTTP'), () => updateSpec('MCP'), {
    need: 'build', view: () => 'App Spec Version advanced once',
  });
}, 30_000);

it('rechecks role, Agent Grant and connection before replaying successful writes', async () => {
  const person = await w.invite('conformance-replay');
  await member(w.owner, app.appId, person, 'contributor');
  const identity = { role: 'contributor', grant: 'read+write' } as const;
  const agent = await person.agent(identity.grant);
  const targets = await createItems(w.owner, Array.from({ length: 4 }, (_, i) => ({ name: `Replay fixture ${i + 1}`, quantity: 1 })));
  const webItems = targets.slice(0, 2).map(r => ({ ...edit(r.id, 7), ifValues: { quantity: 1 } }));
  const mcpItems = targets.slice(2).map(r => ({ ...edit(r.id, 7), ifValues: { quantity: 1 } }));
  const key = 'conformance-replay';
  const web = () => http(person.request(`${path}/records`, 'PATCH', { items: webItems }, { 'Idempotency-Key': key }));
  const viaAgent = () => mcp(agent, 'records_update_many', { appId: app.appId, items: mcpItems, idempotencyKey: key });
  const verify = (items: typeof webItems) => (result: unknown) => {
    expect(recordsOf(result).map(r => [r.id, r.values.quantity])).toEqual(items.map(({ recordId }) => [recordId, 7]));
    items.forEach(({ recordId }) => { recordEffect(recordId, person.personId, 1, 7, null); expect(historyCount(recordId)).toBe(2); });
    return 'two quantities at 7, one update event per Record';
  };
  await check(identity, 'Initial idempotent bulk write', 'HTTP session', 'ALLOW', web, verify(webItems));
  await check(identity, 'Initial idempotent bulk write', 'MCP', 'ALLOW', viaAgent, verify(mcpItems));
  const saved = appSnapshot(db, app.appId);
  await check(identity, 'Replay with original rights', 'HTTP session', 'ALLOW', web, verify(webItems));
  await check(identity, 'Replay with original rights', 'MCP', 'ALLOW', viaAgent, verify(mcpItems));
  expect(appSnapshot(db, app.appId)).toEqual(saved);

  const viewer = { ...identity, role: 'viewer' } as const;
  await member(w.owner, app.appId, person, 'viewer');
  await check(viewer, 'Replay after demotion', 'HTTP session', 'FORBIDDEN', web);
  await check(viewer, 'Replay after demotion', 'MCP', 'FORBIDDEN', viaAgent);
  await member(w.owner, app.appId, person, 'contributor');

  const [connection] = await person.json<{ id: string; grant: Grant }[]>('/api/connections');
  expect(connection?.grant).toBe('read+write');
  await person.agent('read', agent.clientId);
  expect(await person.json('/api/connections')).toEqual([expect.objectContaining({ id: connection!.id, grant: 'read' })]);
  await agent.call('apps_list'); // The same original bearer still has live read rights.
  const lowered = { ...identity, grant: 'read' } as const;
  await check(lowered, 'Replay after write grant removal', 'HTTP session', 'ALLOW', web, verify(webItems));
  await check(lowered, 'Replay after write grant removal', 'MCP', 'INSUFFICIENT_GRANT', viaAgent);

  await person.json(`/api/connections/${connection!.id}`, 'DELETE', undefined, 204);
  await check(lowered, 'Replay after connection revocation', 'HTTP session', 'ALLOW', web, verify(webItems));
  await check(lowered, 'Replay after connection revocation', 'MCP', 'UNAUTHORIZED', viaAgent);
}, 30_000);

it('rejects an active build bearer on Governance HTTP routes, even beside an Owner session', async () => {
  const identity = { role: 'owner', grant: 'build' } as const;
  const owner = w.owner;
  const doomed = await create(owner, app.appId, 'Record in Trash');
  await owner.json(`${path}/records/${doomed.id}`, 'DELETE', undefined, 204);
  const removeApp = await appFrom(builder, { ...familyPantry(), name: 'App deletion control' });
  const trashed = await appFrom(builder, { ...familyPantry(), name: 'App purge control' });
  await owner.json(`/api/apps/${trashed.appId}`, 'DELETE', { name: trashed.spec.name }, 204);
  const target = fixtures.get('viewer')!.person, invitee = fixtures.get('non-member')!.person;
  const routes = [
    { label: 'Share App with a Circle member', url: `${path}/members/${invitee.personId}`, method: 'PUT', body: { role: 'viewer' }, status: 204 },
    { label: 'Change App Member role', url: `${path}/members/${target.personId}`, method: 'PUT', body: { role: 'editor' }, status: 204 },
    { label: 'Delete App', url: `/api/apps/${removeApp.appId}`, method: 'DELETE', body: { name: removeApp.spec.name }, status: 204 },
    { label: 'Purge Record Trash', url: `${path}/trash/purge`, method: 'POST', body: { ids: [doomed.id] }, status: 204 },
    { label: 'Purge App Trash', url: `/api/app-trash/${trashed.appId}`, method: 'DELETE', status: 200 },
    { label: 'Read Circle settings', url: '/api/admin/settings', method: 'GET', status: 200 },
    { label: 'Update Circle settings', url: '/api/admin/settings', method: 'PATCH', body: { defaultTimezone: 'Europe/Belgrade' }, status: 200 },
  ];
  await builder.call('apps_describe', { appId: app.appId });
  const governanceState = () => ({
    apps: [app, removeApp, trashed].map(a => appSnapshot(db, a.appId)),
    circle: db.prepare('SELECT * FROM setting ORDER BY key').all(),
  });
  const before = governanceState();
  const authorization = `Bearer ${builder.token}`;
  for (const { label, url, method, body } of routes) {
    await check(identity, label, 'HTTP bearer', 'UNAUTHORIZED', () => http(fetch(w.url + url, {
      method, headers: { authorization, origin: w.url, ...(body && { 'content-type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    })));
    await check(identity, label, 'HTTP session + bearer', 'UNAUTHORIZED', () => http(owner.request(url, method, body, { authorization })));
    expect(governanceState()).toEqual(before);
  }
  for (const { label, url, method, body, status } of routes) {
    await check(identity, label, 'HTTP session', 'ALLOW', async () => {
      const result = await http(owner.request(url, method, body));
      expect(result.status).toBe(status);
      return result;
    });
  }
  expect((await owner.json<App>(path)).members).toEqual(expect.arrayContaining([
    expect.objectContaining({ personId: target.personId, role: 'editor' }),
    expect.objectContaining({ personId: invitee.personId, role: 'viewer' }),
  ]));
  expect(appSnapshot(db, removeApp.appId).app?.deleted_at).toEqual(expect.any(String));
  expect(appSnapshot(db, trashed.appId).app).toBeUndefined();
  expect(await owner.json<unknown[]>(`${path}/trash`)).toEqual([]);
  expect(await owner.json('/api/admin/settings')).toMatchObject({ defaultTimezone: 'Europe/Belgrade' });
}, 30_000);
