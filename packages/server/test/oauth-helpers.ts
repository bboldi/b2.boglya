import { createHash, createHmac, randomBytes } from 'node:crypto';
import { expect } from 'vitest';
import type { Config } from '../src/config.ts';
import type { Database } from '../src/db/open.ts';
import type { Grant } from '../src/domain/policy.ts';

const scopes = ['boglya:read', 'boglya:write', 'boglya:build'];
const redirectUri = 'http://127.0.0.1:58137/callback';
const hash = (s: string) => createHash('sha256').update(s).digest('base64url');
const location = async (r: Response): Promise<string> => r.headers.get('location') ?? (await r.clone().json()).url;
let worldId = 0;

// Exercise registration, S256 authorization, consent and token exchange through the supplied HTTP transport.
export function oauthFlow(db: Database, cfg: Config, request: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const resource = `${cfg.publicUrl.origin}/mcp`;
  const now = new Date().toISOString();
  db.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt,isOperator,isBuilder) VALUES (?,?,?,1,?,?,1,1)').run('person', 'Person', 'person@example.com', now, now);
  db.prepare('INSERT INTO session (id,token,userId,expiresAt,createdAt,updatedAt) VALUES (?,?,?,?,?,?)').run('session', 'session-token', 'person', new Date(Date.now() + 3600000).toISOString(), now, now);
  const ip = `10.0.0.${++worldId}`;
  let cookie = `better-auth.session_token=${encodeURIComponent(`session-token.${createHmac('sha256', cfg.authSecret).update('session-token').digest('base64')}`)}`;
  const usePerson = (personId: string) => {
    const token = `session-${personId}`;
    db.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').run(personId, personId, `${personId}@example.com`, now, now);
    db.prepare('INSERT INTO session (id,token,userId,expiresAt,createdAt,updatedAt) VALUES (?,?,?,?,?,?)').run(personId, token, personId, new Date(Date.now() + 3600000).toISOString(), now, now);
    cookie = `better-auth.session_token=${encodeURIComponent(`${token}.${createHmac('sha256', cfg.authSecret).update(token).digest('base64')}`)}`;
  };
  const req = (path: string, init: RequestInit = {}, browser = false) => request(`${cfg.publicUrl.origin}${path}`, {
    ...init, headers: { 'x-forwarded-for': ip, ...(browser ? { cookie, origin: cfg.publicUrl.origin } : {}), ...init.headers },
  });
  const json = (path: string, value: unknown, browser = false) => req(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) }, browser);
  const token = async (form: Record<string, string>) => {
    const r = await req('/api/auth/oauth2/token', { method: 'POST', body: new URLSearchParams(form) });
    return { status: r.status, body: await r.json() };
  };
  const client = async () => {
    const r = await json('/api/auth/oauth2/register', { client_name: 'Test Agent', redirect_uris: ['http://127.0.0.1:1/callback'], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], scope: [...scopes, 'offline_access'].join(' ') });
    expect(r.status, await r.clone().text()).toBe(201);
    return (await r.json()).client_id as string;
  };
  const authorize = async (clientId: string, grant: Grant = 'build', options: Record<string, string> = {}) => {
    const verifier = randomBytes(32).toString('base64url');
    const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, code_challenge: hash(verifier), code_challenge_method: 'S256', state: 'state', resource, scope: [...scopes, 'offline_access'].join(' '), ...options });
    const r = await req(`/api/auth/oauth2/authorize?${query}`, {}, true);
    const next = new URL(await location(r), cfg.publicUrl);
    if (next.pathname === '/home/consent') {
      const oauth_query = next.search.slice(1);
      const details = await req(`/api/auth/oauth2/consent-details?${new URLSearchParams({ oauth_query })}`, {}, true);
      expect(details.status, await details.clone().text()).toBe(200);
      expect(await details.json()).toMatchObject({ clientName: 'Test Agent', redirectHost: new URL(redirectUri).host });
      const consent = await json('/api/auth/oauth2/consent', { accept: true, grant, oauth_query }, true);
      expect(consent.status, await consent.clone().text()).toBe(200);
      return { verifier, redirect: new URL(await location(consent)), oauth_query };
    }
    return { verifier, redirect: next, oauth_query: '' };
  };
  const exchange = (clientId: string, flow: Awaited<ReturnType<typeof authorize>>) => token({ grant_type: 'authorization_code', client_id: clientId, redirect_uri: redirectUri, code: flow.redirect.searchParams.get('code')!, code_verifier: flow.verifier, resource });
  const mint = async (clientId: string, grant: Grant = 'build') => {
    const flow = await authorize(clientId, grant);
    expect(flow.redirect.searchParams.get('iss')).toBe(cfg.publicUrl.origin);
    const tokens = await exchange(clientId, flow);
    expect(tokens.status, JSON.stringify(tokens.body)).toBe(200);
    expect(tokens.body.expires_in).toBe(3600);
    expect(tokens.body.refresh_token).toBeTruthy();
    return tokens.body as { access_token: string; refresh_token: string };
  };
  return { req, json, token, client, authorize, exchange, mint, cookie, usePerson };
}
