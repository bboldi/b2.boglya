#!/bin/sh
# Local integration test; owns only its uniquely named container and volume.
set -eu
cd "$(dirname "$0")/.."
umask 077
work=$(mktemp -d)
name="boglya-smoke-$(basename "$work")"
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker volume rm "$name" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT HUP INT TERM
docker build -t boglya:smoke .
docker volume create "$name" >/dev/null
BETTER_AUTH_SECRET=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')
export BETTER_AUTH_SECRET
docker run -d --name "$name" -e BETTER_AUTH_SECRET -e PUBLIC_URL=http://localhost:3000 -v "$name:/data" boglya:smoke >/dev/null
# Keep the one-time setup token private, including on failure.
i=0
until docker exec "$name" node -e 'fetch("http://localhost:3000/healthz").then(async r => { if (!r.ok || (await r.json()).ok !== true) process.exit(1) }).catch(() => process.exit(1))' >/dev/null 2>&1; do
  i=$((i + 1))
  if [ "$i" -ge 60 ] || [ "$(docker inspect -f '{{.State.Running}}' "$name")" != true ]; then
    echo 'FAIL: container did not become healthy (logs withheld because they contain setup credentials)' >&2
    exit 1
  fi
  sleep 1
done
[ "$(docker exec "$name" id -un)" = boglya ]
[ "$(docker exec "$name" id -u)" = 1000 ]
docker exec "$name" sh -c 'command -v boglya >/dev/null && test -w /data'
docker exec "$name" node -e 'const assert=require("node:assert/strict"); const entries=require("node:fs").readdirSync("/app/node_modules/.pnpm"); assert.equal(entries.some(n => /^(vitest|vite|typescript|@playwright|jsdom)@/.test(n)), false, "runtime must exclude development tools")'
docker logs "$name" >"$work/log" 2>&1
SETUP_TOKEN=$(node -e 'const fs=require("node:fs"); for (const line of fs.readFileSync(process.argv[1],"utf8").split("\n")) { try {const row=JSON.parse(line);if(row.setupToken){process.stdout.write(row.setupToken);break}}catch{}}' "$work/log")
[ -n "$SETUP_TOKEN" ]
export SETUP_TOKEN
docker exec -i -e SETUP_TOKEN "$name" node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
const origin = 'http://localhost:3000';
const first = await fetch(`${origin}/api/me`);
assert.equal(first.status, 401);
const csrfCookie = first.headers.getSetCookie().find(c => c.startsWith('bg_csrf=')).split(';')[0];
const password = randomBytes(24).toString('hex');
const email = 'smoke@example.test';
const setup = await fetch(`${origin}/api/setup`, { method: 'POST', headers: { origin, cookie: csrfCookie, 'x-csrf-token': csrfCookie.slice('bg_csrf='.length), 'content-type': 'application/json' }, body: JSON.stringify({ token: process.env.SETUP_TOKEN, name: 'Smoke Operator', email, password }) });
assert.equal(setup.status, 201);
const login = await fetch(`${origin}/api/auth/sign-in/email`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
assert.ok(cookie.includes('session_token='));
const status = await fetch(`${origin}/api/admin/status`, { headers: { cookie } });
assert.equal(status.status, 200);
const info = await status.json();
assert.equal(typeof info.version, 'string');
assert.equal(info.errorCount, 0);
assert.equal(info.latestBackupAt, null);
const web = await fetch(origin);
assert.equal(web.status, 200);
assert.match(await web.text(), /<div id="root">/);
JS
# Commands must resolve against the same database while the server is running.
docker exec "$name" boglya backup >"$work/backup"
docker exec "$name" boglya recover-operator >"$work/recovery"
docker stop -t 20 "$name" >/dev/null
[ "$(docker inspect -f '{{.State.ExitCode}}' "$name")" = 0 ]
echo 'OK: non-root runtime, setup, sign-in, status, web assets, backup, recovery and graceful shutdown'
