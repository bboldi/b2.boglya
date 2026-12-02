import type { RecordOut } from './runtime';

type Listener = (appId: string, subject: RecordOut) => void;
const listeners = new Set<Listener>();
/** The shell keeps the refreshed Action subject in the same cache as a Record read. */
export function onActionSubject(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function actionSubject(path: string, body: unknown): void {
  const match = /^\/api\/apps\/([^/]+)\/actions\/run$/.exec(path);
  if (!match || !body || typeof body !== 'object' || !('subject' in body) || !body.subject) return;
  for (const listener of listeners) listener(match[1]!, body.subject as RecordOut);
}
