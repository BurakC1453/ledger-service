import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';
import { checkText } from './notes.mjs';
import { makeSavings } from './savings.mjs';

const CURRENCIES = ['TRY', 'USD', 'EUR'];
const MAX_ACCOUNTS = 10;

// savings: true = an account with interest, at most one per currency
export async function openAccount(userId, currency, savings = false) {
  if (!CURRENCIES.includes(currency)) throw new BankError('currency must be TRY, USD or EUR');
  if (typeof savings !== 'boolean') throw new BankError('savings must be true or false');

  // Counting and opening must happen together, or two servers could both count 9
  return change(() => {
    const user = db.prepare('SELECT status FROM users WHERE id = ?').get(userId);
    if (user === undefined) throw new BankError('user not found');
    if (user.status !== 'active') throw new BankError('this user is closed');

    // Time deposits have their own limit (term-deposits.mjs)
    const { count } = db.prepare('SELECT COUNT(*) AS count FROM accounts WHERE user_id = ? AND id NOT IN (SELECT account_id FROM term_deposits)').get(userId);
    if (count >= MAX_ACCOUNTS) throw new BankError(`you can have at most ${MAX_ACCOUNTS} accounts`);

    const accountId = db.prepare('INSERT INTO accounts (user_id, currency) VALUES (?, ?)').run(userId, currency).lastInsertRowid;
    if (savings) makeSavings(userId, accountId, currency);
    return accountId;
  });
}

// What the customer calls this account. '' = no name again
export async function nameAccount(accountId, name) {
  const text = checkText(name, 'name', 30);
  await change(() => (text === null
    ? db.prepare('DELETE FROM account_names WHERE account_id = ?').run(accountId)
    : db.prepare('INSERT INTO account_names (account_id, name) VALUES (?, ?) ON CONFLICT (account_id) DO UPDATE SET name = excluded.name').run(accountId, text)));
}

// How much the customer wants to have on this account one day. null = no goal any more
export async function setGoal(accountId, amount) {
  if (amount !== null && (!Number.isSafeInteger(amount) || amount <= 0)) throw new BankError('amount must be a whole number above 0');
  await change(() => {
    if (db.prepare('SELECT status FROM accounts WHERE id = ?').get(accountId).status !== 'active') throw new BankError('account is closed');
    if (amount === null) db.prepare('DELETE FROM savings_goals WHERE account_id = ?').run(accountId);
    else db.prepare('INSERT INTO savings_goals (account_id, amount) VALUES (?, ?) ON CONFLICT (account_id) DO UPDATE SET amount = excluded.amount').run(accountId, amount);
  });
}
