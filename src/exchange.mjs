import { BankError } from './bank-error.mjs';
import { checkRealBoss } from './boss.mjs';
import { checkLog, nextNumber } from './check-log.mjs';
import { change, db } from './db.mjs';
import { checkNotFrozen } from './freeze.mjs';
import { checkRequestId } from './receipt.mjs';
import { logStaff } from './staff-log.mjs';
import { checkNotTerm } from './term-deposits.mjs';

const ONE = 10_000; // a rate of 10 000 = 1 lira
// percent: the bank sells for at least so much and at most so much more than it buys
const MIN_SPREAD = 1;
const MAX_SPREAD = 5;

const newest = (currency) => {
  const rate = db.prepare('SELECT id, currency, buy, sell, created_date AS date, id IN (SELECT rate_id FROM exchange_stops) AS stopped FROM exchange_rates WHERE currency = ? ORDER BY id DESC LIMIT 1').get(currency);
  return rate === undefined ? undefined : { ...rate, stopped: rate.stopped === 1 };
};
// 421234 -> "42.1234"
export const rateText = (rate) => `${Math.floor(rate / ONE)}.${String(rate % ONE).padStart(4, '0')}`;

// The rates of today, for everybody. A currency without a rate can't be exchanged yet, and a stopped one can't be until the next rate
export function listExchangeRates() {
  return ['USD', 'EUR'].map(newest).filter((rate) => rate !== undefined);
}

// The staff sets a rate. sell is always higher than buy, or people could go around in circles and win every time.
// And no new rate may let somebody who exchanged at an earlier rate of today come back with more than they had
export async function setRate(staffId, currency, buy, sell) {
  checkRate(currency, buy, sell);
  await change(() => {
    const { firstUsed } = db.prepare('SELECT MIN(rate_id) AS firstUsed FROM exchanges JOIN exchange_rates ON exchange_rates.id = rate_id WHERE currency = ?').get(currency);
    // Nothing to compare the first rate with: whoever sets it could sell a dollar for a kuruş. And a stopped currency was
    // stopped for a reason. As long as nobody has used a rate, a boss can correct a typing mistake freely
    if (firstUsed === null || newest(currency).stopped) checkRealBoss(staffId);
    if (firstUsed !== null) checkAgainstToday(staffId, currency, buy, sell, firstUsed);
    db.prepare('INSERT INTO exchange_rates (currency, buy, sell, staff_id) VALUES (?, ?, ?, ?)').run(currency, buy, sell, staffId);
    logStaff(staffId, 'exchange rate', `${currency}: buy ${rateText(buy)}, sell ${rateText(sell)}`);
  });
}

// npm run rate set: somebody at the server itself corrects a rate. Not compared with today, or a typing mistake that was
// used once could only be corrected in small steps, for weeks. username: who decided it.
// Gives back the number of the rate of before, undefined if there was none
export async function setRateOnServer(username, currency, buy, sell) {
  checkRate(currency, buy, sell);
  return change(() => {
    const staff = db.prepare("SELECT id FROM users WHERE username = ? AND role = 'staff' AND status = 'active'").get(username);
    if (staff === undefined) throw new BankError('no active staff member with this username');
    const old = newest(currency);
    db.prepare('INSERT INTO exchange_rates (currency, buy, sell, staff_id) VALUES (?, ?, ?, ?)').run(currency, buy, sell, staff.id);
    logStaff(null, 'exchange rate', `${currency}: buy ${rateText(buy)}, sell ${rateText(sell)}, decided by ${username}`, staff.id);
    return old?.id;
  });
}

// Something is wrong with the rate: nobody exchanges this currency any more until there is a new one.
// The whole staff may do it, because it only stops money. staffId null = a command on the server
export async function stopExchange(staffId, currency) {
  checkCurrency(currency);
  await change(() => {
    const rate = newest(currency);
    if (rate === undefined) throw new BankError('the bank has no rate for this currency yet');
    if (rate.stopped) return; // stopping it again changes nothing
    db.prepare('INSERT INTO exchange_stops (rate_id, staff_id) VALUES (?, ?)').run(rate.id, staffId);
    logStaff(staffId, 'exchange stopped', `${currency}: buy ${rateText(rate.buy)}, sell ${rateText(rate.sell)}`);
  });
}

// Who exchanged at this rate, for the person who corrects it
export function exchangesAt(rateId) {
  return db.prepare(`
    SELECT users.username, from_amount AS fromAmount, a.currency AS fromCurrency, to_amount AS toAmount, b.currency AS toCurrency, exchanges.created_date AS date
    FROM exchanges JOIN accounts AS a ON a.id = from_account_id JOIN accounts AS b ON b.id = to_account_id JOIN users ON users.id = a.user_id
    WHERE rate_id = ? ORDER BY exchanges.id
  `).all(rateId);
}

function checkCurrency(currency) {
  if (currency !== 'USD' && currency !== 'EUR') throw new BankError('currency must be USD or EUR');
}

function checkRate(currency, buy, sell) {
  checkCurrency(currency);
  for (const rate of [buy, sell]) if (!Number.isSafeInteger(rate) || rate <= 0 || rate > 10_000 * ONE) throw new BankError('this rate is not valid');
  if (sell * 100 < buy * (100 + MIN_SPREAD) || sell * 100 > buy * (100 + MAX_SPREAD)) {
    throw new BankError(`the bank must sell for at least ${MIN_SPREAD}% and at most ${MAX_SPREAD}% more than it buys`);
  }
}

// Every rate that was IN FORCE in the last 24 hours, not only the ones made then: the newest one
// that is older than 24 hours was still the rate until the next one came
function checkAgainstToday(staffId, currency, buy, sell, firstUsed) {
  const { before } = db.prepare("SELECT MAX(id) AS before FROM exchange_rates WHERE currency = ? AND created_date <= datetime('now', '-1 day')").get(currency);
  const rates = db.prepare('SELECT buy, sell FROM exchange_rates WHERE currency = ? AND id >= ?').all(currency, Math.max(firstUsed, before ?? 0));
  // For a boss too
  if (rates.some((old) => buy > old.sell || sell < old.buy)) {
    throw new BankError('the bank must not buy for more than it sold in the last 24 hours, or sell for less than it bought. If the old rate was a typing mistake, stop it and correct it on the server: npm run rate set <USD|EUR> <buy> <sell> <username>');
  }
  // Once a day is enough for the staff. More than that, a boss has to do
  const changedToday = db.prepare("SELECT 1 FROM exchange_rates WHERE currency = ? AND created_date > datetime('now', '-1 day')").get(currency);
  if (changedToday !== undefined) checkRealBoss(staffId);
}

// How much comes out, always rounded down, so many tiny exchanges never win a kuruş.
// BigInt: amount x rate can be too big for a normal number
export function exchanged(amount, fromCurrency, rate) {
  return Number(fromCurrency === 'TRY' ? BigInt(amount) * BigInt(ONE) / BigInt(rate.sell) : BigInt(amount) * BigInt(rate.buy) / BigInt(ONE));
}

// Between two accounts of the same customer (server.mjs checks both). rateId: the rate the screen showed.
// checkApproval: always asked. The 1000 without a password counts per currency, so without it a thief
// could send 1000 lira, change the rest and send 1000 dollars too
export async function exchange({ fromId, toId, amount, shownBalance, rateId, requestId }, checkApproval) {
  checkRequestId(requestId);
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new BankError('amount must be a whole number above 0');

  const findRepeat = () => {
    const old = db.prepare('SELECT to_account_id, from_amount, to_amount, from_balance_after FROM exchanges WHERE from_account_id = ? AND request_id = ?').get(fromId, requestId);
    if (old === undefined) return undefined;
    if (old.to_account_id !== toId || old.from_amount !== amount) throw new BankError('this receipt number belongs to something else');
    return { received: old.to_amount, balance: old.from_balance_after };
  };
  const earlier = findRepeat();
  if (earlier !== undefined) return earlier;
  await checkApproval();

  return change(() => {
    const firstAnswer = findRepeat();
    if (firstAnswer !== undefined) return firstAnswer;
    const find = db.prepare('SELECT currency, balance, status FROM accounts WHERE id = ?');
    const from = find.get(fromId);
    const to = find.get(toId);
    if (from.status !== 'active' || to.status !== 'active') throw new BankError('account is closed');
    if ((from.currency === 'TRY') === (to.currency === 'TRY')) throw new BankError('one of the two accounts must be in lira, the other one in dollars or euros');
    checkNotTerm(fromId);
    checkNotTerm(toId);
    checkNotFrozen(fromId);
    if (from.balance !== shownBalance) throw new BankError('your balance has changed, please check it and try again');
    if (from.balance < amount) throw new BankError('not enough balance');
    const rate = newest(from.currency === 'TRY' ? to.currency : from.currency);
    if (rate === undefined) throw new BankError('the bank has no rate for this currency yet');
    if (rate.stopped) throw new BankError('the bank has stopped exchanging this currency for now, please try again later', 409);
    if (rate.id !== rateId) throw new BankError('the rate has changed, please look at it and try again', 409);
    const received = exchanged(amount, from.currency, rate);
    if (received === 0) throw new BankError('this is too little to exchange');
    checkLog(fromId, from.balance);
    checkLog(toId, to.balance);

    const fromAfter = from.balance - amount;
    const toAfter = to.balance + received;
    if (!Number.isSafeInteger(toAfter)) throw new BankError('the balance would be too high');
    const update = db.prepare('UPDATE accounts SET balance = ? WHERE id = ?');
    update.run(fromAfter, fromId);
    update.run(toAfter, toId);
    db.prepare(`
      INSERT INTO exchanges (number, from_account_id, request_id, to_account_id, rate_id, from_amount, to_amount,
        from_balance_before, from_balance_after, to_balance_before, to_balance_after) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(nextNumber(), fromId, requestId, toId, rate.id, amount, received, from.balance, fromAfter, to.balance, toAfter);
    return { received, balance: fromAfter };
  });
}
