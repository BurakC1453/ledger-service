// For the bank's boss, on the server only:
//   npm run staff add zeynep Zeynep Kaya    a new staff member, the password is shown once
//   npm run staff close zeynep              Zeynep left the bank: closed, and logged out everywhere
// Staff logs in on the website with "Staff entry". Joining on the website always makes a customer

import { addStaff, closeStaff } from '../src/staff.mjs';
import { staffCommand } from './refuse.mjs';

await staffCommand(async () => {
  const [command, username, ...name] = process.argv.slice(2);

  if (command === 'add' && username && name.length > 0) {
    const { userId, password } = await addStaff(username, name.join(' '));
    console.log(`Staff member ${userId} (${username}) added. Give them this password, it won't be shown again:\n${password}`);
  } else if (command === 'close' && username) {
    await closeStaff(username);
    console.log(`Staff member ${username} is closed and logged out everywhere.`);
  } else {
    console.error('Use: npm run staff add <username> <name>   or   npm run staff close <username>');
    process.exitCode = 1;
  }
});
