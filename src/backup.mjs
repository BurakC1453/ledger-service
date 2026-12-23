import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const KEEP = 14; // so many daily backups stay. All others are never deleted by the bank

// A name in db/backups that nobody has yet
export function newBackupName(file, why) {
  const folder = join(dirname(file), 'backups');
  mkdirSync(folder, { recursive: true });
  const stamp = new Date().toLocaleString('sv-SE').replace(' ', '_').replaceAll(':', '-');
  let copy = join(folder, `bank-${stamp}-${why}.db`);
  for (let i = 2; existsSync(copy); i++) copy = join(folder, `bank-${stamp}-${why}-${i}.db`);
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
// Gives back the name of the new file. It never overwrites an older backup
export function makeBackup(file, why = 'backup') {
  const copy = newBackupName(file, why);
  const db = new DatabaseSync(file, { timeout: 5000 });
  try {
    db.prepare('VACUUM INTO ?').run(copy);
  } finally {
    db.close();
  }
  // A backup nobody can open is worse than none
  const check = new DatabaseSync(copy, { readOnly: true });
  const { integrity_check: result } = check.prepare('PRAGMA integrity_check').get();
  check.close();
  if (result !== 'ok') throw new Error(`the backup is broken: ${result}`);
  return copy;
}
