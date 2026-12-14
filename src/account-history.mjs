import { BankError } from './bank-error.mjs';
import { db } from './db.mjs';

const PAGE_SIZE = 20;

// Newest first. The other person's balance is never in here, only their name
export function accountHistory(accountId, page = 1) {
  if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000) throw new BankError('page must be 1 or more');

  return db.prepare(`
    SELECT type, name, amount, balance, date FROM (
      SELECT type, NULL AS name, amount, balance_after AS balance, created_date AS date, id
      FROM entries WHERE account_id = :accountId

      UNION ALL
      SELECT 'sent', users.username, amount, sender_balance_after, transfers.created_date, transfers.id
      FROM transfers
      JOIN accounts ON accounts.id = receiver_account_id
      JOIN users ON users.id = accounts.user_id
      WHERE sender_account_id = :accountId

      UNION ALL
      SELECT 'received', users.username, amount, receiver_balance_after, transfers.created_date, transfers.id
      FROM transfers
      JOIN accounts ON accounts.id = sender_account_id
      JOIN users ON users.id = accounts.user_id
      WHERE receiver_account_id = :accountId
    )
    ORDER BY date DESC, id DESC
    LIMIT :size OFFSET :skip
  `).all({ accountId, size: PAGE_SIZE, skip: (page - 1) * PAGE_SIZE });
}
