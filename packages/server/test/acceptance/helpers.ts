import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { AppSpec, Brief } from '@boglya/app-spec';
import { startServer } from '../../src/main.ts';
import type { Config } from '../../src/config.ts';
import type { McpObserver } from '../../src/observation.ts';
import { briefFor } from '../brief.ts';

export type Role = 'owner' | 'editor' | 'contributor' | 'viewer';
export type Grant = 'read' | 'read+write' | 'build';
export type RecordRow = { id: string; values: Record<string, unknown>; visibility: 'shared' | 'private'; createdBy: string };
export type App = { appId: string; slug: string; seq: number; spec: AppSpec; brief: Brief; role: Role; members: { personId: string; role: Role }[] };
export const password = 'acceptance correct horse battery staple';
const callback = 'http://127.0.0.1:58137/callback';
const scope = 'boglya:read boglya:write boglya:build offline_access';
const exec = promisify(execFile);
let browserNumber = 0;

// This helper deliberately imports no database or domain operations. Every fixture crosses a public boundary.
export class BrowserSession {
  readonly cookies = new Map<string, string>();
  readonly ip = `10.0.${Math.floor(++browserNumber / 250)}.${browserNumber % 250 + 1}`;
  personId = '';
  constructor(readonly url: string, readonly email: string) {}
  get cookie() { return [...this.cookies].map(([key, value]) => `${key}=${value}`).join('; '); }
  async request(path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) {
    const response = await fetch(`${this.url}${path}`, { method, redirect: 'manual', headers: {
      cookie: this.cookie, origin: this.url, 'x-forwarded-for': this.ip, 'x-csrf-token': this.cookies.get('bg_csrf') ?? '',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers,
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(';')[0]!, index = pair.indexOf('=');
      this.cookies.set(pair.slice(0, index), pair.slice(index + 1));
    }
    return response;
  }
  async json<T>(path: string, method = 'GET', body?: unknown, status = 200): Promise<T> {
    const response = await this.request(path, method, body);
    assert.equal(response.status, status, `${method} ${path}: ${await response.clone().text()}`);
    return response.status === 204 ? undefined as T : response.json() as Promise<T>;
  }
  async login(secret = password) {
    await this.request('/api/me');
    await this.json('/api/auth/sign-in/email', 'POST', { email: this.email, password: secret });
    this.personId = (await this.json<{ personId: string }>('/api/me')).personId;
    return this;
  }
  async consentRequest(name = `Acceptance ${randomUUID()}`, existingClientId?: string) {
    const clientId = existingClientId ?? (await this.json<{ client_id: string }>('/api/auth/oauth2/register', 'POST', {
      client_name: name, redirect_uris: ['http://127.0.0.1:1/callback'], token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], scope,
    }, 201)).client_id;
    const verifier = randomBytes(32).toString('base64url');
    const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: callback,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
      state: 'acceptance', resource: `${this.url}/mcp`, scope, ...(existingClientId && { prompt: 'consent' }) });
    const response = await this.request(`/api/auth/oauth2/authorize?${query}`);
    const location = response.headers.get('location') ?? (await response.json()).url;
    const consentUrl = new URL(location, this.url);
    assert.equal(consentUrl.pathname, '/home/consent');
    return { clientId, verifier, consentUrl };
  }
  async agent(grant: Grant = 'build', existingClientId?: string) {
    const flow = await this.consentRequest(undefined, existingClientId);
    const oauth_query = flow.consentUrl.search.slice(1);
    await this.json(`/api/auth/oauth2/consent-details?${new URLSearchParams({ oauth_query })}`);
    const consent = await this.json<{ url: string }>('/api/auth/oauth2/consent', 'POST', { accept: true, grant, oauth_query });
    const redirect = new URL(consent.url);
    assert.equal(redirect.searchParams.get('state'), 'acceptance');
    const response = await fetch(`${this.url}/api/auth/oauth2/token`, { method: 'POST', headers: { 'x-forwarded-for': this.ip }, body: new URLSearchParams({
      grant_type: 'authorization_code', client_id: flow.clientId, redirect_uri: callback,
      code: redirect.searchParams.get('code')!, code_verifier: flow.verifier, resource: `${this.url}/mcp`,
    }) });
    assert.equal(response.status, 200, await response.clone().text());
    const tokens = await response.json() as { access_token: string; refresh_token: string };
    return new Agent(this.url, tokens.access_token, tokens.refresh_token, flow.clientId);
  }
}

export async function readMcpResult(response: Response) {
  assert.equal(response.status, 200, await response.clone().text());
  const text = await response.text();
  const rpc = JSON.parse(text.startsWith('event:') ? text.split('\n').find(line => line.startsWith('data:'))!.slice(5) : text);
  assert.ok(rpc.result, text);
  return rpc.result as { isError?: boolean; structuredContent?: unknown; content: { text: string }[] };
}

export class Agent {
  constructor(readonly url: string, readonly token: string, readonly refreshToken: string, readonly clientId: string) {}
  request(name: string, args: object = {}) {
    return fetch(`${this.url}/mcp`, { method: 'POST', headers: {
      authorization: `Bearer ${this.token}`, 'content-type': 'application/json',
      accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25',
    }, body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method: 'tools/call', params: { name, arguments: args } }) });
  }
  async result(name: string, args: object = {}) {
    return readMcpResult(await this.request(name, args));
  }
  async call<T>(name: string, args: object = {}): Promise<T> {
    const result = await this.result(name, args);
    assert.ok(!result.isError, JSON.stringify(result));
    return result.structuredContent as T;
  }
  async error(name: string, args: object, code: string) {
    const result = await this.result(name, args);
    assert.equal(result.isError, true, JSON.stringify(result));
    const error = JSON.parse(result.content[0]!.text) as { code: string };
    assert.equal(error.code, code);
    return error;
  }
}

export async function world(observer?: McpObserver) {
  const dataDir = mkdtempSync(join(tmpdir(), 'boglya-acceptance-'));
  const reservation = createServer();
  await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve));
  const port = (reservation.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  const cfg: Config = { publicUrl: new URL(`http://127.0.0.1:${port}`), port, dataDir,
    authSecret: 'acceptance-secret-at-least-32-characters', dcrEnabled: true, trashDays: 30, ipHeader: 'x-forwarded-for' };
  const cli = async (...args: string[]) => (await exec(process.execPath, [fileURLToPath(new URL('../../src/cli.ts', import.meta.url)), ...args], {
    env: { ...process.env, PUBLIC_URL: cfg.publicUrl.origin, DATA_DIR: cfg.dataDir, BETTER_AUTH_SECRET: cfg.authSecret, LOG_LEVEL: 'silent', NODE_OPTIONS: '--no-warnings=ExperimentalWarning' },
  })).stdout.trim();
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  const streams: { close(): Promise<void> }[] = [];
  const stop = async () => { for (const stream of streams.splice(0)) await stream.close(); await server?.close(); server = undefined; };
  const start = async () => { server = await startServer(cfg, { observer }); };
  const owner = new BrowserSession(cfg.publicUrl.origin, 'owner@example.org');
  let setupToken: string | undefined;
  try {
    setupToken = await cli('setup');
    await start();
    if (setupToken) {
      await owner.request('/api/me');
      await owner.json('/api/setup', 'POST', { token: setupToken, name: 'Owner', email: owner.email, password }, 201);
    }
    await owner.login();
  } catch (error) { await stop(); rmSync(dataDir, { recursive: true, force: true }); throw error; }
  const invite = async (name: string) => {
    const { token } = await owner.json<{ token: string }>('/api/admin/invites', 'POST', {}, 201);
    const person = new BrowserSession(cfg.publicUrl.origin, `${name}@example.org`);
    await person.request('/api/me');
    await person.json(`/api/invites/${token}`, 'POST', { name, email: person.email, password }, 201);
    return person.login();
  };
  const events = async (person: BrowserSession, appId: string) => {
    const abort = new AbortController();
    // A stale cursor produces an immediate reload, proving the stream is open before mutations begin.
    const response = await fetch(`${person.url}/api/apps/${appId}/events`, { headers: { cookie: person.cookie, 'last-event-id': '0-0' }, signal: abort.signal });
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    let text = '', ended = false;
    const finished = (async () => {
      try { while (true) { const chunk = await reader.read(); if (chunk.done) break; text += new TextDecoder().decode(chunk.value); } }
      catch (error) { if (!abort.signal.aborted) throw error; }
      finally { ended = true; reader.releaseLock(); }
    })();
    const stream = { get text() { return text; }, get ended() { return ended; }, finished,
      close: async () => { abort.abort(); await finished; } };
    streams.push(stream);
    await until(() => text.includes('event: reload'));
    return stream;
  };
  return { cfg, dataDir, setupToken, url: cfg.publicUrl.origin, owner, cli, start, stop, invite, events,
    close: async () => { await stop(); rmSync(dataDir, { recursive: true, force: true }); } };
}
export type World = Awaited<ReturnType<typeof world>>;
export async function until(check: () => boolean, timeout = 2000) {
  const end = Date.now() + timeout;
  while (!check() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(check(), 'Condition did not become true before timeout');
}
/**
 * An App from the built-in Shopping List Template with its Brief: Entity `item` (name, quantity, store, bought, price), one View `list`.
 * `change` may adapt the Spec and the Brief first, for example with `allItems`.
 */
export async function shopping(agent: Agent, privateRecords = false, change: (spec: AppSpec, brief: Brief) => void = () => {}) {
  const { templates } = await agent.call<{ templates: { key: string; spec: AppSpec; brief: Brief }[] }>('templates_list');
  const { spec, brief } = structuredClone(templates.find(template => template.key === 'shopping-list')!);
  spec.entities[0]!.allowPrivate = privateRecords;
  change(spec, brief);
  const created = await agent.call<{ appId: string }>('app_create', { spec, brief });
  return agent.call<App>('apps_describe', { appId: created.appId });
}
/** A second View "All items" (`all_items`) of the Shopping List: a table Block of every Item that a person may filter and sort. */
export function allItems(spec: AppSpec, brief: Brief) {
  spec.views!.push({ key: 'all_items', label: 'All items', blocks: [{ type: 'table', entity: 'item', leading: { control: 'check', field: 'bought' }, fields: ['store', 'quantity', 'price'], sort: [{ field: 'name' }], refine: true, create: true }] });
  brief.activities.push({ text: 'Look through every item', view: 'all_items' });
}
/** An App from any App Spec, with a Brief that passes the gate (test/brief.ts). */
export async function appFrom(agent: Agent, spec: unknown) {
  const { appId } = await agent.call<{ appId: string }>('app_create', { spec, brief: briefFor(spec) });
  return agent.call<App>('apps_describe', { appId });
}
export const member = (owner: BrowserSession, appId: string, person: BrowserSession, role: Role | null) =>
  owner.json(`/api/apps/${appId}/members/${person.personId}`, 'PUT', { role }, 204);
export const create = async (person: BrowserSession, appId: string, name: string, visibility: 'private' | 'shared' = 'shared') =>
  (await person.json<RecordRow[]>(`/api/apps/${appId}/records`, 'POST', { entity: 'item', items: [{ values: { name }, visibility }] }, 201))[0]!;
