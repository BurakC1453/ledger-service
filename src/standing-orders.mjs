import { BankError } from './bank-error.mjs';
import { billNote, checkBill } from './bills.mjs';
import { checkClock } from './clock.mjs';
import { change, db } from './db.mjs';
import { checkText } from './notes.mjs';
import { notify } from './notifications.mjs';
import { checkNoReset } from './password-reset.mjs';
import { checkRequestId } from './receipt.mjs';
import { checkNotSavings } from './savings.mjs';
import { checkNotTerm } from './term-deposits.mjs';
import { moveMoney, receiverProblem } from './transfer.mjs';

const MAX_ORDERS = 20;
const TRIES = 3; // not enough money: tried on 3 days, then this month is skipped

const today = () => db.prepare("SELECT date('now', 'localtime') AS day").get().day;

// The next time this day of the month comes, after "after". Day 31 in February = February 28 or 29
export function nextDate(day, after) {
  const [year, month] = after.split('-').map(Number);
  for (let more = 0; ; more++) {
    const lastDay = new Date(Date.UTC(year, month + more, 0)).getUTCDate();
    const date = new Date(Date.UTC(year, month - 1 + more, Math.min(day, lastDay))).toISOString().slice(0, 10);
    if (date > after) return date;
  }
}

// A day the customer chose for one single payment: tomorrow at the earliest, today is a normal transfer
function checkDate(date) {
  if (typeof date !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(date) || db.prepare('SELECT date(julianday(?)) AS day').get(date).day !== date) {
    throw new BankError('please choose a day');
  }
  const { last } = db.prepare("SELECT date('now', 'localtime', '+1 year') AS last").get();
  if (date <= today() || date > last) throw new BankError('the day must be tomorrow or later, at most one year from now');
}
export const dayAfter = (day) => new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);

// When an order is tried again after a try on that day, and how often it has failed until then. undefined = never again
export function afterTry({ day, once, failed }, date, worked) {
  if (!worked && failed + 1 < TRIES) return { nextDate: dayAfter(date), failed: failed + 1 };
  return once ? undefined : { nextDate: nextDate(day, date), failed: 0 };
}

const isBill = (orderId) => db.prepare('SELECT 1 FROM bill_orders WHERE order_id = ?').get(orderId) !== undefined;
const isOnce = (orderId) => db.prepare('SELECT 1 FROM one_time_orders WHERE order_id = ?').get(orderId) !== undefined;

// day = every month on this day, or date = only once, on this date.
// checkApproval: always asked, because this money leaves later without anybody at the screen
export async function addOrder(userId, { senderId, receiverId, amount, day, date, note, requestId }, checkApproval, isForBill = false) {
  checkRequestId(requestId);
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new BankError('amount must be a whole number above 0');
  const once = date !== undefined;
  if (once) {
    checkDate(date);
    day = Number(date.slice(8));
  }
  if (!Number.isInteger(day) || day < 1 || day > 31) throw new BankError('the day must be 1 to 31');
  if (!Number.isSafeInteger(receiverId)) throw new BankError('account not found');
  if (senderId === receiverId) throw new BankError('sender and receiver must be different');
  const text = checkText(note, 'note', 60);

  const findRepeat = () => {
    const old = db.prepare('SELECT id, sender_account_id, receiver_account_id, amount, note, day, next_date FROM standing_orders WHERE user_id = ? AND request_id = ?').get(userId, requestId);
    if (old === undefined) return undefined;
    if (old.sender_account_id !== senderId || old.receiver_account_id !== receiverId || old.amount !== amount || old.day !== day || isOnce(old.id) !== once
      || isBill(old.id) !== isForBill || (isForBill && old.note !== text)) {
      throw new BankError('this receipt number belongs to something else');
    }
    return { orderId: old.id, nextDate: old.next_date };
  };
  const earlier = findRepeat();
  if (earlier !== undefined) return earlier;
  await checkApproval();

  return change(() => {
    const repeat = findRepeat();
    if (repeat !== undefined) return repeat;
    checkClock();
    const sender = db.prepare('SELECT currency, status FROM accounts WHERE id = ?').get(senderId);
    if (sender.status !== 'active') throw new BankError('account is closed');
    checkNotTerm(senderId);
    checkNoReset(userId); // or a new order would be a way around it
    const { n } = db.prepare("SELECT COUNT(*) AS n FROM standing_orders WHERE user_id = ? AND status = 'active'").get(userId);
    if (n >= MAX_ORDERS) throw new BankError(`you can have at most ${MAX_ORDERS} standing orders`);
    const problem = receiverProblem(userId, receiverId, sender.currency);
    if (problem !== undefined) return problem;
    const { user_id: owner } = db.prepare('SELECT user_id FROM accounts WHERE id = ?').get(receiverId);
    if (owner !== userId) checkNotSavings(senderId);

    const next = once ? date : nextDate(day, today());
    const { lastInsertRowid } = db.prepare(`
      INSERT INTO standing_orders (user_id, request_id, sender_account_id, receiver_account_id, amount, note, day, next_date)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(userId, requestId, senderId, receiverId, amount, text, day, next);
    if (once) db.prepare('INSERT INTO one_time_orders (order_id) VALUES (?)').run(lastInsertRowid);
    if (isForBill) db.prepare('INSERT INTO bill_orders (order_id) VALUES (?)').run(lastInsertRowid);
    return { orderId: lastInsertRowid, nextDate: next };
  });
}

// The same bill every month. Always with the password, like every standing order
export async function addBillOrder(userId, { senderId, companyId, number, amount, day, requestId }, checkApproval) {
  // The same message again after the company left the list: the order was made, so the answer must not be an error
  const made = typeof requestId === 'string' && db.prepare('SELECT 1 FROM standing_orders WHERE user_id = ? AND request_id = ?').get(userId, requestId) !== undefined;
  if (!made) checkBill(companyId, number);
  return addOrder(userId, { senderId, receiverId: companyId, amount, day, note: billNote(number), requestId }, checkApproval, true);
}

// company: its name, only for a monthly bill
export function listOrders(userId) {
  return db.prepare(`
    SELECT standing_orders.id, sender_account_id AS senderId, receiver_account_id AS receiverId, amount, currency, note, day, next_date AS nextDate, failed,
      standing_orders.id IN (SELECT order_id FROM one_time_orders) AS once,
      (SELECT name FROM bill_orders JOIN accounts AS theirs ON theirs.id = receiver_account_id JOIN users ON users.id = theirs.user_id WHERE order_id = standing_orders.id) AS company
    FROM standing_orders JOIN accounts ON accounts.id = sender_account_id
    WHERE standing_orders.user_id = ? AND standing_orders.status = 'active' ORDER BY next_date, standing_orders.id
  `).all(userId).map((order) => ({ ...order, once: order.once === 1 }));
}

export async function stopOrder(userId, orderId) {
  const { changes } = await change(() => db.prepare("UPDATE standing_orders SET status = 'closed' WHERE id = ? AND user_id = ? AND status = 'active'").run(orderId, userId));
  if (changes === 0) throw new BankError('standing order not found');
}

// Pays everything that is due. The server calls this when it starts and then every minute.
// If the computer was off for months, only ONE payment is made: nobody expects three rents on one morning
export async function payOrders() {
  const due = db.prepare("SELECT id FROM standing_orders WHERE status = 'active' AND next_date <= ? ORDER BY next_date, id").all(today());
  for (const { id } of due) {
    try {
      await change(() => payOne(id));
    } catch (error) {
      console.error(`standing order ${id}:`, error); // the others still get their turn
    }
  }
}

// The payment, the next date and the notification are saved together. Two servers can't both pay:
// the second one looks again here, and then it isn't due any more
function payOne(id) {
  const day = today();
  const order = db.prepare("SELECT * FROM standing_orders WHERE id = ? AND status = 'active' AND next_date <= ?").get(id, day);
  if (order === undefined) return;
  const about = { accountId: order.sender_account_id, amount: order.amount, note: order.note };

  // Tomorrow again, or it waits for the next month, or never again
  const tried = (worked) => {
    const next = afterTry({ day: order.day, once: isOnce(id), failed: order.failed }, day, worked);
    if (next === undefined) db.prepare("UPDATE standing_orders SET status = 'closed' WHERE id = ?").run(id);
    else db.prepare('UPDATE standing_orders SET next_date = ?, failed = ? WHERE id = ?').run(next.nextDate, next.failed, id);
  };

  const stop = () => {
    db.prepare("UPDATE standing_orders SET status = 'closed' WHERE id = ?").run(id);
    notify(order.user_id, 'order stopped', about);
  };
  // A bill: is the company still on the bank's list, and does the number still fit? If not, it never pays again
  const bill = isBill(id);
  try {
    if (bill) checkBill(order.receiver_account_id, order.note.slice(4));
  } catch (error) {
    if (!(error instanceof BankError)) throw error;
    return stop();
  }

  let result;
  try {
    result = moveMoney({
      userId: order.user_id, senderId: order.sender_account_id, receiverId: order.receiver_account_id, amount: order.amount,
      // A customer can't send a receipt number with ":", so this one is never taken
      requestId: `order:${id}:${order.next_date}`, note: order.note, category: bill ? 'bills' : null, approved: true, isOrder: true,
    });
  } catch (error) {
    // A BankError comes before anything was written. Anything else is a mistake of ours: nothing is saved
    if (!(error instanceof BankError)) throw error;
    tried(false);
    notify(order.user_id, 'order failed', about);
    return;
  }
  if (result instanceof BankError) { // the receiver can't get money any more, and that never changes
    return stop();
  }
  tried(true);
  notify(order.user_id, 'order paid', about);
}
