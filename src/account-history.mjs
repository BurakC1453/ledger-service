import { BankError } from './bank-error.mjs';
import { db } from './db.mjs';
import { backState } from './payment-returns.mjs';
import { reportOf } from './reports.mjs';

const PAGE_SIZE = 20;

// Newest first, 20 rows. next = send this as "before" to get the 20 older ones.
// A bookmark instead of a page number: new money can't push rows onto the next page.
// state is for withdrawals: waiting (on hold), paid or jammed.
// The other person's balance is never in here, only their name.
// Two customers can have the same name. The customer only sees the name, the bank's staff (forStaff)
// also sees the other person's user and account number, and the ATM.
// ref and category: only for money I sent to others, so I can say what it was for (spending.mjs). ref is the
// receipt number my own phone made; our own numbers would tell how busy the bank is.
// back: can I ask for this payment back, or what became of it (payment-returns.mjs). report: the same for "This wasn't me" (reports.mjs)
export function accountHistory(accountId, bookmark, forStaff = false) {
  if (bookmark !== undefined && (typeof bookmark !== 'string' || !/^[0-9]{1,15}$/.test(bookmark))) {
    throw new BankError('this bookmark is not valid');
  }
  // We ask for one row more than we show, to know if there are older ones
  const before = bookmark === undefined ? Number.MAX_SAFE_INTEGER : Number(bookmark);

  const rows = newestRows(accountId, before, PAGE_SIZE + 1);
  const shown = rows.slice(0, PAGE_SIZE);
  return {
    rows: shown.map(({ number, type, name, amount, balance, date, state, otherUser, otherAccount, atm, note, ref, category }) => (forStaff
      ? { number, type, name, otherUser, otherAccount, atm, amount, balance, date, state, note }
      : { type, name, amount, balance, date, state, note, ref, category, back: backState(accountId, ref), report: reportOf(accountId, number) })),
    next: rows.length > PAGE_SIZE ? String(shown.at(-1).number) : null,
  };
}

// Everything about the newest rows before this number. For this file and search.mjs: they decide what may be shown
export function newestRows(accountId, before, size) {
  // Each part takes only its own newest rows and stops, even if the account has a million of them.
  const newest = `AND number < :before ORDER BY number DESC LIMIT ${size}`;
  return db.prepare(`
    SELECT * FROM (
      SELECT number, type, NULL AS name, amount, balance_after AS balance, created_date AS date, state,
        NULL AS otherUser, NULL AS otherAccount, atm_id AS atm, NULL AS note, NULL AS ref, NULL AS category
      FROM entries LEFT JOIN withdrawals ON entry_id = entries.id WHERE account_id = :accountId ${newest}
    )
    UNION ALL
    SELECT * FROM (
      SELECT number, 'interest', 'Ledger Bank', amount, balance_after, created_date, NULL, NULL, NULL, NULL, NULL, NULL, NULL
      FROM interest WHERE account_id = :accountId ${newest}
    )
    UNION ALL
    SELECT * FROM (
      SELECT number, 'exchanged out', 'Ledger Bank', from_amount, from_balance_after, created_date, NULL, NULL, to_account_id, NULL, NULL, NULL, NULL
      FROM exchanges WHERE from_account_id = :accountId ${newest}
    )
    UNION ALL
    SELECT * FROM (
      SELECT number, 'exchanged in', 'Ledger Bank', to_amount, to_balance_after, created_date, NULL, NULL, from_account_id, NULL, NULL, NULL, NULL
      FROM exchanges WHERE to_account_id = :accountId ${newest}
    )
    UNION ALL
    SELECT * FROM (
      SELECT number, CASE step WHEN 0 THEN 'loan' ELSE 'loan payment' END, 'Ledger Bank', amount, balance_after, created_date, NULL, NULL, NULL, NULL, NULL, NULL, NULL
      FROM loan_moves WHERE account_id = :accountId ${newest}
    )
    UNION ALL
    SELECT * FROM (
      SELECT number, 'sent', users.name, amount, sender_balance_after, transfers.created_date, NULL,
        users.id, receiver_account_id, NULL, note, CASE WHEN users.id <> (SELECT user_id FROM accounts WHERE id = :accountId) THEN request_id END, category
      FROM transfers LEFT JOIN transfer_notes ON transfer_notes.transfer_id = transfers.id
      LEFT JOIN transfer_categories ON transfer_categories.transfer_id = transfers.id
      JOIN accounts ON accounts.id = receiver_account_id
      JOIN users ON users.id = accounts.user_id
      WHERE sender_account_id = :accountId ${newest}
    )
    UNION ALL
    SELECT * FROM (
      SELECT number, 'received', users.name, amount, receiver_balance_after, transfers.created_date, NULL,
        users.id, sender_account_id, NULL, note, NULL, NULL
      FROM transfers LEFT JOIN transfer_notes ON transfer_id = transfers.id
      JOIN accounts ON accounts.id = sender_account_id
      JOIN users ON users.id = accounts.user_id
      WHERE receiver_account_id = :accountId ${newest}
    )
    ORDER BY number DESC LIMIT ${size}
  `).all({ accountId, before });
}
