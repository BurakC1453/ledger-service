import { BankError } from './bank-error.mjs';
import { db } from './db.mjs';

const MAX_DAYS = 366;
const MAX_ROWS = 1000;

// "2026-12-22", and a day that really exists (not February 30)
export function checkDay(day) {
  if (typeof day !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(day)
    || db.prepare('SELECT date(julianday(?)) AS day').get(day).day !== day) {
    throw new BankError('please choose a start and an end day');
  }
}

// Everything on one account from one day to another (both included), oldest first, like a bank's paper statement:
// balance at the start + in - out = balance at the end. The days are days on the bank's own clock
export function statement(accountId, from, to) {
  checkDay(from);
  checkDay(to);
  const { days } = db.prepare('SELECT julianday(?) - julianday(?) AS days').get(to, from);
  if (days < 0) throw new BankError('the start day must be before the end day');
  if (days >= MAX_DAYS) throw new BankError('a statement can be at most one year long');
  const { start, end } = db.prepare(`
    SELECT strftime('%Y-%m-%d %H:%M:%f', :from, 'utc') AS start, strftime('%Y-%m-%d %H:%M:%f', :to, '+1 day', 'utc') AS end
  `).get({ from, to });

  const log = `
    SELECT number, type, NULL AS name, amount, balance_after AS balance, created_date AS date, state, NULL AS note
    FROM entries LEFT JOIN withdrawals ON entry_id = entries.id WHERE account_id = :accountId
    UNION ALL
    SELECT number, 'interest', 'Ledger Bank', amount, balance_after, created_date, NULL, NULL FROM interest WHERE account_id = :accountId
    UNION ALL
    SELECT number, 'exchanged out', 'Ledger Bank', from_amount, from_balance_after, created_date, NULL, NULL FROM exchanges WHERE from_account_id = :accountId
    UNION ALL
    SELECT number, 'exchanged in', 'Ledger Bank', to_amount, to_balance_after, created_date, NULL, NULL FROM exchanges WHERE to_account_id = :accountId
    UNION ALL
    SELECT number, CASE step WHEN 0 THEN 'loan' ELSE 'loan payment' END, 'Ledger Bank', amount, balance_after, created_date, NULL, NULL FROM loan_moves WHERE account_id = :accountId
    UNION ALL
    SELECT number, 'sent', users.name, amount, sender_balance_after, transfers.created_date, NULL, note
    FROM transfers LEFT JOIN transfer_notes ON transfer_id = transfers.id JOIN accounts ON accounts.id = receiver_account_id JOIN users ON users.id = accounts.user_id
    WHERE sender_account_id = :accountId
    UNION ALL
    SELECT number, 'received', users.name, amount, receiver_balance_after, transfers.created_date, NULL, note
    FROM transfers LEFT JOIN transfer_notes ON transfer_id = transfers.id JOIN accounts ON accounts.id = sender_account_id JOIN users ON users.id = accounts.user_id
    WHERE receiver_account_id = :accountId`;
  const rows = db.prepare(`SELECT * FROM (${log}) WHERE date >= :start AND date < :end ORDER BY number LIMIT ${MAX_ROWS + 1}`)
    .all({ accountId, start, end });
  // Never a statement with rows quietly missing
  if (rows.length > MAX_ROWS) throw new BankError(`more than ${MAX_ROWS} movements, please choose fewer days`);

  const before = db.prepare(`SELECT balance FROM (${log}) WHERE date < :start ORDER BY number DESC LIMIT 1`).get({ accountId, start });
  const opening = before?.balance ?? 0;
  let moneyIn = 0;
  let moneyOut = 0;
  for (const { type, amount } of rows) {
    if (['sent', 'withdrawal', 'exchanged out', 'loan payment'].includes(type)) moneyOut += amount;
    else moneyIn += amount;
  }
  const closing = opening + moneyIn - moneyOut;
  if (rows.length > 0 && rows.at(-1).balance !== closing) throw new Error(`the statement of account ${accountId} doesn't add up`);
  return { from, to, opening, moneyIn, moneyOut, closing, rows: rows.map(({ number, ...row }) => row) };
}
