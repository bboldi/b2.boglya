import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'vitest';
import { testDb } from './helpers.ts';
import { openDb } from '../src/db/open.ts';
import { runBackup, restoreBackup } from '../src/ops/backup.ts';

const script = resolve(import.meta.dirname, '../../../deploy/copy-backup.py');
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach(d => rmSync(d, { recursive: true, force: true })));
const temp = () => { const dir = mkdtempSync(join(tmpdir(), 'boglya-copy-')); dirs.push(dir); return dir; };
const copy = (root: string, target: string, env = process.env) => execFileSync('python3', [script, root, target], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

it('copies the newest verified backup, skips incomplete/damaged ones, and rehearses restore from the copy', async () => {
  const source = temp(), destination = join(temp(), 'off host with spaces'), db = await testDb();
  db.prepare("INSERT INTO setting(key,value) VALUES ('rehearsal','\"saved\"')").run();
  const old = await runBackup(db, source);
  db.prepare("UPDATE setting SET value='\"newest\"' WHERE key='rehearsal'").run();
  const newest = await runBackup(db, source); db.close();
  const malformed = join(source, 'backups', 'malformed'); mkdirSync(malformed); writeFileSync(join(malformed, 'manifest.json'), '[]'); writeFileSync(join(malformed, 'boglya.sqlite'), 'invalid');
  const incomplete = join(source, 'backups', 'incomplete'); mkdirSync(incomplete); writeFileSync(join(incomplete, 'boglya.sqlite'), 'incomplete');
  const damaged = join(source, 'backups', 'damaged'); mkdirSync(damaged);
  writeFileSync(join(damaged, 'manifest.json'), readFileSync(join(newest.dir, 'manifest.json'))); writeFileSync(join(damaged, 'boglya.sqlite'), 'corrupted');
  const copied = copy(join(source, 'backups'), destination);
  expect(copied).toBe(join(destination, newest.dir.split('/').at(-1)!)); expect(copied).not.toContain(old.dir);
  expect(readFileSync(join(copied, 'manifest.json'))).toEqual(readFileSync(join(newest.dir, 'manifest.json')));
  expect(copy(join(source, 'backups'), destination)).toBe(copied);
  const restoredDir = temp(); await restoreBackup(restoredDir, copied);
  const restored = openDb(join(restoredDir, 'boglya.sqlite'));
  expect(restored.prepare("SELECT value FROM setting WHERE key='rehearsal'").get()).toEqual({ value: '"newest"' });
  expect(restored.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' }); restored.close();
  expect(readdirSync(destination)).toHaveLength(1);
});

it('verifies at a remote destination and refuses a corrupted transfer without publishing it', async () => {
  const source = temp(), target = temp(), bin = temp(), db = await testDb(); await runBackup(db, source); db.close();
  // Execute remote commands locally; exercise the same ssh command quoting and destination verification code.
  const ssh = join(bin, 'ssh'), rsync = join(bin, 'rsync');
  writeFileSync(ssh, '#!/usr/bin/env python3\nimport subprocess,sys\nsys.exit(subprocess.call(sys.argv[-1],shell=True))\n');
  writeFileSync(rsync, `#!/usr/bin/env python3
import os,pathlib,shutil,sys
target=pathlib.Path(sys.argv[-1].split(':',1)[1])
for source in sys.argv[-3:-1]: shutil.copyfile(source,target/pathlib.Path(source).name)
if os.environ.get('CORRUPT'): (target/'boglya.sqlite').write_text('damaged in transfer')
`);
  chmodSync(ssh, 0o700); chmodSync(rsync, 0o700);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  expect(copy(join(source, 'backups'), `backup@host:${target}/safe ' directory`, env)).toContain("safe ' directory");
  expect(() => copy(join(source, 'backups'), `backup@host:${target}/damaged`, { ...env, CORRUPT: '1' })).toThrow();
  expect(readdirSync(join(target, 'damaged'))).toEqual([]);
});

it('refuses an empty source and paths hidden in a forged manifest', () => {
  const source = temp(), target = temp(); expect(() => copy(source, target)).toThrow();
  const backup = join(source, 'forged'); mkdirSync(backup);
  writeFileSync(join(backup, 'manifest.json'), JSON.stringify({ version: 1, createdAt: '2026-11-13T00:00:00Z', complete: true, files: [{ path: '../../secret', sha256: '0'.repeat(64) }] }));
  writeFileSync(join(backup, 'boglya.sqlite'), 'x'); expect(() => copy(source, target)).toThrow(); expect(readdirSync(target)).toEqual([]);
});
