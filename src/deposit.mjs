import { findRepeat } from './atm.mjs';
import { BankError } from './bank-error.mjs';
import { checkLog, nextNumber } from './check-log.mjs';
import { change, db } from './db.mjs';
import { logStaff } from './staff-log.mjs';
import { checkNotTerm } from './term-deposits.mjs';

// One deposit is at most 5000.00, in kuruş (or cents, each currency on its own).
// A stolen ATM key can't create a fortune with one message
const MAX_DEPOSIT = 500_000;
// So many deposits in 30 minutes, and the staff looks at where the money came from.
// The customer isn't stopped and isn't told
const SUSPICIOUS_DEPOSITS = 20;

export async function deposit(userId, accountId, amount, atmId, requestId) {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new BankError('amount must be a whole number above 0');
  }
  if (amount > MAX_DEPOSIT) throw new BankError(`one deposit can be at most ${MAX_DEPOSIT / 100}.00`);

  return change(() => {
    // Check again now that the door is locked: the same message may have just been handled by another server
    const firstAnswer = findRepeat(atmId, requestId, 'deposit', accountId, amount);
    if (firstAnswer !== undefined) return firstAnswer;

    const account = db.prepare('SELECT balance, status FROM accounts WHERE id = ?').get(accountId);
    if (account === undefined) throw new BankError('account not found');
    if (account.status !== 'active') throw new BankError('account is closed');
    checkNotTerm(accountId);
    checkLog(accountId, account.balance);

    const newBalance = account.balance + amount;
    if (!Number.isSafeInteger(newBalance)) throw new BankError('the balance would be too high');
    db.prepare('UPDATE accounts SET balance = ? WHERE id = ?').run(newBalance, accountId);
    db.prepare(`
      INSERT INTO entries (number, account_id, atm_id, request_id, type, amount, balance_before, balance_after)
      VALUES (?, ?, ?, ?, 'deposit', ?, ?, ?)
    `).run(nextNumber(), accountId, atmId, requestId, amount, account.balance, newBalance);
    watchDeposits(userId);
    return newBalance;
  });
}

// All accounts of the customer count together, so a second account doesn't hide anything.
// One investigation is enough: no new one while the last one is younger than 30 minutes. Use it inside change()
function watchDeposits(userId) {
  const since = db.prepare("SELECT strftime('%Y-%m-%d %H:%M:%f', 'now', '-30 minutes') AS t").get().t;
  const { deposits } = db.prepare(`
    SELECT COUNT(*) AS deposits FROM accounts
    JOIN entries ON entries.account_id = accounts.id AND type = 'deposit' AND entries.created_date > :since
    WHERE accounts.user_id = :userId
  `).get({ userId, since });
  if (deposits < SUSPICIOUS_DEPOSITS) return;

  db.prepare(`
    INSERT INTO investigations (user_id, deposits)
    SELECT :userId, :deposits WHERE NOT EXISTS (SELECT 1 FROM investigations WHERE user_id = :userId AND created_date > :since)
  `).run({ userId, deposits, since });
}

// Nobody checks their own work: did this staff member set up a machine that took these deposits?
// The staff log knows who added an ATM or gave it a new key (atm.mjs writes 'ATM 7, place'), and nobody can change it.
// The 30 minutes after it count too: they don't open an investigation of their own
function setUpTheAtm(staffId, investigationId) {
  return db.prepare(`
    SELECT 1 FROM staff_log
    WHERE staff_id = ? AND what IN ('ATM added', 'ATM new key') AND CAST(substr(detail, 5) AS INTEGER) IN (
      SELECT entries.atm_id FROM investigations JOIN accounts ON accounts.user_id = investigations.user_id
      JOIN entries ON entries.account_id = accounts.id AND type = 'deposit'
      WHERE investigations.id = ?
        AND entries.created_date > strftime('%Y-%m-%d %H:%M:%f', investigations.created_date, '-30 minutes')
        AND entries.created_date <= strftime('%Y-%m-%d %H:%M:%f', investigations.created_date, '+30 minutes'))
    LIMIT 1
  `).get(staffId, investigationId) !== undefined;
}

// Everything the staff still has to look at, oldest first, with what happened in those 30 minutes.
// mayClose: false = this staff member set up the machine, somebody else has to look
export function openInvestigations(staffId = null) {
  return db.prepare(`
    SELECT investigations.id, users.id AS user_id, users.username, users.name, investigations.deposits,
      investigations.created_date AS date,
      (SELECT group_concat(currency || ' ' || total, ', ') FROM (
        SELECT accounts.currency, printf('%.2f', SUM(entries.amount) / 100.0) AS total
        FROM accounts JOIN entries ON entries.account_id = accounts.id AND type = 'deposit'
        WHERE accounts.user_id = users.id
          AND entries.created_date > strftime('%Y-%m-%d %H:%M:%f', investigations.created_date, '-30 minutes')
          AND entries.created_date <= investigations.created_date
        GROUP BY accounts.currency
      )) AS totals,
      (SELECT group_concat(DISTINCT entries.atm_id) FROM accounts JOIN entries ON entries.account_id = accounts.id AND type = 'deposit'
        WHERE accounts.user_id = users.id
          AND entries.created_date > strftime('%Y-%m-%d %H:%M:%f', investigations.created_date, '-30 minutes')
          AND entries.created_date <= investigations.created_date) AS atms
    FROM investigations JOIN users ON users.id = investigations.user_id
    WHERE state = 'open' ORDER BY investigations.id
  `).all().map((row) => ({ ...row, mayClose: staffId === null || !setUpTheAtm(staffId, row.id) }));
}

// staffId null = a command on the server. It always works, or a bank with one staff member could never finish
export async function closeInvestigation(id, staffId = null) {
  await change(() => {
    if (staffId !== null && setUpTheAtm(staffId, id)) throw new BankError('you set up this ATM, so somebody else has to close this investigation', 403);
    const closed = db.prepare(`
      UPDATE investigations SET state = 'closed', closed_date = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE id = ? AND state = 'open' RETURNING user_id
    `).get(id);
    if (closed === undefined) throw new BankError('no open investigation with this number');
    logStaff(staffId, 'investigation closed', `investigation ${id}`, closed.user_id);
  });
}
