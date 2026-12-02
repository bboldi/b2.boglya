import { openDb, type Database } from '../src/db/open.ts';
import { migrate } from '../src/db/migrate.ts';

export async function testDb(): Promise<Database> {
  const db = openDb(':memory:');
  await migrate(db, { backupDir: '' });
  return db;
}
