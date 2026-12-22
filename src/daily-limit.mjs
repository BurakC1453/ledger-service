import { goneIn24Hours } from './approval.mjs';
import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';

const CURRENCIES = ['TRY', 'USD', 'EUR'];
const findLimit = (userId, currency) => db.prepare('SELECT amount FROM daily_limits WHERE user_id = ? AND currency = ?').get(userId, currency)?.amount ?? null;

// Use it inside change(), before money goes to somebody else or out of an ATM. Typing the password for a transfer
// doesn't get around it: the limit has to be raised first, on purpose
export function checkDailyLimit(userId, currency, amount) {
  const limit = findLimit(userId, currency);
  if (limit !== null && goneIn24Hours(userId, currency) + amount > limit) throw new BankError('this is more than your own daily limit');
}

const isLooser = (old, next) => old !== null && (next === null || next > old);

// amount: null = no limit. A lower limit works at once. A higher one (or none) needs the password, or a thief would just raise it
export async function setLimit(userId, currency, amount, checkApproval) {
  if (!CURRENCIES.includes(currency)) throw new BankError('currency must be TRY, USD or EUR');
  if (amount !== null && (!Number.isSafeInteger(amount) || amount <= 0)) throw new BankError('amount must be a whole number above 0');
  if (checkApproval !== undefined) await checkApproval();

  await change(() => {
    if (checkApproval === undefined && isLooser(findLimit(userId, currency), amount)) {
      throw new BankError('please type your password to raise the limit', 403);
    }
    if (amount === null) db.prepare('DELETE FROM daily_limits WHERE user_id = ? AND currency = ?').run(userId, currency);
    else db.prepare('INSERT INTO daily_limits (user_id, currency, amount) VALUES (?, ?, ?) ON CONFLICT (user_id, currency) DO UPDATE SET amount = excluded.amount').run(userId, currency, amount);
  });
}

// Every currency I have an account in: the limit, and how much is gone already
export function listLimits(userId) {
  return CURRENCIES.filter((currency) => db.prepare("SELECT 1 FROM accounts WHERE user_id = ? AND currency = ? AND status = 'active'").get(userId, currency) !== undefined)
    .map((currency) => ({ currency, limit: findLimit(userId, currency), gone: goneIn24Hours(userId, currency) }));
}
