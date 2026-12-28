import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';
import { checkText } from './notes.mjs';
import { notify } from './notifications.mjs';
import { checkRequestId } from './receipt.mjs';
import { checkNotTerm, isTerm } from './term-deposits.mjs';
import { moveMoney } from './transfer.mjs';

const PER_DAY = 10; // so nobody can flood people with requests
const DAYS = 14; // after that it can't be paid any more
const NOT_FOUND = 'this request does not exist any more';
const inTime = `money_requests.created_date > datetime('now', '-${DAYS} days')`;

// How a request stands, for whoever asked
export const STATUS = `CASE WHEN money_requests.status = 'waiting' AND NOT ${inTime} THEN 'no answer' ELSE money_requests.status END`;

// "Please send me 150." The one who asks NEVER learns if the account exists: a wrong number gets
// the same answer and the same place in their list. Otherwise anybody could try out all the numbers for free
export async function askForMoney(userId, { receiverId, payerId, amount, note, requestId }) {
  checkRequestId(requestId);
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new BankError('amount must be a whole number above 0');
  if (!Number.isSafeInteger(payerId) || payerId <= 0) throw new BankError('please check the account number');
  const text = checkText(note, 'note', 60);
  return change(() => createRequest(userId, { receiverId, payerId, amount, text, requestId }).id);
}

// The request itself, for askForMoney and payment-returns.mjs. Use it inside change(). isNew: false = the same message again.
// type: what the one who is asked reads
export function createRequest(userId, { receiverId, payerId, amount, text, requestId, type = 'asked' }) {
  const repeat = db.prepare('SELECT id, receiver_account_id, payer_account_id, amount FROM money_requests WHERE user_id = ? AND request_id = ?').get(userId, requestId);
  if (repeat !== undefined) {
    if (repeat.receiver_account_id !== receiverId || repeat.payer_account_id !== payerId || repeat.amount !== amount) throw new BankError('this receipt number belongs to something else');
    return { id: repeat.id, isNew: false };
  }
  const mine = db.prepare('SELECT currency, accounts.status, name FROM accounts JOIN users ON users.id = user_id WHERE accounts.id = ?').get(receiverId);
  if (mine.status !== 'active') throw new BankError('account is closed');
  checkNotTerm(receiverId);
  const payer = db.prepare(`
    SELECT user_id, accounts.status, currency, users.status AS user_status FROM accounts JOIN users ON users.id = user_id WHERE accounts.id = ?
  `).get(payerId);
  if (payer?.user_id === userId) throw new BankError('this is your own account');

  const { today, open } = db.prepare(`
    SELECT COALESCE(SUM(created_date > datetime('now', '-1 day')), 0) AS today,
      COALESCE(SUM(payer_account_id = ? AND status = 'waiting' AND ${inTime}), 0) AS open
    FROM money_requests WHERE user_id = ?
  `).get(payerId, userId);
  if (open > 0) throw new BankError('you already asked this account, please wait for the answer');
  if (today >= PER_DAY) throw new BankError(`you can ask at most ${PER_DAY} times in 24 hours`);

  const reaches = payer !== undefined && payer.status === 'active' && payer.user_status === 'active' && payer.currency === mine.currency && !isTerm(payerId);
  const { lastInsertRowid } = db.prepare(`
    INSERT INTO money_requests (user_id, request_id, receiver_account_id, payer_account_id, reaches, amount, note) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(userId, requestId, receiverId, payerId, reaches ? 1 : 0, amount, text);
  if (reaches) notify(payer.user_id, type, { accountId: payerId, amount, name: mine.name, note: text });
  return { id: lastInsertRowid, isNew: true };
}

// A request somebody sent to one of my accounts. Somebody else's looks like it doesn't exist
function findForMe(userId, id) {
  const request = db.prepare(`
    SELECT money_requests.*, ${inTime} AS in_time FROM money_requests JOIN accounts ON accounts.id = payer_account_id
    WHERE money_requests.id = ? AND reaches = 1 AND accounts.user_id = ?
  `).get(id, userId);
  if (request === undefined) throw new BankError(NOT_FOUND);
  return request;
}

// Already paid: the first answer again, the money doesn't move twice
function findPaid({ id, status, payer_account_id: payerId }) {
  if (status !== 'paid') return undefined;
  return db.prepare('SELECT sender_balance_after AS balance FROM transfers WHERE sender_account_id = ? AND request_id = ?').get(payerId, `request:${id}`).balance;
}

// A normal transfer with all its rules: before-check, frozen accounts, the password above 1000
export async function payRequest(userId, id, shownBalance, checkApproval) {
  const earlier = findPaid(findForMe(userId, id));
  if (earlier !== undefined) return earlier;
  if (checkApproval !== undefined) await checkApproval();

  return change(() => {
    const request = findForMe(userId, id);
    const firstAnswer = findPaid(request);
    if (firstAnswer !== undefined) return firstAnswer;
    if (request.status !== 'waiting' || !request.in_time) throw new BankError(NOT_FOUND);
    // A customer can't send a receipt number with ":", so this one is never taken
    const balance = moveMoney({
      userId, senderId: request.payer_account_id, receiverId: request.receiver_account_id, amount: request.amount,
      shownBalance, requestId: `request:${id}`, note: request.note, approved: checkApproval !== undefined,
    });
    if (!(balance instanceof BankError)) db.prepare("UPDATE money_requests SET status = 'paid' WHERE id = ?").run(id);
    return balance;
  });
}

export async function refuseRequest(userId, id) {
  await change(() => {
    const request = findForMe(userId, id);
    if (request.status !== 'waiting' || !request.in_time) throw new BankError(NOT_FOUND);
    db.prepare("UPDATE money_requests SET status = 'refused' WHERE id = ?").run(id);
    const isBack = db.prepare('SELECT 1 FROM payment_returns WHERE request_id = ?').get(id) !== undefined;
    notify(request.user_id, isBack ? 'kept' : 'refused', { accountId: request.receiver_account_id, amount: request.amount, note: request.note });
  });
}

// I don't need it any more
export async function cancelRequest(userId, id) {
  const { changes } = await change(() => db.prepare("UPDATE money_requests SET status = 'cancelled' WHERE id = ? AND user_id = ? AND status = 'waiting'").run(id, userId));
  if (changes === 0) throw new BankError(NOT_FOUND);
}

// The day the money came that somebody wants back (payment-returns.mjs). null = a normal request
const backFrom = '(SELECT transfers.created_date FROM payment_returns JOIN transfers ON transfers.id = transfer_id WHERE payment_returns.request_id = money_requests.id) AS backFrom';

// forMe: what I'm asked to pay. mine: what I asked for, the newest 20
export function listRequests(userId) {
  return {
    forMe: db.prepare(`
      SELECT money_requests.id, users.name, receiver_account_id AS receiverId, payer_account_id AS payerId, amount, currency, note, money_requests.created_date AS date, ${backFrom}
      FROM money_requests JOIN accounts ON accounts.id = payer_account_id JOIN users ON users.id = money_requests.user_id
      WHERE accounts.user_id = ? AND accounts.status = 'active' AND reaches = 1 AND money_requests.status = 'waiting' AND ${inTime} ORDER BY money_requests.id DESC
    `).all(userId),
    mine: db.prepare(`
      SELECT money_requests.id, payer_account_id AS payerId, receiver_account_id AS receiverId, amount, currency, note, money_requests.created_date AS date,
        ${STATUS} AS status, ${backFrom}
      FROM money_requests JOIN accounts ON accounts.id = receiver_account_id
      WHERE money_requests.user_id = ? ORDER BY money_requests.id DESC LIMIT 20
    `).all(userId),
  };
}
