import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const KEEP = 14; // so many daily backups stay. All others are never deleted by the bank
// While a backup is being written it is called <name>.part. One that is older than this was cut off
const PART_MS = 24 * 60 * 60_000;

// A name in db/backups that nobody has yet
export function newBackupName(file, why) {
  const folder = join(dirname(file), 'backups');
  mkdirSync(folder, { recursive: true });
  const stamp = new Date().toLocaleString('sv-SE').replace(' ', '_').replaceAll(':', '-');
  let copy = join(folder, `bank-${stamp}-${why}.db`);
  for (let i = 2; existsSync(copy) || existsSync(`${copy}.part`); i++) copy = join(folder, `bank-${stamp}-${why}-${i}.db`);
  return copy;
}

// One backup a day is enough. Gives back its name, or undefined if today has one already or nobody is in the bank yet
export function dailyBackup(file) {
  const folder = join(dirname(file), 'backups');
  const daily = () => (existsSync(folder) ? readdirSync(folder) : []).filter((name) => /^bank-[\d-]{10}_[\d-]{8}-daily(-\d+)?\.db$/.test(name)).sort();
  const today = new Date().toLocaleDateString('sv-SE');
  if (daily().some((name) => name.startsWith(`bank-${today}_`))) return undefined;
  const db = new DatabaseSync(file, { timeout: 5000 });
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM users').get();
  db.close();
  if (n === 0) return undefined;
  const copy = makeBackup(file, 'daily');
  // Only now, when the new one is good
  for (const name of daily().slice(0, -KEEP)) rmSync(join(folder, name));
  return copy;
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
