// Goes back to a backup: npm run restore (or double-click db/restore-backup.bat)
//   npm run restore        shows the backups and asks which one
//   npm run restore 2      number 2 of that list
// Nothing is deleted: the bank of today moves to db/backups too, so you can also go back to it
// Who and what is locked out today stays locked out (restore-safety.mjs)

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDaily, newBackupName } from '../src/backup.mjs';
import { ask } from './ask.mjs';
import { keepLockedOut } from './restore-safety.mjs';

const SQLITE_BUSY = 5;
const HELPERS = ['-wal', '-shm', '-journal']; // SQLite's files next to the bank. They belong to exactly one bank.db
const file = process.env.BANK_DB ?? join(import.meta.dirname, '..', 'db', 'bank.db');
const folder = join(dirname(file), 'backups');

function stop(message) {
  console.error(message);
  process.exit(1);
}

// Newest first. A broken bank that was moved away with its helper files is not a backup
const files = existsSync(folder) ? readdirSync(folder) : [];
const backups = files.filter((name) => /^bank-.*\.db$/.test(name) && !HELPERS.some((end) => files.includes(name + end))).sort().reverse();
if (backups.length === 0) stop('There is no backup yet. npm run backup makes one.');

const sure = 'The bank of today is kept as a backup too. Type yes to go back: ';
let [, , number] = process.argv;
let yes;
if (number === undefined) {
  backups.forEach((name, i) => console.log(`${String(i + 1).padStart(3)}  ${name}`));
  [number, yes] = await ask(['Which number? ', sure]);
} else {
  if (backups[number - 1] !== undefined) console.log(backups[number - 1]);
  [yes] = await ask([sure]);
}
const chosen = /^\s*\d{1,5}\s*$/.test(number ?? '') ? backups[Number(number) - 1] : undefined;
if (chosen === undefined) stop('There is no backup with this number. Nothing was changed.');
if (yes?.trim().toLowerCase() !== 'yes') stop('Nothing was changed.');

// 1. A copy of the backup next to the bank, and a look if it's really good
const fresh = `${file}-restoring.db`;
// Also the helper files of a try that was cut off: SQLite would mix them into the new copy
for (const end of ['', ...HELPERS]) rmSync(fresh + end, { force: true });
copyFileSync(join(folder, chosen), fresh);
try {
  const db = new DatabaseSync(fresh, { readOnly: true });
  try {
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('it is damaged');
    db.prepare('SELECT COUNT(*) FROM users').get();
  } finally {
    db.close();
  }
} catch (error) {
  rmSync(fresh, { force: true });
  stop(`This backup can't be used: ${error.message}. Nothing was changed.`);
}

// 2. The bank of today moves away, with everything that is still in its helper files
const open = () => {
  rmSync(fresh, { force: true });
  stop('The bank is open, nothing was changed. Close its window first.');
};
const old = newBackupName(file, existsSync(file) ? 'before-restore' : 'left-over');
const before = existsSync(file);
if (before) {
  try {
    const db = new DatabaseSync(file, { timeout: 500 });
    try {
      db.exec('PRAGMA journal_mode = DELETE'); // works only if nobody else has it open, and puts everything into one file
    } finally {
      db.close();
    }
  } catch (error) {
    if (error.errcode === SQLITE_BUSY) open();
    // Any other error: the bank is broken. That may be why somebody wants a backup, so it moves away as it is
  }
}
const moved = [];
try {
  for (const end of ['', ...HELPERS]) {
    if (!existsSync(file + end)) continue;
    renameSync(file + end, old + end);
    moved.push(end);
  }
} catch (error) {
  for (const end of moved) renameSync(old + end, file + end);
  if (!['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
  open();
}

// 3. What was locked out since the backup stays locked out. This changes only the copy
let kept;
try {
  // If today's bank is gone or broken (a power cut in the middle of a restore): the other backups, newest first, but none older than the chosen one
  const second = (name) => name.slice(0, 'bank-2026-12-22_10-00-00'.length);
  const others = backups.filter((name) => name !== chosen && second(name) >= second(chosen)).map((name) => join(folder, name));
  kept = keepLockedOut(fresh, before ? old : null, chosen, others);
} catch (error) {
  kept = [`Nothing could be compared with the bank of today: ${error.message}\nBefore you open the bank, look at the ATMs and the staff.`];
}

// 4. The backup takes its place. If that fails, the bank of before goes back to its place
try {
  renameSync(fresh, file);
} catch (error) {
  for (const end of moved) renameSync(old + end, file + end);
  rmSync(fresh, { force: true });
  stop(`The backup could not take its place: ${error.message}\nThe bank of before is back, nothing was changed.`);
}
console.log(`The bank is back to ${chosen}.${before ? `\nThe bank of before is kept: ${basename(old)}` : ''}`);
for (const line of kept) console.log(line);

// 5. The daily backups that are not older than the chosen one (also from the same second) have nights this bank does not have (or will close again, with other seals).
// The check compares every daily backup, so they get another name. They stay, and can still be chosen here
const time = (name) => name.slice('bank-'.length, 'bank-2026-12-22_10-00-00'.length);
let renamed = true;
for (const name of files.filter((other) => isDaily(other) && other !== chosen && time(other) >= time(chosen))) {
  const plain = name.replace(/-daily(-\d+)?\.db$/, '-daily-before');
  let other = `${plain}.db`;
  for (let i = 2; existsSync(join(folder, other)); i++) other = `${plain}-${i}.db`;
  try {
    renameSync(join(folder, name), join(folder, other));
  } catch {
    renamed = false;
  }
}
if (!renamed) console.log('Some newer daily backups could not get another name, so the next check may complain about the seals.');
const db = new DatabaseSync(file, { readOnly: true });
const { user_version: version } = db.prepare('PRAGMA user_version').get();
db.close();
const { status, stdout } = spawnSync(process.execPath, [join(import.meta.dirname, 'check.mjs')], { env: { ...process.env, BANK_DB: file }, encoding: 'utf8' });
if (stdout.includes('checked')) console.log(stdout.trim());
else if (status !== 0) console.log(`It has older tables (version ${version}). start.bat upgrades them, nothing is lost.`);
