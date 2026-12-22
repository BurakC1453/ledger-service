// A copy of the whole bank in db/backups, also while the bank is open: npm run backup
// To go back: stop the bank, then put the copy in the place of db/bank.db

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeBackup } from '../src/backup.mjs';

const file = process.env.BANK_DB ?? join(import.meta.dirname, '..', 'db', 'bank.db');
if (!existsSync(file)) {
  console.error(`There is no bank at ${file}.`);
  process.exit(1);
}
console.log(`Saved: ${makeBackup(file)}\nIt has everybody's names and balances in it, so keep it as safe as the bank.`);
