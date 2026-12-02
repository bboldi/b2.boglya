import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

/** `u` is an Action run (its undo receipt). */
export function newId(prefix: 'a' | 'r' | 'c' | 'i' | 'u'): string {
  // 256 % 36 != 0, so reject bytes >= 252 to avoid modulo bias
  let s = '';
  while (s.length < 16) for (const b of randomBytes(32)) if (b < 252 && s.length < 16) s += ALPHABET[b % 36];
  return `${prefix}_${s}`;
}
