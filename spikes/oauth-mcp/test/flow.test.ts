// Browserless smoke test of the OAuth + MCP flow against a spawned spike server.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REUSE_SECONDS = 2;
let base = "", srv: ChildProcess, logs = "";

const freePort = () => new Promise<number>((r) => { const s = createServer().listen(0, () => { const p = (s.address() as any).port; s.close(() => r(p)); }); });

before(async () => {
  const port = await freePort();
  base = `http://localhost:${port}`;
  const dir = mkdtempSync(join(tmpdir(), "oauth-mcp-spike-"));
  srv = spawn(process.execPath, ["src/server.ts"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...process.env, PORT: String(port), PUBLIC_URL: base, DB_PATH: join(dir, "t.sqlite"), ALLOW_DCR: "1", REFRESH_REUSE_SECONDS: String(REUSE_SECONDS), BETTER_AUTH_SECRET: randomBytes(32).toString("hex") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  srv.stdout!.on("data", (d) => (logs += d)); srv.stderr!.on("data", (d) => (logs += d));
  for (let i = 0; i < 100 && !logs.includes('"evt":"listening"'); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(logs.includes('"evt":"listening"'), logs);
});
after(() => { srv?.kill(); writeFileSync(join(tmpdir(), "oauth-mcp-spike-last.log"), logs); });

// ---------- helpers ----------
let cookie = "";
async function req(path: string, init: RequestInit & { form?: Record<string, string | string[]>; json?: unknown } = {}) {
  const headers = new Headers(init.headers);
  headers.set("origin", base);
  if (cookie) headers.set("cookie", cookie);
  let body = init.body;
  if (init.form) { const f = new URLSearchParams(); for (const [k, v] of Object.entries(init.form)) for (const x of [v].flat()) f.append(k, x); body = f; }
  if (init.json) { headers.set("content-type", "application/json"); body = JSON.stringify(init.json); }
  const res = await fetch(new URL(path, base), { ...init, headers, body, redirect: "manual" });
  const set = res.headers.getSetCookie();
  if (set.length) cookie = [...new Map([...cookie.split("; ").filter(Boolean), ...set.map((c) => c.split(";")[0])].map((c) => [c.split("=")[0], c])).values()].join("; ");
  return res;
}
const b64url = (b: Buffer) => b.toString("base64url");
const pkce = () => { const verifier = b64url(randomBytes(32)); return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) }; };
const jwtPayload = (t: string) => JSON.parse(Buffer.from(t.split(".")[1], "base64url").toString());
const resource = () => `${base}/mcp`;
// undici always sends sec-fetch-mode: cors, so Better Auth answers authorize with {redirect,url} JSON instead of a 302.
const redirectOf = async (r: Response) => r.headers.get("location") ?? ((await r.clone().json().catch(() => ({}))) as any).url ?? null;

// Drive authorize -> login -> consent -> redirect. Returns the final redirect URL.
async function authorize(clientId: string, redirectUri: string, opts: { scope?: string; level?: string[]; challenge: string; state?: string }) {
  const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirectUri, code_challenge: opts.challenge, code_challenge_method: "S256", state: opts.state ?? "st-1", resource: resource() });
  if (opts.scope) q.set("scope", opts.scope);
  const res = await req(`/api/auth/oauth2/authorize?${q}`);
  const loc = await redirectOf(res);
  assert.ok(loc, `authorize gave no redirect: ${res.status} ${await res.text()}`);
  let next = new URL(loc, base);
  if (next.pathname === "/login") {
    const r = await req("/api/auth/sign-in/email", { method: "POST", json: { email: "spike@example.com", password: "correct-horse-battery", oauth_query: next.search.slice(1) } });
    const j: any = await r.json();
    assert.equal(r.status, 200, JSON.stringify(j));
    next = new URL(j.url, base);
  }
  if (next.pathname === "/consent") {
    const page = await (await req(next.pathname + next.search)).text();
    assert.ok(!page.includes("Unknown client"), "consent shows client name");
    assert.match(page, new RegExp(new URL(redirectUri).host.replace(/[.[\]]/g, "\\$&"))); // consent shows redirect host
    const r = await req("/api/auth/oauth2/consent", { method: "POST", json: { accept: true, scope: opts.level?.join(" "), oauth_query: next.search.slice(1) } });
    const j: any = await r.json();
    assert.equal(r.status, 200, JSON.stringify(j));
    next = new URL(j.url, base);
  }
  return next;
}

async function token(form: Record<string, string | string[]>) {
  const r = await req("/api/auth/oauth2/token", { method: "POST", form });
  return { status: r.status, body: (await r.json()) as any };
}

async function mcpCall(accessToken: string | undefined, method: string, params: unknown, id = 1) {
  const r = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25", ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const text = await r.text();
  const data = text.startsWith("{") ? JSON.parse(text) : JSON.parse(text.split("\n").find((l) => l.startsWith("data:"))!.slice(5));
  return { status: r.status, headers: r.headers, data };
}

// ---------- tests ----------
test("discovery metadata", async () => {
  const prm: any = await (await req("/.well-known/oauth-protected-resource")).json();
  assert.equal(prm.resource, resource());
  assert.deepEqual(prm.authorization_servers, [base]);
  assert.ok(!prm.scopes_supported.includes("offline_access"));
  const prm2: any = await (await req("/.well-known/oauth-protected-resource/mcp")).json();
  assert.deepEqual(prm2, prm);

  const as: any = await (await req("/.well-known/oauth-authorization-server")).json();
  assert.equal(as.issuer, base);
  assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
  assert.equal(as.authorization_response_iss_parameter_supported, true);
  assert.equal(as.client_id_metadata_document_supported, true);
  assert.ok(as.token_endpoint_auth_methods_supported.includes("none"));
  assert.ok(as.scopes_supported.includes("offline_access"));
  assert.ok(as.registration_endpoint, "DCR enabled in test via ALLOW_DCR=1");
});

test("unauthenticated /mcp -> 401 with resource_metadata", async () => {
  const r = await mcpCall(undefined, "tools/list", {});
  assert.equal(r.status, 401);
  assert.match(r.headers.get("www-authenticate")!, /resource_metadata="[^"]+\/\.well-known\/oauth-protected-resource/);
  assert.match(r.headers.get("www-authenticate")!, /scope="[^"]*\boffline_access\b/, "challenge asks for offline_access");
  const bad = await mcpCall("not-a-token", "tools/list", {});
  assert.equal(bad.status, 401);
});

let dcrClientId = "";
test("authorize without offline_access is redirected to ask for it", async () => {
  const r = await req("/api/auth/oauth2/authorize?response_type=code&client_id=x&scope=mcp%3Aread", { redirect: "manual" });
  assert.equal(r.status, 302);
  assert.equal(new URL(r.headers.get("location")!, base).searchParams.get("scope"), "mcp:read offline_access");
});

test("create user and DCR client (loopback, port-less)", async () => {
  const r = await req("/api/auth/sign-up/email", { method: "POST", json: { email: "spike@example.com", password: "correct-horse-battery", name: "spike" } });
  assert.equal(r.status, 200, await r.clone().text());
  cookie = ""; // force the login page path in the flow
  const reg = await req("/api/auth/oauth2/register", { method: "POST", json: { client_name: "Smoke DCR", redirect_uris: ["http://localhost/callback", "http://127.0.0.1/callback"], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] } });
  const j: any = await reg.json();
  assert.equal(reg.status, 201, JSON.stringify(j));
  dcrClientId = j.client_id;
});

test("PKCE code flow on random loopback port, MCP call, refresh + reuse", async () => {
  const { verifier, challenge } = pkce();
  const port = 20000 + Math.floor(Math.random() * 40000);
  const redirectUri = `http://localhost:${port}/callback`;
  const cb = await authorize(dcrClientId, redirectUri, { scope: "mcp:read mcp:write mcp:build offline_access", level: ["mcp:read", "offline_access"], challenge });
  assert.equal(cb.origin + cb.pathname, redirectUri);
  assert.equal(cb.searchParams.get("iss"), base, "RFC 9207 iss");
  assert.equal(cb.searchParams.get("state"), "st-1");
  const code = cb.searchParams.get("code")!;

  const t1 = await token({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: dcrClientId, code_verifier: verifier, resource: resource() });
  assert.equal(t1.status, 200, JSON.stringify(t1.body));
  assert.equal(t1.body.scope.split(" ").sort().join(" "), "mcp:read offline_access", "consent narrowed the grant");
  assert.ok(t1.body.refresh_token);
  const claims = jwtPayload(t1.body.access_token);
  assert.ok([claims.aud].flat().includes(resource()), `aud ${JSON.stringify(claims.aud)}`);

  // MCP
  const init = await mcpCall(t1.body.access_token, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "smoke", version: "0" } });
  assert.equal(init.status, 200, JSON.stringify(init.data));
  const who = await mcpCall(t1.body.access_token, "tools/call", { name: "whoami", arguments: {} }, 2);
  assert.equal(who.status, 200);
  assert.equal(JSON.parse(who.data.result.content[0].text).client_id, dcrClientId);
  const echo = await mcpCall(t1.body.access_token, "tools/call", { name: "echo", arguments: { text: "hi" } }, 3);
  assert.equal(echo.data.result.content[0].text, "hi");
  const probe = await mcpCall(t1.body.access_token, "tools/call", { name: "write_probe", arguments: {} }, 4);
  assert.equal(probe.status, 403);
  assert.match(probe.headers.get("www-authenticate")!, /insufficient_scope/);

  // refresh rotates
  const rt1 = t1.body.refresh_token;
  const r1 = await token({ grant_type: "refresh_token", refresh_token: rt1, client_id: dcrClientId, resource: resource() });
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.notEqual(r1.body.refresh_token, rt1, "rotation");
  // immediate reuse inside the grace window returns the same pair
  const r1b = await token({ grant_type: "refresh_token", refresh_token: rt1, client_id: dcrClientId, resource: resource() });
  assert.equal(r1b.status, 200, JSON.stringify(r1b.body));
  assert.equal(r1b.body.refresh_token, r1.body.refresh_token, "grace-window replay returns same refresh token");
  assert.equal(r1b.body.access_token, r1.body.access_token, "grace-window replay returns same access token");
  // after the window, reuse fails and revokes the family
  await new Promise((r) => setTimeout(r, (REUSE_SECONDS + 1.5) * 1000));
  const late = await token({ grant_type: "refresh_token", refresh_token: rt1, client_id: dcrClientId, resource: resource() });
  assert.equal(late.status, 400);
  assert.equal(late.body.error, "invalid_grant");
  const child = await token({ grant_type: "refresh_token", refresh_token: r1.body.refresh_token, client_id: dcrClientId, resource: resource() });
  assert.equal(child.body.error, "invalid_grant", `family revoked after late reuse: ${JSON.stringify(child.body)}`);
});

test("rejects plain PKCE, unregistered redirect, wrong loopback path", async () => {
  const { challenge } = pkce();
  const mk = (o: Record<string, string>) => new URLSearchParams({ response_type: "code", client_id: dcrClientId, redirect_uri: "http://localhost:5555/callback", code_challenge: challenge, code_challenge_method: "S256", resource: resource(), state: "x", ...o });
  for (const [label, q] of [["plain", mk({ code_challenge_method: "plain" })], ["evil", mk({ redirect_uri: "https://evil.example/callback" })], ["path", mk({ redirect_uri: "http://localhost:5555/other" })]] as const) {
    const r = await req(`/api/auth/oauth2/authorize?${q}`);
    const loc = (await redirectOf(r)) ?? "";
    assert.ok(!/[?&]code=/.test(loc), `${label}: must not issue a code (${r.status} ${loc})`);
    assert.match(loc, /error/, `${label}: expected an error, got ${r.status} ${loc}`);
    if (label !== "plain") assert.ok(!loc.startsWith("https://evil.example") && !loc.includes("/other?"), `${label}: must not redirect to unregistered URI`);
  }
});

// Real hosted CIMD documents (needs internet). Proves CIMD registration + port-agnostic loopback for Claude Code.
async function reachable(u: string) { try { return (await fetch(u, { signal: AbortSignal.timeout(5000) })).ok; } catch { return false; } }

test("CIMD: Claude Code document, random localhost port, full token flow", async (t) => {
  const cid = "https://claude.ai/oauth/claude-code-client-metadata";
  if (!(await reachable(cid))) return t.skip("no internet");
  for (const host of ["localhost", "127.0.0.1"]) {
    const { verifier, challenge } = pkce();
    const redirectUri = `http://${host}:${20000 + Math.floor(Math.random() * 40000)}/callback`;
    const cb = await authorize(cid, redirectUri, { scope: "mcp:read mcp:write offline_access", level: ["mcp:read", "mcp:write", "offline_access"], challenge });
    assert.equal(cb.origin + cb.pathname, redirectUri, `redirect for ${host}`);
    assert.equal(cb.searchParams.get("iss"), base);
    const exchange = { grant_type: "authorization_code", code: cb.searchParams.get("code")!, redirect_uri: redirectUri, client_id: cid, code_verifier: verifier, resource: resource() };
    const tk = await token(exchange);
    assert.equal(tk.status, 200, JSON.stringify(tk.body));
    const probe = await mcpCall(tk.body.access_token, "tools/call", { name: "write_probe", arguments: {} });
    assert.equal(probe.status, 200);
    // code is single-use; replaying it also revokes the refresh token it produced
    assert.equal((await token(exchange)).status, 400);
    const rt = await token({ grant_type: "refresh_token", refresh_token: tk.body.refresh_token, client_id: cid, resource: resource() });
    assert.equal(rt.body.error, "invalid_grant", JSON.stringify(rt.body));
  }
});

test("CIMD: claude.ai web document (fixed https callback)", async (t) => {
  const cid = "https://claude.ai/oauth/mcp-oauth-client-metadata";
  if (!(await reachable(cid))) return t.skip("no internet");
  const { verifier, challenge } = pkce();
  const redirectUri = "https://claude.ai/api/mcp/auth_callback";
  const cb = await authorize(cid, redirectUri, { scope: "mcp:read offline_access", level: ["mcp:read", "offline_access"], challenge });
  assert.equal(cb.origin + cb.pathname, redirectUri);
  const tk = await token({ grant_type: "authorization_code", code: cb.searchParams.get("code")!, redirect_uri: redirectUri, client_id: cid, code_verifier: verifier, resource: resource() });
  assert.equal(tk.status, 200, JSON.stringify(tk.body));
});

test("CIMD: ChatGPT document registers as private_key_jwt client", async (t) => {
  const cid = "https://chatgpt.com/oauth/client.json";
  if (!(await reachable(cid))) return t.skip("no internet");
  const { verifier, challenge } = pkce();
  const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
  const cb = await authorize(cid, redirectUri, { scope: "mcp:read offline_access", level: ["mcp:read", "offline_access"], challenge });
  assert.equal(cb.origin + cb.pathname, redirectUri);
  assert.equal(cb.searchParams.get("iss"), base);
  // Without ChatGPT's private key we can only show that auth method "none" is refused for this client.
  const tk = await token({ grant_type: "authorization_code", code: cb.searchParams.get("code")!, redirect_uri: redirectUri, client_id: cid, code_verifier: verifier, resource: resource() });
  assert.equal(tk.status === 200, false, `expected none-auth to be refused: ${JSON.stringify(tk.body)}`);
  t.diagnostic(`token with auth=none -> ${tk.status} ${JSON.stringify(tk.body)}`);
});
