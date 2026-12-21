// Builds db/bank.db from db/schema.sql with Node's own SQLite, so no other program is needed.
//   node tools/build-db.mjs              deletes the bank and builds it again (db/reset-db.bat runs this)
//   node tools/build-db.mjs --if-missing builds it only if there is none yet (start.bat runs this):
//                                        an existing bank is never touched

import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const file = process.env.BANK_DB ?? join(import.meta.dirname, '..', 'db', 'bank.db');
const schema = readFileSync(join(import.meta.dirname, '..', 'db', 'schema.sql'), 'utf8');

if (process.argv.includes('--if-missing') && existsSync(file)) {
  console.log('The bank is already there, nothing was changed.');
} else {
  // The file and SQLite's helper files next to it
  for (const end of ['', '-journal', '-wal', '-shm']) rmSync(file + end, { force: true });
  const db = new DatabaseSync(file);
  try {
    db.exec(schema);
  } catch (error) {
    db.close();
    rmSync(file, { force: true });
    console.error(`schema.sql has an error, no bank was made: ${error.message}`);
    process.exit(1);
  }
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all().map((t) => t.name);
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  db.close();
  console.log(`An empty bank was built (tables version ${version}): ${tables.join(', ')}`);
}
