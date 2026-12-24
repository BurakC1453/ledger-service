import { db } from './db.mjs';
import { comingPayments } from './loans.mjs';
import { listOrders, nextDate } from './standing-orders.mjs';
import { listTerms } from './term-deposits.mjs';

const DAYS = 31; // so everything that happens every month is in it at least once

// What the bank will do by itself in the next 31 days: time deposits that end, instalments, standing orders and monthly bills.
// Everything comes from the functions that really do it later. It's a plan and not a promise: an order can still be stopped, or money can be missing.
// enough: is the money there on that day, if nothing else happens until then?
export function upcoming(userId) {
  const { day, until } = db.prepare(`SELECT date('now', 'localtime') AS day, date('now', 'localtime', '+${DAYS} days') AS until`).get();
  const due = (date) => (date < day ? day : date); // it should have happened already: it's tried again today
  const rows = [
    ...listTerms(userId).filter((term) => term.state === 'active').map((term) => ({ kind: 'time deposit', step: 0, date: due(term.endDay), accountId: term.fromId, way: 'in', amount: term.amount + term.interest, note: '' })),
    ...comingPayments(userId, until).map((payment) => ({ kind: 'loan payment', step: 1, way: 'out', note: '', ...payment, date: due(payment.date) })),
    ...listOrders(userId).flatMap((order) => {
      const days = [];
      for (let date = order.nextDate; date <= until; date = nextDate(order.day, due(date))) {
        days.push(due(date));
        if (order.once) break;
      }
      const { currency, senderId, receiverId, amount, company, note } = order;
      return days.map((date) => ({ kind: company === null ? 'standing order' : 'bill', step: 2, date, currency, accountId: senderId, receiverId, way: 'out', amount, note: company ?? note }));
    }),
  ].filter((row) => row.date <= until).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.step - b.step)); // on one day in the order of the server

  const accounts = new Map(db.prepare('SELECT id, balance, currency, id IN (SELECT account_id FROM frozen_accounts) AS frozen FROM accounts WHERE user_id = ?').all(userId).map((account) => [account.id, account]));
  // Money that goes to another account of mine is there for the next one
  return { until, rows: rows.map(({ step, ...row }) => {
    const account = accounts.get(row.accountId);
    const enough = row.way === 'in' || (account.balance >= row.amount && account.frozen === 0);
    if (row.way === 'in') account.balance += row.amount;
    else if (enough) {
      account.balance -= row.amount;
      const mine = accounts.get(row.receiverId);
      if (mine !== undefined) mine.balance += row.amount;
    }
    return { ...row, currency: account.currency, enough };
  }) };
}
