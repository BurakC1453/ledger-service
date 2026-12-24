// Closes the day: checks everything, writes down the bank's own books, puts a seal on the logs and makes the daily backup.
// The server starts this by itself once a day. By hand: npm run night (a second time on the same day changes nothing)
// Exit code 2 = the bank itself is damaged

import { DAMAGED, isDamaged } from '../src/damaged.mjs';

try {
  const { closeDay } = await import('../src/night.mjs');
  const { night, backup } = await closeDay();
  if (night === undefined) console.log('Nothing to close: today is closed already, or nobody is in the bank yet.');
  else console.log(`Closed the day before ${night.day}: ${night.checked} accounts checked, ${night.wrong} wrong. Seal: ${night.seal}`);
  if (night?.first_wrong) console.error(`THE NIGHTLY CHECK FOUND SOMETHING WRONG: ${night.first_wrong}`);
  if (backup !== undefined) console.log(`Today's backup: ${backup}`);
} catch (error) {
  console.error(isDamaged(error) || error.message === DAMAGED ? DAMAGED : `The night did not work: ${error.message}`);
  process.exitCode = isDamaged(error) || error.message === DAMAGED ? 2 : 1;
}
