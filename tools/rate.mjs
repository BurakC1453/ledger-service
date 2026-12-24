// For the bank's staff, on the server only:
//   npm run rate                               the rates of now
//   npm run rate stop USD                      nobody can exchange dollars until there is a new rate
//   npm run rate set USD 42.10 42.90 zeynep    we buy for 42.10 and sell for 42.90, zeynep decided it
// "set" is the way to correct a typing mistake: here the rates of the last 24 hours don't count

import { exchangesAt, listExchangeRates, rateText, setRateOnServer, stopExchange } from '../src/exchange.mjs';
import { BankError } from '../src/bank-error.mjs';
import { logMoney } from '../src/staff-log.mjs';
import { staffCommand } from './refuse.mjs';

// "42.10" or "42,1234" -> 421000. Whole numbers only, never a double
function rateFrom(text) {
  const match = /^(\d{1,5})(?:[.,](\d{1,4}))?$/.exec(text ?? '');
  if (match === null) throw new BankError('write the rates like 42.10');
  return Number(match[1]) * 10_000 + Number((match[2] ?? '0').padEnd(4, '0'));
}

await staffCommand(async () => {
  const [command, currency, buy, sell, username] = process.argv.slice(2);

  if (command === undefined) {
    const rates = listExchangeRates();
    for (const rate of rates) console.log(`${rate.currency}: buy ${rateText(rate.buy)}, sell ${rateText(rate.sell)}, since ${rate.date} UTC${rate.stopped ? ', STOPPED' : ''}`);
    if (rates.length === 0) console.log('No rates yet.');
  } else if (command === 'stop' && currency) {
    await stopExchange(null, currency);
    console.log(`Nobody can exchange ${currency} until there is a new rate.`);
  } else if (command === 'set' && username) {
    const old = await setRateOnServer(username, currency, rateFrom(buy), rateFrom(sell));
    console.log(`The rate for ${currency} is now: buy ${rateText(rateFrom(buy))}, sell ${rateText(rateFrom(sell))}.`);
    // Money that moved at a wrong rate doesn't come back by itself
    const used = old === undefined ? [] : exchangesAt(old);
    for (const row of used) console.log(`  used the rate of before: ${row.username}, ${logMoney(row.fromAmount, row.fromCurrency)} became ${logMoney(row.toAmount, row.toCurrency)}, ${row.date.slice(0, 19)} UTC`);
    if (used.length > 0) console.log(`${used.length} ${used.length === 1 ? 'exchange' : 'exchanges'} at the rate of before. Nothing of that was changed.`);
  } else {
    console.error('Use: npm run rate   or   npm run rate stop <USD|EUR>   or   npm run rate set <USD|EUR> <buy> <sell> <staff username>');
    process.exitCode = 1;
  }
});
