import { BankError } from './bank-error.mjs';
import { db } from './db.mjs';

// The paper that says "I paid you". Only for the sender and only for money to somebody else, like ref in the history.
// ref: the receipt number the sender's own device made. The bank's own numbers stay out, they would tell how busy it is
export function transferReceipt(userId, accountId, ref) {
  const receipt = typeof ref !== 'string' ? undefined : db.prepare(`
    SELECT request_id AS ref, transfers.created_date AS date, transfers.amount, mine.currency, note,
      sender_account_id AS fromAccount, me.name AS fromName, receiver_account_id AS toAccount, them.name AS toName
    FROM transfers JOIN accounts AS mine ON mine.id = sender_account_id JOIN users AS me ON me.id = mine.user_id
    JOIN accounts AS theirs ON theirs.id = receiver_account_id JOIN users AS them ON them.id = theirs.user_id
    LEFT JOIN transfer_notes ON transfer_id = transfers.id
    WHERE sender_account_id = ? AND request_id = ? AND me.id = ? AND them.id <> me.id
  `).get(accountId, ref, userId);
  if (receipt === undefined) throw new BankError('transfer not found');
  return receipt;
}
