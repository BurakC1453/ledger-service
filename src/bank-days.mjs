import { BankError } from './bank-error.mjs';
import { seesBooks } from './books.mjs';
import { atOneMoment, db, readAll } from './db.mjs';

// The days the bank closed, for the staff page: what the check found, and how the bank's own money changed from day to day

const PAGE_SIZE = 31;

// before: the day of the last line of the page before. Newest first, in the order they were closed: the clock may have been wrong once.
// notChecked: so many days between this one and the older one next to it were never closed, because the bank was off
export const closedDays = (staffId, before) => atOneMoment(() => {
  if (before !== undefined && (typeof before !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(before))) throw new BankError('this day is not valid');
  const from = before === undefined ? Number.MAX_SAFE_INTEGER : db.prepare('SELECT id FROM nights WHERE day = ?').get(before)?.id;
  if (from === undefined) throw new BankError('this day is not valid');
  // One more than we show: the last line is compared with it too
  const rows = readAll(`SELECT day, checked, wrong, CAST(julianday(day) AS INTEGER) AS number FROM nights WHERE id < ? ORDER BY id DESC LIMIT ${PAGE_SIZE + 1}`, from);
  // The books of a night say what should be in the machines, like the books of now
  const mayRead = seesBooks(staffId);
  const booksOf = (day) => (mayRead ? readAll('SELECT currency, own FROM night_books WHERE day = ? ORDER BY currency DESC', day).filter(({ own }) => typeof own === 'number') : []);
  const books = rows.map(({ day }) => booksOf(day));
  const days = rows.slice(0, PAGE_SIZE).map(({ day, checked, wrong, number }, i) => {
    const older = rows[i + 1];
    return {
      day, checked, wrong,
      notChecked: older === undefined ? 0 : Math.max(0, number - older.number - 1),
      // The first day has nothing to be compared with
      books: books[i].map(({ currency, own }) => ({ currency, own, change: older === undefined ? null : own - (books[i + 1].find((book) => book.currency === currency)?.own ?? 0) })),
    };
  });
  return { days, next: rows.length > PAGE_SIZE ? days.at(-1).day : null };
});
