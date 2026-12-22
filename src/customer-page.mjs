import { BankError } from './bank-error.mjs';
import { db } from './db.mjs';
import { tooManyGuesses } from './login.mjs';

// Everything about one customer on one page, for the staff. Looking at it is saved in the staff log (server.mjs)
export function customerPage(userId) {
  const user = db.prepare(`
    SELECT id, username, name, status, created_date AS since,
      EXISTS (SELECT 1 FROM password_resets WHERE user_id = users.id AND changed = 0) AS newPassword,
      EXISTS (SELECT 1 FROM wrong_logins WHERE user_id = users.id AND locked_until > datetime('now')) AS locked,
      (SELECT COUNT(*) FROM standing_orders WHERE user_id = users.id AND status = 'active') AS orders,
      (SELECT COUNT(*) FROM investigations WHERE user_id = users.id AND state = 'open') AS investigations
    FROM users WHERE id = ? AND role = 'customer'
  `).get(userId);
  if (user === undefined) throw new BankError('customer not found');
  return {
    ...user,
    newPassword: user.newPassword === 1,
    locked: user.locked === 1,
    guessed: tooManyGuesses(userId), // only places they know can log in
    // null = nobody waits for an answer
    waitsSince: db.prepare(`
      SELECT MIN(created_date) AS date FROM messages WHERE user_id = :userId AND staff_id IS NULL
        AND id > (SELECT COALESCE(MAX(id), 0) FROM messages WHERE user_id = :userId AND staff_id IS NOT NULL)
    `).get({ userId }).date,
    accounts: db.prepare(`
      SELECT id, currency, balance, created_date AS since, CASE WHEN id IN (SELECT account_id FROM frozen_accounts) AND status = 'active' THEN 'frozen' ELSE status END AS status,
        id IN (SELECT account_id FROM savings_accounts) AS savings, id IN (SELECT account_id FROM term_deposits) AS term,
        id IN (SELECT account_id FROM companies WHERE status = 'active') AS company
      FROM accounts WHERE user_id = ? ORDER BY id
    `).all(userId).map((account) => ({ ...account, savings: account.savings === 1, term: account.term === 1, company: account.company === 1 })),
    loans: db.prepare(`
      SELECT id, account_id AS accountId, amount, months, instalment, state, remaining, paid, late, created_date AS date FROM loans WHERE user_id = ? ORDER BY id DESC LIMIT 20
    `).all(userId).map((loan) => ({ ...loan, late: loan.late === 1 })),
  };
}
