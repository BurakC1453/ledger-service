// For the bank's staff, on the server only:
//   npm run atm add Kizilay      installs a machine and shows its key once
//   npm run atm close 1          closes a stolen or broken machine

import { addAtm, closeAtm } from '../src/atm.mjs';

const [command, value] = process.argv.slice(2);

if (command === 'add' && value) {
  const { atmId, key } = await addAtm(value);
  console.log(`ATM ${atmId} (${value}) added. Put this key in the machine, it won't be shown again:\n${key}`);
} else if (command === 'close' && value) {
  await closeAtm(Number(value));
  console.log(`ATM ${value} is closed.`);
} else {
  console.log('Use: npm run atm add <place>   or   npm run atm close <id>');
}
