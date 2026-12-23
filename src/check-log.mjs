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

// The debt of a loan must be exactly what its log says too, and its state must fit.
// Otherwise somebody could write "paid, 0 left" into the file, and the bank would never ask for the money again
export function checkDebt(loan) {
  const { given, back, times } = db.prepare(`
    SELECT COALESCE(SUM(CASE step WHEN 0 THEN amount END), 0) AS given, COALESCE(SUM(CASE WHEN step > 0 THEN amount - interest END), 0) AS back,
      COUNT(CASE WHEN step > 0 THEN 1 END) AS times
    FROM loan_moves WHERE loan_id = ?
  `).get(loan.id);
  if (!['active', 'paid'].includes(loan.state)) {
    if (given + back + times > 0) throw new Error(`loan ${loan.id}: it is ${loan.state}, but its log says that money moved`);
    return;
  }
  if (given !== loan.amount) throw new Error(`loan ${loan.id}: it is a loan of ${loan.amount}, but its log says ${given}`);
  if (given - back !== loan.remaining) throw new Error(`loan ${loan.id}: ${loan.remaining} are still owed, but its log says ${given - back}`);
  if (times !== loan.paid) throw new Error(`loan ${loan.id}: ${loan.paid} instalments were paid, but its log says ${times}`);
  if ((loan.state === 'paid') !== (loan.remaining === 0)) throw new Error(`loan ${loan.id}: it is ${loan.state}, but ${loan.remaining} are still owed`);
}

// Every account and every loan at once, for npm run check and the staff page. checked: how many accounts
export function checkAllAccounts() {
  const accounts = db.prepare('SELECT id, balance FROM accounts').all();
  const wrong = [];
  const look = (check) => {
    try {
      check();
    } catch (error) {
      wrong.push(error.message);
    }
  };
  for (const { id, balance } of accounts) look(() => checkLog(id, balance));
  for (const loan of db.prepare('SELECT id, amount, state, remaining, paid FROM loans').all()) look(() => checkDebt(loan));
  for (const { id } of db.prepare('SELECT DISTINCT loan_id AS id FROM loan_moves WHERE loan_id NOT IN (SELECT id FROM loans)').all()) {
    wrong.push(`loan ${id}: its log is there, but the loan is gone`);
  }
  return { checked: accounts.length, wrong };
}
