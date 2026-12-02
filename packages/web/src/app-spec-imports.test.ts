import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

/** The package root pulls in the JSON Schema validator, which compiles with `new Function`; the CSP blocks eval and the app would not start. */
it('imports only types from the @boglya/app-spec root; runtime helpers come from browser-safe subpaths', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap(name => { const p = join(dir, name); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(name) && !/\.test\.tsx?$|test-app\.ts$/.test(name) ? [p] : []; });
  const offenders = files(join(__dirname)).filter(file => /import\s+(?!type\b)[^;]*from\s+'@boglya\/app-spec'/.test(readFileSync(file, 'utf8')));
  expect(offenders).toEqual([]);
});
