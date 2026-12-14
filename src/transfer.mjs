import { BankError } from './bank-error.mjs';
import { db } from './db.mjs';
import { checkRequestId } from './receipt.mjs';

export function transfer(senderId, receiverId, amount, shownBalance, requestId) {
  checkRequestId(requestId);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new BankError('amount must be a whole number above 0');
  }
  if (!Number.isSafeInteger(senderId) || !Number.isSafeInteger(receiverId)) throw new BankError('account not found');
  if (senderId === receiverId) throw new BankError('sender and receiver must be different');

  db.exec('BEGIN IMMEDIATE');
  try {
    // The same message again (a double tap, or an old message sent later): give the first answer again
    const repeat = db.prepare(`
      SELECT receiver_account_id, amount, sender_balance_after FROM transfers
      WHERE sender_account_id = ? AND request_id = ?
    `).get(senderId, requestId);
    if (repeat !== undefined) {
      if (repeat.receiver_account_id !== receiverId || repeat.amount !== amount) {
        throw new BankError('this receipt number belongs to something else');
      }
      db.exec('COMMIT');
      return repeat.sender_balance_after;
    }

    // Get ready: check both accounts
    const find = db.prepare(`
      SELECT accounts.balance, accounts.status, accounts.currency, users.status AS user_status
      FROM accounts JOIN users ON users.id = accounts.user_id WHERE accounts.id = ?
    `);
    const sender = find.get(senderId);
    const receiver = find.get(receiverId);
    if (sender === undefined || receiver === undefined) throw new BankError('account not found');
    if (sender.status !== 'active' || receiver.status !== 'active') throw new BankError('account is closed');
    if (receiver.user_status !== 'active') throw new BankError('account is closed');
    if (sender.currency !== receiver.currency) throw new BankError('accounts have different currencies');
    // Before-check: the sender's screen must show the real balance (stops double taps)
    if (sender.balance !== shownBalance) throw new BankError('your balance has changed, please check it and try again');
    if (sender.balance < amount) throw new BankError('not enough balance');

    // Phase 1 and phase 2
    const senderAfter = sender.balance - amount;
    const receiverAfter = receiver.balance + amount;
    if (!Number.isSafeInteger(receiverAfter)) throw new BankError('the balance would be too high');
    const update = db.prepare('UPDATE accounts SET balance = ? WHERE id = ?');
    update.run(senderAfter, senderId);
    update.run(receiverAfter, receiverId);

    // The log
    db.prepare(`
      INSERT INTO transfers (sender_account_id, receiver_account_id, request_id, amount,
        sender_balance_before, sender_balance_after, receiver_balance_before, receiver_balance_after)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(senderId, receiverId, requestId, amount, sender.balance, senderAfter, receiver.balance, receiverAfter);

    // After-check: read both balances again and compare each one
    if (find.get(senderId).balance !== senderAfter) throw new Error('sender balance is wrong');
    if (find.get(receiverId).balance !== receiverAfter) throw new Error('receiver balance is wrong');

    db.exec('COMMIT');
    return senderAfter;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
