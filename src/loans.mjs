import { BankError } from './bank-error.mjs';
import { checkRealBoss, isRealBoss } from './boss.mjs';
import { checkDebt, checkLog, nextNumber } from './check-log.mjs';
import { checkClock } from './clock.mjs';
import { change, db } from './db.mjs';
import { checkNotFrozen } from './freeze.mjs';
import { notify } from './notifications.mjs';
import { checkNoReset, gavePassword, lastReset } from './password-reset.mjs';
import { logMoney, logStaff } from './staff-log.mjs';
import { nextDate } from './standing-orders.mjs';
import { checkNotTerm } from './term-deposits.mjs';

// Per month, in hundredths of a percent: 300 = 3%. It must cost more than savings earn (savings.mjs),
// or people borrow money only to put it into their savings account
export const LOAN = { currency: 'TRY', rate: 300, min: 100_000, max: 10_000_000, months: [3, 6, 12, 24] };
const WAIT_HOURS = 24; // after a refusal
const STAFF_MAX = 2_500_000; // 25 000.00: above it only a boss says yes. Anybody may say no
// All loans one staff member said yes to in so many days count together, or many small ones to invented customers make a big one
const STAFF_DAYS = 30;

const today = () => db.prepare("SELECT date('now', 'localtime') AS day").get().day;
// Whole kuruş, rounded down: for the customer. At most 100 000.00 x 300, that fits easily into a normal number
const interestOn = (remaining, rate) => Math.floor(remaining * rate / 10_000);

// What the next instalment is, and how much of it is interest. The last one is only what is left
function nextInstalment({ remaining, rate, instalment }) {
  const interest = interestOn(remaining, rate);
  return { interest, amount: Math.min(instalment, remaining + interest) };
}

// The same amount every month, and the last one is a little smaller. Found by trying: the smallest amount
// that pays everything back in time. So it uses exactly the same whole numbers as the real payments later
export function plan(amount, months) {
  if (!Number.isSafeInteger(amount) || amount < LOAN.min || amount > LOAN.max) {
    throw new BankError(`a loan can be ${LOAN.min / 100} to ${LOAN.max / 100} lira`);
  }
  if (!LOAN.months.includes(months)) throw new BankError(`a loan can take ${LOAN.months.join(', ')} months`);
  const payBack = (instalment) => {
    let remaining = amount;
    let total = 0;
    for (let month = 0; month < months; month++) {
      const { interest, amount: paid } = nextInstalment({ remaining, rate: LOAN.rate, instalment });
      remaining -= paid - interest;
      total += paid;
    }
    return { remaining, total };
  };
  let low = 1;
  let high = amount * 2;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (payBack(middle).remaining === 0) high = middle;
    else low = middle + 1;
  }
  return { amount, months, rate: LOAN.rate, instalment: low, total: payBack(low).total };
}

// The server checks the owner and the password first. No money moves yet: the staff decides
export async function askLoan(userId, { accountId, amount, months }) {
  const { instalment, rate } = plan(amount, months);
  return change(() => {
    checkClock();
    const account = db.prepare('SELECT currency, status FROM accounts WHERE id = ?').get(accountId);
    if (account.status !== 'active') throw new BankError('account is closed');
    if (account.currency !== LOAN.currency) throw new BankError('a loan needs an account in lira');
    // The instalments leave this account, and money can't leave savings
    if (db.prepare('SELECT 1 FROM savings_accounts WHERE account_id = ?').get(accountId) !== undefined) throw new BankError('a loan needs a normal account, not savings');
    checkNotTerm(accountId);
    checkNoReset(userId);
    if (db.prepare("SELECT 1 FROM loans WHERE user_id = ? AND state IN ('waiting', 'active')").get(userId) !== undefined) {
      throw new BankError('you already have a loan, or you are waiting for one');
    }
    if (db.prepare(`SELECT 1 FROM loans WHERE user_id = ? AND state = 'refused' AND decided_date > datetime('now', '-${WAIT_HOURS} hours')`).get(userId) !== undefined) {
      throw new BankError(`the bank said no, you can ask again after ${WAIT_HOURS} hours`);
    }
    return db.prepare('INSERT INTO loans (user_id, account_id, amount, months, rate, instalment, remaining) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(userId, accountId, amount, months, rate, instalment, amount).lastInsertRowid;
  });
}

export async function cancelLoan(userId, loanId) {
  const { changes } = await change(() => db.prepare("UPDATE loans SET state = 'cancelled' WHERE id = ? AND user_id = ? AND state = 'waiting'").run(loanId, userId));
  if (changes === 0) throw new BankError('this loan is not waiting any more');
}

// Moves the money, writes the log, all inside change(). step 0 comes in, the others go out
function move(loan, step, amount, interest) {
  const { balance } = db.prepare('SELECT balance FROM accounts WHERE id = ?').get(loan.account_id);
  checkLog(loan.account_id, balance);
  const after = step === 0 ? balance + amount : balance - amount;
  if (!Number.isSafeInteger(after)) throw new BankError('the balance would be too high');
  db.prepare('UPDATE accounts SET balance = ? WHERE id = ?').run(after, loan.account_id);
  db.prepare('INSERT INTO loan_moves (number, loan_id, account_id, step, amount, interest, balance_before, balance_after) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(nextNumber(), loan.id, loan.account_id, step, amount, interest, balance, after);
}

const lentBy = (staffId) => db.prepare(`
  SELECT COALESCE(SUM(amount), 0) AS lent FROM loans WHERE staff_id = ? AND state IN ('active', 'paid') AND decided_date > datetime('now', '-${STAFF_DAYS} days')
`).get(staffId).lent;

// The staff says yes or no, once. Their name stays with the loan
export async function decideLoan(staffId, loanId, yes) {
  if (typeof yes !== 'boolean') throw new BankError('the answer must be yes or no');
  await change(() => {
    const loan = db.prepare("SELECT * FROM loans WHERE id = ? AND state = 'waiting'").get(loanId);
    if (loan === undefined) throw new BankError('this loan is not waiting any more', 409);
    if (yes) checkClock();
    if (yes && gavePassword(staffId, loan.user_id)) throw new BankError('you gave this customer a new password in the last 30 days, so somebody else has to say yes', 403);
    if (yes && lentBy(staffId) + loan.amount > STAFF_MAX) checkRealBoss(staffId);
    const about = { accountId: loan.account_id, amount: loan.amount };
    logStaff(staffId, 'loan', `loan ${loanId}, ${logMoney(loan.amount, LOAN.currency)} for ${loan.months} months: ${yes ? 'yes' : 'no'}`, loan.user_id);
    if (!yes) {
      db.prepare("UPDATE loans SET state = 'refused', staff_id = ?, decided_date = datetime('now') WHERE id = ?").run(staffId, loanId);
      notify(loan.user_id, 'loan refused', about);
      return;
    }
    const day = today();
    const dayOfMonth = Number(day.slice(8));
    db.prepare("UPDATE loans SET state = 'active', staff_id = ?, decided_date = datetime('now'), day = ?, next_date = ? WHERE id = ?")
      .run(staffId, dayOfMonth, nextDate(dayOfMonth, day), loanId);
    move(loan, 0, loan.amount, 0);
    notify(loan.user_id, 'loan', about);
  });
}

function payBack(loan, amount, interest) {
  checkDebt(loan);
  const step = loan.paid + 1;
  const remaining = loan.remaining - (amount - interest);
  move(loan, step, amount, interest);
  // The next date comes from the old one, not from today: a late payment doesn't move the others
  db.prepare('UPDATE loans SET remaining = ?, paid = ?, next_date = ?, late = 0, state = ? WHERE id = ?')
    .run(remaining, step, nextDate(loan.day, loan.next_date), remaining === 0 ? 'paid' : 'active', loan.id);
  notify(loan.user_id, remaining === 0 ? 'loan paid' : 'instalment', { accountId: loan.account_id, amount });
}

// Takes every instalment that is due. The server calls this when it starts and then every minute.
// If the bank was off for months, every missed month is paid, one after the other
export async function payLoans() {
  const due = db.prepare("SELECT id FROM loans WHERE state = 'active' AND next_date <= ? ORDER BY next_date, id").all(today());
  for (const { id } of due) {
    try {
      while (await change(() => payOneInstalment(id)));
    } catch (error) {
      console.error(`loan ${id}:`, error); // the others still get their turn
    }
  }
}

// Two servers can't both take it: the second one looks again here, and then it isn't due any more.
// Not enough money, or frozen: nothing is taken, the customer is told once, and it's tried again every minute.
// Gives back true if it took one, so there may be one more
function payOneInstalment(id) {
  const loan = db.prepare("SELECT * FROM loans WHERE id = ? AND state = 'active' AND next_date <= ?").get(id, today());
  if (loan === undefined) return false;
  const { interest, amount } = nextInstalment(loan);
  const { balance } = db.prepare('SELECT balance FROM accounts WHERE id = ?').get(loan.account_id);
  const frozen = db.prepare('SELECT 1 FROM frozen_accounts WHERE account_id = ?').get(loan.account_id) !== undefined;
  if (frozen || balance < amount) {
    if (loan.late === 0) {
      db.prepare('UPDATE loans SET late = 1 WHERE id = ?').run(id);
      notify(loan.user_id, 'loan late', { accountId: loan.account_id, amount });
    }
    return false;
  }
  payBack(loan, amount, interest);
  return true;
}

// Everything back at once: what is still owed plus the interest of this month. The interest of all later months is saved.
// shown: the sum on the screen. If an instalment was taken meanwhile, it's a different sum, and nothing happens
export async function payOff(userId, loanId, shown) {
  return change(() => {
    const loan = db.prepare("SELECT * FROM loans WHERE id = ? AND user_id = ? AND state = 'active'").get(loanId, userId);
    if (loan === undefined) throw new BankError('this loan is not open');
    checkNotFrozen(loan.account_id);
    if (loan.next_date <= today()) throw new BankError('an instalment is due, it has to be paid first');
    const interest = interestOn(loan.remaining, loan.rate);
    const amount = loan.remaining + interest;
    if (amount !== shown) throw new BankError('the sum has changed, please look at it and try again', 409);
    const { balance } = db.prepare('SELECT balance FROM accounts WHERE id = ?').get(loan.account_id);
    if (balance < amount) throw new BankError('not enough balance');
    payBack(loan, amount, interest);
    return { balance: balance - amount };
  });
}

// For close-account.mjs, inside change(): the instalments need this account
export function closeLoansOf(accountId) {
  if (db.prepare("SELECT 1 FROM loans WHERE account_id = ? AND state = 'active'").get(accountId) !== undefined) {
    throw new BankError('this account pays a loan, please pay it back first');
  }
  db.prepare("UPDATE loans SET state = 'cancelled' WHERE account_id = ? AND state = 'waiting'").run(accountId);
}

// The instalments that will be taken until that day, one list for each loan, in the order of payLoans above.
// Being late changes no sum: the interest is counted for each instalment and not for each day
export function comingPayments(userId, until) {
  return db.prepare("SELECT * FROM loans WHERE user_id = ? AND state = 'active' ORDER BY next_date, id").all(userId).map((loan) => {
    const payments = [];
    let { remaining } = loan;
    for (let date = loan.next_date; date <= until && remaining > 0; date = nextDate(loan.day, date)) {
      const { interest, amount } = nextInstalment({ ...loan, remaining });
      remaining -= amount - interest;
      payments.push({ date, accountId: loan.account_id, amount });
    }
    return payments;
  });
}

export function listLoans(userId) {
  return {
    offer: LOAN,
    loans: db.prepare(`
      SELECT id, account_id AS accountId, amount, months, rate, instalment, state, remaining, paid, next_date AS nextDate, late, created_date AS date
      FROM loans WHERE user_id = ? ORDER BY id DESC LIMIT 20
    `).all(userId).map((loan) => ({ ...loan, late: loan.late === 1, payOff: loan.state === 'active' ? loan.remaining + interestOn(loan.remaining, loan.rate) : null })),
  };
}

// For the staff: who waits (longest first), then who is late, then everybody else who still owes something.
// With what helps to decide: how much lira they have, since when they are here, and how earlier loans went
// mayLend: false = with what they lent in the last 30 days it's too much for this staff member, a boss has to say yes.
// gavePassword: true = they gave this customer a new password, somebody else has to say yes
// passwordFrom, passwordDate: who gave the customer a new password in that time. Everybody sees it: whoever says yes should ask first
export function staffLoans(staffId) {
  const boss = isRealBoss(staffId);
  const lent = lentBy(staffId);
  return db.prepare(`
    SELECT loans.id, users.id AS userId, users.name, users.username, users.created_date AS since, account_id AS accountId, amount, months, instalment,
      loans.state, remaining, paid, next_date AS nextDate, late, loans.created_date AS date,
      (SELECT COALESCE(SUM(balance), 0) FROM accounts WHERE user_id = users.id AND currency = 'TRY') AS lira,
      (SELECT COUNT(*) FROM loans AS old WHERE old.user_id = users.id AND old.state = 'paid') AS paidBefore
    FROM loans JOIN users ON users.id = loans.user_id WHERE loans.state IN ('waiting', 'active')
    ORDER BY loans.state = 'waiting' DESC, late DESC, CASE WHEN loans.state = 'waiting' THEN loans.id END, next_date, loans.id LIMIT 200
  `).all().map((loan) => ({ ...loan, late: loan.late === 1, mayLend: boss || lent + loan.amount <= STAFF_MAX, gavePassword: loan.state === 'waiting' && gavePassword(staffId, loan.userId), ...(loan.state === 'waiting' ? lastReset(loan.userId) : undefined) }));
}
