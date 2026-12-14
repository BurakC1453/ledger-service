import { needsApproval } from './approval.mjs';
import { BankError } from './bank-error.mjs';
import { checkLog, nextNumber } from './check-log.mjs';
import { change, db } from './db.mjs';
import { countTry, tooManyTries } from './limits.mjs';
import { checkRequestId } from './receipt.mjs';

const WRONG_RECEIVERS_PER_MINUTE = 10;

// The same message again (a double tap, or an old message sent later): the first answer again
function findRepeat(senderId, receiverId, amount, requestId) {
  const repeat = db.prepare(`
    SELECT receiver_account_id, amount, sender_balance_after FROM transfers
    WHERE sender_account_id = ? AND request_id = ?
  `).get(senderId, requestId);
  if (repeat === undefined) return undefined;
  if (repeat.receiver_account_id !== receiverId || repeat.amount !== amount) {
    throw new BankError('this receipt number belongs to something else');
  }
  return repeat.sender_balance_after;
}

// checkApproval: checks the password the customer typed. Not given = the customer didn't type one
export async function transfer(userId, senderId, receiverId, amount, shownBalance, requestId, checkApproval) {
  checkRequestId(requestId);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new BankError('amount must be a whole number above 0');
  }
  if (!Number.isSafeInteger(senderId) || !Number.isSafeInteger(receiverId)) throw new BankError('account not found');
  if (senderId === receiverId) throw new BankError('sender and receiver must be different');

  // Before the password: an error must mean "nothing happened", even if the password is wrong the second time
  const earlier = findRepeat(senderId, receiverId, amount, requestId);
  if (earlier !== undefined) return earlier;
  if (checkApproval !== undefined) await checkApproval();
  const approved = checkApproval !== undefined;

  return change(() => {
    // Again, now that the door is locked: another server may have just handled the same message
    const firstAnswer = findRepeat(senderId, receiverId, amount, requestId);
    if (firstAnswer !== undefined) return firstAnswer;

    const find = db.prepare(`
      SELECT accounts.user_id, accounts.balance, accounts.status, accounts.currency, users.status AS user_status
      FROM accounts JOIN users ON users.id = accounts.user_id WHERE accounts.id = ?
    `);

    // First everything about the sender, so nobody learns about other accounts without having the money
    const sender = find.get(senderId);
    if (sender === undefined) throw new BankError('account not found');
    if (sender.status !== 'active') throw new BankError('account is closed');
    // Before-check: the sender's screen must show the real balance (stops double taps)
    if (sender.balance !== shownBalance) throw new BankError('your balance has changed, please check it and try again');
    if (sender.balance < amount) throw new BankError('not enough balance');

    const receiver = find.get(receiverId);
    const toMyself = receiver !== undefined && receiver.user_id === userId;
    if (!approved && !toMyself && needsApproval(userId, sender.currency, amount)) {
      throw new BankError('please type your password to approve this transfer', 403);
    }

    // One answer for every problem with the receiver. After 10 wrong receivers in a minute the right
    // ones are refused too, or a thief could still find out which account numbers exist
    const wrongReceivers = `wrong receiver ${userId}`;
    if (tooManyTries(wrongReceivers, WRONG_RECEIVERS_PER_MINUTE)) {
      throw new BankError('too many wrong receivers, please wait a minute', 429);
    }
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
      INSERT INTO transfers (number, sender_account_id, receiver_account_id, request_id, amount, approved,
        sender_balance_before, sender_balance_after, receiver_balance_before, receiver_balance_after)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(nextNumber(), senderId, receiverId, requestId, amount, approved ? 1 : 0, sender.balance, senderAfter, receiver.balance, receiverAfter);

    // After-check: read both balances again and compare each one
    if (find.get(senderId).balance !== senderAfter) throw new Error('sender balance is wrong');
    if (find.get(receiverId).balance !== receiverAfter) throw new Error('receiver balance is wrong');
    return senderAfter;
  });
}
