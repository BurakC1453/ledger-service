// For the bank's staff, on the server only:
//   npm run reports                    payments that customers say they did not make
//   npm run reports come 3 zeynep      report 3: "please come to the bank", zeynep answered it
//   npm run reports yours 3 zeynep     report 3: "this payment was made with your password"
// On the website nobody answers who gave this customer a password before the payment. If that is everybody, this is the way

import { answerOnServer, openReports } from '../src/reports.mjs';
import { logMoney } from '../src/staff-log.mjs';
import { staffCommand } from './refuse.mjs';

await staffCommand(async () => {
  const [command, id, username] = process.argv.slice(2);

  if (command === undefined) {
    const list = openReports();
    for (const row of list) {
      const to = row.type === 'sent' ? `to ${row.toName} (user ${row.toUser})` : `at ATM ${row.atm}`;
      console.log(`report ${row.id}: ${row.name} (user ${row.userId}, ${row.username}), ${logMoney(row.amount, row.currency)} ${to}, ${row.date.slice(0, 19)} UTC, ${row.approved ? 'with the password' : 'no password was asked'}`);
      for (const one of row.passwords) console.log(`  ${one.name} gave this customer a password on ${one.date} UTC`);
    }
    console.log(`${list.length} open.`);
  } else if ((command === 'come' || command === 'yours') && username) {
    await answerOnServer(username, Number(id), command);
    console.log(`Report ${id} is answered.`);
  } else {
    console.error('Use: npm run reports   or   npm run reports <come|yours> <number> <staff username>');
    process.exitCode = 1;
  }
});
