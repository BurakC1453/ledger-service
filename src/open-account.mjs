import { BankError } from './bank-error.mjs';
import { db } from './db.mjs';

const CURRENCIES = ['TRY', 'USD', 'EUR'];

export function openAccount(userId, currency) {
  if (!CURRENCIES.includes(currency)) throw new BankError('currency must be TRY, USD or EUR');

  const user = db.prepare('SELECT status FROM users WHERE id = ?').get(userId);
  if (user === undefined) throw new BankError('user not found');
  if (user.status !== 'active') throw new BankError('this user is closed');

  const result = db.prepare('INSERT INTO accounts (user_id, currency) VALUES (?, ?)').run(userId, currency);
  return result.lastInsertRowid;
}
