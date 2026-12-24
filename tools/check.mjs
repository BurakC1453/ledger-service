// For the bank's staff: npm run check
// Compares the balance of every account, and the debt of every loan, with its log. Every exchange with its rate, and every withdrawal
// that jammed with the money that came back

import { checkAllAccounts } from '../src/check-all.mjs';

const { checked, wrong } = checkAllAccounts();
for (const message of wrong) console.log(message);
console.log(`${checked} accounts checked, ${wrong.length} wrong. Every loan, exchange and withdrawal was checked too.`);
if (wrong.length > 0) process.exitCode = 1;
