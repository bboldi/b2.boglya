import { betterAuth } from 'better-auth';
import { APIError } from 'better-auth/api';
import { jwt } from 'better-auth/plugins';
import { mcp } from '@better-auth/mcp';
import { cimd } from '@better-auth/cimd';
import { fetchClientMetadataResource } from '@better-auth/cimd/node';
import { oauthHandler, RESOURCE_SCOPES } from './connections.ts';
import { homePath } from '../paths.ts';
import { passkey } from '@better-auth/passkey';
import type { Config } from '../config.ts';
import type { Database } from '../db/open.ts';

export function authOptions(db: Database, cfg: Config) {
  const badLocale = (d: Record<string, unknown>) => {
    if ('locale' in d && d.locale !== 'en' && d.locale !== 'hu') throw new APIError('BAD_REQUEST', { message: "locale must be 'en' or 'hu'" });
  };
  return {
    // HTTP 5xx responses are counted at the boundary without provider exception data.
    logger: { disabled: true },
    baseURL: cfg.publicUrl.origin,
    secret: cfg.authSecret,
    database: db,
    emailAndPassword: { enabled: true, disableSignUp: true },
    user: {
      additionalFields: {
        isOperator: { type: 'boolean' as const, required: false, defaultValue: false, input: false },
        isBuilder: { type: 'boolean' as const, required: false, defaultValue: false, input: false },
        removedAt: { type: 'date' as const, required: false, input: false },
        locale: { type: 'string' as const, required: false, defaultValue: 'en' },
      },
    },
    databaseHooks: {
      user: {
        create: { before: async (u: Record<string, unknown>) => { badLocale(u); } },
        update: { before: async (u: Record<string, unknown>) => { badLocale(u); } },
      },
      session: {
        create: {
          before: async (sess: { userId: string }) => {
            if (db.prepare('SELECT 1 FROM "user" WHERE id = ? AND removedAt IS NOT NULL').get(sess.userId)) throw new APIError('FORBIDDEN', { message: 'Account removed' });
          },
        },
      },
    },
    plugins: [
      passkey({ rpID: cfg.publicUrl.hostname, rpName: 'Boglya', origin: cfg.publicUrl.origin }),
      jwt({ jwt: { issuer: cfg.publicUrl.origin, audience: `${cfg.publicUrl.origin}/mcp` } }),
      mcp({
        resource: `${cfg.publicUrl.origin}/mcp`, loginPage: homePath('login'), consentPage: homePath('consent'),
        scopes: [...RESOURCE_SCOPES, 'offline_access'], grantTypes: ['authorization_code', 'refresh_token'],
        accessTokenExpiresIn: 3600, refreshTokenReuseInterval: 60,
        allowDynamicClientRegistration: cfg.dcrEnabled, allowUnauthenticatedClientRegistration: cfg.dcrEnabled,
        clientRegistrationDefaultApplicationType: 'infer',
        extensions: [{ claims: { accessToken: ({ user, client, referenceId }) => {
          if (!user || !referenceId || !db.prepare(`SELECT 1 FROM agent_connection c JOIN "user" u ON u.id=c.person_id
            WHERE c.id=? AND c.person_id=? AND c.client_id=? AND c.revoked_at IS NULL AND u.removedAt IS NULL`).get(referenceId, user.id, client.clientId)) {
            throw new APIError('BAD_REQUEST', { error: 'invalid_grant', error_description: 'Agent connection revoked' });
          }
          return { cid: referenceId };
        } } }],
      }),
      cimd({ fetchClientMetadataResource, metadataProfile: 'mcp-2026-07-28' }),
    ],
    rateLimit: { enabled: true, storage: 'memory' as const, window: 60, max: 100, customRules: { '/sign-in/email': { window: 60, max: 10 } } },
    advanced: {
      ipAddress: { ipAddressHeaders: [cfg.ipHeader] },
      // No cookie domain: the cookie stays scoped to the deployment host.
      useSecureCookies: cfg.publicUrl.protocol === 'https:',
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax' as const },
    },
  };
}

export type Auth = ReturnType<typeof betterAuth<ReturnType<typeof authOptions>>>;
export function createAuth(db: Database, cfg: Config): Auth {
  const auth = betterAuth(authOptions(db, cfg));
  auth.handler = oauthHandler(db, auth, cfg);
  return auth;
}
