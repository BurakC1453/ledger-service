// For the bank's staff, on the server only:
//   npm run safe                     what is in the safe, and which bags are on their way
//   npm run safe bag 7 1500.00       you counted the bag of count 7: 1500.00 was in it. Now it's in the safe
//   npm run safe in TRY 5000.00      the owner of the bank brings own cash into the safe
//   npm run safe out TRY 200.00      the owner takes cash home

import { countBag, moveOwnMoney, safeNow } from '../src/safe.mjs';
import { numberFrom } from '../src/staff.mjs';
import { amountText, foundText, kurusFrom } from './amount.mjs';
import { staffCommand } from './refuse.mjs';

await staffCommand(async () => {
  const [command, value, amount] = process.argv.slice(2);

  if (command === undefined) {
    const { safe, bags } = safeNow();
    for (const { currency, amount: inside } of safe) console.log(`In the safe: ${amountText(inside)} ${currency}`);
    if (safe.length === 0) console.log('Nothing is in the safe yet.');
    for (const { id, atmId, place, currency, staff, date } of bags) {
      console.log(`Bag ${id}: ${currency} from ATM ${atmId} (${place}), taken out by ${staff ?? 'somebody on the server'}, ${date.slice(0, 19)} UTC`);
    }
    console.log(`${bags.length} ${bags.length === 1 ? 'bag is' : 'bags are'} on the way.`);
  } else if (command === 'bag' && amount) {
    const { atmId, currency, expected, counted, difference } = await countBag(numberFrom(value), kurusFrom(amount));
    console.log(`The bag from ATM ${atmId}: the bank expected ${amountText(expected)} ${currency}, you counted ${amountText(counted)}: ${foundText(difference)}.`);
  } else if ((command === 'in' || command === 'out') && amount) {
    const inside = await moveOwnMoney(value, command === 'in' ? kurusFrom(amount) : -kurusFrom(amount));
    console.log(`Done. In the safe now: ${amountText(inside)} ${value}`);
  } else {
    console.log('Use: npm run safe   or   npm run safe bag <number> <amount>   or   npm run safe in|out <TRY|USD|EUR> <amount>');
  }
});
