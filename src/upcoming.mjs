import { BankError } from './bank-error.mjs';
import { checkBill } from './bills.mjs';
import { comingLimit } from './daily-limit.mjs';
import { atOneMoment, db } from './db.mjs';
import { comingPayments } from './loans.mjs';
import { afterTry, dayAfter, listOrders } from './standing-orders.mjs';
import { listTerms } from './term-deposits.mjs';
import { receiverProblem } from './transfer.mjs';

const DAYS = 31; // so everything that happens every month is in it at least once

// What the bank will do by itself in the next 31 days: time deposits that end, instalments, standing orders and monthly bills.
// The days are played through one after the other, in the order of the server (server.mjs), and every date and sum comes from
// the functions that really do it later. It's a plan and not a promise: the customer can still stop an order or move money.
// problem: what is wrong on its day, or null. 'frozen', 'limit' (the own daily limit), 'money', or 'stopped' (the receiver
// can't get it any more, so the order ends). paidOn: the later day it works, or null
export const upcoming = (userId) => atOneMoment(() => {
  const { today, until } = db.prepare(`SELECT date('now', 'localtime') AS today, date('now', 'localtime', '+${DAYS} days') AS until`).get();
  const accounts = new Map(db.prepare('SELECT id, balance, currency, id IN (SELECT account_id FROM frozen_accounts) AS frozen FROM accounts WHERE user_id = ?').all(userId).map((account) => [account.id, account]));
  const limit = comingLimit(userId, today);
  const terms = listTerms(userId).filter((term) => term.state === 'active').sort((a, b) => (a.endDay === b.endDay ? a.accountId - b.accountId : a.endDay < b.endDay ? -1 : 1));
  const loans = comingPayments(userId, until);
  const orders = listOrders(userId);
  const rows = [];

  const add = (day, row) => {
    const { currency } = accounts.get(row.accountId);
    rows.push({ way: 'out', note: '', ...row, date: day, currency, problem: null, paidOn: null });
    return rows.at(-1);
  };
  const problemOf = (row) => {
    const { frozen, balance } = accounts.get(row.accountId);
    if (frozen === 1) return 'frozen';
    return balance < row.amount ? 'money' : null;
  };
  // What is wrong stays what it was on the first day
  const paid = (row, day) => {
    accounts.get(row.accountId).balance -= row.amount;
    if (day === row.date) row.problem = null;
    else row.paidOn = day;
  };

  // A late instalment is tried every minute, so it takes the first money that comes, before everything later.
  // The instalments of one loan are paid in their order
  const payLoans = (day) => {
    for (const payments of loans) {
      for (const payment of payments) if (payment.row === undefined && payment.date <= day) payment.row = add(day, { kind: 'loan payment', accountId: payment.accountId, amount: payment.amount });
      while (payments.length > 0 && payments[0].row !== undefined) {
        const { row } = payments[0];
        const problem = problemOf(row);
        if (problem !== null) {
          for (const { row: waits } of payments) if (waits?.date === day) waits.problem = problem;
          break;
        }
        paid(row, day);
        payments.shift();
      }
    }
  };

  const orderProblem = (order, row, day) => {
    const isMine = accounts.has(order.receiverId);
    if (order.company !== null && isRefused(() => checkBill(order.receiverId, order.note.slice(4)))) return 'stopped';
    const problem = problemOf(row);
    if (problem !== 'frozen' && !isMine && limit.isOver(day, row.currency, row.amount)) return 'limit';
    return problem ?? (receiverProblem(userId, order.receiverId, row.currency, true) === undefined ? null : 'stopped');
  };
  const payOrder = (order, day) => {
    order.row ??= add(day, { kind: order.company === null ? 'standing order' : 'bill', accountId: order.senderId, receiverId: order.receiverId, amount: order.amount, note: order.company ?? order.note });
    const { row } = order;
    const problem = orderProblem(order, row, day);
    if (day === row.date) row.problem = problem;
    if (problem === null) {
      paid(row, day);
      const mine = accounts.get(order.receiverId);
      if (mine === undefined) limit.add(day, row.currency, row.amount);
      else mine.balance += row.amount; // it is there for the next one
    }
    const next = problem === 'stopped' ? undefined : afterTry(order, day, problem === null);
    if (next === undefined || next.failed === 0) order.row = undefined; // the next time is a row of its own
    order.nextDate = next?.nextDate;
    order.failed = next?.failed;
  };

  for (let day = today; day <= until; day = dayAfter(day)) {
    // Something from a day before today should have happened already: it's tried today
    const isDue = (date) => date === day || (day === today && date < today);
    for (const term of terms.filter(({ endDay }) => isDue(endDay))) {
      const row = add(day, { kind: 'time deposit', accountId: term.fromId, way: 'in', amount: term.amount + term.interest });
      accounts.get(term.fromId).balance += row.amount;
    }
    payLoans(day);
    const due = orders.filter(({ nextDate }) => nextDate !== undefined && isDue(nextDate));
    for (const order of due.sort((a, b) => (a.nextDate === b.nextDate ? a.id - b.id : a.nextDate < b.nextDate ? -1 : 1))) payOrder(order, day);
    payLoans(day); // a minute later: an order may have brought money from another account of mine
  }
  return { until, rows };
});

function isRefused(check) {
  try {
    check();
    return false;
  } catch (error) {
    if (!(error instanceof BankError)) throw error;
    return true;
  }
}
