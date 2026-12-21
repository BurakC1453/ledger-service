// For the bank's staff: npm run check
// Compares the balance of every account with its log

import { checkAllAccounts } from '../src/check-log.mjs';

const { checked, wrong } = checkAllAccounts();
for (const message of wrong) console.log(message);
console.log(`${checked} accounts checked, ${wrong.length} wrong.`);
if (wrong.length > 0) process.exitCode = 1;
