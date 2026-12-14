// For the bank's staff: npm run check
// Compares the balance of every account with its log

import { checkLog } from '../src/check-log.mjs';
import { db } from '../src/db.mjs';

const accounts = db.prepare('SELECT id, balance FROM accounts').all();
let wrong = 0;
for (const { id, balance } of accounts) {
  try {
    checkLog(id, balance);
  } catch (error) {
    wrong++;
    console.log(error.message);
  }
}
console.log(`${accounts.length} accounts checked, ${wrong} wrong.`);
if (wrong > 0) process.exitCode = 1;
