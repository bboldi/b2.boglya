# OAuth + MCP compatibility spike (throwaway)

Proves Better Auth can be the OAuth 2.1 authorization server for a remote MCP server used by claude.ai, Claude Code and ChatGPT (PRD §7.1 "Gate", §15). Not product code.

One Node process on one origin:

| Path | What |
|---|---|
| `/.well-known/oauth-protected-resource` and `…/mcp` | RFC 9728 PRM (Better Auth `mcp()` plugin) |
| `/.well-known/oauth-authorization-server` | RFC 8414 AS metadata. Issuer = `PUBLIC_URL` |
| `/api/auth/oauth2/{authorize,token,register,consent,revoke,…}` | Better Auth `oauth-provider` endpoints |
| `/login`, `/consent` | Minimal HTML pages (email + password, Agent Grant level choice) |
| `/mcp` | MCP Streamable HTTP (`@modelcontextprotocol/server` 2.x `createMcpHandler`, serves 2025-era and 2026-07-28 requests, stateless), behind `requireMcpAuth` |

Tools: `whoami` (token claims), `echo`, `write_probe` (needs `mcp:write`; returns HTTP 403 `insufficient_scope` otherwise).

Agent Grant levels on the consent page: `read` = `mcp:read`, `read+write` = `mcp:read mcp:write`, `build` = all three. `offline_access` is kept if the client asked for it (Better Auth only issues refresh tokens with `offline_access`).

## Run locally

Node ≥ 22.18 (runs `.ts` directly, no build step). From the repo root: `pnpm install`.

```sh
cd spikes/oauth-mcp
BETTER_AUTH_SECRET=$(openssl rand -hex 32) PORT=3000 pnpm start   # PUBLIC_URL defaults to http://localhost:3000
pnpm test                                                           # smoke test, needs internet for the CIMD cases
```

Env:

| Var | Default | Meaning |
|---|---|---|
| `PUBLIC_URL` | `http://localhost:$PORT` | Public origin, no trailing slash. Issuer, and MCP resource = `$PUBLIC_URL/mcp` |
| `PORT` / `HOST` | `3000` / `127.0.0.1` | Listen address |
| `BETTER_AUTH_SECRET` | insecure default + warning | Set it for anything public |
| `DB_PATH` | `spike.sqlite` | `node:sqlite` file, migrated on start |
| `ALLOW_DCR` | off | `1` enables RFC 7591 DCR (unauthenticated, `application_type` inferred) |
| `ACCESS_TOKEN_TTL` | `300` | Seconds. Short on purpose, so the live test sees refreshes |
| `REFRESH_REUSE_SECONDS` | `60` | Grace window: reusing the previous refresh token returns the same token pair |
| `SPIKE_SIGNUP` | on | `0` disables account creation on `/login` |

The startup line `Database schema mismatch … Missing tables` on a fresh DB is printed by Better Auth before the migration runs. It is harmless.

## Run behind a public HTTPS URL

Quick tunnel (URL changes on every start, so the server must be restarted with the new `PUBLIC_URL`):

```sh
cloudflared tunnel --url http://localhost:3000        # prints https://<random>.trycloudflare.com
PUBLIC_URL=https://<random>.trycloudflare.com BETTER_AUTH_SECRET=… SPIKE_SIGNUP=1 pnpm start | tee live.log
```

On a VPS: put Caddy/nginx in front with TLS and set `PUBLIC_URL=https://your.host`. Check `curl $PUBLIC_URL/.well-known/oauth-authorization-server` shows `"issuer":"$PUBLIC_URL"` exactly.

Open `$PUBLIC_URL/login` once and create your account (or create it during the first OAuth flow). Then set `SPIKE_SIGNUP=0` and restart if the URL is public for long.

To also test the DCR fallback, restart with `ALLOW_DCR=1` (most hosts then still pick CIMD, because CIMD has priority).

Use `jq` to read the logs: `tail -f live.log | jq -c 'select(.evt!="listening")'`. Every line is JSON with `evt` = `discovery` | `http` | `mcp` | `mcp.authorized`. Tokens, codes, PKCE verifiers, passwords and signatures are logged only as `fp:<sha256 prefix>/len<n>`, so the same token can be followed across lines.

## Live checklist

Do each host with a fresh DB (`rm spike.sqlite`) or note which client rows already exist. MCP URL to enter everywhere: `$PUBLIC_URL/mcp`.

### claude.ai (web; repeat on Desktop/mobile if wanted)
1. Settings → Connectors → Add custom connector → URL `$PUBLIC_URL/mcp`. Leave client ID/secret empty.
2. Sign in, pick a level on the consent page, Allow.
3. In a chat: "call whoami", "echo hello", "call write_probe" (with the `read` level, to see step-up).
4. Wait > 5 min (`ACCESS_TOKEN_TTL`) and call `whoami` again to force a refresh.

### Claude Code
1. `claude mcp add --transport http boglya-spike $PUBLIC_URL/mcp`
2. In `claude`, run `/mcp` → boglya-spike → Authenticate. The browser opens the consent page. Note the redirect host it shows (`localhost:<port>`).
3. Ask it to call `whoami`, `echo`, `write_probe`. After 5 min call `whoami` again.
4. Optional: `claude mcp remove boglya-spike` and re-add with `--callback-port 33418` to check the fixed-port form.

### ChatGPT
1. chatgpt.com → Settings → Apps / Connectors (developer mode) → create/add custom MCP server → URL `$PUBLIC_URL/mcp`, auth OAuth.
2. Sign in, consent, then call `whoami`, `echo`, `write_probe` from a chat. Wait > 5 min and call again.

### What to look for in the logs

| Question | Where to look |
|---|---|
| Which client ID each host sends (CIMD URL vs DCR) | `http` line for `/api/auth/oauth2/authorize`: `query.client_id`. A `POST /api/auth/oauth2/register` line means the host used DCR; its `body` shows `application_type`, `redirect_uris`, `token_endpoint_auth_method` |
| Redirect URI form (claude.ai fixed callback; Claude Code `localhost` vs `127.0.0.1`, port; ChatGPT stable vs `{callback_id}`) | `query.redirect_uri` on authorize, and `next` on the `/oauth2/consent` line (`origin`+`path`, `params.iss`) |
| ChatGPT uses the stable client/redirect (needs RFC 9207) | client_id `https://chatgpt.com/oauth/client.json` and redirect `…/connector_platform_oauth_redirect` |
| ChatGPT token-endpoint auth | `/oauth2/token` line: `body.client_assertion_type` present = `private_key_jwt`; an `invalid_client` "cannot use none" error = it tried `none` (see "Findings" below) |
| Scopes each host requests | `query.scope` on authorize. Is `offline_access` there? Did it follow the 401 `scope` hint or PRM `scopes_supported`? Does ChatGPT ask for `openid email profile` (not advertised here)? |
| `resource` sent on authorize **and** token | `query.resource` / `body.resource` (missing = audience binding falls back to defaults; check `mcp.authorized.aud`) |
| MCP protocol version each host speaks | `mcp` lines: `mcp_protocol_version` header, and `rpc[].protocolVersion` on `initialize`. 2026-07-28 requests show `rpc[].meta` keys. Also `clientInfo` |
| Session handling | `mcp_session_id` (server is stateless; non-null means the client invented/kept one), and any `GET /mcp` (answered 405) |
| Discovery path used | `discovery` lines: root vs `/mcp` path-inserted PRM, `oauth-authorization-server` vs `openid-configuration` (the latter 404s here) |
| Refresh timing and behaviour | `/oauth2/token` lines with `body.grant_type: refresh_token`: time relative to `expires_in`, whether it was triggered by a 401 `mcp` line, and `refresh_reuse` (`reused: true` + `seconds_since_first_use` = the host replayed an old refresh token) |
| Step-up on `insufficient_scope` | `mcp` line for `write_probe` with status 403 and `www_authenticate`, then whether a new authorize follows with a wider `scope` (claude.ai is expected to; Claude Code not) |
| Token lifetimes tolerated | Try `ACCESS_TOKEN_TTL=60` and watch for errors or refresh storms |
| Consent screen shows name + redirect host | Visual check on `/consent` for each host |

## Findings from building it (local, before the live test)

- **Works with Better Auth 1.7.17 out of the box:** CIMD (draft-02, `mcp-2026-07-28` profile, SSRF-pinned fetch), PKCE S256 only (`plain` → `invalid_request`), RFC 9207 `iss` on success *and* error redirects, `authorization_response_iss_parameter_supported: true`, RFC 8707 `resource` → JWT `aud`, PRM at root and `/mcp` path-inserted, 401 with `resource_metadata` + `scope`, 403 `insufficient_scope` naming the full scope set, DCR only when enabled.
- **Port-agnostic loopback works for a CIMD client without `application_type`**: the smoke test fetches Claude Code's real CIMD document and completes the flow with `http://localhost:<random>/callback` and `http://127.0.0.1:<random>/callback`. A different path (`/other`) is rejected.
- **Refresh rotation + 60 s grace window is native** (`refreshTokenReuseInterval`, and `mcp()` defaults it to 30 s): a replay inside the window returns the *same* new access + refresh token. A replay after the window → `invalid_grant` and the whole family is revoked (the child token also fails).
- **Authorization-code replay** → 400, and the refresh token from that code is revoked too.
- **`token_endpoint_auth_methods_supported` cannot be limited to `["none"]`.** Better Auth always lists `none, client_secret_basic, client_secret_post, private_key_jwt` (`getSupportedAuthMethods` in `@better-auth/oauth-provider`). `"none"` is included, which is what Claude needs.
- **ChatGPT's CIMD document is registered as a `private_key_jwt` client** (its document says `token_endpoint_auth_method: "private_key_jwt"` with a `jwks_uri`). A token request with auth `none` fails: `invalid_client: client registered for private_key_jwt cannot use none`. So ChatGPT must use `private_key_jwt` against this AS. That is supported and advertised, but only the live test can show it works. The research advice "advertise only `none` so ChatGPT uses `none`" does not apply to Better Auth.
- Consent is remembered per user + client + scopes: a second authorize with the same scopes skips the consent page.
- Better Auth answers `fetch()`-style requests (`Sec-Fetch-Mode: cors` or `Accept: application/json`) with `{redirect, url}` JSON instead of a 302. Browsers navigating to `/authorize` get a 302. The login/consent pages use this JSON form.

Not done in the spike: revocation check on every MCP call (JWTs are verified locally until expiry), connection list/revoke UI, passkeys, OIDC (`openid` not offered).
