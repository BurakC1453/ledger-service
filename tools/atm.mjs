// For the bank's staff, on the server only:
//   npm run atm add Kizilay      installs a machine and shows its key once
//   npm run atm close 1          closes a stolen or broken machine
//   npm run atm waiting          withdrawals on hold: the ATM never said if the cash came out
//   npm run atm paid 7           you looked into the machine: the cash of withdrawal 7 came out
//   npm run atm jammed 7         the cash is still inside: the customer gets the money back
//   npm run atm count 1 TRY 1900.00 500.00   you counted the cash of ATM 1: 1900.00 was inside, 500.00 stays inside

import { countAtm } from '../src/atm-count.mjs';
import { addAtm, closeAtm } from '../src/atm.mjs';
import { numberFrom } from '../src/staff.mjs';
import { finishWithdrawal, waitingWithdrawals } from '../src/withdrawal-result.mjs';
import { amountText, foundText, kurusFrom } from './amount.mjs';
import { staffCommand } from './refuse.mjs';

await staffCommand(async () => {
  const [command, value, currency, counted, leftInside] = process.argv.slice(2);

  if (command === 'add' && value) {
    const { atmId, key } = await addAtm(value);
    console.log(`ATM ${atmId} (${value}) added. Put this key in the machine, it won't be shown again:\n${key}`);
  } else if (command === 'close' && value) {
    await closeAtm(Number(value));
    console.log(`ATM ${value} is closed.`);
  } else if (command === 'waiting') {
    const list = waitingWithdrawals();
    for (const { id, place, atm_id: atmId, account_id: accountId, amount, date } of list) {
      console.log(`withdrawal ${id}: ${(amount / 100).toFixed(2)} from account ${accountId}, ATM ${atmId} (${place}), ${date.slice(0, 19)} UTC`);
    }
    console.log(`${list.length} on hold.`);
  } else if (command === 'count' && leftInside) {
    const result = await countAtm(numberFrom(value), { currency, counted: kurusFrom(counted), leftInside: kurusFrom(leftInside) });
    console.log(`ATM ${value}: the bank expected ${amountText(result.expected)} ${currency}, you counted ${amountText(result.counted)}: ${foundText(result.difference)}.`);
    if (result.bag !== null) console.log(`The cash you took out is on its way to the safe. Somebody else counts it: on the staff page, or npm run safe bag ${result.bag} <amount>`);
    if (result.first && result.difference > 0) console.log('This was the first count. If somebody filled the machine before it, money can still be missing.');
  } else if ((command === 'paid' || command === 'jammed') && value) {
    await finishWithdrawal(Number(value), command, 'staff');
    console.log(`Withdrawal ${value}: ${command === 'paid' ? 'the cash came out' : 'the customer got the money back'}.`);
  } else {
    console.log('Use: npm run atm add <place>   or   npm run atm close <id>   or   npm run atm waiting   or   npm run atm paid|jammed <withdrawal>   or   npm run atm count <id> <TRY|USD|EUR> <counted> <left inside>');
  }
});
