import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// A copy of the whole bank in db/backups, also while the bank is open.
// Gives back the name of the new file. It never overwrites an older backup
export function makeBackup(file, why = 'backup') {
  const folder = join(dirname(file), 'backups');
  mkdirSync(folder, { recursive: true });
  const stamp = new Date().toLocaleString('sv-SE').replace(' ', '_').replaceAll(':', '-');
  let copy = join(folder, `bank-${stamp}-${why}.db`);
  for (let i = 2; existsSync(copy); i++) copy = join(folder, `bank-${stamp}-${why}-${i}.db`);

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
