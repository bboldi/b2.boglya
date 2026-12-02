import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export type BuildIdentity = { version: string; commit: string };

function packageVersion() {
  try {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    if (typeof version === 'string') return version.trim();
  } catch { /* The manifest is optional for build identification. */ }
}

function checkoutCommit() {
  if (!existsSync(new URL('../../../.git', import.meta.url))) return;
  const cwd = fileURLToPath(new URL('../../../', import.meta.url));
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1000 }).trim();
  } catch { /* Git may be unavailable even in a checkout. */ }
}

export function readBuildIdentity(): BuildIdentity {
  return { version: process.env.BOGLYA_VERSION?.trim() || packageVersion() || 'unknown',
    commit: process.env.BOGLYA_COMMIT?.trim() || checkoutCommit() || 'unknown' };
}

export function mcpBuildVersion({ version, commit }: BuildIdentity) {
  return commit === 'unknown' ? version : `${version}${version.includes('+') ? '.' : '+'}${commit}`;
}
