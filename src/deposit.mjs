import { findRepeat } from './atm.mjs';
import { BankError } from './bank-error.mjs';
import { db } from './db.mjs';

export function deposit(accountId, amount, atmId, requestId) {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new BankError('amount must be a whole number above 0');
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    // Check again now that the door is locked: the same message may have just been handled by another server
    const firstAnswer = findRepeat(atmId, requestId, 'deposit', accountId, amount);
    if (firstAnswer !== undefined) {
      db.exec('COMMIT');
      return firstAnswer;
    }

    const account = db.prepare('SELECT balance, status FROM accounts WHERE id = ?').get(accountId);
    if (account === undefined) throw new BankError('account not found');
    if (account.status !== 'active') throw new BankError('account is closed');

    const newBalance = account.balance + amount;
    if (!Number.isSafeInteger(newBalance)) throw new BankError('the balance would be too high');
    db.prepare('UPDATE accounts SET balance = ? WHERE id = ?').run(newBalance, accountId);
    db.prepare(`
      INSERT INTO entries (account_id, atm_id, request_id, type, amount, balance_before, balance_after)
      VALUES (?, ?, ?, 'deposit', ?, ?, ?)
    `).run(accountId, atmId, requestId, amount, account.balance, newBalance);

    db.exec('COMMIT');
    return newBalance;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
