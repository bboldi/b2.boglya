import { createHash, randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchClientMetadataResource } from '@better-auth/cimd/node';
import { issueToken, redeemRecovery, removePerson } from '../src/domain/circle.ts';
import { createAuth } from '../src/auth/auth.ts';
import { loadConfig } from '../src/config.ts';
import { buildHttp } from '../src/http/app.ts';
import { testDb } from './helpers.ts';
import { oauthFlow } from './oauth-helpers.ts';

vi.mock('@better-auth/cimd/node', () => ({ fetchClientMetadataResource: vi.fn() }));

const cfg = loadConfig({ PUBLIC_URL: 'http://localhost:3000', DCR_ENABLED: 'true', BETTER_AUTH_SECRET: 'test-secret-0123456789-0123456789-abc' });
const resource = `${cfg.publicUrl.origin}/mcp`;
const scopes = ['boglya:read', 'boglya:write', 'boglya:build'];
const redirectUri = 'http://127.0.0.1:58137/callback';
const cleanups: (() => void)[] = [];
afterEach(() => { vi.useRealTimers(); cleanups.splice(0).reverse().forEach((f) => f()); });
const hash = (s: string) => createHash('sha256').update(s).digest('base64url');
const payload = (t: string) => JSON.parse(Buffer.from(t.split('.')[1]!, 'base64url').toString());
const location = async (r: Response): Promise<string> => r.headers.get('location') ?? (await r.clone().json()).url;

export async function oauthWorld(dcrEnabled = true) {
  const db = await testDb(), auth = createAuth(db, { ...cfg, dcrEnabled }), http = buildHttp({ db, auth, cfg });
  await (await auth.$context).checkSchema?.();
  const flow = oauthFlow(db, cfg, (url, init) => http.request(url, init));
  cleanups.push(() => { http.dispose(); db.close(); });
  return { db, auth, http, ...flow };
}

describe('MCP OAuth provider', () => {
  it('publishes AS and PRM metadata, including CIMD with DCR disabled', async () => {
    for (const enabled of [true, false]) {
      const w = await oauthWorld(enabled);
      const r = await w.req('/.well-known/oauth-authorization-server');
      expect(r.status).toBe(200);
      const as = await r.json();
      expect(as).toMatchObject({ issuer: cfg.publicUrl.origin, code_challenge_methods_supported: ['S256'], authorization_response_iss_parameter_supported: true, client_id_metadata_document_supported: true });
      expect(as.token_endpoint_auth_methods_supported).toContain('none');
      expect(as.scopes_supported).toContain('offline_access');
      expect(Boolean(as.registration_endpoint)).toBe(enabled);
      const prm = await (await w.req('/.well-known/oauth-protected-resource')).json();
      expect(prm).toMatchObject({ resource, authorization_servers: [cfg.publicUrl.origin], scopes_supported: scopes });
      expect(await (await w.req('/.well-known/oauth-protected-resource/mcp')).json()).toEqual(prm);
      if (!enabled) expect((await w.json('/api/auth/oauth2/register', {})).status).toBeGreaterThanOrEqual(400);
    }
  });

  it("keeps its protocol URLs, and sends the person to Boglya's sign-in and consent screens under /home/", async () => {
    const w = await oauthWorld();
    const as = await (await w.req('/.well-known/oauth-authorization-server')).json();
    const o = cfg.publicUrl.origin;
    expect(as).toMatchObject({ issuer: o, authorization_endpoint: `${o}/api/auth/oauth2/authorize`, token_endpoint: `${o}/api/auth/oauth2/token`, registration_endpoint: `${o}/api/auth/oauth2/register` });
    expect(JSON.stringify(as)).not.toContain('/home/');
    expect((await (await w.req('/.well-known/oauth-protected-resource/mcp')).json()).resource).toBe(resource);
    const clientId = await w.client();
    const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: 'http://127.0.0.1:1/callback', code_challenge: hash('v'.repeat(43)), code_challenge_method: 'S256', state: 's', resource, scope: 'boglya:read offline_access' });
    const signedOut = new URL(await location(await w.req(`/api/auth/oauth2/authorize?${query}`)), cfg.publicUrl);
    expect(signedOut.pathname).toBe('/home/login');
    expect(signedOut.searchParams.get('client_id')).toBe(clientId);
    const signedIn = new URL(await location(await w.req(`/api/auth/oauth2/authorize?${query}`, {}, true)), cfg.publicUrl);
    expect(signedIn.pathname).toBe('/home/consent');
  });

  it('requests offline access using PUBLIC_URL and handles a missing scope deliberately', async () => {
    const w = await oauthWorld();
    for (const scope of ['boglya:read', '']) {
      const r = await w.req(`/api/auth/oauth2/authorize?client_id=test${scope ? `&scope=${scope}` : ''}`, { headers: { host: 'agents.localhost:3000' } });
      expect(r.status).toBe(302);
      const target = new URL(r.headers.get('location')!);
      expect(target.origin).toBe(cfg.publicUrl.origin);
      expect(target.searchParams.get('scope')?.split(' ')).toEqual([...(scope ? [scope] : scopes), 'offline_access']);
    }
  });

  it('completes S256 with a random loopback port; token and refresh need no cookies, Origin or CSRF', async () => {
    const w = await oauthWorld(), clientId = await w.client();
    const tokens = await w.mint(clientId);
    const connections = await import('../src/auth/connections.ts');
    const actor = await connections.resolveBearer(w.db, w.auth, `Bearer ${tokens.access_token}`, resource);
    expect(actor).toMatchObject({ via: 'agent', personId: 'person', grant: 'build', clientName: 'Test Agent', connectionId: payload(tokens.access_token).cid });
    expect(actor?.via === 'agent' && actor.connectionId).toMatch(/^c_[a-z0-9]{16}$/);
    expect((await w.token({ grant_type: 'refresh_token', client_id: clientId, refresh_token: tokens.refresh_token, resource })).status).toBe(200);
  });

  it('rejects plain PKCE and the wrong resource', async () => {
    const w = await oauthWorld(), clientId = await w.client();
    for (const options of [{ code_challenge_method: 'plain' }, { resource: 'https://other.example/mcp' }] as Record<string, string>[]) {
      const f = await w.authorize(clientId, 'read', options);
      expect(f.redirect.searchParams.get('code')).toBeNull();
      expect(f.redirect.searchParams.get('error')).toBeTruthy();
    }
    const flow = await w.authorize(clientId);
    const bad = await w.token({ grant_type: 'authorization_code', client_id: clientId, code: flow.redirect.searchParams.get('code')!, code_verifier: flow.verifier, redirect_uri: redirectUri, resource: 'https://other.example/mcp' });
    expect(bad.status).toBe(400);
  });

  it('replays the same rotated pair within 60s; late reuse revokes exactly its connection', async () => {
    const w = await oauthWorld(), clientId = await w.client(), otherClient = await w.client();
    const tokens = await w.mint(clientId), other = await w.mint(otherClient);
    const refresh = () => w.token({ grant_type: 'refresh_token', client_id: clientId, refresh_token: tokens.refresh_token, resource });
    const rotated = await refresh(), replay = await refresh();
    expect(rotated.status).toBe(200);
    expect(replay.body.access_token).toBe(rotated.body.access_token);
    expect(replay.body.refresh_token).toBe(rotated.body.refresh_token);
    w.db.prepare('UPDATE oauthRefreshToken SET rotationReplayExpiresAt = ? WHERE token = ?').run(new Date(Date.now() - 1000).toISOString(), hash(tokens.refresh_token));
    expect((await refresh()).body.error).toBe('invalid_grant');
    const { resolveBearer } = await import('../src/auth/connections.ts');
    expect(await resolveBearer(w.db, w.auth, `Bearer ${rotated.body.access_token}`, resource)).toBeNull();
    expect(await resolveBearer(w.db, w.auth, `Bearer ${other.access_token}`, resource)).not.toBeNull();
  });

  it('revokes remembered consent, stale codes/refresh and old JWTs across a same-second reconnect', async () => {
    const w = await oauthWorld(), clientId = await w.client();
    vi.useFakeTimers({ toFake: ['Date'] });
    const tokens = await w.mint(clientId);
    const pending = await w.authorize(clientId);
    const { revokeConnection, resolveBearer } = await import('../src/auth/connections.ts');
    const actor = { via: 'web' as const, personId: 'person', isBuilder: true, isOperator: true };
    revokeConnection(w.db, actor, payload(tokens.access_token).cid);
    expect(w.db.prepare('SELECT * FROM oauthConsent WHERE clientId = ?').all(clientId)).toHaveLength(0);
    expect(await resolveBearer(w.db, w.auth, `Bearer ${tokens.access_token}`, resource)).toBeNull();
    const reconnect = await w.authorize(clientId);
    expect(reconnect.oauth_query).not.toBe('');
    const current = await w.exchange(clientId, reconnect);
    expect(current.status).toBe(200);
    expect(payload(current.body.access_token).cid).not.toBe(payload(tokens.access_token).cid);
    expect(await resolveBearer(w.db, w.auth, `Bearer ${tokens.access_token}`, resource)).toBeNull();
    expect((await w.exchange(clientId, pending)).body.error).toBe('invalid_grant');
    expect((await w.token({ grant_type: 'refresh_token', client_id: clientId, refresh_token: tokens.refresh_token, resource })).body.error).toBe('invalid_grant');
    expect(await resolveBearer(w.db, w.auth, `Bearer ${current.body.access_token}`, resource)).not.toBeNull();
  });

  it('checks live person/grant, intersects scopes and updates last use at most once per minute', async () => {
    const w = await oauthWorld(), clientId = await w.client(), tokens = await w.mint(clientId, 'read');
    const { resolveBearer } = await import('../src/auth/connections.ts');
    const resolve = (header = `Bearer ${tokens.access_token}`, aud = resource) => resolveBearer(w.db, w.auth, header, aud);
    const cid = payload(tokens.access_token).cid;
    expect(await resolve()).toMatchObject({ grant: 'read' });
    const used = w.db.prepare('SELECT last_used_at FROM agent_connection WHERE id = ?').get(cid);
    w.db.prepare("UPDATE agent_connection SET grant = 'build' WHERE id = ?").run(cid);
    expect(await resolve()).toMatchObject({ grant: 'read' });
    expect(w.db.prepare('SELECT last_used_at FROM agent_connection WHERE id = ?').get(cid)).toEqual(used);
    expect(await resolve(`Bearer ${tokens.access_token}`, 'https://wrong.example/mcp')).toBeNull();
    expect(await resolve('Bearer garbage')).toBeNull();
    w.db.prepare('UPDATE "user" SET removedAt = ? WHERE id = ?').run(new Date().toISOString(), 'person');
    expect(await resolve()).toBeNull();
  });

  it('offers only fully requested grants, rejects tampering and records nothing on denial', async () => {
    const w = await oauthWorld(), clientId = await w.client();
    const verifier = randomBytes(32).toString('base64url');
    const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, code_challenge: hash(verifier), code_challenge_method: 'S256', scope: 'boglya:read boglya:build offline_access', resource });
    const r = await w.req(`/api/auth/oauth2/authorize?${q}`, {}, true);
    const oauth_query = new URL(await location(r), cfg.publicUrl).search.slice(1);
    const details = await (await w.req(`/api/auth/oauth2/consent-details?${new URLSearchParams({ oauth_query })}`, {}, true)).json();
    expect(details).toMatchObject({ levels: ['read'], subset: true });
    expect((await w.json('/api/auth/oauth2/consent', { accept: true, grant: 'build', oauth_query }, true)).status).toBe(400);
    expect((await w.json('/api/auth/oauth2/consent', { accept: true, grant: 'read', oauth_query: `${oauth_query}&scope=boglya:write` }, true)).status).toBe(400);
    expect(w.db.prepare('SELECT * FROM agent_connection').all()).toHaveLength(0);
    const denied = await w.json('/api/auth/oauth2/consent', { accept: false, oauth_query }, true);
    expect(new URL(await location(denied)).searchParams.get('error')).toBe('access_denied');
    expect(w.db.prepare('SELECT * FROM agent_connection').all()).toHaveLength(0);
  });

  it('resolves a CIMD client with DCR off using a local metadata fixture', async () => {
    const w = await oauthWorld(false), clientId = 'https://agent.example/client.json';
    vi.mocked(fetchClientMetadataResource).mockImplementation(async () => Response.json({ client_id: clientId, client_name: 'Test Agent', redirect_uris: [redirectUri], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }, { headers: { 'cache-control': 'max-age=3600' } }));
    const tokens = await w.mint(clientId);
    expect(payload(tokens.access_token).client_id).toBe(clientId);
    expect(fetchClientMetadataResource).toHaveBeenCalled();
  });

  it('HTTP revoke deletes provider tokens/consent and is own-only', async () => {
    const w = await oauthWorld(), clientId = await w.client(), tokens = await w.mint(clientId);
    const cid = payload(tokens.access_token).cid;
    const { revokeConnection } = await import('../src/auth/connections.ts');
    expect(() => revokeConnection(w.db, { via: 'web', personId: 'someone-else', isBuilder: true, isOperator: true }, cid)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    expect((await w.req(`/api/connections/${cid}`, { method: 'DELETE', headers: { cookie: `${w.cookie}; bg_csrf=test`, origin: cfg.publicUrl.origin, 'x-csrf-token': 'test' } })).status).toBe(204);
    expect(w.db.prepare('SELECT * FROM oauthRefreshToken').all()).toHaveLength(0);
    expect(w.db.prepare('SELECT * FROM oauthConsent').all()).toHaveLength(0);
  });

  it('recovery and removal erase provider tokens and remembered consent', async () => {
    for (const removal of [false, true]) {
      const w = await oauthWorld(), clientId = await w.client();
      await w.mint(clientId);
      if (removal) {
        w.db.prepare('UPDATE "user" SET isOperator=0 WHERE id=?').run('person');
        const now = new Date().toISOString();
        w.db.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt,isOperator) VALUES (?,?,?,1,?,?,1)').run('operator', 'Operator', 'operator@example.com', now, now);
        removePerson(w.db, { via: 'web', personId: 'operator', isOperator: true, isBuilder: true }, 'person');
      } else {
        await redeemRecovery(w.db, w.auth, issueToken(w.db, 'account_recovery', { personId: 'person', ttlMs: 60000 }), { password: 'new-password-for-person' });
      }
      expect(w.db.prepare('SELECT * FROM oauthRefreshToken').all()).toHaveLength(0);
      expect(w.db.prepare('SELECT * FROM oauthConsent').all()).toHaveLength(0);
    }
  });

  it('sign-out retains an offline connection and refresh still works', async () => {
    const w = await oauthWorld(), clientId = await w.client(), tokens = await w.mint(clientId);
    expect((await w.json('/api/auth/sign-out', {}, true)).status).toBe(200);
    const { resolveBearer } = await import('../src/auth/connections.ts');
    expect(await resolveBearer(w.db, w.auth, `Bearer ${tokens.access_token}`, resource)).not.toBeNull();
    expect((await w.token({ grant_type: 'refresh_token', client_id: clientId, refresh_token: tokens.refresh_token, resource })).status).toBe(200);
  });

  it('global revocation invalidates every connection and provider credential', async () => {
    const w = await oauthWorld(), clientId = await w.client(), tokens = await w.mint(clientId);
    const { revokeAllConnections, resolveBearer } = await import('../src/auth/connections.ts');
    revokeAllConnections(w.db);
    expect(w.db.prepare('SELECT * FROM oauthConsent').all()).toHaveLength(0);
    expect(w.db.prepare('SELECT * FROM oauthRefreshToken').all()).toHaveLength(0);
    expect(await resolveBearer(w.db, w.auth, `Bearer ${tokens.access_token}`, resource)).toBeNull();
  });


  it('refresh reuse cannot revoke another person using the same client or an unauthenticated family', async () => {
    const w = await oauthWorld(), clientId = await w.client(), otherClient = await w.client();
    const first = await w.mint(clientId);
    w.usePerson('other');
    const other = await w.mint(clientId);
    const form = { grant_type: 'refresh_token', client_id: clientId, refresh_token: first.refresh_token, resource };
    const rotated = await w.token(form);
    expect(rotated.status).toBe(200);
    w.db.prepare('UPDATE oauthRefreshToken SET rotationReplayExpiresAt=? WHERE token=?').run(new Date(Date.now() - 1000).toISOString(), hash(first.refresh_token));
    expect((await w.token({ ...form, client_id: otherClient })).body.error).toBe('invalid_grant');
    const { resolveBearer } = await import('../src/auth/connections.ts');
    expect(await resolveBearer(w.db, w.auth, `Bearer ${rotated.body.access_token}`, resource)).not.toBeNull();
    expect((await w.token(form)).body.error).toBe('invalid_grant');
    expect(await resolveBearer(w.db, w.auth, `Bearer ${rotated.body.access_token}`, resource)).toBeNull();
    expect(await resolveBearer(w.db, w.auth, `Bearer ${other.access_token}`, resource)).toMatchObject({ personId: 'other' });
    expect((await w.token({ ...form, refresh_token: other.refresh_token })).status).toBe(200);
  });

  it('verifies signature, issuer, audience, expiration and connection identity; refuses proof-bound tokens as Bearer', async () => {
    const w = await oauthWorld(), clientId = await w.client(), tokens = await w.mint(clientId);
    const { resolveBearer } = await import('../src/auth/connections.ts');
    const claims = payload(tokens.access_token);
    const parts = tokens.access_token.split('.');
    parts[1] = Buffer.from(JSON.stringify({ ...claims, scope: 'boglya:read' })).toString('base64url');
    expect(await resolveBearer(w.db, w.auth, `Bearer ${parts.join('.')}`, resource)).toBeNull();
    for (const change of [{ iss: 'https://evil.example' }, { aud: 'https://evil.example/mcp' }, { exp: Math.floor(Date.now() / 1000) - 1 }, { cid: 'nonexistent' }, { client_id: 'another-client' }, { scope: 'boglya:write' }, { cnf: { jkt: 'proof-required' } }]) {
      const signed = await w.auth.api.signJWT({ body: { payload: { ...claims, ...change } } });
      expect(await resolveBearer(w.db, w.auth, `Bearer ${signed.token}`, resource), JSON.stringify(change)).toBeNull();
    }
    expect(await resolveBearer(w.db, w.auth, undefined, resource)).toBeNull();
  });


  it('returns protocol errors for malformed bodies and requires a same-origin browser consent request', async () => {
    const w = await oauthWorld(), clientId = await w.client();
    for (const body of ['null', '[]', '{', '"text"']) {
      const r = await w.req('/api/auth/oauth2/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      expect(r.status, body).toBe(415);
    }
    expect((await w.req('/api/auth/oauth2/consent-details?oauth_query=redirect_uri%3Dnot-a-url', {}, true)).status).toBe(400);
    const verifier = randomBytes(32).toString('base64url');
    const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, code_challenge: hash(verifier), code_challenge_method: 'S256', scope: 'boglya:read offline_access', resource });
    const r = await w.req(`/api/auth/oauth2/authorize?${q}`, {}, true);
    const oauth_query = new URL(await location(r), cfg.publicUrl).search.slice(1);
    const denied = await w.req('/api/auth/oauth2/consent', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: JSON.stringify({ accept: true, grant: 'read', oauth_query }) }, true);
    expect(denied.status).toBe(403);
    expect(w.db.prepare('SELECT * FROM agent_connection').all()).toHaveLength(0);
  });


  it('does not permit path aliases or normalized grant/media types to bypass connection revocation', async () => {
    const w = await oauthWorld(), clientId = await w.client(), tokens = await w.mint(clientId);
    const form = { grant_type: 'refresh_token', client_id: clientId, refresh_token: tokens.refresh_token, resource };
    const rotated = await w.token(form);
    expect(rotated.status).toBe(200);
    w.db.prepare('UPDATE oauthRefreshToken SET rotationReplayExpiresAt=? WHERE token=?').run(new Date(Date.now() - 1000).toISOString(), hash(tokens.refresh_token));
    for (const path of ['/api/auth/oauth2/token/', '/api/auth/oauth2/%74oken', '/api/auth/oauth2%2Ftoken', '/api/auth//oauth2/token']) {
      expect((await w.req(path, { method: 'POST', body: new URLSearchParams(form) })).status, path).toBe(404);
    }
    const result = await w.req('/api/auth/oauth2/token', { method: 'POST', headers: { 'content-type': 'Application/X-WWW-Form-Urlencoded; charset=UTF-8' }, body: new URLSearchParams({ ...form, grant_type: ' refresh_token ' }) });
    expect(result.status).toBe(400);
    expect(await result.json()).toMatchObject({ error: 'invalid_grant' });
    const { resolveBearer } = await import('../src/auth/connections.ts');
    expect(await resolveBearer(w.db, w.auth, `Bearer ${rotated.body.access_token}`, resource)).toBeNull();
  });

});
