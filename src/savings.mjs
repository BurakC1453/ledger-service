import { BankError } from './bank-error.mjs';
import { checkLog, nextNumber } from './check-log.mjs';
import { change, db } from './db.mjs';
import { notify } from './notifications.mjs';

// Interest per year, in hundredths of a percent: 2000 = 20%
export const RATES = { TRY: 2000, USD: 200, EUR: 100 };

const thisMonth = () => db.prepare("SELECT strftime('%Y-%m', 'now', 'localtime') AS month").get().month;
const monthAfter = (month) => db.prepare("SELECT strftime('%Y-%m', ? || '-01', '+1 month') AS month").get(month).month;

// Use it inside change(), before money goes to somebody else or out of an ATM
export function checkNotSavings(accountId) {
  if (db.prepare('SELECT 1 FROM savings_accounts WHERE account_id = ?').get(accountId) !== undefined) {
    throw new BankError('money from a savings account can only go to your own accounts');
  }
}

// Use it inside change(), right after the account was opened
export function makeSavings(userId, accountId, currency) {
  const other = db.prepare(`
    SELECT 1 FROM savings_accounts JOIN accounts ON accounts.id = account_id WHERE user_id = ? AND currency = ? AND status = 'active'
  `).get(userId, currency);
  if (other !== undefined) throw new BankError(`you already have a savings account in ${currency}`);
  db.prepare('INSERT INTO savings_accounts (account_id, next_month) VALUES (?, ?)').run(accountId, thisMonth());
}

// The interest of one month: every day counts with its LOWEST balance, so money that is only parked for a minute
// earns nothing. Everything comes from the log, so it's also right when the bank was off for weeks.
// Rounded down to whole kuruş, once per month. BigInt: balance x rate can be too big for a normal number
function interestOf(accountId, month, rate) {
  const moves = db.prepare(`
    SELECT date(date, 'localtime') AS day, balance FROM (
      SELECT number, created_date AS date, balance_after AS balance FROM entries WHERE account_id = :id
      UNION ALL SELECT number, created_date, sender_balance_after FROM transfers WHERE sender_account_id = :id
      UNION ALL SELECT number, created_date, receiver_balance_after FROM transfers WHERE receiver_account_id = :id
      UNION ALL SELECT number, created_date, balance_after FROM interest WHERE account_id = :id
      UNION ALL SELECT number, created_date, from_balance_after FROM exchanges WHERE from_account_id = :id
      UNION ALL SELECT number, created_date, to_balance_after FROM exchanges WHERE to_account_id = :id
    ) ORDER BY number
  `).all({ id: accountId });
  const { last } = db.prepare("SELECT min(date(:month || '-01', '+1 month', '-1 day'), date('now', 'localtime')) AS last").get({ month });

  let balance = 0;
  let next = 0; // the first movement we haven't looked at
  let sum = 0n;
  while (next < moves.length && moves[next].day < `${month}-01`) balance = moves[next++].balance;
  for (let number = 1; `${month}-${String(number).padStart(2, '0')}` <= last; number++) {
    const day = `${month}-${String(number).padStart(2, '0')}`;
    let lowest = balance;
    for (; next < moves.length && moves[next].day <= day; next++) {
      balance = moves[next].balance;
      lowest = Math.min(lowest, balance);
    }
    sum += BigInt(lowest);
  }
  return Number(sum * BigInt(rate) / (365n * 10_000n));
}

// Pays every finished month that wasn't paid yet. The server calls this when it starts and then every minute
export async function payInterest() {
  const due = db.prepare(`
    SELECT account_id AS id FROM savings_accounts JOIN accounts ON accounts.id = account_id WHERE status = 'active' AND next_month < ? ORDER BY account_id
  `).all(thisMonth());
  for (const { id } of due) {
    try {
      while (await change(() => payOneMonth(id)));
    } catch (error) {
      console.error(`interest of account ${id}:`, error); // the others still get theirs
    }
  }
}

// The money, the log and the next month are saved together. Two servers can't both pay: the second one looks again here.
// Gives back true if it did something, so there may be one more month
function payOneMonth(accountId) {
  const account = db.prepare(`
    SELECT user_id, currency, balance, next_month AS month FROM savings_accounts JOIN accounts ON accounts.id = account_id
    WHERE account_id = ? AND status = 'active' AND next_month < ?
  `).get(accountId, thisMonth());
  if (account === undefined) return false;
  const { user_id: userId, currency, balance, month } = account;
  checkLog(accountId, balance);
  const amount = interestOf(accountId, month, RATES[currency]);

  if (amount > 0) {
    const after = balance + amount;
    if (!Number.isSafeInteger(after)) throw new Error('the balance would be too high');
    db.prepare('UPDATE accounts SET balance = ? WHERE id = ?').run(after, accountId);
    db.prepare('INSERT INTO interest (number, account_id, month, rate, amount, balance_before, balance_after) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(nextNumber(), accountId, month, RATES[currency], amount, balance, after);
    notify(userId, 'interest', { accountId, amount });
  }
  db.prepare('UPDATE savings_accounts SET next_month = ? WHERE account_id = ?').run(monthAfter(month), accountId);
  return true;
}

// For the account list: the rate, and what this month has earned so far. null = not a savings account
export function savingsOf(accountId, currency) {
  if (db.prepare('SELECT 1 FROM savings_accounts WHERE account_id = ?').get(accountId) === undefined) return null;
  return { rate: RATES[currency], soFar: interestOf(accountId, thisMonth(), RATES[currency]) };
}
