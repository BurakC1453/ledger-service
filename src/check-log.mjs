import { db } from './db.mjs';

// Every movement of money gets the next number, deposits, withdrawals, transfers, interest, exchanges and loans in one line.
// The clock can't do this: two movements can happen in the same millisecond. Use it inside change()
export function nextNumber() {
  return db.prepare(`
    SELECT 1 + MAX(
      (SELECT COALESCE(MAX(number), 0) FROM entries),
      (SELECT COALESCE(MAX(number), 0) FROM transfers),
      (SELECT COALESCE(MAX(number), 0) FROM interest),
      (SELECT COALESCE(MAX(number), 0) FROM exchanges),
      (SELECT COALESCE(MAX(number), 0) FROM loan_moves)
    ) AS number
  `).get().number;
}

// Adds up everything that ever happened on the account. It must be exactly the balance.
// If not, somebody changed the database behind our back, and this account must not move money
export function checkLog(accountId, balance) {
  const { total } = db.prepare(`
    SELECT
      (SELECT COALESCE(SUM(CASE type WHEN 'withdrawal' THEN -amount ELSE amount END), 0) FROM entries WHERE account_id = :id)
      + (SELECT COALESCE(SUM(amount), 0) FROM transfers WHERE receiver_account_id = :id)
      + (SELECT COALESCE(SUM(amount), 0) FROM interest WHERE account_id = :id)
      + (SELECT COALESCE(SUM(to_amount), 0) FROM exchanges WHERE to_account_id = :id)
      - (SELECT COALESCE(SUM(from_amount), 0) FROM exchanges WHERE from_account_id = :id)
      + (SELECT COALESCE(SUM(CASE step WHEN 0 THEN amount ELSE -amount END), 0) FROM loan_moves WHERE account_id = :id)
      - (SELECT COALESCE(SUM(amount), 0) FROM transfers WHERE sender_account_id = :id) AS total
  `).get({ id: accountId });
  if (total !== balance) throw new Error(`account ${accountId}: the balance is ${balance}, but its log says ${total}`);
}

// Every account at once, for npm run check and the staff page
export function checkAllAccounts() {
  const accounts = db.prepare('SELECT id, balance FROM accounts').all();
  const wrong = [];
  for (const { id, balance } of accounts) {
    try {
      checkLog(id, balance);
    } catch (error) {
      wrong.push(error.message);
    }
  }
  return { checked: accounts.length, wrong };
}
