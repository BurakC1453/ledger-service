// For the bank's staff, on the server only:
//   npm run history 5          the newest 20 rows of account 5, with who is who behind every name
//   npm run history 5 812      the 20 rows before movement number 812
// Customers only see names. Two customers can have the same name, the user number tells them apart

import { accountHistory } from '../src/account-history.mjs';
import { db } from '../src/db.mjs';
import { logLook } from '../src/staff-log.mjs';
import { staffCommand } from './refuse.mjs';

await staffCommand(async () => {
  const [account, before] = process.argv.slice(2);
  const accountId = Number(account);
  const owner = Number.isSafeInteger(accountId) ? db.prepare(`
    SELECT accounts.currency, users.id, users.username, users.name FROM accounts JOIN users ON users.id = accounts.user_id WHERE accounts.id = ?
  `).get(accountId) : undefined;

  if (owner === undefined) {
    console.error('Use: npm run history <account>   or   npm run history <account> <before>');
    process.exitCode = 1;
  } else {
    const { rows, next } = accountHistory(accountId, before, true);
    await logLook(null, `account ${accountId}`, owner.id);
    console.log(`account ${accountId} (${owner.currency}) of user ${owner.id} (${owner.username}, ${owner.name})`);
    for (const { number, type, name, otherUser, otherAccount, atm, amount, balance, date, state } of rows) {
      const who = type === 'interest' || type === 'loan' ? 'from the bank' : type === 'loan payment' ? 'to the bank' : type.startsWith('exchanged') ? `with account ${otherAccount}` : otherUser === null ? `ATM ${atm}` : `${type === 'sent' ? 'to' : 'from'} ${name} (user ${otherUser}, account ${otherAccount})`;
      const money = `${(amount / 100).toFixed(2)}, balance ${(balance / 100).toFixed(2)}`;
      console.log(`#${number} ${date.slice(0, 19)} UTC ${type} ${money} ${who}${state ? `, ${state}` : ''}`);
    }
    console.log(next === null ? `${rows.length} rows, no older ones.` : `${rows.length} rows. Older ones: npm run history ${accountId} ${next}`);
  }
});
