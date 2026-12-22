import { newestRows } from './account-history.mjs';
import { BankError } from './bank-error.mjs';
import { checkLog, nextNumber } from './check-log.mjs';
import { change, db } from './db.mjs';
import { notify } from './notifications.mjs';

// Interest per year, in hundredths of a percent: 2000 = 20%
export const RATES = { TRY: 2000, USD: 200, EUR: 100 };
const PAGE = 500; // so many movements are read at once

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
  // When every day of the month starts, in UTC like the log. The last one is where the next month starts, or tomorrow
  const starts = db.prepare(`
    WITH RECURSIVE days(day) AS (
      SELECT :month || '-01' UNION ALL SELECT date(day, '+1 day') FROM days WHERE day < date(:month || '-01', '+1 month') AND day <= date('now', 'localtime')
    ) SELECT strftime('%Y-%m-%d %H:%M:%f', day, 'utc') AS start FROM days ORDER BY day
  `).all({ month }).map((row) => row.start);

  // From the newest movement back to the first one before this month: that one says how the month began.
  // Older ones aren't read, so an old account with many movements doesn't keep everybody waiting
  const moves = [];
  let balance = 0;
  for (let before = Number.MAX_SAFE_INTEGER, more = true; more;) {
    const rows = newestRows(accountId, before, PAGE);
    more = rows.length === PAGE;
    for (const row of rows) {
      if (row.date < starts[0]) {
        balance = row.balance;
        more = false;
        break;
      }
      moves.push(row);
    }
    before = rows.at(-1)?.number;
  }

  let sum = 0n;
  for (const end of starts.slice(1)) {
    let lowest = balance;
    while (moves.length > 0 && moves.at(-1).date < end) {
      ({ balance } = moves.pop());
      lowest = Math.min(lowest, balance);
    }
    sum += BigInt(lowest);
  }
  return Number(sum * BigInt(rate) / (365n * 10_000n));
}

// For close-account.mjs, inside change(). In the first minute of a month, or when the bank was off,
// a finished month may not be paid yet. Closing now would lose it
export function checkInterestPaid(accountId) {
  if (db.prepare('SELECT 1 FROM savings_accounts WHERE account_id = ? AND next_month < ?').get(accountId, thisMonth()) !== undefined) {
    throw new BankError('the interest of last month is not paid yet, please try again in a few minutes');
  }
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
