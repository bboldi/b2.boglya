import { createECDH, randomUUID } from 'node:crypto';
import type { Database } from '../db/open.ts';
import { BoglyaError, validation } from '../errors.ts';

export type PushConfig = { subject: string; publicKey: string; privateKey: string };
export type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } };

export function pushConfig(env: NodeJS.ProcessEnv): PushConfig | undefined {
  const subject = env.VAPID_SUBJECT, publicKey = env.VAPID_PUBLIC_KEY, privateKey = env.VAPID_PRIVATE_KEY;
  if (!subject && !publicKey && !privateKey) return undefined;
  try {
    if (!subject || !publicKey || !privateKey || !/^(mailto:[^\s@]+@[^\s@]+|https:\/\/[^\s]+)$/.test(subject)) throw Error();
    const key = createECDH('prime256v1'); key.setPrivateKey(Buffer.from(privateKey, 'base64url'));
    if (key.getPublicKey().toString('base64url') !== publicKey) throw Error();
    return { subject, publicKey, privateKey };
  } catch { throw new Error('Set valid VAPID_SUBJECT, VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY together'); }
}

/** Restrict server egress to browser push providers; never fetch a caller-supplied arbitrary URL. */
export function parseSubscription(input: unknown): Subscription {
  const fail = () => { throw validation('Invalid or unsupported push subscription'); };
  if (!input || typeof input !== 'object') return fail();
  const { endpoint, keys } = input as Partial<Subscription>;
  if (typeof endpoint !== 'string' || endpoint.length > 4096 || !keys) return fail();
  let url: URL;
  try { url = new URL(endpoint); } catch { return fail(); }
  const host = url.hostname;
  const allowed = ['fcm.googleapis.com', 'updates.push.services.mozilla.com'].includes(host)
    || /^[a-z0-9-]+\.push\.apple\.com$/.test(host)
    || /^[a-z0-9-]+\.notify\.windows\.com$/.test(host);
  if (!allowed || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) return fail();
  for (const [value, size] of [[keys.p256dh, 65], [keys.auth, 16]] as const) {
    if (typeof value !== 'string' || value.length > 100 || !/^[A-Za-z0-9_-]+={0,2}$/.test(value) || Buffer.from(value, 'base64url').length !== size) return fail();
  }
  try { const ecdh = createECDH('prime256v1'); ecdh.generateKeys(); ecdh.computeSecret(Buffer.from(keys.p256dh, 'base64url')); } catch { return fail(); }
  return { endpoint: url.href, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

export function subscribe(db: Database, person: string, session: string, input: unknown, vapidKey: string): void {
  const sub = parseSubscription(input);
  const previous = db.prepare('SELECT id, person_id FROM push_subscription WHERE endpoint = ?').get(sub.endpoint) as { id: string; person_id: string } | undefined;
  if (previous && previous.person_id !== person) throw new BoglyaError('CONFLICT', 'Subscribe again on this device');
  if (!previous && (db.prepare('SELECT count(*) AS n FROM push_subscription WHERE person_id = ?').get(person)!.n as number) >= 20) throw validation('At most 20 notification devices per account');
  db.prepare(`INSERT INTO push_subscription(id,person_id,session_id,endpoint,p256dh,auth,vapid_key,created_at) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(endpoint) DO UPDATE SET session_id=excluded.session_id,p256dh=excluded.p256dh,auth=excluded.auth,vapid_key=excluded.vapid_key`)
    .run(randomUUID(), person, session, sub.endpoint, sub.keys.p256dh, sub.keys.auth, vapidKey, new Date().toISOString());
}
