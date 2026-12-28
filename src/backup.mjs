import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const KEEP = 14; // so many daily backups stay. All others are never deleted by the bank
// While a backup is being written it is called <name>.part. One that is older than this was cut off
const PART_MS = 24 * 60 * 60_000;
const LOCK_MS = 10 * 60_000;

const localStamp = () => new Date().toLocaleString('sv-SE').replace(' ', '_').replaceAll(':', '-');

// A name in db/backups that nobody has yet
export function newBackupName(file, why) {
  const folder = join(dirname(file), 'backups');
  mkdirSync(folder, { recursive: true });
  const stamp = localStamp();
  let copy = join(folder, `bank-${stamp}-${why}.db`);
  for (let i = 2; existsSync(copy) || existsSync(`${copy}.part`); i++) copy = join(folder, `bank-${stamp}-${why}-${i}.db`);
  return copy;
}

export const backupFolder = (file) => join(dirname(file), 'backups');
export const isDaily = (name) => /^bank-[\d-]{10}_[\d-]{8}-daily(-\d+)?\.db$/.test(name);
const dailyOf = (file) => (existsSync(backupFolder(file)) ? readdirSync(backupFolder(file)) : []).filter(isDaily).sort();
const localToday = () => new Date().toLocaleDateString('sv-SE');
export const hasDailyBackup = (file) => dailyOf(file).some((name) => name.startsWith(`bank-${localToday()}_`));
// time: like in the names of the backups, '2026-12-24_10-00-00', the clock of this computer
// One from a clock that was ahead has a name from the future. It would count as "made since" until that day comes, so it doesn't count
export const hasDailyBackupSince = (file, time) => dailyOf(file).some((name) => name.slice(5, 24) >= time && name.slice(5, 24) <= localStamp());

// Gives back its name, or undefined if isEnough says that there is one already, or nobody is in the bank yet.
// Without isEnough: one a day is enough
export function dailyBackup(file, isEnough = () => hasDailyBackup(file)) {
  if (isEnough()) return undefined;
  const db = new DatabaseSync(file, { timeout: 5000 });
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM users').get();
  db.close();
  if (n === 0) return undefined;
  // Two at the same moment (start.bat and a server, or two servers): only one makes it. A lock that is old was left by a power cut
  const folder = backupFolder(file);
  mkdirSync(folder, { recursive: true });
  const lock = join(folder, 'daily.lock');
  // Old, or from a clock that was far ahead: it would block every backup until that day comes
  if (existsSync(lock) && Math.abs(Date.now() - statSync(lock).mtimeMs) > LOCK_MS) rmSync(lock, { force: true });
  try {
    closeSync(openSync(lock, 'wx'));
  } catch (error) {
    if (error.code === 'EEXIST') return undefined;
    throw error;
  }
  try {
    if (isEnough()) return undefined;
    const copy = makeBackup(file, 'daily');
    // Only now, when the new one is good. The new one stays also when a clock that is behind sorts it first
    const older = dailyOf(file).filter((name) => name !== basename(copy));
    for (const name of older.slice(0, -(KEEP - 1))) rmSync(join(folder, name));
    return copy;
  } finally {
    rmSync(lock, { force: true });
  }
}

// A copy of the whole bank in db/backups, also while the bank is open.
// Gives back the name of the new file. It never overwrites an older backup.
// It gets its name only when it is complete and good: a power cut must not leave half a backup that looks like one
export function makeBackup(file, why = 'backup') {
  removeOldParts(join(dirname(file), 'backups'));
  const { copy, part } = reserve(file, why);
  try {
    const db = new DatabaseSync(file, { timeout: 5000 });
    try {
      db.prepare('VACUUM INTO ?').run(part);
    } finally {
      db.close();
    }
    // A backup nobody can open is worse than none
    const check = new DatabaseSync(part, { readOnly: true });
    try {
      const { integrity_check: result } = check.prepare('PRAGMA integrity_check').get();
      if (result !== 'ok') throw new Error(`the backup is broken: ${result}`);
    } finally {
      check.close();
    }
    // Really on the disk before it gets the name of a backup
    const written = openSync(part, 'r+');
    try {
      fsyncSync(written);
    } finally {
      closeSync(written);
    }
    renameSync(part, copy);
  } catch (error) {
    for (const end of ['', '-journal']) rmSync(part + end, { force: true });
    throw error;
  }
  return copy;
}

// An empty .part file takes the name, so two backups at the same second can't write into each other
function reserve(file, why) {
  while (true) {
    const copy = newBackupName(file, why);
    const part = `${copy}.part`;
    try {
      closeSync(openSync(part, 'wx'));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      continue;
    }
    if (!existsSync(copy)) return { copy, part };
    rmSync(part);
  }
}

function removeOldParts(folder) {
  for (const name of existsSync(folder) ? readdirSync(folder) : []) {
    if (!/^bank-.*\.db\.part$/.test(name)) continue;
    if (Date.now() - statSync(join(folder, name)).mtimeMs > PART_MS) rmSync(join(folder, name), { force: true });
  }
}
