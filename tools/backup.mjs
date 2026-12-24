// A copy of the whole bank in db/backups, also while the bank is open: npm run backup
// To go back to one: npm run restore. Never copy it over db/bank.db by hand: SQLite keeps the newest changes
// in bank.db-wal next to it, and mixed with an older bank.db they destroy the bank
//   node tools/backup.mjs --daily   at most one a day, the last 14 stay (start.bat runs this)
// Exit code 2 = the bank itself is damaged

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { dailyBackup, makeBackup } from '../src/backup.mjs';
import { DAMAGED, isDamaged } from '../src/damaged.mjs';

const file = process.env.BANK_DB ?? join(import.meta.dirname, '..', 'db', 'bank.db');
if (!existsSync(file)) {
  console.error(`There is no bank at ${file}.`);
  process.exit(1);
}
try {
  if (process.argv.includes('--daily')) {
    const copy = dailyBackup(file);
    if (copy !== undefined) console.log(`Today's backup: ${copy}`);
  } else {
    console.log(`Saved: ${makeBackup(file)}\nIt has everybody's names and balances in it, so keep it as safe as the bank.`);
  }
} catch (error) {
  console.error(isDamaged(error) ? DAMAGED : `The backup did not work: ${error.message}`);
  process.exitCode = isDamaged(error) ? 2 : 1;
}
