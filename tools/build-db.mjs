// Builds db/bank.db from db/schema.sql with Node's own SQLite, so no other program is needed.
//   node tools/build-db.mjs              deletes the bank and builds it again (db/reset-db.bat runs this).
//                                        If somebody is in the bank, it asks first: only a typed yes empties it,
//                                        and a backup is made before
//   node tools/build-db.mjs --if-missing builds it only if there is none yet (start.bat runs this):
//                                        an existing bank is never touched. No bank but backups: it builds
//                                        nothing, or an empty bank would quietly take the place of the lost one

import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { makeBackup } from '../src/backup.mjs';
import { ask } from './ask.mjs';

const file = process.env.BANK_DB ?? join(import.meta.dirname, '..', 'db', 'bank.db');
const schema = readFileSync(join(import.meta.dirname, '..', 'db', 'schema.sql'), 'utf8');

const UNREADABLE = 'something this program cannot read';
// What would be lost? '' = nothing, there is no bank or nobody is in it
function whatIsInside() {
  if (!existsSync(file)) return '';
  let old;
  try {
    old = new DatabaseSync(file, { readOnly: true });
    const count = (table) => old.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
    const [users, accounts, atms] = ['users', 'accounts', 'atms'].map(count);
    return users + accounts + atms === 0 ? '' : `${users} users, ${accounts} accounts and ${atms} ATMs`;
  } catch {
    return UNREADABLE;
  } finally {
    old?.close();
  }
}

function stop(message) {
  console.error(message);
  process.exit(1);
}

const backups = join(dirname(file), 'backups');
const hasBackups = () => existsSync(backups) && readdirSync(backups).some((name) => /^bank-.*\.db$/.test(name));

if (process.argv.includes('--if-missing') && existsSync(file)) {
  console.log('The bank is already there, nothing was changed.');
} else if (process.argv.includes('--if-missing') && hasBackups()) {
  stop(`There is no bank at ${file}, but there are backups next to it, so no new one is built.\n${process.env.TEST_BANK === '1'
    ? 'For a new test bank, delete the folder db\\test and start again.'
    : 'To go back to a backup: double-click db\\restore-backup.bat. For an empty bank: db\\reset-db.bat.'}`);
} else {
  const inside = whatIsInside();
  if (inside !== '') {
    console.log(`This EMPTIES the bank. In it now: ${inside}.${inside === UNREADABLE ? " It can't be brought back." : ' A backup is made first.'}\n(To only open the bank, use start.bat.)`);
    const [answer] = await ask(['Type yes to delete everything: ']);
    if (answer?.trim().toLowerCase() !== 'yes') stop('Nothing was changed.');
    if (inside !== UNREADABLE) {
      try {
        console.log(`Backup: ${makeBackup(file, 'before-reset')}\nTo go back to it: npm run restore`);
      } catch (error) {
        stop(`The backup did not work, nothing was changed: ${error.message}`);
      }
    }
  }
  // The file and SQLite's helper files next to it. The bank itself goes first: if it's in use, nothing is lost
  try {
    for (const end of ['', '-journal', '-wal', '-shm']) rmSync(file + end, { force: true });
  } catch (error) {
    if (!['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
    stop('The bank is open in another program, nothing was changed. Stop it first (Ctrl+C in its window).');
  }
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
