import { BankError } from './bank-error.mjs';
import { checkLog, nextNumber } from './check-log.mjs';
import { change, db } from './db.mjs';
import { countTry, tooManyTries } from './limits.mjs';
import { checkRequestId } from './receipt.mjs';

const WRONG_RECEIVERS_PER_MINUTE = 10;

export async function transfer(userId, senderId, receiverId, amount, shownBalance, requestId) {
  checkRequestId(requestId);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new BankError('amount must be a whole number above 0');
  }
  if (!Number.isSafeInteger(senderId) || !Number.isSafeInteger(receiverId)) throw new BankError('account not found');
  if (senderId === receiverId) throw new BankError('sender and receiver must be different');

  return change(() => {
    // The same message again (a double tap, or an old message sent later): give the first answer again
    const repeat = db.prepare(`
      SELECT receiver_account_id, amount, sender_balance_after FROM transfers
      WHERE sender_account_id = ? AND request_id = ?
    `).get(senderId, requestId);
    if (repeat !== undefined) {
      if (repeat.receiver_account_id !== receiverId || repeat.amount !== amount) {
        throw new BankError('this receipt number belongs to something else');
      }
      return repeat.sender_balance_after;
    }

    const find = db.prepare(`
      SELECT accounts.balance, accounts.status, accounts.currency, users.status AS user_status
      FROM accounts JOIN users ON users.id = accounts.user_id WHERE accounts.id = ?
    `);

    // First everything about the sender, so nobody learns about other accounts without having the money
    const sender = find.get(senderId);
    if (sender === undefined) throw new BankError('account not found');
    if (sender.status !== 'active') throw new BankError('account is closed');
    // Before-check: the sender's screen must show the real balance (stops double taps)
    if (sender.balance !== shownBalance) throw new BankError('your balance has changed, please check it and try again');
    if (sender.balance < amount) throw new BankError('not enough balance');

    // One answer for every problem with the receiver. After 10 wrong receivers in a minute the right
    // ones are refused too, or a thief could still find out which account numbers exist
    const wrongReceivers = `wrong receiver ${userId}`;
    if (tooManyTries(wrongReceivers, WRONG_RECEIVERS_PER_MINUTE)) {
      throw new BankError('too many wrong receivers, please wait a minute', 429);
    }
    const receiver = find.get(receiverId);
    if (receiver === undefined || receiver.status !== 'active' || receiver.user_status !== 'active'
      || receiver.currency !== sender.currency) {
      countTry(wrongReceivers);
      // Given back, not thrown: the counted try has to be saved
      return new BankError("this receiver can't get this money, please check the account number and the currency");
    }

    checkLog(senderId, sender.balance);
    checkLog(receiverId, receiver.balance);

    // Phase 1 and phase 2
    const senderAfter = sender.balance - amount;
    const receiverAfter = receiver.balance + amount;
    if (!Number.isSafeInteger(receiverAfter)) throw new BankError('the balance would be too high');
    const update = db.prepare('UPDATE accounts SET balance = ? WHERE id = ?');
    update.run(senderAfter, senderId);
    update.run(receiverAfter, receiverId);

    // The log
    db.prepare(`
      INSERT INTO transfers (number, sender_account_id, receiver_account_id, request_id, amount,
        sender_balance_before, sender_balance_after, receiver_balance_before, receiver_balance_after)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(nextNumber(), senderId, receiverId, requestId, amount, sender.balance, senderAfter, receiver.balance, receiverAfter);

    // After-check: read both balances again and compare each one
    if (find.get(senderId).balance !== senderAfter) throw new Error('sender balance is wrong');
    if (find.get(receiverId).balance !== receiverAfter) throw new Error('receiver balance is wrong');
    return senderAfter;
  });
}
