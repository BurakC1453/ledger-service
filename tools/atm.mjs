// For the bank's staff, on the server only:
//   npm run atm add Kizilay      installs a machine and shows its key once
//   npm run atm close 1          closes a stolen or broken machine
//   npm run atm waiting          withdrawals on hold: the ATM never said if the cash came out
//   npm run atm paid 7           you counted the machine: the cash of withdrawal 7 came out
//   npm run atm jammed 7         the cash is still inside: the customer gets the money back

import { addAtm, closeAtm } from '../src/atm.mjs';
import { finishWithdrawal, waitingWithdrawals } from '../src/withdrawal-result.mjs';
import { staffCommand } from './refuse.mjs';

await staffCommand(async () => {
  const [command, value] = process.argv.slice(2);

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
  } else if ((command === 'paid' || command === 'jammed') && value) {
    await finishWithdrawal(Number(value), command, 'staff');
    console.log(`Withdrawal ${value}: ${command === 'paid' ? 'the cash came out' : 'the customer got the money back'}.`);
  } else {
    console.log('Use: npm run atm add <place>   or   npm run atm close <id>   or   npm run atm waiting   or   npm run atm paid|jammed <withdrawal>');
  }
});
