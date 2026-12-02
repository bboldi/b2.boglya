// Spike server: Better Auth AS + MCP Streamable HTTP endpoint on one origin.
import { createHash } from "node:crypto";
import { serve } from "@hono/node-server";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createInsufficientScopeError } from "better-auth/oauth2";
import * as z from "zod/v4";
import { auth, db, migrate, publicUrl, resource, allowDcr, LEVELS, RESOURCE_SCOPES } from "./auth.ts";

// ---------- logging (never full secrets) ----------
const fp = (v: unknown) =>
  typeof v === "string" && v ? `fp:${createHash("sha256").update(v).digest("hex").slice(0, 10)}/len${v.length}` : v;
const log = (evt: string, data: Record<string, unknown>) =>
  console.log(JSON.stringify({ ts: new Date().toISOString(), evt, ...data }));

const SECRET_KEYS = new Set(["code", "refresh_token", "access_token", "id_token", "code_verifier", "client_secret", "client_assertion", "password", "token", "sig"]);
const KEEP_KEYS = ["client_id", "redirect_uri", "scope", "resource", "grant_type", "response_type", "code_challenge_method", "prompt", "state", "client_assertion_type", "token_type_hint", "email", "accept", "iss", "error", "error_description"];

function pick(params: URLSearchParams | Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  const entries: [string, unknown][] = params instanceof URLSearchParams ? [...params.entries()] : Object.entries(params);
  for (const [k, v] of entries) {
    if (SECRET_KEYS.has(k)) out[k] = fp(v);
    else if (KEEP_KEYS.includes(k)) out[k] = k in out ? [out[k], v].flat() : v; // `resource` may repeat
  }
  return out;
}

async function readBody(req: Request): Promise<Record<string, unknown> | undefined> {
  if (req.method !== "POST") return;
  const ct = req.headers.get("content-type") ?? "";
  const text = await req.clone().text().catch(() => "");
  if (ct.includes("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(text));
  try { return JSON.parse(text); } catch { return undefined; }
}

// Spike-side refresh-token reuse observation (the AS decides; this only records what clients do).
const refreshSeen = new Map<string, { first: number; n: number }>();

// ---------- pages ----------
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (title: string, body: string) =>
  new Response(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><title>${esc(title)}</title>
<style>body{font:16px system-ui;max-width:32rem;margin:2rem auto;padding:0 1rem}input,button{font:inherit;padding:.4rem;margin:.2rem 0}.warn{background:#fee;padding:.5rem}code{word-break:break-all}</style>
<h1>${esc(title)}</h1>${body}`, { headers: { "content-type": "text/html; charset=utf-8" } });

function loginPage() {
  return page("Sign in (spike)", `
<form id=f><label>Email<br><input name=email type=email required autocomplete=username></label><br>
<label>Password<br><input name=password type=password required minlength=8 autocomplete=current-password></label><br>
<button name=op value=in>Sign in</button> <button name=op value=up>Create account</button></form><p id=msg></p>
<script>
f.onsubmit = async (e) => {
  e.preventDefault();
  const fd = new FormData(f), op = e.submitter.value;
  const body = { email: fd.get("email"), password: fd.get("password"), oauth_query: location.search.slice(1) || undefined };
  if (op === "up") body.name = String(fd.get("email")).split("@")[0];
  const r = await fetch("/api/auth/" + (op === "up" ? "sign-up/email" : "sign-in/email"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (j.redirect && j.url) location.href = j.url; else msg.textContent = r.ok ? "Signed in (no OAuth request pending)." : (j.message || j.error_description || "Failed: " + r.status);
};
</script>`);
}

function consentPage(url: URL) {
  const q = url.searchParams;
  const clientId = q.get("client_id") ?? "";
  const row = db.prepare("SELECT name, redirectUris FROM oauthClient WHERE clientId = ?").get(clientId) as { name?: string; redirectUris?: string } | undefined;
  let redirectHost = "?";
  try { redirectHost = new URL(q.get("redirect_uri") ?? "").host; } catch {}
  let registered: string[] = [];
  try { registered = JSON.parse(row?.redirectUris ?? "[]"); } catch { registered = String(row?.redirectUris ?? "").split(","); }
  const onlyLoopback = registered.length > 0 && registered.every((u) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(u));
  const requested = (q.get("scope") ?? "").split(" ").filter(Boolean);
  const levels = Object.entries(LEVELS).map(([name, scopes]) => {
    const ok = requested.length === 0 || scopes.every((s) => requested.includes(s));
    return `<label><input type=radio name=level value="${esc(name)}" ${ok ? "" : "disabled"}> ${esc(name)} <small>(${scopes.join(" ")})${ok ? "" : " — not requested by client"}</small></label><br>`;
  }).join("");
  return page("Allow access?", `
<p><b>${esc(row?.name ?? "Unknown client")}</b> wants to access your spike account.</p>
<p>Client ID: <code>${esc(clientId)}</code><br>Redirects to host: <b>${esc(redirectHost)}</b></p>
${onlyLoopback ? `<p class=warn>This client only redirects to your own computer (localhost). Only continue if you started this from a local app such as Claude Code.</p>` : ""}
<p>Requested scope: <code>${esc(requested.join(" ") || "(none)")}</code></p>
<form id=f>${levels}<button name=a value=1>Allow</button> <button name=a value=0>Deny</button></form><p id=msg></p>
<script>
const LEVELS = ${JSON.stringify(LEVELS)}, requested = ${JSON.stringify(requested)};
f.onsubmit = async (e) => {
  e.preventDefault();
  const accept = e.submitter.value === "1", level = new FormData(f).get("level");
  if (accept && !level && requested.length) { msg.textContent = "Pick a level"; return; }
  // Granted = chosen level (+ offline_access if requested). Better Auth requires a subset of the requested scopes.
  const scope = requested.length ? [...LEVELS[level] ?? [], ...(requested.includes("offline_access") ? ["offline_access"] : [])].join(" ") : undefined;
  const r = await fetch("/api/auth/oauth2/consent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ accept, scope, oauth_query: location.search.slice(1) }) });
  const j = await r.json().catch(() => ({}));
  if (j.url) location.href = j.url; else msg.textContent = j.message || j.error_description || "Failed: " + r.status;
};
</script>`);
}

// ---------- MCP ----------
function mcpServer(claims: Record<string, unknown>) {
  const server = new McpServer({ name: "boglya-oauth-spike", version: "0.0.0" });
  server.registerTool("whoami", { description: "Return the authenticated user and token claims (spike)." }, async () => ({
    content: [{ type: "text", text: JSON.stringify({ sub: claims.sub, client_id: claims.azp, aud: claims.aud, scope: claims.scope, exp: claims.exp }) }],
  }));
  server.registerTool("echo", { description: "Echo text back (spike).", inputSchema: z.object({ text: z.string() }) }, async ({ text }) => ({
    content: [{ type: "text", text }],
  }));
  server.registerTool("write_probe", { description: "Needs the read+write grant; tests 403 insufficient_scope step-up (spike)." }, async () => ({
    content: [{ type: "text", text: "write scope present" }],
  }));
  return server;
}

const mcpRoute = requireMcpAuth(auth, async (req, claims) => {
  const body = (await readBody(req)) as any;
  const msgs = Array.isArray(body) ? body : body ? [body] : [];
  log("mcp.authorized", { sub: claims.sub, client_id: claims.azp, aud: claims.aud, scope: claims.scope, exp: claims.exp });
  const granted = new Set(String(claims.scope ?? "").split(" "));
  if (msgs.some((m) => m?.method === "tools/call" && m.params?.name === "write_probe") && !granted.has("mcp:write"))
    throw createInsufficientScopeError(["mcp:read", "mcp:write"]); // full set, per spec SHOULD
  return createMcpHandler(() => mcpServer(claims), { onerror: (e) => log("mcp.error", { error: e.message }) }).fetch(req);
}, {
  resource, issuer: publicUrl,
  // ChatGPT requests exactly the challenge scopes, and Better Auth issues refresh tokens only with offline_access.
  challengeScopes: [...RESOURCE_SCOPES, "offline_access"],
});

// ---------- router ----------
async function route(req: Request): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname === "/") return page("Boglya OAuth/MCP spike", `<p>MCP URL: <code>${esc(resource)}</code></p><p>DCR: ${allowDcr ? "on" : "off"}</p><p><a href=/login>Sign in / create account</a></p>`);
  if (url.pathname === "/login" && req.method === "GET") return loginPage();
  if (url.pathname === "/consent" && req.method === "GET") return consentPage(url);
  if (url.pathname === "/mcp") return mcpRoute(req);
  // Agent connections live until revoked, so every authorization asks for offline_access.
  // ChatGPT never requests it itself, and Better Auth issues refresh tokens only with it.
  const scope = url.searchParams.get("scope");
  if (url.pathname === "/api/auth/oauth2/authorize" && scope && !scope.split(" ").includes("offline_access")) {
    url.searchParams.set("scope", `${scope} offline_access`);
    return Response.redirect(`${publicUrl}${url.pathname}${url.search}`, 302); // req.url is http behind the proxy
  }
  return auth.handler(req);
}

async function fetchHandler(req: Request): Promise<Response> {
  const t0 = Date.now();
  const url = new URL(req.url);
  const isMcp = url.pathname === "/mcp";
  const body = await readBody(req);
  const entry: Record<string, unknown> = {
    method: req.method, path: url.pathname, ua: req.headers.get("user-agent"),
    ...(url.search ? { query: pick(url.searchParams) } : {}),
    ...(body && !Array.isArray(body) && !isMcp ? { body: url.pathname.endsWith("/oauth2/register") ? { ...body, ...pick(body) } : pick(body) } : {}),
  };
  if (isMcp) {
    const msgs = Array.isArray(body) ? body : body ? [body] : [];
    Object.assign(entry, {
      mcp_protocol_version: req.headers.get("mcp-protocol-version"),
      mcp_session_id: req.headers.get("mcp-session-id"),
      accept: req.headers.get("accept"),
      auth: req.headers.get("authorization") ? `${req.headers.get("authorization")!.split(" ")[0]} ${fp(req.headers.get("authorization")!.split(" ")[1])}` : null,
      rpc: msgs.map((m: any) => ({ id: m?.id, method: m?.method, tool: m?.params?.name, protocolVersion: m?.params?.protocolVersion, clientInfo: m?.params?.clientInfo, meta: m?.params?._meta ? Object.keys(m.params._meta) : undefined })),
    });
  }
  if (body?.grant_type === "refresh_token" && typeof body.refresh_token === "string") {
    const k = fp(body.refresh_token) as string, prev = refreshSeen.get(k);
    entry.refresh_reuse = prev ? { reused: true, nth_use: prev.n + 1, seconds_since_first_use: (Date.now() - prev.first) / 1000 } : { reused: false };
    refreshSeen.set(k, { first: prev?.first ?? Date.now(), n: (prev?.n ?? 0) + 1 });
  }
  let res: Response;
  try { res = await route(req); } catch (e: any) { log("error", { path: url.pathname, error: e?.message, stack: e?.stack }); res = new Response("internal error", { status: 500 }); }
  entry.status = res.status;
  entry.ms = Date.now() - t0;
  const loc = res.headers.get("location");
  if (loc) { try { const l = new URL(loc, publicUrl); entry.location = { origin: l.origin, path: l.pathname, params: pick(l.searchParams) }; } catch { entry.location = loc; } }
  const wa = res.headers.get("www-authenticate");
  if (wa) entry.www_authenticate = wa;
  if (url.pathname.endsWith("/oauth2/token") || url.pathname.endsWith("/oauth2/register") || (!isMcp && res.status >= 400)) {
    const j = await res.clone().json().catch(() => undefined);
    if (j) entry.response = { ...pick(j), token_type: j.token_type, expires_in: j.expires_in, access_token: fp(j.access_token), refresh_token: fp(j.refresh_token), client_id: j.client_id, token_endpoint_auth_method: j.token_endpoint_auth_method, message: j.message };
  }
  // Better Auth answers fetch()/JSON callers with {redirect,url} instead of a 302; log that target too.
  if ((res.headers.get("content-type") ?? "").includes("json") && url.pathname.startsWith("/api/auth/") && !url.pathname.endsWith("/oauth2/token")) {
    const j = await res.clone().json().catch(() => undefined);
    if (j?.url) entry.next = (() => { try { const l = new URL(j.url, publicUrl); return { origin: l.origin, path: l.pathname, params: pick(l.searchParams) }; } catch { return j.url; } })();
  }
  log(isMcp ? "mcp" : url.pathname.startsWith("/.well-known") ? "discovery" : "http", entry);
  return res;
}

await migrate();
const port = Number(process.env.PORT ?? 3000);
serve({ fetch: fetchHandler, port, hostname: process.env.HOST ?? "127.0.0.1" }, (info) =>
  log("listening", { port: info.port, publicUrl, resource, dcr: allowDcr }));
