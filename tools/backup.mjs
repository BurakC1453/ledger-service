// A copy of the whole bank in db/backups, also while the bank is open: npm run backup
// To go back: stop the bank, then put the copy in the place of db/bank.db

import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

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

if (import.meta.main) {
  const file = process.env.BANK_DB ?? join(import.meta.dirname, '..', 'db', 'bank.db');
  if (!existsSync(file)) {
    console.error(`There is no bank at ${file}.`);
    process.exit(1);
  }
  console.log(`Saved: ${makeBackup(file)}\nIt has everybody's names and balances in it, so keep it as safe as the bank.`);
}
