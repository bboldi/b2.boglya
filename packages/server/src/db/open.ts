import { DatabaseSync } from 'node:sqlite';
import { registerExpressions } from './expressions.ts';
import { foldTitle } from './title-fold.ts';

export type Database = DatabaseSync;

export function openDb(path: string): Database {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL;');
  db.function('ulower', { deterministic: true }, (s) => (s == null ? null : String(s).toLocaleLowerCase('und')));
  db.function('title_fold', { deterministic: true }, s => s == null ? null : foldTitle(String(s)));
  registerExpressions(db);
  return db;
}
