import { pushConfig, type PushConfig } from './domain/push.ts';
export type Config = { publicUrl: URL; port: number; dataDir: string; dcrEnabled: boolean; trashDays: number; ipHeader: string; authSecret: string; push?: PushConfig };

function int(env: NodeJS.ProcessEnv, key: string, def: number, min: number, max = Infinity): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || n < min || n > max) throw new Error(`${key} must be an integer from ${min}${max === Infinity ? '' : ` to ${max}`}, got "${raw}"`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  if (!env.PUBLIC_URL) throw new Error('PUBLIC_URL is required');
  const authSecret = env.BETTER_AUTH_SECRET ?? '';
  if (authSecret.length < 32) throw new Error('BETTER_AUTH_SECRET is required (at least 32 characters)');
  return {
    authSecret,
    push: pushConfig(env),
    publicUrl: new URL(env.PUBLIC_URL),
    port: int(env, 'PORT', 3000, 1, 65535),
    dataDir: env.DATA_DIR ?? '/data',
    dcrEnabled: env.DCR_ENABLED === 'true',
    trashDays: int(env, 'TRASH_DAYS', 30, 1),
    ipHeader: env.IP_HEADER || 'x-forwarded-for',
  };
}
