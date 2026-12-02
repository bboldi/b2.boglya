// Better Auth as the OAuth 2.1 AS for the MCP endpoint. Spike only.
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { jwt } from "better-auth/plugins";
import { getMigrations } from "better-auth/db/migration";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp } from "@better-auth/mcp";

const env = process.env;
const port = Number(env.PORT ?? 3000);
// Issuer = PUBLIC_URL origin, so AS metadata lives at /.well-known/oauth-authorization-server (no path insertion).
export const publicUrl = (env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/+$/, "");
export const resource = `${publicUrl}/mcp`;
export const allowDcr = env.ALLOW_DCR === "1";

// Agent Grant levels -> scopes (PRD §7.3).
export const LEVELS = {
  read: ["mcp:read"],
  "read+write": ["mcp:read", "mcp:write"],
  build: ["mcp:read", "mcp:write", "mcp:build"],
} as const;
export const RESOURCE_SCOPES = ["mcp:read", "mcp:write", "mcp:build"];

export const db = new DatabaseSync(env.DB_PATH ?? "spike.sqlite");

const secret = env.BETTER_AUTH_SECRET ?? "spike-only-insecure-secret-change-me-0123456789";
if (!env.BETTER_AUTH_SECRET) console.warn(JSON.stringify({ evt: "warn", msg: "BETTER_AUTH_SECRET not set; using an insecure spike default" }));

export const auth = betterAuth({
  baseURL: publicUrl,
  secret,
  database: db,
  emailAndPassword: { enabled: true, disableSignUp: env.SPIKE_SIGNUP === "0" },
  plugins: [
    jwt({ jwt: { issuer: publicUrl } }),
    mcp({
      resource,
      loginPage: "/login",
      consentPage: "/consent",
      scopes: [...RESOURCE_SCOPES, "offline_access"],
      grantTypes: ["authorization_code", "refresh_token"],
      accessTokenExpiresIn: Number(env.ACCESS_TOKEN_TTL ?? 300),
      refreshTokenReuseInterval: Number(env.REFRESH_REUSE_SECONDS ?? 60),
      allowDynamicClientRegistration: allowDcr,
      allowUnauthenticatedClientRegistration: allowDcr,
      clientRegistrationDefaultApplicationType: "infer",
    }),
    cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
  ],
});

export async function migrate() {
  const { runMigrations } = await getMigrations(auth.options);
  await runMigrations();
}
