// For the bank's staff: npm run check
// Compares the balance of every account, and the debt of every loan, with its log. Every exchange with its rate, and every withdrawal
// that jammed with the money that came back, and every time deposit with the money that filled it

import { checkAllAccounts } from '../src/check-all.mjs';
import { DAMAGED, isDamaged } from '../src/damaged.mjs';

let result;
try {
  result = checkAllAccounts();
} catch (error) {
  if (!isDamaged(error)) throw error;
  console.error(DAMAGED);
  process.exit(2);
}
const { checked, wrong } = result;
for (const message of wrong) console.log(message);
console.log(`${checked} accounts checked, ${wrong.length} wrong. Every loan, exchange, withdrawal and time deposit was checked too.`);
if (wrong.length > 0) process.exitCode = 1;
