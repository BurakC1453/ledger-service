import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';
import { createRequest, STATUS } from './money-requests.mjs';
import { checkRequestId } from './receipt.mjs';

// "I sent it to the wrong person." Money that arrived is never taken back by force: the receiver is asked, and decides.
// It is a normal money request with all its rules, and this file only remembers which payment it is about

const DAYS = 30;

// The payment, if it is one that can be asked back. ref: the receipt number of my own device, like in transfer-receipt.mjs.
// Not a payment that answered a request ("request:12"), or two people could ask each other for ever, and not a bill
const find = (accountId, ref) => (typeof ref !== 'string' ? undefined : db.prepare(`
  SELECT transfers.id, receiver_account_id AS payerId, amount, note, transfers.created_date > datetime('now', '-${DAYS} days') AS in_time
  FROM transfers JOIN accounts AS mine ON mine.id = sender_account_id JOIN accounts AS theirs ON theirs.id = receiver_account_id
  LEFT JOIN transfer_notes ON transfer_id = transfers.id
  WHERE sender_account_id = ? AND request_id = ? AND mine.user_id <> theirs.user_id
    AND request_id NOT GLOB 'request:*' AND receiver_account_id NOT IN (SELECT account_id FROM companies)
`).get(accountId, ref));

export async function askBack(userId, accountId, { ref, requestId }) {
  checkRequestId(requestId);
  return change(() => {
    const payment = find(accountId, ref);
    if (payment === undefined) throw new BankError("this payment can't be asked back");
    const asked = db.prepare('SELECT money_requests.id, money_requests.request_id AS number FROM payment_returns JOIN money_requests ON money_requests.id = payment_returns.request_id WHERE transfer_id = ?').get(payment.id);
    if (asked?.number === requestId) return asked.id; // the same message again
    if (asked !== undefined) throw new BankError('you already asked for this payment once', 409);
    if (!payment.in_time) throw new BankError(`a payment can be asked back for ${DAYS} days`);

    const note = payment.note === null ? null : [...`back: ${payment.note}`].slice(0, 60).join('').trim();
    const { id, isNew } = createRequest(userId, { receiverId: accountId, payerId: payment.payerId, amount: payment.amount, text: note, requestId, type: 'asked back' });
    if (!isNew) throw new BankError('this receipt number belongs to something else');
    db.prepare('INSERT INTO payment_returns (request_id, transfer_id) VALUES (?, ?)').run(id, payment.id);
    return id;
  });
}

// For the history: 'can' = there may be a button, null = there is none, otherwise what became of it
const STATES = { waiting: 'asked', paid: 'given back', refused: 'kept', cancelled: 'cancelled', 'no answer': 'no answer' };
export function backState(accountId, ref) {
  const payment = find(accountId, ref);
  if (payment === undefined) return null;
  const asked = db.prepare(`SELECT ${STATUS} AS status FROM payment_returns JOIN money_requests ON money_requests.id = payment_returns.request_id WHERE transfer_id = ?`).get(payment.id);
  if (asked !== undefined) return STATES[asked.status];
  return payment.in_time ? 'can' : null;
}
