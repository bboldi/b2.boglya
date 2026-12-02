import { createHash } from 'node:crypto';
import { verifyOAuthQueryParams } from '@better-auth/oauth-provider';
import type { Auth } from './auth.ts';
import type { Config } from '../config.ts';
import type { Database } from '../db/open.ts';
import { newId } from '../ids.ts';
import { tx } from '../db/tx.ts';
import type { Actor, Grant } from '../domain/policy.ts';
import { forbidden, notFound, validation } from '../errors.ts';

export const LEVELS: Record<Grant, string[]> = {
  read: ['boglya:read'],
  'read+write': ['boglya:read', 'boglya:write'],
  build: ['boglya:read', 'boglya:write', 'boglya:build'],
};
export const RESOURCE_SCOPES = LEVELS.build;
const hash = (value: string) => createHash('sha256').update(value).digest('base64url');
const active = (db: Database, personId: string, clientId: string) => db.prepare('SELECT id FROM agent_connection WHERE person_id = ? AND client_id = ? AND revoked_at IS NULL').get(personId, clientId) as { id: string } | undefined;

export function upsertConnection(db: Database, input: { personId: string; clientId: string; clientName: string; grant: Grant }): string {
  if (!Object.hasOwn(LEVELS, input.grant)) throw validation('Invalid Agent grant');
  if (!db.prepare('SELECT 1 FROM "user" WHERE id = ? AND removedAt IS NULL').get(input.personId)) throw forbidden('Account removed');
  return (db.prepare(`INSERT INTO agent_connection (id,person_id,client_id,client_name,grant,created_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(person_id,client_id) WHERE revoked_at IS NULL DO UPDATE SET client_name=excluded.client_name, grant=excluded.grant RETURNING id`)
    .get(newId('c'), input.personId, input.clientId, input.clientName, input.grant, new Date().toISOString()) as { id: string }).id;
}

function deleteTokens(db: Database, personId?: string, clientId?: string) {
  const where = personId === undefined ? '' : ` WHERE userId = ?${clientId === undefined ? '' : ' AND clientId = ?'}`;
  const params = personId === undefined ? [] : clientId === undefined ? [personId] : [personId, clientId];
  for (const table of ['oauthAccessToken', 'oauthRefreshToken', 'oauthConsent']) db.prepare(`DELETE FROM ${table}${where}`).run(...params);
  // Authorization codes also carry the original connection; erase outstanding codes on revocation.
  db.prepare(`DELETE FROM verification WHERE json_valid(value) AND json_extract(value, '$.type') = 'authorization_code'${personId === undefined ? '' : " AND json_extract(value, '$.userId') = ?"}${clientId === undefined ? '' : " AND json_extract(value, '$.query.client_id') = ?"}`).run(...params);
}

export function revokeConnection(db: Database, actor: Actor, connectionId: string) {
  tx(db, () => {
    const row = db.prepare('SELECT client_id FROM agent_connection WHERE id = ? AND person_id = ? AND revoked_at IS NULL').get(connectionId, actor.personId) as { client_id: string } | undefined;
    if (!row) throw notFound();
    db.prepare('UPDATE agent_connection SET revoked_at = ? WHERE id = ?').run(new Date().toISOString(), connectionId);
    deleteTokens(db, actor.personId, row.client_id);
  });
}

export function revokeAllConnections(db: Database, personId?: string) {
  const run = () => {
    db.prepare(`UPDATE agent_connection SET revoked_at = ? WHERE revoked_at IS NULL${personId === undefined ? '' : ' AND person_id = ?'}`).run(new Date().toISOString(), ...(personId === undefined ? [] : [personId]));
    deleteTokens(db, personId);
  };
  if (db.isTransaction) run(); else tx(db, run);
}

export async function resolveBearer(db: Database, auth: Auth, header: string | undefined, resource: string): Promise<Actor | null> {
  const token = /^Bearer ([^\s]+)$/i.exec(header ?? '')?.[1];
  if (!token) return null;
  const { payload } = await auth.api.verifyJWT({ body: { token } });
  if (!payload || payload.cnf !== undefined || typeof payload.sub !== 'string' || typeof payload.cid !== 'string' ||
    typeof payload.client_id !== 'string' || typeof payload.scope !== 'string' || typeof payload.exp !== 'number' || payload.exp <= Date.now() / 1000 ||
    payload.iss !== new URL(resource).origin || !(payload.aud === resource || Array.isArray(payload.aud) && payload.aud.includes(resource))) return null;
  const row = db.prepare(`SELECT c.id, c.client_name, c.grant, u.isOperator, u.isBuilder FROM agent_connection c JOIN "user" u ON u.id=c.person_id
    WHERE c.id=? AND c.person_id=? AND c.client_id=? AND c.revoked_at IS NULL AND u.removedAt IS NULL`)
    .get(payload.cid, payload.sub, payload.client_id) as { id: string; client_name: string; grant: Grant; isOperator: number; isBuilder: number } | undefined;
  if (!row || !Object.hasOwn(LEVELS, row.grant)) return null;
  const scopes = payload.scope.split(' ').filter((s) => LEVELS[row.grant].includes(s));
  const grant = (['build', 'read+write', 'read'] as const).find((g) => LEVELS[g].every((s) => scopes.includes(s)));
  if (!grant) return null;
  const now = Date.now();
  db.prepare('UPDATE agent_connection SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at <= ?)').run(new Date(now).toISOString(), row.id, new Date(now - 60000).toISOString());
  return { via: 'agent', personId: payload.sub, isOperator: !!row.isOperator, isBuilder: !!row.isBuilder, connectionId: row.id, clientName: row.client_name, grant };
}

const oauthError = (message: string, status = 400) => Response.json({ error: 'invalid_request', error_description: message }, { status });

/** HTTP adapter for consent UI and the provider's persisted connection binding. */
export function oauthHandler(db: Database, auth: Auth, cfg: Config) {
  const provider = auth.handler;
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url), path = url.pathname;
    if (request.method === 'GET' && path === '/api/auth/oauth2/authorize') {
      const requested = url.searchParams.get('scope')?.split(' ').filter(Boolean) ?? RESOURCE_SCOPES;
      if (!requested.includes('offline_access')) {
        url.searchParams.set('scope', [...requested, 'offline_access'].join(' '));
        return Response.redirect(`${cfg.publicUrl.origin}${url.pathname}${url.search}`, 302);
      }
    }
    const consent = path === '/api/auth/oauth2/consent' && request.method === 'POST';
    const details = path === '/api/auth/oauth2/consent-details' && request.method === 'GET';
    // Signed OAuth queries bypass the provider's Origin check; browser consent still needs it.
    if (consent && request.headers.get('origin') !== cfg.publicUrl.origin) return oauthError('Invalid Origin', 403);
    let accepted: { personId: string; clientId: string; clientName: string; grant: Grant } | undefined;
    if (consent || details) {
      const body = consent ? await request.clone().json().catch(() => null) : null;
      const query = details ? url.searchParams.get('oauth_query') : body?.oauth_query;
      if (typeof query !== 'string' || !await verifyOAuthQueryParams(query, cfg.authSecret)) return oauthError('Invalid authorization query');
      const params = new URLSearchParams(query), clientId = params.get('client_id'), redirectUri = params.get('redirect_uri');
      if (!clientId || !redirectUri) return oauthError('Missing client or redirect URI');
      const session = await auth.api.getSession({ headers: request.headers, query: { disableCookieCache: true } });
      if (!session || !db.prepare('SELECT 1 FROM "user" WHERE id=? AND removedAt IS NULL').get(session.user.id)) return oauthError('Sign in required', 401);
      let client;
      try { client = await auth.api.getOAuthClientPublic({ headers: request.headers, query: { client_id: clientId } }); } catch { return oauthError('Unknown client'); }
      const requested = params.get('scope')?.split(' ') ?? [];
      const levels = (Object.keys(LEVELS) as Grant[]).filter((g) => LEVELS[g].every((s) => requested.includes(s)));
      if (details) return Response.json({ clientName: client.client_name ?? clientId, redirectHost: new URL(redirectUri).host, levels, subset: !RESOURCE_SCOPES.every((s) => requested.includes(s)) });
      if (body.accept === true) {
        const grant = body.grant ?? levels.find((g) => LEVELS[g].join(' ') === String(body.scope ?? '').split(' ').filter((s) => s !== 'offline_access').join(' '));
        if (!levels.includes(grant) || !requested.includes('offline_access')) return oauthError('Grant was not requested');
        accepted = { personId: session.user.id, clientId, clientName: client.client_name ?? clientId, grant };
        request = new Request(request, { body: JSON.stringify({ ...body, scope: [...LEVELS[grant as Grant], 'offline_access'].join(' ') }) });
      }
    }
    // Snapshot only a persisted refresh row. The provider must validate the client before it can delete its family.
    let refresh: { id: string; referenceId: string; userId: string } | undefined;
    if (path === '/api/auth/oauth2/token' && request.method === 'POST' && request.headers.get('content-type')?.toLowerCase().split(';')[0]?.trim() === 'application/x-www-form-urlencoded') {
      const body = Object.fromEntries(new URLSearchParams(await request.clone().text()));
      if (body.grant_type?.trim() === 'refresh_token' && typeof body.refresh_token === 'string') refresh = db.prepare('SELECT id, referenceId, userId FROM oauthRefreshToken WHERE token=?').get(hash(body.refresh_token)) as typeof refresh;
    }
    const response = await provider(request);
    if (refresh && response.status === 400 && !db.prepare('SELECT 1 FROM oauthRefreshToken WHERE id=?').get(refresh.id)) {
      const error = await response.clone().json().catch(() => null);
      if (error?.error === 'invalid_grant' && db.prepare('SELECT 1 FROM agent_connection WHERE id=? AND person_id=? AND revoked_at IS NULL').get(refresh.referenceId, refresh.userId)) {
        revokeConnection(db, { via: 'web', personId: refresh.userId, isBuilder: false, isOperator: false }, refresh.referenceId);
      }
    }
    if (response.status >= 400) return response;
    const redirect = response.headers.get('location') ?? (response.headers.get('content-type')?.includes('application/json') ? (await response.clone().json().catch(() => null))?.url : null);
    const code = typeof redirect === 'string' ? new URL(redirect, cfg.publicUrl).searchParams.get('code') : null;
    if (!code) return response;
    const identifier = hash(code), stored = db.prepare('SELECT value FROM verification WHERE identifier=?').get(identifier) as { value: string } | undefined;
    if (!stored) return response;
    const value = JSON.parse(stored.value);
    if (value.type !== 'authorization_code') return response;
    tx(db, () => {
      const cid = accepted && accepted.personId === value.userId && accepted.clientId === value.query.client_id ? upsertConnection(db, accepted) : active(db, value.userId, value.query.client_id)?.id;
      if (!cid) throw forbidden('Agent consent required');
      db.prepare('UPDATE verification SET value=? WHERE identifier=?').run(JSON.stringify({ ...value, referenceId: cid }), identifier);
    });
    return response;
  };
}
