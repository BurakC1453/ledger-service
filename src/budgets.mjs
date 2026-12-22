import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';
import { notify } from './notifications.mjs';
import { checkCategory, spending } from './spending.mjs';

// "At most 2000 lira for food every month". It never stops a payment, it only tells the customer:
// somebody at the till must not stand there without money because of a plan. In lira only.
// The limit that really stops money is in daily-limit.mjs
export async function setBudget(userId, category, amount) {
  if (category !== 'cash' && checkCategory(category) === null) throw new BankError('this category does not exist');
  if (amount !== null && (!Number.isSafeInteger(amount) || amount <= 0)) throw new BankError('amount must be a whole number above 0');
  await change(() => (amount === null
    ? db.prepare('DELETE FROM budgets WHERE user_id = ? AND category = ?').run(userId, category)
    : db.prepare('INSERT INTO budgets (user_id, category, amount) VALUES (?, ?, ?) ON CONFLICT (user_id, category) DO UPDATE SET amount = excluded.amount').run(userId, category, amount)));
}

export function listBudgets(userId) {
  return db.prepare('SELECT category, amount FROM budgets WHERE user_id = ? ORDER BY category').all(userId);
}

// Use it inside change(), right after the money left. Tells the customer once: with the payment that goes over it
export function warnBudget(userId, category, accountId, currency, amount) {
  if (currency !== 'TRY') return;
  const budget = db.prepare('SELECT amount FROM budgets WHERE user_id = ? AND category = ?').get(userId, category)?.amount;
  if (budget === undefined) return;
  const spent = spending(userId).rows.find((row) => row.currency === 'TRY' && row.category === category)?.amount ?? 0;
  if (spent > budget && spent - amount <= budget) notify(userId, 'budget', { accountId, amount: budget, note: category });
}
