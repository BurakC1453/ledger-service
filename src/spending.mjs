import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';

const CATEGORIES = ['home', 'bills', 'food', 'transport', 'shopping', 'fun', 'other'];

// undefined, null or '' = the customer didn't choose one
export function checkCategory(category) {
  if (category === undefined || category === null || category === '') return null;
  if (!CATEGORIES.includes(category)) throw new BankError('this category does not exist');
  return category;
}

// Use it inside change(), with a new transfer to somebody else. Not chosen = the same as the last time
// for this receiver, so the rent of a standing order is "home" every month. Gives back which one it was
export function saveCategory(transferId, userId, receiverId, category) {
  const chosen = category ?? db.prepare(`
    SELECT category FROM transfer_categories JOIN transfers ON transfers.id = transfer_id JOIN accounts ON accounts.id = sender_account_id
    WHERE user_id = ? AND receiver_account_id = ? ORDER BY transfers.id DESC LIMIT 1
  `).get(userId, receiverId)?.category;
  if (chosen !== undefined) db.prepare('INSERT INTO transfer_categories (transfer_id, category) VALUES (?, ?)').run(transferId, chosen);
  return chosen ?? 'other';
}

// Change it later. ref = the receipt number of a transfer that left this account
export async function changeCategory(userId, accountId, ref, category) {
  const chosen = checkCategory(category);
  if (chosen === null || typeof ref !== 'string') throw new BankError('this category does not exist');
  await change(() => {
    const transfer = db.prepare(`
      SELECT transfers.id FROM transfers JOIN accounts AS other ON other.id = receiver_account_id
      WHERE sender_account_id = ? AND request_id = ? AND other.user_id <> ?
    `).get(accountId, ref, userId);
    if (transfer === undefined) throw new BankError('transfer not found');
    db.prepare('INSERT INTO transfer_categories (transfer_id, category) VALUES (?, ?) ON CONFLICT (transfer_id) DO UPDATE SET category = excluded.category').run(transfer.id, chosen);
  });
}

// Where the money of one month went, on the bank's own clock. Money between my own accounts wasn't spent,
// and a jammed withdrawal never happened. Cash is its own category: nobody knows what it was for.
// So are loan payments. The loan itself wasn't earned, and it isn't in here either
export function spending(userId, month = db.prepare("SELECT strftime('%Y-%m', 'now', 'localtime') AS month").get().month) {
  if (typeof month !== 'string' || !/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) throw new BankError('the month must look like 2026-12');
  const rows = db.prepare(`
    WITH mine AS (SELECT id, currency FROM accounts WHERE user_id = :userId),
    time AS (SELECT strftime('%Y-%m-%d %H:%M:%f', :first, 'utc') AS start, strftime('%Y-%m-%d %H:%M:%f', :first, '+1 month', 'utc') AS end)
    SELECT currency, category, SUM(amount) AS amount FROM (
      SELECT currency, COALESCE(category, 'other') AS category, amount
      FROM mine JOIN transfers ON sender_account_id = mine.id LEFT JOIN transfer_categories ON transfer_id = transfers.id
      WHERE receiver_account_id NOT IN (SELECT id FROM mine) AND created_date >= (SELECT start FROM time) AND created_date < (SELECT end FROM time)
      UNION ALL
      SELECT currency, 'cash', amount
      FROM mine JOIN entries ON account_id = mine.id JOIN withdrawals ON entry_id = entries.id
      WHERE state <> 'jammed' AND entries.created_date >= (SELECT start FROM time) AND entries.created_date < (SELECT end FROM time)
      UNION ALL
      SELECT currency, 'loan', amount
      FROM mine JOIN loan_moves ON account_id = mine.id
      WHERE step > 0 AND created_date >= (SELECT start FROM time) AND created_date < (SELECT end FROM time)
    ) GROUP BY currency, category ORDER BY currency <> 'TRY', currency, amount DESC
  `).all({ userId, first: `${month}-01` });
  return { month, rows };
}
