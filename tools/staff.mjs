// For the bank's boss, on the server only:
//   npm run staff add zeynep Zeynep Kaya    a new staff member, the password is shown once
//   npm run staff add-own zeynep Zeynep Kaya   the same, but you choose the password: it asks for it
//   npm run staff boss zeynep               Zeynep may read the staff log, add ATMs and lend more than 25 000 lira
//   npm run staff no-boss zeynep            not any more
//   npm run staff close zeynep              Zeynep left the bank: closed, and logged out everywhere
// Staff logs in on the same page as everybody else. Joining on the website always makes a customer

import { BankError } from '../src/bank-error.mjs';
import { setBoss } from '../src/boss.mjs';
import { addStaff, closeStaff } from '../src/staff.mjs';
import { ask } from './ask.mjs';
import { staffCommand } from './refuse.mjs';

await staffCommand(async () => {
  const [command, username, ...name] = process.argv.slice(2);

  if (command === 'add' && username && name.length > 0) {
    const { userId, password } = await addStaff(username, name.join(' '));
    console.log(`Staff member ${userId} (${username}) added. Give them this password, it won't be shown again:\n${password}`);
  } else if (command === 'add-own' && username && name.length > 0) {
    // Asked for, not written in the command: the terminal keeps a list of every command
    console.log('At least 9 characters and not easy to guess, for example three random words. You will not see what you type.');
    const [password, again] = await ask(['Password: ', 'Once more: '], { hidden: true });
    if (password === undefined || again === undefined) throw new BankError('no password was typed');
    if (password !== again) throw new BankError('the two passwords are not the same');
    const { userId } = await addStaff(username, name.join(' '), password);
    console.log(`Staff member ${userId} (${username}) added with the password you chose.`);
  } else if ((command === 'boss' || command === 'no-boss') && username) {
    await setBoss(username, command === 'boss');
    console.log(`Staff member ${username} is ${command === 'boss' ? 'a boss now' : 'not a boss any more'}.`);
  } else if (command === 'close' && username) {
    await closeStaff(username);
    console.log(`Staff member ${username} is closed and logged out everywhere.`);
  } else {
    console.error('Use: npm run staff add <username> <name>   or   npm run staff add-own <username> <name>   or   npm run staff boss|no-boss|close <username>');
    process.exitCode = 1;
  }
});
