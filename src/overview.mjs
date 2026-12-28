import { accountHistory } from './account-history.mjs';
import { BankError } from './bank-error.mjs';
import { books, seesBooks, togetherInLira } from './books.mjs';
import { strangeDay } from './clock.mjs';
import { isDamaged, isTooBig } from './damaged.mjs';
import { atOneMoment, db } from './db.mjs';
import { listExchangeRates } from './exchange.mjs';
import { fileIsDamaged, lastNight } from './night.mjs';
import { waitingReports } from './reports.mjs';
import { countFor } from './staff-checks.mjs';

const DAYS = 30; // today and the 29 days before it
const LATEST = 8;

// The first moment of those 30 days, on the bank's own clock (the log is written in UTC)
const firstDay = `strftime('%Y-%m-%d %H:%M:%f', 'now', 'localtime', 'start of day', '-${DAYS - 1} days', 'utc')`;
const today = () => db.prepare("SELECT date('now', 'localtime') AS day").get().day;

// The customer's first page: what came in and went out per day, and the newest movements of all accounts.
// Money between the customer's own accounts (also exchanged) is not in or out, and a jammed withdrawal never happened
export function overview(userId) {
  const days = db.prepare(`
    WITH mine AS (SELECT id, currency FROM accounts WHERE user_id = :userId),
    since AS (SELECT ${firstDay} AS t),
    moves AS (
      SELECT currency, entries.created_date AS date, amount AS moneyIn, 0 AS moneyOut
      FROM mine JOIN entries ON account_id = mine.id
      WHERE type = 'deposit' AND entries.created_date >= (SELECT t FROM since)
      UNION ALL
      SELECT currency, created_date, CASE step WHEN 0 THEN amount ELSE 0 END, CASE step WHEN 0 THEN 0 ELSE amount END
      FROM mine JOIN loan_moves ON account_id = mine.id WHERE created_date >= (SELECT t FROM since)
      UNION ALL
      SELECT currency, created_date, amount, 0 FROM mine JOIN interest ON account_id = mine.id WHERE created_date >= (SELECT t FROM since)
      UNION ALL
      SELECT currency, entries.created_date, 0, amount
      FROM mine JOIN entries ON account_id = mine.id JOIN withdrawals ON entry_id = entries.id
      WHERE state <> 'jammed' AND entries.created_date >= (SELECT t FROM since)
      UNION ALL
      SELECT currency, created_date, amount, 0 FROM mine JOIN transfers ON receiver_account_id = mine.id
      WHERE sender_account_id NOT IN (SELECT id FROM mine) AND created_date >= (SELECT t FROM since)
      UNION ALL
      SELECT currency, created_date, 0, amount FROM mine JOIN transfers ON sender_account_id = mine.id
      WHERE receiver_account_id NOT IN (SELECT id FROM mine) AND created_date >= (SELECT t FROM since)
    )
    SELECT currency, date(date, 'localtime') AS day, SUM(moneyIn) AS moneyIn, SUM(moneyOut) AS moneyOut
    FROM moves GROUP BY currency, day ORDER BY currency, day
  `).all({ userId });

  // At most 10 accounts with 20 rows each. The number says which movement of the whole bank was newer;
  // it stays here, or customers could count how busy the bank is
  const latest = db.prepare('SELECT id, currency FROM accounts WHERE user_id = ?').all(userId)
    .flatMap(({ id, currency }) => accountHistory(id, undefined, true).rows.map((row) => ({ ...row, accountId: id, currency })))
    .sort((a, b) => b.number - a.number)
    .slice(0, LATEST)
    .map(({ accountId, currency, type, name, amount, date, state, note }) => ({ accountId, currency, type, name, amount, date, state, note }));

  return { today: today(), days, latest };
}

// People this customer sent money to before, newest first. They typed these numbers themselves,
// so nothing new is told. Accounts that can't get money any more are left out
export function recipients(userId) {
  return db.prepare(`
    SELECT other.id AS accountId, users.name, other.currency FROM accounts AS mine
    JOIN transfers ON sender_account_id = mine.id
    JOIN accounts AS other ON other.id = receiver_account_id
    JOIN users ON users.id = other.user_id
    WHERE mine.user_id = :userId AND other.user_id <> :userId AND other.status = 'active' AND users.status = 'active'
    GROUP BY other.id ORDER BY MAX(transfers.number) DESC LIMIT 8
  `).all({ userId });
}

const BOOKS_BROKEN = 'The books can\'t be added up: a number in them is too big to be real. Press "Check every account".';

// The bank's own books, with what changed since the last night
export const bankBooks = (staffId) => atOneMoment(() => {
  if (!seesBooks(staffId)) throw new BankError('only a boss sees the bank\'s own books', 403);
  const { day, books: before } = lastNight();
  try {
    const list = books();
    return {
      since: day,
      together: togetherInLira(list, listExchangeRates()),
      books: list.map((book) => ({ ...book, change: day === null ? null : book.own - (before.find((row) => row.currency === book.currency)?.own ?? 0) })),
    };
  } catch (error) {
    if (!isTooBig(error)) throw error;
    return { books: [], broken: BOOKS_BROKEN };
  }
});

// The sums of money. A number that is too big must not take the whole first page away
function moneySums() {
  try {
    return {
      lent: db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(remaining), 0) AS amount, COALESCE(SUM(late), 0) AS late FROM loans WHERE state = 'active'").get(),
      totals: db.prepare(`SELECT currency, SUM(status = 'active') AS accounts, SUM(balance) AS balance,
        (SELECT COALESCE(SUM(amount), 0) FROM interest JOIN accounts AS paid ON paid.id = account_id WHERE paid.currency = accounts.currency) AS interest
        FROM accounts GROUP BY currency ORDER BY currency <> 'TRY', currency`).all(),
    };
  } catch (error) {
    if (!isTooBig(error)) throw error;
    return { lent: null, totals: [], broken: true };
  }
}

const withoutSums = (sums, sees) => (sees || sums.broken ? sums : { lent: { n: sums.lent.n, late: sums.lent.late }, totals: [] });

// The staff's first page. In a damaged file some of it can't be read: then at least the page says that it is damaged
export function staffOverview(staffId) {
  try {
    return atOneMoment(() => wholeBank(staffId));
  } catch (error) {
    if (!isDamaged(error)) throw error;
    fileIsDamaged();
    const night = { day: null, isToday: false, backup: null, alarms: 0, books: [], failed: true, damaged: true };
    return { today: today(), night, totals: [], lent: null, days: [] };
  }
}

// The whole bank at a glance
function wholeBank(staffId) {
  const count = (sql) => db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get().n;
  return {
    today: today(),
    customers: count("users WHERE role = 'customer' AND status = 'active'"),
    accounts: count("accounts WHERE status = 'active'"),
    atms: count("atms WHERE status = 'active'"),
    toLook: countFor(staffId),
    strange: strangeDay() ?? null, // the bank asks if today is really today
    // The books of a night give the same numbers away as the books of now
    seesBooks: seesBooks(staffId),
    night: seesBooks(staffId) ? lastNight() : { ...lastNight(), books: [] },
    waiting: count("withdrawals WHERE state = 'waiting'"),
    messages: count('(SELECT MAX(id) AS id FROM messages GROUP BY user_id) JOIN messages USING (id) WHERE staff_id IS NULL'),
    loans: count("loans WHERE state = 'waiting'"),
    // All balances minus what is lent and what interest cost: with one ATM that is the cash that should be in it
    ...withoutSums(moneySums(), seesBooks(staffId)),
    reports: waitingReports(),
    investigations: count("investigations WHERE state = 'open'"),
    days: db.prepare(`
      SELECT date(date, 'localtime') AS day, COUNT(*) AS movements FROM (
        SELECT created_date AS date FROM entries UNION ALL SELECT created_date FROM transfers UNION ALL SELECT created_date FROM interest UNION ALL SELECT created_date FROM exchanges
        UNION ALL SELECT created_date FROM loan_moves
      ) WHERE date >= ${firstDay} GROUP BY day ORDER BY day
    `).all(),
  };
}
