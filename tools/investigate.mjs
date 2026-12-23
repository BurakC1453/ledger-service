// For the bank's staff, on the server only:
//   npm run investigate          customers who made 20 deposits in 30 minutes or put in 50 000 in 24 hours: where did that money come from?
//   npm run investigate done 3   investigation 3 is finished

import { closeInvestigation, openInvestigations } from '../src/deposit.mjs';
import { staffCommand } from './refuse.mjs';

await staffCommand(async () => {
  const [command, value] = process.argv.slice(2);

  if (command === undefined) {
    const list = openInvestigations();
    for (const { id, user_id: userId, username, name, deposits, date, minutes, totals, atms } of list) {
      const time = minutes === 30 ? '30 minutes' : '24 hours';
      console.log(`investigation ${id}: user ${userId} (${username}, ${name}), ${deposits} deposits from ${time} before it was opened until now: ${totals}, ATM ${atms}, ${date.slice(0, 19)} UTC`);
    }
    console.log(`${list.length} open.`);
  } else if (command === 'done' && value) {
    await closeInvestigation(Number(value));
    console.log(`Investigation ${value} is closed.`);
  } else {
    console.log('Use: npm run investigate   or   npm run investigate done <number>');
  }
});
