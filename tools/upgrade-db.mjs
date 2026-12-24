// Brings an older bank to the newest tables WITHOUT emptying it. start.bat runs this every time.
// First a backup, then the new tables. Everything or nothing: if one step fails, the bank is as it was

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { makeBackup } from '../src/backup.mjs';
import { DAMAGED, isDamaged } from '../src/damaged.mjs';

const NEWEST = 23;
const OLDEST = 8; // older ones can't be upgraded
const root = join(import.meta.dirname, '..');
const file = process.env.BANK_DB ?? join(root, 'db', 'bank.db');
if (!existsSync(file)) {
  console.error(`There is no bank at ${file}.`);
  process.exit(1);
}

const db = new DatabaseSync(file, { timeout: 5000 });
const version = () => db.prepare('PRAGMA user_version').get().user_version;
const tableNames = () => db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map(({ name }) => name);
// Everything in the old tables, to compare before and after
const everything = (tables) => JSON.stringify(tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all().map((row) => JSON.stringify(row)).sort()));

try {
  const from = version();
  const tables = tableNames();
  if (tables.length === 0) { // an empty file: SQLite takes it for a new database
    console.error(DAMAGED);
    process.exitCode = 1;
  } else if (from === NEWEST) {
    console.log('The bank has the newest tables.');
  } else if (from < OLDEST || from > NEWEST) {
    console.error(`These tables (version ${from}) can't be upgraded to version ${NEWEST}. Nothing was changed.`);
    process.exitCode = 1;
  } else {
    console.log(`Backup before the upgrade: ${makeBackup(file, `before-v${NEWEST}`)}`);
    db.exec('BEGIN IMMEDIATE');
    if (version() === from) { // nobody else did it meanwhile
      const before = everything(tables);
      for (let next = from + 1; next <= NEWEST; next++) {
        db.exec(readFileSync(join(root, 'db', 'upgrades', `${next}.sql`), 'utf8'));
        db.exec(`PRAGMA user_version = ${next}`);
      }
      if (everything(tables) !== before) throw new Error('the upgrade changed old data');
      if (db.prepare('PRAGMA foreign_key_check').all().length > 0) throw new Error('something points to nothing');
    }
    db.exec('COMMIT');
    console.log(`Upgraded to version ${NEWEST}. Every customer, account and movement is still there.`);
  }
} catch (error) {
  if (db.isTransaction) db.exec('ROLLBACK');
  console.error(isDamaged(error) ? DAMAGED : `The upgrade did not work, the bank is as it was: ${error.message}`);
  process.exitCode = 1;
} finally {
  db.close();
}
