import { request as nodeRequest } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import manifest from '../package.json' with { type: 'json' };
import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpServer } from '@modelcontextprotocol/server';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { StoredSpec } from '@boglya/app-spec';
import * as z from 'zod/v4';
import { symbols, type DestinationStream } from 'pino';
import { startServer } from '../src/main.ts';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db/open.ts';
import { appHooks } from '../src/domain/apps.ts';
import { specVersionDescriptors, type HistoricalEntityDescriptor, type HistoricalFieldDescriptors } from '../src/domain/history.ts';
import { validation } from '../src/errors.ts';
import * as logging from '../src/log.ts';
import { rateLimit } from '../src/mcp/rateLimit.ts';
import { mcpHandler } from '../src/mcp/server.ts';
import { builtInRegistry, type ToolRegistry } from '../src/mcp/tools.ts';
import type { McpCall } from '../src/observation.ts';
import { oauthFlow } from './oauth-helpers.ts';
import type { Grant } from '../src/domain/policy.ts';

const cfg = loadConfig({ PUBLIC_URL: 'http://localhost:3000', DCR_ENABLED: 'true', BETTER_AUTH_SECRET: 'test-secret-0123456789-0123456789-abc' });
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });
async function world(opts?: Parameters<typeof startServer>[1]) {
  const dataDir = mkdtempSync(join(tmpdir(), 'boglya-mcp-'));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const server = await startServer({ ...cfg, dataDir, port: 0 }, opts);
  const db = openDb(join(dataDir, 'boglya.sqlite'));
  cleanups.push(() => db.close(), () => server.close());
  const request: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    if (init?.body instanceof URLSearchParams) headers.set('content-type', 'application/x-www-form-urlencoded');
    if (!headers.has('host')) headers.set('host', cfg.publicUrl.host);
    return new Promise<Response>((resolve, reject) => {
      const req = nodeRequest(`${server.url}${url.pathname}${url.search}`, { method: init?.method, headers: Object.fromEntries(headers), signal: init?.signal ?? undefined }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(res.headers)) if (value !== undefined) responseHeaders.set(key, Array.isArray(value) ? value.join(', ') : value);
          resolve(new Response([204, 205, 304].includes(res.statusCode!) ? null : Buffer.concat(chunks), { status: res.statusCode, headers: responseHeaders }));
        });
        res.on('error', reject);
      });
      req.on('error', reject);
      req.end(init?.body?.toString());
    });
  };
  const flow = oauthFlow(db, cfg, (url, init) => request(url, init));
  const agent = async (grant: Grant = 'build') => {
    const clientId = await flow.client(), tokens = await flow.mint(clientId, grant);
    const client = new Client({ name: 'MCP test', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${cfg.publicUrl.origin}/mcp`), { fetch: request, requestInit: { headers: { authorization: `Bearer ${tokens.access_token}` } } });
    cleanups.push(() => client.close());
    await client.connect(transport);
    return { client, tokens, clientId };
  };
  return { db, request, flow, agent, server };
}

const names = ['apps_list', 'apps_describe', 'records_query', 'records_get', 'record_history', 'records_create', 'records_update', 'records_update_many', 'records_set_visibility', 'records_delete', 'records_restore', 'templates_list', 'spec_validate', 'app_create', 'app_update_spec', 'app_spec_versions', 'app_spec_restore', 'action_run', 'app_settings_update'];
describe('MCP over the production HTTP server', () => {
  it('offers exactly the 19 tools with input/output schemas, the guide prompt and the resources', async () => {
    const w = await world(), { client } = await w.agent();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...names].sort());
    for (const t of tools) {
      expect(t.inputSchema.type, t.name).toBe('object');
      expect(t.outputSchema?.type, t.name).toBe('object');
      expect(t.description, t.name).toBeTruthy();
    }
    expect(tools.find(t => t.name === 'records_update_many')!.inputSchema.properties?.items).toMatchObject({
      type: 'array', minItems: 1, maxItems: 100, items: { required: ['recordId', 'values'] },
    });
    expect((await client.listPrompts()).prompts.map((p) => p.name)).toEqual(['boglya_guide']);
    expect((await client.getPrompt({ name: 'boglya_guide' })).messages[0]?.content).toMatchObject({ type: 'text', text: expect.stringContaining('Template') });
    expect((await client.listResources()).resources.map((r) => r.uri).sort()).toEqual([
      'boglya://blocks', 'boglya://guide', 'boglya://recipes',
      'boglya://recipes/amounts-by-period', 'boglya://recipes/copy-setting-on-create', 'boglya://recipes/counted-daily', 'boglya://recipes/done-once', 'boglya://recipes/n-times-a-period', 'boglya://recipes/recurring-task', 'boglya://recipes/status-flow', 'boglya://recipes/tracked-daily',
      'boglya://schema/app-spec.json', 'boglya://schema/brief.json']);
    expect((await client.readResource({ uri: 'boglya://guide' })).contents[0]).toMatchObject({ mimeType: 'text/markdown', text: expect.stringContaining('Private Record') });
    expect((await client.readResource({ uri: 'boglya://schema/app-spec.json' })).contents[0]).toMatchObject({ mimeType: 'application/json' });
  });
  it('apps_list returns the App Spec icon and accentColor', async () => {
    const w = await world(), { client } = await w.agent();
    const { appId } = await shopping(client);
    const listed = (await client.callTool({ name: 'apps_list', arguments: {} })).structuredContent as { apps: Record<string, unknown>[] };
    expect(listed.apps.find((a) => a.appId === appId)).toMatchObject({ icon: 'shopping-cart', accentColor: 'green' });
  });
});

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const response = await client.callTool({ name, arguments: args });
  expect(response.isError, JSON.stringify(response.content)).not.toBe(true);
  expect(response.structuredContent).toBeTruthy();
  const content = response.structuredContent as Record<string, any>;
  expect(content.link).toMatch(/^http:\/\/localhost:3000\//);
  return { result: content, link: content.link as string };
}
async function error(client: Client, name: string, args: Record<string, unknown>, code: string) {
  const response = await client.callTool({ name, arguments: args });
  expect(response.isError).toBe(true);
  expect(JSON.parse((response.content as { text: string }[])[0]!.text)).toMatchObject({ code, message: expect.any(String) });
}
/** A built-in Template as app_create takes it: `{ spec, brief }`. */
async function template(client: Client, key = 'shopping-list') {
  const { result } = await call(client, 'templates_list');
  const { spec, brief } = structuredClone(result.templates.find((t: any) => t.key === key));
  return { spec, brief } as { spec: any; brief: any };
}
async function shopping(client: Client, privateRecords = false) {
  const { spec, brief } = await template(client);
  if (privateRecords) spec.entities[0].allowPrivate = true;
  const created = await call(client, 'app_create', { spec, brief });
  return { appId: created.result.appId as string, slug: created.result.slug as string, spec, brief };
}

it('record_history works with a read grant, includes Agent attribution and pages Record and App History', async () => {
  const w = await world(), writer = await w.agent(), { appId } = await shopping(writer.client);
  const made = await call(writer.client, 'records_create', { appId, entity: 'item', items: [{ values: { name: 'Milk' } }], idempotencyKey: 'history-create' });
  const recordId = made.result.records[0].id;
  await call(writer.client, 'records_update', { appId, recordId, values: { quantity: 2 } });
  await call(writer.client, 'records_delete', { appId, recordIds: [recordId] });
  const reader = await w.agent('read');
  const first = (await call(reader.client, 'record_history', { appId, recordId, limit: 1 })).result;
  expect(first.events[0]).toMatchObject({ kind: 'delete', actor: { name: expect.any(String), connectionId: expect.any(String), clientName: expect.any(String) } });
  expect(first.nextCursor).toBeTruthy();
  const second = (await call(reader.client, 'record_history', { appId, recordId, limit: 1, cursor: first.nextCursor })).result;
  expect(second.events[0]).toMatchObject({ kind: 'update', changes: [{ label: 'Quantity', before: 1, after: 2 }] });
  expect((await call(reader.client, 'record_history', { appId, entity: 'item' })).result.events).toHaveLength(3);
  await error(reader.client, 'record_history', { appId, recordId: 'r_missing' }, 'NOT_FOUND');
});

it.each(['injected', 'default'] as const)('shares %s historical Field descriptors between HTTP and MCP', async (source) => {
  const saved = new Map<string, HistoricalEntityDescriptor>();
  const historyDescriptors: HistoricalFieldDescriptors = {
    forEvent(db, appId, entityId, event) {
      const entity = saved.get(appId);
      return event.spec_seq === 1 && entity?.id === entityId ? entity : specVersionDescriptors.forEvent(db, appId, entityId, event);
    },
    *entities(db, appId) {
      const entity = saved.get(appId);
      if (entity) yield entity;
      yield* specVersionDescriptors.entities(db, appId);
    },
  };
  const w = await world(source === 'injected' ? { historyDescriptors } : undefined), { client } = await w.agent();
  const { spec, brief } = await template(client);
  spec.entities[0].fields.push({ key: 'amount', label: 'Amount', type: 'number' });
  const appId: string = (await call(client, 'app_create', { spec, brief })).result.appId;
  const old: StoredSpec = (await call(client, 'apps_describe', { appId })).result.spec;
  const recordId: string = (await call(client, 'records_create', { appId, entity: 'item', items: [{ values: { name: 'Milk', amount: 7, store: 'lidl' } }], idempotencyKey: 'descriptor-create' })).result.records[0].id;
  await call(client, 'records_update', { appId, recordId, values: { amount: 9, store: 'aldi' } });

  const current = structuredClone(old), entity = current.entities[0]!;
  entity.fields = entity.fields.filter(f => f.key !== 'amount');
  const store = entity.fields.find(f => f.type === 'choice')!;
  const removed = store.options.pop()!;
  store.options[0]!.label = 'Local Lidl';
  await call(client, 'app_update_spec', { appId, baseSeq: 1, spec: current });
  const { id, key, label, titleField, fields } = old.entities[0]!;
  saved.set(appId, { id, key, label, titleField, fields });
  expect(w.db.prepare('DELETE FROM app_spec_version WHERE app_id=? AND seq<2').run(appId).changes).toBe(1);

  const get = async (path: string) => {
    const response = await w.flow.req(path, {}, true);
    expect(response.status).toBe(200);
    return response.json();
  };
  const recordPath = `/api/apps/${appId}/records/${recordId}`;
  const history = await get(`${recordPath}/history`);
  const appHistory = await get(`/api/apps/${appId}/history?entity=item`);
  const { result: mcpHistory } = await call(client, 'record_history', { appId, recordId });
  expect(appHistory).toEqual(history);
  expect({ events: mcpHistory.events, nextCursor: mcpHistory.nextCursor }).toEqual(history);
  const amountId = old.entities[0]!.fields.find(f => f.key === 'amount')!.id;
  expect(history.events[0]).toMatchObject({ kind: 'update', changes: expect.arrayContaining([
    expect.objectContaining({ fieldId: amountId, ...(source === 'injected' ? { key: 'amount', label: 'Amount', before: 7, after: 9 } : { key: null, before: null, after: null }) }),
    expect.objectContaining({ key: 'store', ...(source === 'injected' ? { before: 'Lidl', after: 'Aldi' } : { before: 'Local Lidl', after: removed.id }) }),
  ]) });
  const expectedStore = { removedOption: source === 'injected' ? 'Aldi' : removed.id };
  expect((await get(recordPath)).values.store).toEqual(expectedStore);
  expect((await call(client, 'records_get', { appId, recordId })).result.values.store).toEqual(expectedStore);
});

function rpc(w: Awaited<ReturnType<typeof world>>, token: string | undefined, name: string, args = {}, headers: Record<string, string> = {}, batch = false) {
  const message = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } };
  return rpcBody(w, token, JSON.stringify(batch ? [message] : message), headers);
}

function rpcBody(w: Awaited<ReturnType<typeof world>>, token: string | undefined, body: string, headers: Record<string, string> = {}) {
  return w.request(`${cfg.publicUrl.origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body });
}

it('correlates observed calls with committed App Spec Versions and Record History in a batch, and excludes replays and rollbacks', async () => {
  const calls: McpCall[] = [];
  const w = await world({ observer: event => { calls.push(event); } }), { client, tokens, clientId } = await w.agent();
  const { appId } = await shopping(client);
  const connectionId = w.db.prepare('SELECT id FROM agent_connection WHERE client_id=?').get(clientId)!.id;
  const settingEvent = w.db.prepare('SELECT seq FROM app_setting_event WHERE app_id=?').get(appId)!;
  expect(calls.find(c => c.tool === 'app_create')).toMatchObject({ outcome: 'ok', mutations: [
    { kind: 'app_spec_version', appId, seq: 1 }, { kind: 'app_setting_event', appId, ...settingEvent },
  ] });
  calls.length = 0;
  w.db.exec("CREATE TRIGGER fail_observed_replay BEFORE INSERT ON idempotency WHEN NEW.key='rollback' BEGIN SELECT RAISE(ABORT,'rollback'); END");
  const create = (key: string) => ({ jsonrpc: '2.0', id: key, method: 'tools/call', params: { name: 'records_create', arguments: { appId, entity: 'item', items: [{ values: { name: key } }], idempotencyKey: key } } });
  const batch = await rpcBody(w, tokens.access_token, JSON.stringify([create('first'), create('second'), create('rollback')]));
  expect(batch.status).toBe(200);
  const first = w.db.prepare("SELECT record_id AS recordId, seq FROM record_event WHERE json_extract(after, '$') LIKE '%first%'").get();
  const second = w.db.prepare("SELECT record_id AS recordId, seq FROM record_event WHERE json_extract(after, '$') LIKE '%second%'").get();
  expect(w.db.prepare('SELECT * FROM record_event').all()).toHaveLength(2);
  expect(calls).toHaveLength(3);
  expect(new Set(calls.map(c => c.callId)).size).toBe(3);
  for (const c of calls) expect(c).toMatchObject({ callId: expect.any(String), tool: 'records_create', durationMs: expect.any(Number), startedAt: expect.any(String), connectionId, personId: 'person' });
  expect(calls).toEqual(expect.arrayContaining([
    expect.objectContaining({ requestId: 'first', outcome: 'ok', mutations: [{ kind: 'record_event', appId, ...first }] }),
    expect.objectContaining({ requestId: 'second', outcome: 'ok', mutations: [{ kind: 'record_event', appId, ...second }] }),
    expect.objectContaining({ requestId: 'rollback', outcome: 'tool_error', errorCode: 'INTERNAL_ERROR', mutations: [] }),
  ]));
  const replay = { ...create('first'), id: 'replay' };
  expect((await rpcBody(w, tokens.access_token, JSON.stringify(replay))).status).toBe(200);
  expect(calls.at(-1)).toMatchObject({ requestId: 'replay', outcome: 'ok', mutations: [] });
});

it('observes protocol errors, invalid arguments and authorization failures through a composed registry', async () => {
  const calls: McpCall[] = [];
  const registry: ToolRegistry = { grants: { ...builtInRegistry.grants, observed_probe: 'read' }, register(add, deps) {
    builtInRegistry.register(add, deps);
    add('observed_probe', 'Probe.', {}, { ok: z.boolean() }, () => ({ ok: true }));
  } };
  const w = await world({ observer: event => { calls.push(event); }, mcpFactory: deps => mcpHandler(deps, { registry }) });
  const { tokens } = await w.agent('read');
  calls.length = 0;
  expect((await rpc(w, tokens.access_token, 'observed_probe')).status).toBe(200);
  expect((await rpc(w, tokens.access_token, 'observed_probe', { unexpected: true })).status).toBe(200);
  expect((await rpc(w, tokens.access_token, 'missing_tool')).status).toBe(200);
  expect((await rpcBody(w, tokens.access_token, '{')).status).toBe(400);
  expect((await rpcBody(w, tokens.access_token, 'null')).status).toBe(400);
  expect((await rpc(w, undefined, 'apps_list')).status).toBe(401);
  const denied = ['observed_probe', 'records_create'].map((name, id) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name } }));
  expect((await rpcBody(w, tokens.access_token, JSON.stringify(denied))).status).toBe(403);
  expect((await rpcBody(w, tokens.access_token, ' '.repeat(4 * 1024 * 1024 + 1))).status).toBe(413);
  expect(calls.map(({ requestId, tool, outcome, errorCode }) => [requestId, tool, outcome, errorCode])).toEqual([
    [1, 'observed_probe', 'ok', null], [1, 'observed_probe', 'tool_error', 'VALIDATION_ERROR'],
    [1, 'missing_tool', 'protocol_error', -32602], [null, null, 'protocol_error', -32700], [null, null, 'protocol_error', -32600],
    [null, null, 'http_error', 401], [0, 'observed_probe', 'http_error', 'INSUFFICIENT_GRANT'],
    [1, 'records_create', 'http_error', 'INSUFFICIENT_GRANT'], [null, null, 'http_error', 413],
  ]);
  expect(calls[0]).toMatchObject({ personId: 'person', connectionId: expect.any(String) });
  expect(calls[5]).toMatchObject({ personId: null, connectionId: null, httpStatus: 401 });
});

it('observes domain validation, conflicts, in-tool permission denials, missing resources and rate limits', async () => {
  const calls: McpCall[] = [];
  const w = await world({ observer: event => { calls.push(event); } }), { client } = await w.agent();
  const { appId, spec } = await shopping(client);
  calls.length = 0;
  await error(client, 'app_update_spec', { appId, baseSeq: 1, spec: {} }, 'VALIDATION_ERROR');
  await error(client, 'app_update_spec', { appId, baseSeq: 2, spec }, 'CONFLICT');
  w.db.prepare("UPDATE app_member SET role='viewer' WHERE app_id=?").run(appId);
  await error(client, 'app_update_spec', { appId, baseSeq: 1, spec }, 'FORBIDDEN');
  await error(client, 'apps_describe', { appId: 'missing' }, 'NOT_FOUND');
  w.db.exec("INSERT INTO setting(key,value) VALUES ('mcpCallsPerMinute','1')");
  await call(client, 'apps_list');
  calls.pop();
  await error(client, 'apps_list', {}, 'RATE_LIMITED');
  expect(calls.map(c => [c.outcome, c.errorCode, c.mutations])).toEqual([
    'VALIDATION_ERROR', 'CONFLICT', 'FORBIDDEN', 'NOT_FOUND', 'RATE_LIMITED',
  ].map(code => ['tool_error', code, []]));
});

it('keeps arguments and observer exceptions out of logs and counts each observer failure once', async () => {
  const payload = 'observed-private-record-value';
  const observer = vi.fn<(_: McpCall) => void | Promise<void>>();
  const w = await world({ observer }), { client } = await w.agent(), { appId } = await shopping(client);
  const stream = (logging.log as unknown as { [symbols.streamSym]: DestinationStream })[symbols.streamSym];
  const writes = vi.spyOn(stream, 'write').mockImplementation(() => {});
  const level = logging.log.level;
  try {
    logging.log.level = 'info'; observer.mockClear();
    observer.mockImplementationOnce(() => { throw new Error(payload); }).mockRejectedValueOnce(new Error(payload));
    const before = logging.errorCount;
    await call(client, 'records_create', { appId, entity: 'item', items: [{ values: { name: payload } }], idempotencyKey: payload });
    await call(client, 'records_query', { appId, entity: 'item' });
    expect(observer).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(observer.mock.calls)).not.toContain(payload);
    expect(logging.errorCount).toBe(before + 2);
    expect(writes.mock.calls.flat().filter(line => line.includes('MCP observer failed'))).toHaveLength(2);
    expect(writes.mock.calls.flat().join('')).not.toContain(payload);
  } finally { logging.log.level = level; writes.mockRestore(); }
});

it.each([
  { source: 'package manifest', override: undefined },
  { source: 'build environment', override: '1.2.3' },
])('reports the same build from the $source in Operator diagnostics and MCP server identity', async ({ override }) => {
  const version = override ?? manifest.version, commit = 'abc123';
  vi.stubEnv('BOGLYA_VERSION', override); vi.stubEnv('BOGLYA_COMMIT', commit);
  cleanups.push(() => { vi.unstubAllEnvs(); });
  const w = await world(), { client, tokens } = await w.agent();
  const status = await w.flow.req('/api/admin/status', {}, true);
  expect(status.status).toBe(200);
  expect(await status.json()).toMatchObject({ version, commit });
  const request = { jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } };
  const response = await rpcBody(w, tokens.access_token, JSON.stringify(request));
  expect(response.status).toBe(200);
  const data = (await response.text()).split('\n').find(line => line.startsWith('data: '));
  expect(JSON.parse(data!.slice(6))).toMatchObject({ result: { serverInfo: { name: 'boglya', version: `${version}+${commit}` } } });
  expect(client.getServerVersion()?.version).toBe(`${version}+${commit}`);
});

it('composes an extra MCP tool over the server dependencies and enforces the same request and tool checks', async () => {
  const probe = vi.fn();
  const registry: ToolRegistry = {
    grants: { ...builtInRegistry.grants, research_probe: 'read+write' },
    register(add, deps) {
      builtInRegistry.register(add, deps);
      add('research_probe', 'Read the authenticated person for this test.', { fail: z.boolean().optional() }, { name: z.string() }, ({ fail }, _budget, actor) => {
        probe();
        if (fail) throw validation('Probe failed');
        return deps.db.prepare('SELECT name FROM "user" WHERE id=?').get(actor.personId) as { name: string };
      });
    },
  };
  const factory = vi.fn((deps: Parameters<typeof mcpHandler>[0]) => mcpHandler(deps, { registry }));
  const w = await world({ mcpFactory: factory }), reader = await w.agent('read'), writer = await w.agent('read+write');
  expect(factory).toHaveBeenCalledTimes(1);
  const { db, auth } = factory.mock.calls[0]![0];
  const prepare = vi.spyOn(db, 'prepare'), getSession = vi.spyOn(auth.api, 'getSession');
  try {
    expect((await w.flow.req('/api/apps', {}, true)).status).toBe(200);
    expect(prepare).toHaveBeenCalled();
    expect(getSession).toHaveBeenCalled();
  } finally { prepare.mockRestore(); getSession.mockRestore(); }
  expect((await writer.client.listTools()).tools.map(t => t.name).sort()).toEqual([...names, 'research_probe'].sort());
  expect((await rpc(w, undefined, 'research_probe')).status).toBe(401);
  for (const [header, value] of [['origin', 'null'], ['host', 'localhost.evil.example:3000']] as const) {
    expect((await rpc(w, writer.tokens.access_token, 'research_probe', {}, { [header]: value })).status).toBe(403);
  }
  const denied = await rpc(w, reader.tokens.access_token, 'research_probe');
  const builtInDenied = await rpc(w, reader.tokens.access_token, 'records_create');
  expect(denied.status).toBe(403);
  expect(denied.headers.get('www-authenticate')).toBe(builtInDenied.headers.get('www-authenticate'));
  expect(denied.headers.get('www-authenticate')).toContain('error="insufficient_scope", scope="boglya:read boglya:write"');
  expect(probe).not.toHaveBeenCalled();

  w.db.prepare("INSERT INTO setting(key,value) VALUES ('mcpCallsPerMinute','2') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
  expect((await call(writer.client, 'research_probe')).result.name).toBe('Person');
  const failed = await writer.client.callTool({ name: 'research_probe', arguments: { fail: true } });
  expect(failed.isError).toBe(true);
  expect(failed.content).toEqual([{ type: 'text', text: JSON.stringify({ code: 'VALIDATION_ERROR', message: 'Probe failed', details: null }) }]);
  await error(writer.client, 'research_probe', {}, 'RATE_LIMITED');
  await error(writer.client, 'apps_list', {}, 'RATE_LIMITED');
  w.db.prepare('UPDATE agent_connection SET revoked_at=? WHERE client_id=?').run(new Date().toISOString(), writer.clientId);
  expect((await rpc(w, writer.tokens.access_token, 'research_probe')).status).toBe(401);
  expect(probe).toHaveBeenCalledTimes(2);
});

it('rejects a registry with a tool missing its Agent Grant at startup', async () => {
  const registry: ToolRegistry = {
    grants: {},
    register: add => add('unmapped_probe', 'Probe.', {}, {}, () => ({})),
  };
  await expect(world({ mcpFactory: deps => mcpHandler(deps, { registry }) })).rejects.toThrow(/unmapped_probe.*grant/i);
});

it('rejects a registry with an Agent Grant missing its tool at startup', async () => {
  const registry: ToolRegistry = { grants: { absent_probe: 'read' }, register() {} };
  await expect(world({ mcpFactory: deps => mcpHandler(deps, { registry }) })).rejects.toThrow(/absent_probe.*registered tool/i);
});

it('lets a replacement registry serve tools after the SDK reports an unknown tool', async () => {
  const registry: ToolRegistry = {
    grants: { research_probe: 'read' },
    register: add => add('research_probe', 'Probe.', {}, { ok: z.boolean() }, () => ({ ok: true })),
  };
  const w = await world({ mcpFactory: deps => mcpHandler(deps, { registry }) }), { client, tokens } = await w.agent('read');
  expect((await client.listTools()).tools.map(t => t.name)).toEqual(['research_probe']);
  for (const name of ['unknown_probe', 'app_create']) {
    const response = await rpc(w, tokens.access_token, name);
    expect(response.status).toBe(200);
    const data = (await response.text()).split('\n').find(line => line.startsWith('data: '));
    expect(JSON.parse(data?.slice(6) ?? 'null')).toMatchObject({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: `Tool ${name} not found` } });
  }
  expect((await call(client, 'research_probe')).result.ok).toBe(true);
});

it('challenges missing/invalid tokens, rejects hostile Host/Origin, and leaves browser APIs session-only', async () => {
  const w = await world();
  for (const token of [undefined, 'invalid']) {
    const r = await rpc(w, token, 'apps_list');
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toContain('resource_metadata="http://localhost:3000/.well-known/oauth-protected-resource"');
    expect(r.headers.get('www-authenticate')).toContain('scope="boglya:read boglya:write boglya:build offline_access"');
  }
  const { tokens } = await w.agent();
  expect((await rpc(w, tokens.access_token, 'apps_list', {}, { origin: 'https://evil.example' })).status).toBe(403);
  expect((await rpc(w, tokens.access_token, 'apps_list', {}, { host: 'localhost.evil.example:3000' })).status).toBe(403);
  expect((await rpc(w, tokens.access_token, 'apps_list', {}, { origin: 'null' })).status).toBe(403);
  expect((await rpc(w, tokens.access_token, 'apps_list', {}, { origin: cfg.publicUrl.origin })).status).toBe(200);
  expect((await w.request(`${cfg.publicUrl.origin}/api/apps`, { headers: { authorization: `Bearer ${tokens.access_token}` } })).status).toBe(401);
});

it('checks the effective Agent Grant before dispatch, including legacy and batch requests', async () => {
  const w = await world(), { client, tokens } = await w.agent('read');
  expect((await call(client, 'apps_list')).result.apps).toEqual([]);
  for (const batch of [false, true]) {
    for (const name of ['records_create', 'templates_list', 'app_spec_versions', 'app_create']) {
      const r = await rpc(w, tokens.access_token, name, {}, {}, batch);
      expect(r.status, name).toBe(403);
      expect(r.headers.get('www-authenticate')).toContain('error="insufficient_scope"');
      expect(r.headers.get('www-authenticate')).toContain('resource_metadata=');
      expect(r.headers.get('www-authenticate')).toContain(name === 'records_create' ? 'scope="boglya:read boglya:write"' : 'scope="boglya:read boglya:write boglya:build"');
    }
  }
  const build = await w.agent();
  w.db.prepare("UPDATE agent_connection SET grant='read' WHERE client_id=?").run(build.clientId);
  expect((await rpc(w, build.tokens.access_token, 'app_create')).status).toBe(403);
});

it('roundtrips and queries fractional dateTimes through MCP', async () => {
  const w = await world(), { client } = await w.agent();
  const { spec, brief } = await template(client);
  spec.entities[0].fields.push({ key: 'at', label: 'At', type: 'dateTime' });
  const { appId } = (await call(client, 'app_create', { spec, brief })).result;
  const entity = spec.entities[0].key, title = spec.entities[0].titleField;
  const created = (await call(client, 'records_create', { appId, entity, idempotencyKey: 'timestamps', items: [
    { values: { [title]: 'fraction', at: '2026-11-05T00:00:00.12345678900+01:00' } },
    { values: { [title]: 'whole', at: '2026-11-04T23:00:00Z' } },
  ] })).result.records;
  expect(created[0].values.at).toBe('2026-11-04T23:00:00.123456789Z');
  const queried = (await call(client, 'records_query', { appId, entity, filter: { field: 'at', op: 'gte', value: '2026-11-04T23:00:00.0Z' }, sort: [{ field: 'at' }] })).result.records;
  expect(queried.map((r: any) => r.id)).toEqual([created[1].id, created[0].id]);
});

it('uses the Shopping List Template through MCP, records person/client history, and replays creation safely', async () => {
  const w = await world(), { client, clientId } = await w.agent();
  const { appId, slug, spec, brief } = await shopping(client);
  expect((await call(client, 'spec_validate', { spec, brief })).result).toMatchObject({ ok: true, briefIssues: [] });
  expect((await call(client, 'apps_describe', { appId })).result.appId).toBe(appId);
  const listed = await call(client, 'apps_list');
  expect(listed.result.apps[0].link).toBe(`${cfg.publicUrl.origin}/a/${slug}`);
  expect(listed.link).toBe(`${cfg.publicUrl.origin}/home/`); // Not about one App: Boglya's Home.
  expect((await call(client, 'apps_describe', { appId })).link).toBe(`${cfg.publicUrl.origin}/a/${slug}`);
  const args = { appId, entity: 'item', items: [{ values: { name: 'cooking oil', store: 'lidl' } }], idempotencyKey: 'oil' };
  const created = await call(client, 'records_create', args);
  const record = created.result.records[0];
  expect(record.values).toMatchObject({ name: 'cooking oil', quantity: 1, store: 'lidl', bought: false });
  expect(created.link).toBe(`${cfg.publicUrl.origin}/a/${slug}/r/${record.id}`);
  expect((await call(client, 'records_create', args)).result.records).toEqual([record]);
  await error(client, 'records_create', { ...args, items: [{ values: { name: 'different' } }] }, 'VALIDATION_ERROR');
  const queried = await call(client, 'records_query', { appId, entity: 'item', filter: { and: [{ field: 'store', op: 'eq', value: 'lidl' }, { field: 'bought', op: 'eq', value: false }] } });
  expect(queried.result.records.map((r: any) => r.id)).toEqual([record.id]);
  await call(client, 'records_update', { appId, recordId: record.id, values: { bought: true }, idempotencyKey: 'bought' });
  expect((await call(client, 'records_get', { appId, recordId: record.id })).result.values.bought).toBe(true);
  expect((await call(client, 'records_create', args)).result.records[0].values.bought).toBe(true);
  const events = w.db.prepare('SELECT e.kind,e.actor_id,c.client_id,c.client_name FROM record_event e JOIN agent_connection c ON c.id=e.connection_id WHERE e.record_id=? ORDER BY e.seq').all(record.id);
  expect(events).toEqual([{ kind: 'create', actor_id: 'person', client_id: clientId, client_name: 'Test Agent' }, { kind: 'update', actor_id: 'person', client_id: clientId, client_name: 'Test Agent' }]);
  await call(client, 'records_update', { appId, recordId: record.id, values: { bought: false } });
  expect((await call(client, 'records_update', { appId, recordId: record.id, values: { bought: true }, idempotencyKey: 'bought' })).result.values.bought).toBe(false);
});

it('rejects invisible and forged IDs, checks current roles on idempotent replay, and isolates concurrent Actors', async () => {
  const w = await world(), owner = await w.agent(), { appId } = await shopping(owner.client, true);
  const args = { appId, entity: 'item', items: [{ values: { name: 'secret' }, visibility: 'private' }], idempotencyKey: 'secret' };
  const id = (await call(owner.client, 'records_create', args)).result.records[0].id;
  w.flow.usePerson('other');
  const other = await w.agent('read+write');
  await error(other.client, 'apps_describe', { appId }, 'NOT_FOUND');
  w.db.prepare("INSERT INTO app_member(app_id,person_id,role) VALUES (?,?,'contributor')").run(appId, 'other');
  await error(other.client, 'records_get', { appId, recordId: id }, 'NOT_FOUND');
  await error(other.client, 'records_update', { appId, recordId: id, values: { bought: true } }, 'NOT_FOUND');
  await error(owner.client, 'records_get', { appId, recordId: 'r_forged' }, 'NOT_FOUND');
  const [a, b] = await Promise.all([call(owner.client, 'records_query', { appId, entity: 'item' }), call(other.client, 'records_query', { appId, entity: 'item' })]);
  expect(a.result.records.map((r: any) => r.id)).toEqual([id]);
  expect(b.result.records).toEqual([]);
  w.db.prepare("UPDATE app_member SET role='viewer' WHERE app_id=? AND person_id='person'").run(appId);
  await error(owner.client, 'records_create', args, 'FORBIDDEN');
  w.db.prepare("DELETE FROM app_member WHERE app_id=? AND person_id='person'").run(appId);
  await error(owner.client, 'records_create', args, 'NOT_FOUND');
});

it('makes bounded Record batches atomic and supports visibility, Trash and optional write retries', async () => {
  const w = await world(), { client } = await w.agent(), { appId } = await shopping(client, true);
  await error(client, 'records_create', { appId, entity: 'item', items: [{ values: { name: 'first' } }, { values: { unknown: 'bad' } }], idempotencyKey: 'bad-batch' }, 'VALIDATION_ERROR');
  expect((await call(client, 'records_query', { appId, entity: 'item' })).result.records).toEqual([]);
  for (const extra of [{ idempotencyKey: '' }, { idempotencyKey: '   ' }, {}, { idempotencyKey: 'oversize', items: Array.from({ length: 101 }, () => ({ values: { name: 'x' } })) }]) {
    const r = await client.callTool({ name: 'records_create', arguments: { appId, entity: 'item', items: [{ values: { name: 'x' } }], ...extra } });
    expect(r.isError).toBe(true);
  }
  const ids = (await call(client, 'records_create', { appId, entity: 'item', items: [{ values: { name: 'first' } }, { values: { name: 'second' } }], idempotencyKey: 'good-batch' })).result.records.map((r: any) => r.id);
  await error(client, 'records_delete', { appId, recordIds: [ids[0], 'r_forged'] }, 'NOT_FOUND');
  expect((await call(client, 'records_query', { appId, entity: 'item' })).result.records).toHaveLength(2);
  for (let i = 0; i < 2; i++) await call(client, 'records_set_visibility', { appId, recordId: ids[0], visibility: 'private', idempotencyKey: 'private' });
  for (let i = 0; i < 2; i++) await call(client, 'records_delete', { appId, recordIds: ids, idempotencyKey: 'trash' });
  await error(client, 'records_get', { appId, recordId: ids[0] }, 'NOT_FOUND');
  for (let i = 0; i < 2; i++) expect((await call(client, 'records_restore', { appId, recordIds: ids, idempotencyKey: 'restore' })).result.records).toHaveLength(2);
  expect(w.db.prepare("SELECT count(*) AS n FROM record_event WHERE kind='delete'").get()).toEqual({ n: 2 });
  expect(w.db.prepare("SELECT count(*) AS n FROM record_event WHERE kind='restore'").get()).toEqual({ n: 2 });
});

it('replays App writes without new Apps or versions, preserves conflicts and live Builder/role requirements', async () => {
  const w = await world(), { client } = await w.agent();
  const { spec, brief } = await template(client);
  const args = { spec, brief, idempotencyKey: 'app' };
  const original = (await call(client, 'app_create', args)).result;
  expect((await call(client, 'app_create', args)).result).toEqual(original);
  expect((await call(client, 'apps_list')).result.apps).toHaveLength(1);
  const { appId } = original;
  const update = { appId, baseSeq: 1, spec: { ...spec, name: 'Changed' }, idempotencyKey: 'spec' };
  const second = (await call(client, 'app_update_spec', update)).result;
  expect(second.seq).toBe(2);
  expect((await call(client, 'app_update_spec', update)).result).toEqual(second);
  await error(client, 'app_update_spec', { ...update, idempotencyKey: 'stale' }, 'CONFLICT');
  const restore = { appId, seq: 1, baseSeq: 2, idempotencyKey: 'restore-spec' };
  expect((await call(client, 'app_spec_restore', restore)).result.seq).toBe(3);
  expect((await call(client, 'app_spec_restore', restore)).result.seq).toBe(3);
  expect((await call(client, 'app_spec_versions', { appId })).result.versions).toHaveLength(3);
  w.db.prepare('UPDATE "user" SET isBuilder=0 WHERE id=?').run('person');
  await error(client, 'app_create', args, 'FORBIDDEN');
  expect((await call(client, 'app_update_spec', { appId, baseSeq: 3, spec: { ...spec, name: 'Still an Owner' } })).result.seq).toBe(4);
  w.db.prepare("UPDATE app_member SET role='viewer' WHERE app_id=?").run(appId);
  await error(client, 'app_update_spec', update, 'FORBIDDEN');
});

it('limits calls per connection using current settings and stops revoked credentials', async () => {
  const w = await world(), a = await w.agent(), b = await w.agent();
  w.db.prepare("INSERT INTO setting(key,value) VALUES ('mcpCallsPerMinute','2') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
  await call(a.client, 'apps_list'); await call(a.client, 'apps_list');
  await error(a.client, 'apps_list', {}, 'RATE_LIMITED');
  await call(b.client, 'apps_list');
  w.db.prepare('UPDATE agent_connection SET revoked_at=? WHERE client_id=?').run(new Date().toISOString(), b.clientId);
  expect((await rpc(w, b.tokens.access_token, 'apps_list')).status).toBe(401);
});

it('refills rate-limit tokens without discarding partial credit after denied calls', () => {
  const consume = rateLimit();
  consume('connection', 2, 0); consume('connection', 2, 0);
  expect(() => consume('connection', 2, 10000)).toThrow(expect.objectContaining({ code: 'RATE_LIMITED' }));
  expect(() => consume('connection', 2, 20000)).toThrow(expect.objectContaining({ code: 'RATE_LIMITED' }));
  expect(() => consume('connection', 2, 30000)).not.toThrow();
  expect(() => consume('other', 2, 30000)).not.toThrow();
  expect(() => consume('connection', 2, 90000)).not.toThrow();
});

it('commits App writes and replay data atomically and publishes hooks once, while hiding unknown errors', async () => {
  const w = await world(), { client } = await w.agent();
  const { spec, brief } = await template(client);
  const previous = appHooks.onSpecChanged;
  const changed: string[] = [];
  appHooks.onSpecChanged = (id) => { changed.push(id); previous(id); };
  cleanups.push(() => { appHooks.onSpecChanged = previous; });
  w.db.exec("CREATE TRIGGER fail_replay BEFORE INSERT ON idempotency WHEN NEW.key='fail' BEGIN SELECT RAISE(ABORT,'private database failure'); END");
  const before = logging.errorCount;
  expect(typeof before).toBe('number');
  await error(client, 'apps_describe', { appId: 'missing' }, 'NOT_FOUND');
  expect(logging.errorCount).toBe(before);
  await error(client, 'app_create', { spec, brief, idempotencyKey: 'fail' }, 'INTERNAL_ERROR');
  expect(logging.errorCount).toBe(before + 1);
  expect(changed).toEqual([]);
  expect(w.db.prepare('SELECT count(*) AS n FROM app').get()).toEqual({ n: 0 });
  expect(w.db.prepare('SELECT count(*) AS n FROM idempotency').get()).toEqual({ n: 0 });
  const args = { spec, brief, idempotencyKey: 'works' };
  const { appId } = (await call(client, 'app_create', args)).result;
  await call(client, 'app_create', args);
  const update = { appId, baseSeq: 1, spec: { ...spec, name: 'Changed' }, idempotencyKey: 'update' };
  await call(client, 'app_update_spec', update); await call(client, 'app_update_spec', update);
  await error(client, 'app_update_spec', { ...update, baseSeq: 2, idempotencyKey: 'fail' }, 'INTERNAL_ERROR');
  expect((await call(client, 'apps_describe', { appId })).result.seq).toBe(2);
  const restore = { appId, baseSeq: 2, seq: 1, idempotencyKey: 'restore' };
  await call(client, 'app_spec_restore', restore); await call(client, 'app_spec_restore', restore);
  expect(changed).toEqual([appId, appId, appId]);
  expect((await call(client, 'app_spec_versions', { appId })).result.versions).toHaveLength(3);
});

it('filters cached App conversion diagnostics after an Owner loses access to Private Records', async () => {
  const w = await world(), owner = await w.agent();
  const { spec, brief } = await template(owner.client);
  spec.entities[0].allowPrivate = true;
  spec.entities[0].fields.push({ key: 'note', label: 'Note', type: 'text' });
  const { appId } = (await call(owner.client, 'app_create', { spec, brief })).result;
  w.flow.usePerson('other');
  const other = await w.agent('read+write');
  w.db.prepare("INSERT INTO app_member(app_id,person_id,role) VALUES (?,?,'contributor')").run(appId, 'other');
  const recordId = (await call(other.client, 'records_create', { appId, entity: 'item', items: [{ values: { name: 'Private item', note: 'confidential' }, visibility: 'private' }], idempotencyKey: 'private' })).result.records[0].id;
  const current = (await call(owner.client, 'apps_describe', { appId })).result.spec;
  current.entities[0].fields.find((f: any) => f.key === 'note').type = 'number';
  const update = { appId, baseSeq: 1, spec: current, idempotencyKey: 'convert' };
  expect((await call(owner.client, 'app_update_spec', update)).result.unconverted).toEqual([{ recordId, field: 'note', value: 'confidential' }]);
  w.db.prepare("UPDATE app_member SET role='editor' WHERE app_id=? AND person_id='person'").run(appId);
  expect((await call(owner.client, 'app_update_spec', update)).result.unconverted).toEqual([]);
});

it('checks revocation again after receiving a delayed request body', async () => {
  const calls: McpCall[] = [];
  const w = await world({ observer: event => { calls.push(event); } }), { tokens, clientId } = await w.agent();
  w.db.prepare('UPDATE agent_connection SET last_used_at=NULL WHERE client_id=?').run(clientId);
  let req!: ReturnType<typeof nodeRequest>;
  const response = new Promise<number>((resolve, reject) => {
    req = nodeRequest(`${w.server.url}/mcp`, { method: 'POST', headers: { host: cfg.publicUrl.host, authorization: `Bearer ${tokens.access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode!)); });
    req.on('error', reject);
    req.write('{"jsonrpc":');
  });
  for (let i = 0; i < 100 && !(w.db.prepare('SELECT last_used_at FROM agent_connection WHERE client_id=?').get(clientId) as { last_used_at: string | null }).last_used_at; i++) await new Promise((r) => setTimeout(r, 5));
  expect((w.db.prepare('SELECT last_used_at FROM agent_connection WHERE client_id=?').get(clientId) as { last_used_at: string | null }).last_used_at).not.toBeNull();
  w.db.prepare('UPDATE agent_connection SET revoked_at=? WHERE client_id=?').run(new Date().toISOString(), clientId);
  req.end('"2.0","id":1,"method":"tools/call","params":{"name":"apps_list","arguments":{}}}');
  expect(await response).toBe(401);
  expect(calls.at(-1)).toMatchObject({ requestId: 1, tool: 'apps_list', outcome: 'http_error', errorCode: 401, httpStatus: 401, personId: 'person', connectionId: expect.any(String) });
});

it('rejects an oversized chunked body before the client finishes sending it, without executing the tool', async () => {
  const w = await world(), { client, tokens } = await w.agent();
  const { spec, brief } = await template(client);
  let req!: ReturnType<typeof nodeRequest>;
  const response = new Promise<number>((resolve) => {
    req = nodeRequest(`${w.server.url}/mcp`, { method: 'POST', headers: { host: cfg.publicUrl.host, authorization: `Bearer ${tokens.access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode!)); });
    req.on('error', () => resolve(-1));
  });
  req.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'app_create', arguments: { spec, brief } } }));
  for (let i = 0; i < 65; i++) req.write(' '.repeat(65536));
  // Deliberately omit req.end(): Content-Length cannot protect this stream.
  let timer!: ReturnType<typeof setTimeout>;
  try {
    expect(await Promise.race([response, new Promise<number>((resolve) => { timer = setTimeout(() => resolve(0), 1000); })])).toBe(413);
    expect(w.db.prepare('SELECT count(*) AS n FROM app').get()).toEqual({ n: 0 });
  } finally { clearTimeout(timer); req.destroy(); }
});

it('distinguishes malformed JSON from a valid JSON null request', async () => {
  const w = await world(), { tokens } = await w.agent();
  for (const [body, code] of [['{', -32700], ['null', -32600]] as const) {
    const response = await w.request(`${cfg.publicUrl.origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${tokens.access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' }, body });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code } });
  }
});


it('counts and hides unexpected failures before MCP tool dispatch', async () => {
  const w = await world(), clientId = await w.flow.client(), tokens = await w.flow.mint(clientId, 'read');
  const before = logging.errorCount;
  w.db.exec("CREATE TRIGGER fail_connection_read BEFORE UPDATE ON agent_connection BEGIN SELECT RAISE(ABORT, 'private transport failure'); END");
  const response = await rpc(w, tokens.access_token, 'apps_list');
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain('private transport failure');
  expect(logging.errorCount).toBe(before + 1);
});

it('counts failures the MCP SDK catches and returns as HTTP 500', async () => {
  const w = await world(), clientId = await w.flow.client(), tokens = await w.flow.mint(clientId, 'read');
  const before = logging.errorCount;
  const register = vi.spyOn(McpServer.prototype, 'registerTool').mockImplementationOnce(() => { throw new Error('private factory failure'); });
  try {
    const response = await rpc(w, tokens.access_token, 'apps_list');
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('private factory failure');
    expect(logging.errorCount).toBe(before + 1);
  } finally { register.mockRestore(); }
});

it('records_update checks ifValues, returns current conflicting values, and replays a successful conditional write', async () => {
  const w = await world(), { client } = await w.agent();
  const { appId } = await shopping(client);
  const record = (await call(client, 'records_create', { appId, entity: 'item', items: [{ values: { name: 'Milk', quantity: 1 } }], idempotencyKey: 'milk-conditional' })).result.records[0];
  const update = { appId, recordId: record.id, values: { quantity: 2 }, ifValues: { quantity: 1 }, idempotencyKey: 'conditional' };
  expect((await call(client, 'records_update', update)).result.values.quantity).toBe(2);
  const history = w.db.prepare('SELECT * FROM record_event').all();
  const stale = await client.callTool({ name: 'records_update', arguments: { ...update, values: { quantity: 3, name: 'Lost' }, idempotencyKey: 'stale-conditional' } });
  expect(stale.isError).toBe(true);
  expect(JSON.parse((stale.content as { text: string }[])[0]!.text)).toMatchObject({ code: 'CONFLICT', details: { fields: ['quantity'], currentValues: { quantity: 2 } } });
  expect((await call(client, 'records_update', update)).result.values.quantity).toBe(2);
  expect(w.db.prepare('SELECT * FROM record_event').all()).toEqual(history);
  await call(client, 'records_update', { appId, recordId: record.id, values: { name: 'Oat milk' }, ifValues: { name: 'Milk' } });
  expect((await call(client, 'records_get', { appId, recordId: record.id })).result.values).toMatchObject({ name: 'Oat milk', quantity: 2 });
  await call(client, 'records_update', { appId, recordId: record.id, values: { quantity: 4 } });
  expect((await call(client, 'records_update', update)).result.values.quantity).toBe(4);
});

it('records_update accepts idempotent deltas and preserves exact decimal arithmetic', async () => {
  const w = await world(), { client } = await w.agent();
  const { appId } = await shopping(client);
  const record = (await call(client, 'records_create', { appId, entity: 'item', items: [{ values: { name: 'Milk', quantity: 3, price: '0.10' } }], idempotencyKey: 'milk-delta' })).result.records[0];
  const increment = { appId, recordId: record.id, op: 'increment', field: 'quantity', by: 1, idempotencyKey: 'increment-1' };
  expect((await call(client, 'records_update', increment)).result.values.quantity).toBe(4);
  expect((await call(client, 'records_update', increment)).result.values.quantity).toBe(4);
  await error(client, 'records_update', { ...increment, by: 2 }, 'VALIDATION_ERROR');
  expect((await call(client, 'records_update', { appId, recordId: record.id, op: 'increment', field: 'price', by: '0.20' })).result.values.price).toBe('0.30');
  await error(client, 'records_update', { ...increment, idempotencyKey: 'mixed', values: { quantity: 5 } }, 'VALIDATION_ERROR');
  await error(client, 'records_update', { appId, recordId: record.id }, 'VALIDATION_ERROR');
  await error(client, 'records_update', { ...increment, idempotencyKey: 'wrong-type', field: 'name' }, 'VALIDATION_ERROR');
});
