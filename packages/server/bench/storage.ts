// Storage benchmark (PRD §14/§15). Run: pnpm --filter @boglya/server bench  (BENCH_DIR=<dir on a real disk>; /tmp may be tmpfs)
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, cpus, totalmem } from 'node:os';
import { join } from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { openDb } from '../src/db/open.ts';
import { migrate } from '../src/db/migrate.ts';
import { queryRecords } from '../src/domain/query.ts';
import { queryBlock, type BlockInput } from '../src/domain/blocks.ts';
import { syncIndexes } from '../src/domain/indexes.ts';
import type { Actor } from '../src/domain/policy.ts';

const APPS = 50, BIG = 10_000, SMALL = 200, WRITERS = 20, WRITES_EACH = 500, ITER = 1000;
const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1]!;
const timeIt = (n: number, f: (i: number) => void) => {
  const t: number[] = [];
  for (let i = 0; i < n; i++) { const s = performance.now(); f(i); t.push(performance.now() - s); }
  return t;
};

if (!isMainThread) {
  // writer: own connection to the same file db
  const { file, sync } = workerData as { file: string; sync: string };
  const db = openDb(file);
  db.exec(`PRAGMA synchronous=${sync}`);
  const upd = db.prepare("UPDATE record SET data=json_set(data,'$.f_note',?), updated_at=? WHERE id=?");
  const ev = db.prepare("INSERT INTO record_event (app_id,record_id,kind,actor_id,at,before,after,visibility_then,creator) VALUES ('a_big',?,'update','p',?,'{}','{}','shared','p')");
  parentPort!.postMessage('ready');
  parentPort!.once('message', () => { // start barrier: all writers begin together
    let busy = 0;
    const t = timeIt(WRITES_EACH, (i) => {
      const id = `r_big_${Math.floor(Math.random() * BIG)}`, at = new Date().toISOString();
      try { db.exec('BEGIN IMMEDIATE'); upd.run(`w${i}`, at, id); ev.run(id, at); db.exec('COMMIT'); }
      catch (e) {
        try { db.exec('ROLLBACK'); } catch { /* no open txn */ }
        if ((e as { errcode?: number }).errcode !== 5) throw e; // only SQLITE_BUSY is counted
        busy++;
      }
    });
    parentPort!.postMessage({ t, busy });
    db.close();
  });
} else {
  const dir = mkdtempSync(join(process.env.BENCH_DIR ?? tmpdir(), 'boglya-bench-'));
  const file = join(dir, 'bench.sqlite');
  const db = openDb(file);
  await migrate(db, { backupDir: join(dir, 'bk') });

  const now = new Date().toISOString();
  const insApp = db.prepare("INSERT INTO app (id,slug,name,timezone,current_seq,created_by,created_at) VALUES (?,?,?,'UTC',1,'p',?)");
  const insRec = db.prepare("INSERT INTO record (id,app_id,entity_id,visibility,created_by,created_at,updated_at,data) VALUES (?,?,'e1','shared','p',?,?,?)");
  const insEv = db.prepare("INSERT INTO record_event (app_id,record_id,kind,actor_id,at,before,after,visibility_then,creator) VALUES (?,?,'update','p',?,?,?,'shared','p')");
  const data = (i: number) => JSON.stringify({
    f_title: `${i % 2 ? 'Őr' : 'Álma'} Item ${i}${i === 0 ? ' %_?!' : ''}`, f_status: `s${i % 20}`, f_owner: `o${i % 50}`, f_amount: i % 1000, f_note: 'x'.repeat(200),
  });
  db.exec('BEGIN');
  let nrec = 0, nev = 0;
  for (let a = 0; a < APPS; a++) {
    const app = a === 0 ? 'a_big' : `a_${a}`;
    insApp.run(app, app, app, now);
    const n = a === 0 ? BIG : SMALL;
    for (let i = 0; i < n; i++) {
      const id = a === 0 ? `r_big_${i}` : `r_${a}_${i}`;
      insRec.run(id, app, now, now, data(i)); nrec++;
      if (i % 2 === 0) { insEv.run(app, id, now, data(i), data(i + 1)); nev++; } // 500 events per 1k Records
    }
  }
  for (let i = 0; i < 100; i++) for (let k = 0; k < 100; k++) { insEv.run('a_big', `r_big_${i}`, now, data(i), data(i + 1)); nev++; } // 100 hot Records with 100 extra events each
  db.exec('COMMIT');

  const get = db.prepare('SELECT * FROM record WHERE id=?');
  const upd = db.prepare("UPDATE record SET data=json_set(data,'$.f_note',?), updated_at=? WHERE id=?");
  const hist = db.prepare('SELECT * FROM record_event WHERE record_id=? ORDER BY seq DESC LIMIT 50');
  const filt = (f: string) => db.prepare(`SELECT id FROM record WHERE app_id='a_big' AND entity_id='e1' AND deleted_at IS NULL AND json_extract(data,'$.${f}')=?`);
  const rid = () => `r_big_${Math.floor(Math.random() * BIG)}`;

  const res: Record<string, number> = {};
  res['get by id'] = p95(timeIt(ITER, () => get.get(rid())));
  res['single-field json_set update'] = p95(timeIt(ITER, (i) => upd.run(`n${i}`, now, rid())));
  res['Record history read (50 newest events)'] = p95(timeIt(ITER, (i) => hist.all(`r_big_${i % 100}`)));
  const unIdx = filt('f_owner');
  res['json_extract filter, unindexed'] = p95(timeIt(100, (i) => unIdx.all(`o${i % 50}`)));
  db.exec("CREATE INDEX record_big_status ON record (app_id, entity_id, json_extract(data,'$.f_status'))");
  const idx = filt('f_status');
  res['json_extract filter, indexed'] = p95(timeIt(ITER, (i) => idx.all(`s${i % 20}`)));

  // Same filters through the query engine (visibility, validation, keyset page of 50, row mapping).
  // The indexed Field comes from a Block filter, so the index is created by syncIndexes, not by hand.
  const text = (k: string) => ({ id: `f_${k}`, key: k, label: k, type: 'text' });
  const benchSpec = { dslVersion: '2', name: 'Bench', timezone: 'UTC',
    entities: [{ id: 'e1', key: 'item', label: 'Item', titleField: 'title', fields: [text('title'), text('status'), text('owner'), { id: 'f_amount', key: 'amount', label: 'amount', type: 'number' }, text('note')] }],
    views: [{ id: 'v_bystatus', key: 'by_status', label: 'By status', blocks: [{ type: 'list', entity: 'item', filter: { field: 'status', op: 'eq', value: 's1' } }] },
      { id: 'v_search', key: 'search', label: 'Search', blocks: [
        { type: 'list', entity: 'item', refine: true },
        { type: 'table', entity: 'item', fields: ['amount'], totals: { amount: 'sum' }, refine: true },
      ] }] };
  db.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isOperator, isBuilder) VALUES (\'p\',\'p\',\'p@x.io\',1,?,?,NULL,1)').run(now, now);
  db.prepare("INSERT INTO app_member (app_id, person_id, role) VALUES ('a_big','p','editor')").run();
  db.prepare("INSERT INTO app_spec_version (app_id, seq, spec, actor_id, created_at) VALUES ('a_big',1,?,'p',?)").run(JSON.stringify(benchSpec), now);
  db.exec('DROP INDEX record_big_status'); // only the scheduler's index may serve the query below
  syncIndexes(db, 'a_big');
  const actor: Actor = { via: 'web', personId: 'p', isOperator: false, isBuilder: true };
  const q = (field: string, value: string) => queryRecords(db, actor, 'a_big', { entity: 'item', filter: { field, op: 'eq', value } });
  if (q('status', 's1').records.length !== 50 || q('owner', 'o1').records.length !== 50) throw new Error('bench: queryRecords must return a full page');
  res['queryRecords filter, indexed (page of 50)'] = p95(timeIt(ITER, (i) => q('status', `s${i % 20}`)));
  res['queryRecords filter, unindexed (page of 50)'] = p95(timeIt(100, (i) => q('owner', `o${i % 50}`)));
  // Actual Runtime path: authorization, title folding, visibility, paging, row presentation and optional full-query totals.
  // These substring scans are measured separately from equality filters; no title expression index is created.
  const searchCases: [string, Partial<BlockInput>, number, number?][] = [
    ['broad accent-folded title (5000 matches)', { search: 'alma' }, 50],
    ['sparse accent-folded title (1 match)', { search: 'or item 9999' }, 1],
    ['literal punctuation title (1 match)', { search: '%_?!' }, 1],
    ['absent title (0 matches)', { search: 'absent-title' }, 0],
    ['broad title and full-query sum', { block: '/blocks/1', search: 'alma' }, 50, 5000],
    ['title, refinement and full-query sum', { block: '/blocks/1', search: 'alma', filter: { field: 'amount', op: 'gte', value: 900 } }, 50, 500],
  ];
  for (const [name, input, count, totalCount] of searchCases) {
    const run = () => queryBlock(db, actor, 'a_big', { view: 'search', block: '/blocks/0', ...input });
    const out = run();
    if (out.records?.length !== count || totalCount !== undefined && out.totals?.amount?.records !== totalCount) throw new Error(`bench: wrong search result for ${name}`);
    res[`queryBlock ${name} (10k Records, 100 samples)`] = p95(timeIt(100, run));
  }
  db.close();

  const concurrent = async (sync: string) => {
    const workers = Array.from({ length: WRITERS }, () => new Worker(new URL(import.meta.url), { workerData: { file, sync } }));
    const results = workers.map((w) => new Promise<{ t: number[]; busy: number }>((ok, no) => {
      w.once('error', no);
      w.once('message', () => w.once('message', ok)); // 'ready', then results
    }));
    await Promise.all(workers.map((w) => new Promise((ok) => w.once('message', ok))));
    const t0 = performance.now();
    workers.forEach((w) => w.postMessage('go'));
    const r = await Promise.all(results);
    return { p95: p95(r.flatMap((x) => x.t)), failed: r.reduce((n, x) => n + x.busy, 0), wallMs: Math.round(performance.now() - t0) };
  };
  // Set this on small machines when measuring search alone; no writer threads are then started.
  const conc: Record<string, { p95: number; failed: number; wallMs: number }> = process.env.BENCH_SKIP_WRITERS === '1' ? {} : { NORMAL: await concurrent('NORMAL'), FULL: await concurrent('FULL') };
  for (const [k, v] of Object.entries(conc)) res[`${WRITERS} concurrent writers, synchronous=${k}`] = v.p95;
  const rows = Object.entries(res).map(([k, v]) => `| ${k} | ${v.toFixed(3)} |`).join('\n');
  console.log(JSON.stringify({ node: process.version, cpu: cpus()[0]?.model, cores: cpus().length, memGB: +(totalmem() / 2 ** 30).toFixed(1), nrec, nev, writes: Object.keys(conc).length ? WRITERS * WRITES_EACH : 0, conc, res }, null, 2));
  console.log(rows);
  rmSync(dir, { recursive: true, force: true });
}
