import { startPushWorker } from './ops/push.ts';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getRequestListener } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { createAuth } from './auth/auth.ts';
import { readBuildIdentity } from './build.ts';
import { loadConfig, type Config } from './config.ts';
import { openDb } from './db/open.ts';
import { migrate } from './db/migrate.ts';
import { ensureSetupToken } from './domain/circle.ts';
import { appHooks } from './domain/apps.ts';
import { wireHistoryDescriptors, type HistoricalFieldDescriptors } from './domain/history-descriptors.ts';
import { recordHooks } from './domain/records.ts';
import { wireIndexes } from './domain/indexes.ts';
import { wireLive } from './live/bus.ts';
import { buildHttp } from './http/app.ts';
import type { HttpDeps } from './http/security.ts';
import { appPages } from './http/routes/appPwa.ts';
import { internalFailure, log } from './log.ts';
import { mcpHandler } from './mcp/server.ts';
import type { McpObserver } from './observation.ts';
import { startScheduler } from './ops/scheduler.ts';

type McpEndpoint = (req: IncomingMessage, res: ServerResponse) => Promise<void>;
type OwnedMcpEndpoint = McpEndpoint & { close?: () => void | Promise<void> };

export async function startServer(cfg: Config, opts: {
  mcp?: McpEndpoint; mcpFactory?: (deps: HttpDeps) => OwnedMcpEndpoint; historyDescriptors?: HistoricalFieldDescriptors;
  observer?: McpObserver; maintenance?: 'automatic' | 'manual';
} = {}) {
  mkdirSync(cfg.dataDir, { recursive: true });
  const db = openDb(join(cfg.dataDir, 'boglya.sqlite'));
  const previous = { app: { ...appHooks }, rec: { ...recordHooks } };
  let http: ReturnType<typeof buildHttp> | undefined;
  let ownedMcp: OwnedMcpEndpoint | undefined;
  let server: ReturnType<typeof createServer> | undefined;
  let closing: Promise<void> | undefined;
  let scheduler: ReturnType<typeof startScheduler> | undefined;
  let pushWorker: ReturnType<typeof startPushWorker> | undefined;
  // One pass now. Passes are gated per hour (Trash) and per local day (backup), so a caller that needs a later pass supplies a later `now`.
  async function runMaintenance(now = new Date()) {
    const results = await Promise.allSettled([scheduler?.tick(now), pushWorker?.tick(now)]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  }
  const pending = new Set<Promise<void>>();
  const handle = (work: Promise<void>, res: ServerResponse) => {
    const done = work.catch(() => { internalFailure('Request transport failed'); if (!res.headersSent) res.writeHead(500); res.end(); }).finally(() => { pending.delete(done); });
    pending.add(done);
  };
  const close = () => closing ??= (async () => {
    const pushStopped = pushWorker?.stop().catch(() => internalFailure('Reminder worker failed during shutdown'));
    const maintenanceStopped = scheduler?.stop().catch(() => internalFailure('Maintenance failed during shutdown'));
    http?.dispose();
    if (server?.listening) {
      const stopped = new Promise<void>((resolve, reject) => server!.close((err) => err ? reject(err) : resolve()));
      server.closeAllConnections(); await stopped;
    }
    await Promise.allSettled([...pending]);
    await ownedMcp?.close?.();
    http?.dispose(); // An in-flight session lookup may have opened SSE after the first disposal.
    Object.assign(appHooks, previous.app); Object.assign(recordHooks, previous.rec);
    await maintenanceStopped;
    await pushStopped;
    // Drain index work scheduled by committed requests before closing SQLite.
    await new Promise<void>((r) => setImmediate(r)); db.close();
  })();
  try {
    await migrate(db, { backupDir: join(cfg.dataDir, 'backups') });
    const auth = createAuth(db, cfg);
    wireIndexes(db); wireLive(db); ensureSetupToken(db);
    const deps: HttpDeps = { db, auth, cfg, history: opts.historyDescriptors, buildIdentity: readBuildIdentity(), observer: opts.observer };
    if (deps.history) wireHistoryDescriptors(db, deps.history);
    http = buildHttp(deps);
    const mcp = opts.mcp ?? (ownedMcp = opts.mcpFactory ? opts.mcpFactory(deps) : mcpHandler(deps));
    // Reserve API/protocol paths so missing endpoints never return the SPA.
    http.all('/api', (c) => c.notFound());
    http.all('/api/*', (c) => c.notFound());
    http.all('/.well-known/*', (c) => c.notFound());
    const root = fileURLToPath(new URL('../../web/dist/', import.meta.url));
    http.all('/mcp/*', (c) => c.notFound());
    if (existsSync(root)) {
      // App pages carry that App's manifest (read once: the shell changes only with a deploy).
      const shell = join(root, 'index.html');
      if (existsSync(shell)) appPages(http, deps, readFileSync(shell, 'utf8'));
      http.get('*', serveStatic({ root }));
      http.get('*', serveStatic({ path: join(root, 'index.html') }));
    }
    const listener = getRequestListener(http.fetch);
    server = createServer((req, res) => {
      let path: string;
      try { path = new URL(req.url ?? '/', 'http://localhost').pathname; }
      catch { res.writeHead(400); res.end(); return; }
      if (!req.headers[cfg.ipHeader.toLowerCase()]) {
        const ip = req.socket.remoteAddress ?? 'unknown';
        req.headers[cfg.ipHeader.toLowerCase()] = ip; req.rawHeaders.push(cfg.ipHeader, ip);
      }
      if (path !== '/mcp') { handle(listener(req, res), res); return; }
      handle(Promise.resolve().then(() => mcp(req, res)), res);
    });
    await new Promise<void>((resolve, reject) => { server!.once('error', reject); server!.listen(cfg.port, () => { server!.off('error', reject); resolve(); }); });
    const port = (server.address() as { port: number }).port;
    const maintenance = { timers: opts.maintenance !== 'manual' };
    scheduler = startScheduler(db, cfg, maintenance);
    if (cfg.push) pushWorker = startPushWorker(db, cfg.push, undefined, maintenance);
    return { close, runMaintenance, port, url: `http://127.0.0.1:${port}` };
  } catch (e) { await close(); throw e; }
}

export async function serve() {
  const server = await startServer(loadConfig());
  log.info({ port: server.port }, 'Boglya listening');
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void server.close().then(() => process.exit(0), () => { internalFailure('Server shutdown failed'); process.exit(1); }); });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await serve();
