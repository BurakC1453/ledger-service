import { needsApproval } from './approval.mjs';
import { findRepeat } from './atm.mjs';
import { BankError } from './bank-error.mjs';
import { checkLog, nextNumber } from './check-log.mjs';
import { checkDailyLimit } from './daily-limit.mjs';
import { warnBudget } from './budgets.mjs';
import { change, db } from './db.mjs';
import { checkNotFrozen } from './freeze.mjs';
import { checkNoReset } from './password-reset.mjs';
import { checkNotSavings } from './savings.mjs';
import { checkNotTerm } from './term-deposits.mjs';

// approved: the customer typed the password at the ATM (server.mjs checked it)
export async function withdraw(userId, accountId, amount, atmId, requestId, approved) {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new BankError('amount must be a whole number above 0');
  }

  return change(() => {
    // Check again now that the door is locked: the same message may have just been handled by another server
    const firstAnswer = findRepeat(atmId, requestId, 'withdrawal', accountId, amount);
    if (firstAnswer !== undefined) return firstAnswer;

    const account = db.prepare('SELECT balance, status, currency FROM accounts WHERE id = ?').get(accountId);
    if (account === undefined) throw new BankError('account not found');
    if (account.status !== 'active') throw new BankError('account is closed');
    checkNotTerm(accountId);
    checkNotFrozen(accountId);
    checkNotSavings(accountId);
    checkNoReset(userId);
    checkDailyLimit(userId, account.currency, amount);
    // A thief with the phone could walk to an ATM instead of sending money: the same limit here
    if (!approved && needsApproval(userId, account.currency, amount)) {
      throw new BankError('please type your password to approve this withdrawal', 403);
    }
    if (account.balance < amount) throw new BankError('not enough balance');
    checkLog(accountId, account.balance);

    const newBalance = account.balance - amount;
    db.prepare('UPDATE accounts SET balance = ? WHERE id = ?').run(newBalance, accountId);
    const { lastInsertRowid } = db.prepare(`
      INSERT INTO entries (number, account_id, atm_id, request_id, type, approved, amount, balance_before, balance_after)
      VALUES (?, ?, ?, ?, 'withdrawal', ?, ?, ?, ?)
    `).run(nextNumber(), accountId, atmId, requestId, approved ? 1 : 0, amount, account.balance, newBalance);
    // The money is on hold until we know if the cash came out, see withdrawal-result.mjs
    db.prepare('INSERT INTO withdrawals (entry_id) VALUES (?)').run(lastInsertRowid);
    warnBudget(userId, 'cash', accountId, account.currency, amount);
    return newBalance;
  });
}
