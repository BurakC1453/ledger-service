import { expectedInside } from './atm-count.mjs';
import { setUpThisAtm } from './atm.mjs';
import { isRealBoss } from './boss.mjs';
import { tooBig } from './damaged.mjs';
import { db } from './db.mjs';
import { exchanged } from './exchange.mjs';
import { IS_BAG, inSafe } from './safe.mjs';

// The bank's own books. Until now the bank only knew what every customer has. Here is the other side: what the bank has, what it
// owes to everybody, and what is left for itself. Nothing is saved for it, everything comes from the logs.
// Lira and dollars can't be added, so every currency has its own book. An exchange goes through two of them: one gets it, the other gives it

const CURRENCIES = ['TRY', 'USD', 'EUR'];

// The books say what should be in the machines, so whoever counts a machine must not read them: they could take what is
// missing from the books out of their pocket, or take out what is too much. A real boss reads them and doesn't count.
// A bank that never had a boss: only somebody who can't count any machine, because they set up all of them
export function seesBooks(staffId) {
  if (isRealBoss(staffId)) return true;
  if (db.prepare('SELECT 1 FROM bosses').get() !== undefined) return false;
  return db.prepare("SELECT id FROM atms WHERE status = 'active'").all().every((atm) => setUpThisAtm(staffId, atm.id));
}

export function books() {
  return CURRENCIES.map(bookOf).filter((book) => book.has !== 0 || book.owes !== 0 || book.own !== 0);
}

function bookOf(currency) {
  const sum = (sql) => db.prepare(`SELECT COALESCE(SUM(${sql}`).get({ currency }).n;
  // Real cash: in the machines, in bags on their way to the safe, and in the safe. Machines and bags are one number:
  // with two, a boss could work out what should be in a bag before somebody counted it
  const machines = expectedInside(null, currency) + sum(`counted - left_inside), 0) AS n FROM atm_counts WHERE currency = :currency AND ${IS_BAG}`);
  const bags = db.prepare(`SELECT COUNT(*) AS n FROM atm_counts WHERE currency = ? AND ${IS_BAG}`).get(currency).n;
  const safe = inSafe(currency);
  const cash = machines + safe;
  const lent = sum("remaining), 0) AS n FROM loans JOIN accounts ON accounts.id = account_id WHERE loans.state = 'active' AND currency = :currency");

  const balances = sum('balance), 0) AS n FROM accounts WHERE currency = :currency');
  // It left the account, but nobody knows yet if the cash came out
  const hold = sum("amount), 0) AS n FROM entries JOIN withdrawals ON entry_id = entries.id JOIN accounts ON accounts.id = account_id WHERE state = 'waiting' AND currency = :currency");

  // What counts found missing or too much, in machines and in bags.
  // The first count of a machine also finds the cash it got at the start. That is the bank's own money, nobody won it
  const start = sum(`counted - expected), 0) AS n FROM atm_counts WHERE currency = :currency AND counted > expected
    AND NOT EXISTS (SELECT 1 FROM atm_counts AS earlier WHERE earlier.atm_id = atm_counts.atm_id AND earlier.currency = atm_counts.currency AND earlier.id < atm_counts.id)`);
  const counted = sum('counted - expected), 0) AS n FROM atm_counts WHERE currency = :currency') - start
    + sum("amount - expected), 0) AS n FROM safe_moves WHERE kind = 'from ATM' AND currency = :currency");
  const ownMoney = sum("amount), 0) AS n FROM safe_moves WHERE kind = 'own money' AND currency = :currency");
  const loanInterest = sum('interest), 0) AS n FROM loan_moves JOIN accounts ON accounts.id = account_id WHERE currency = :currency');
  const interestPaid = sum('amount), 0) AS n FROM interest JOIN accounts ON accounts.id = account_id WHERE currency = :currency');
  const exchangedIn = sum('from_amount), 0) AS n FROM exchanges JOIN accounts ON accounts.id = from_account_id WHERE currency = :currency');
  const exchangedOut = sum('to_amount), 0) AS n FROM exchanges JOIN accounts ON accounts.id = to_account_id WHERE currency = :currency');

  const [has, owes] = [cash + lent, balances + hold];
  const own = has - owes;
  // The same number a second time, from what the bank won and lost. If the two are different, a balance, a loan or the safe was changed by hand
  const why = ownMoney + start + counted + loanInterest - interestPaid + exchangedIn - exchangedOut;
  const book = { currency, machines, bags, safe, cash, lent, has, balances, hold, owes, own, ownMoney, start, counted, loanInterest, interestPaid, exchanged: exchangedIn - exchangedOut };
  // Two numbers that can each be counted may not be countable together
  if ([why, ...Object.values(book).slice(1)].some((number) => !Number.isSafeInteger(number))) throw tooBig();
  return { ...book, fits: own === why, off: own - why };
}

// All books in one number, in lira: what the bank would have after exchanging everything back at its own rates of now.
// null = a currency has no rate. Only to look at, no money moves
export function togetherInLira(list, rates) {
  let total = 0;
  for (const { currency, own } of list) {
    if (currency === 'TRY') total += own;
    else {
      const rate = rates.find((row) => row.currency === currency);
      if (rate === undefined) return null;
      // Dollars it has too few of cost the higher price
      total += own >= 0 ? exchanged(own, currency, rate) : -exchanged(-own, currency, { buy: rate.sell });
    }
  }
  return total;
}
