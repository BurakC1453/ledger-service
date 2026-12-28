import { BankError } from './bank-error.mjs';
import { checkLog, nextNumber } from './check-log.mjs';
import { checkClock } from './clock.mjs';
import { change, db } from './db.mjs';
import { notify } from './notifications.mjs';
import { checkRequestId } from './receipt.mjs';
import { nextDate } from './standing-orders.mjs';
import { moveMoney } from './transfer.mjs';

// A time deposit: money is locked for some months and earns more than on a savings account.
// Months -> interest per year, in hundredths of a percent. Less than a loan costs (loans.mjs, 36% a year),
// or people borrow money only to put it here. In lira only
export const TERMS = { currency: 'TRY', min: 100_000, rates: { 3: 2400, 6: 2700, 12: 3000 } };
// If a rate above changes: the old one goes in here, or the check says that every older deposit is wrong. For example { 3: [2400] }
const OLD_RATES = {};
const MAX_OPEN = 5;
const PER_DAY = 5; // every one is a new account, so nobody can make thousands of them

const today = () => db.prepare("SELECT date('now', 'localtime') AS day").get().day;

// It lives in its own account, which gets the money once and gives it back once. Nothing else may touch it
export const isTerm = (accountId) => db.prepare('SELECT 1 FROM term_deposits WHERE account_id = ?').get(accountId) !== undefined;

// Use it inside change(), before anything goes into or out of an account
export function checkNotTerm(accountId) {
  if (isTerm(accountId)) throw new BankError('this is a time deposit, its money stays there until the last day');
}

// For close-account.mjs, inside change(): the money comes back to this account
export function checkNoTermsFrom(accountId) {
  if (db.prepare("SELECT 1 FROM term_deposits WHERE from_account_id = ? AND state = 'active'").get(accountId) !== undefined) {
    throw new BankError('a time deposit comes back to this account, please wait for it or end it first');
  }
}

// Every day counts, rounded down to whole kuruş. BigInt: amount x rate x days can be too big for a normal number
function interestOf({ amount, rate, start_day: start, end_day: end }) {
  const { days } = db.prepare('SELECT CAST(julianday(?) - julianday(?) AS INTEGER) AS days').get(end, start);
  return Number(BigInt(amount) * BigInt(rate) * BigInt(days) / (365n * 10_000n));
}

// The last day: the same day of the month, or the last one of a shorter month
function dayAfterMonths(day, months) {
  let end = day;
  for (let i = 0; i < months; i++) end = nextDate(Number(day.slice(8)), end);
  return end;
}

// Does the deposit still say what the customer agreed to? Its own row is the only place with the rate and the days, and no
// log would notice another rate: the bank would write down the wrong interest itself. So it's compared with the transfer that filled it
export function checkTerm(term) {
  const wrong = (reason) => { throw new Error(`time deposit ${term.account_id}: ${reason}`); };
  const [filled, ...more] = db.prepare(`
    SELECT amount, sender_account_id AS sender, date(created_date, 'localtime') AS day, abs(julianday(date(created_date, 'localtime')) - julianday(?)) AS away
    FROM transfers WHERE receiver_account_id = ?
  `).all(term.start_day, term.account_id);
  if (filled === undefined || more.length > 0) wrong('the money must come in once');
  if (filled.amount !== term.amount || filled.sender !== term.from_account_id) wrong(`it is ${term.amount} from account ${term.from_account_id}, but ${filled.amount} came from account ${filled.sender}`);
  // One day more or less: the clock of this computer may be in another time zone now
  if (filled.away > 1) wrong(`it starts on ${term.start_day}, but the money came on ${filled.day}`);
  const end = dayAfterMonths(term.start_day, term.months);
  if (end !== term.end_day) wrong(`${term.months} months end on ${end}, but it says ${term.end_day}`);
  if (![TERMS.rates[term.months], ...(OLD_RATES[term.months] ?? [])].includes(term.rate)) wrong(`the bank never gave a rate of ${term.rate} for ${term.months} months`);
  const { paid } = db.prepare('SELECT COALESCE(SUM(amount), 0) AS paid FROM interest WHERE account_id = ?').get(term.account_id);
  const right = term.state === 'paid' ? interestOf(term) : 0;
  if (paid !== right) wrong(`it is ${term.state} and got ${paid} interest, but ${right} is right`);
}

// The same message again: the first answer again. The receipt number belongs to the transfer that filled the deposit
function findRepeat({ fromId, amount, months, requestId }) {
  const old = db.prepare(`
    SELECT transfers.amount, months, account_id AS accountId, end_day AS endDay FROM transfers LEFT JOIN term_deposits ON account_id = receiver_account_id
    WHERE sender_account_id = ? AND request_id = ?
  `).get(fromId, requestId);
  if (old === undefined) return undefined;
  if (old.amount !== amount || old.months !== months) throw new BankError('this receipt number belongs to something else');
  return { accountId: old.accountId, endDay: old.endDay };
}

// The server checks the owner. No password: the money stays with the same customer
export async function openTerm(userId, { fromId, amount, months, shownBalance, requestId }) {
  checkRequestId(requestId);
  if (!Number.isSafeInteger(amount) || amount < TERMS.min) throw new BankError(`a time deposit needs at least ${TERMS.min / 100} lira`);
  if (typeof months !== 'number' || !Object.hasOwn(TERMS.rates, months)) throw new BankError(`a time deposit can take ${Object.keys(TERMS.rates).join(', ')} months`);

  return change(() => {
    const repeat = findRepeat({ fromId, amount, months, requestId });
    if (repeat !== undefined) return repeat;
    checkClock();
    if (db.prepare('SELECT currency FROM accounts WHERE id = ?').get(fromId).currency !== TERMS.currency) throw new BankError('a time deposit needs an account in lira');
    const { open, fresh } = db.prepare(`
      SELECT COALESCE(SUM(state = 'active'), 0) AS open, COALESCE(SUM(term_deposits.created_date > datetime('now', '-1 day')), 0) AS fresh
      FROM term_deposits JOIN accounts ON accounts.id = account_id WHERE user_id = ?
    `).get(userId);
    if (open >= MAX_OPEN) throw new BankError(`you can have at most ${MAX_OPEN} time deposits`);
    if (fresh >= PER_DAY) throw new BankError(`you can open at most ${PER_DAY} time deposits in 24 hours`);

    const accountId = db.prepare('INSERT INTO accounts (user_id, currency) VALUES (?, ?)').run(userId, TERMS.currency).lastInsertRowid;
    const moved = moveMoney({ userId, senderId: fromId, receiverId: accountId, amount, shownBalance, requestId, note: 'Time deposit', approved: false });
    if (moved instanceof BankError) throw moved; // thrown, not given back: the new account must not stay
    // Only now: from here on nothing can go in any more
    const start = today();
    const endDay = dayAfterMonths(start, months);
    db.prepare('INSERT INTO term_deposits (account_id, from_account_id, amount, months, rate, start_day, end_day) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(accountId, fromId, amount, months, TERMS.rates[months], start, endDay);
    return { accountId, endDay };
  });
}

// Everything goes back to where it came from, and the account is closed. All inside change()
function giveBack(term, userId, amount, state) {
  const back = moveMoney({
    userId, senderId: term.account_id, receiverId: term.from_account_id, amount, isOrder: true, approved: false, fromTerm: true,
    requestId: `term:${term.account_id}`, note: 'Time deposit',
  });
  if (back instanceof BankError) throw new Error(`time deposit ${term.account_id} can't go back: ${back.message}`);
  db.prepare('UPDATE term_deposits SET state = ? WHERE account_id = ?').run(state, term.account_id);
  db.prepare("UPDATE accounts SET status = 'closed' WHERE id = ?").run(term.account_id);
  return back;
}

const find = (accountId) => db.prepare(`
  SELECT term_deposits.*, user_id, balance FROM term_deposits JOIN accounts ON accounts.id = account_id WHERE account_id = ? AND state = 'active'
`).get(accountId);

// The customer needs the money earlier: all of it back, but no interest. The server asks for the password first,
// because somebody else with the phone could destroy months of interest
export async function breakTerm(userId, accountId) {
  return change(() => {
    const term = find(accountId);
    if (term === undefined || term.user_id !== userId) throw new BankError('this time deposit is not open');
    if (term.end_day <= today()) throw new BankError('it is finished, the money comes with its interest in a few minutes');
    giveBack(term, userId, term.balance, 'broken');
    return { amount: term.balance };
  });
}

// Pays every deposit whose last day came. The server calls this when it starts and then every minute
export async function payTerms() {
  const due = db.prepare("SELECT account_id AS id FROM term_deposits WHERE state = 'active' AND end_day <= ? ORDER BY end_day, account_id").all(today());
  for (const { id } of due) {
    try {
      await change(() => payOne(id));
    } catch (error) {
      console.error(`time deposit ${id}:`, error); // the others still get theirs
    }
  }
}

// Interest, money back and closing are saved together. Two servers can't both pay: the second one looks again here
function payOne(id) {
  const term = find(id);
  if (term === undefined || term.end_day > today()) return;
  checkLog(id, term.balance);
  checkTerm(term);
  const interest = interestOf(term);
  const after = term.balance + interest;
  if (!Number.isSafeInteger(after)) throw new Error('the balance would be too high');
  db.prepare('UPDATE accounts SET balance = ? WHERE id = ?').run(after, id);
  db.prepare('INSERT INTO interest (number, account_id, month, rate, amount, balance_before, balance_after) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(nextNumber(), id, term.end_day.slice(0, 7), term.rate, interest, term.balance, after);
  giveBack(term, term.user_id, after, 'paid');
  notify(term.user_id, 'term paid', { accountId: term.from_account_id, amount: after });
}

// interest: what it earns if it stays until the last day
export function listTerms(userId) {
  return db.prepare(`
    SELECT account_id, from_account_id, amount, months, rate, start_day, end_day, state FROM term_deposits JOIN accounts ON accounts.id = account_id
    WHERE user_id = ? ORDER BY state <> 'active', account_id DESC LIMIT 20
  `).all(userId).map((term) => ({
    accountId: term.account_id, fromId: term.from_account_id, amount: term.amount, months: term.months, rate: term.rate,
    startDay: term.start_day, endDay: term.end_day, state: term.state, interest: interestOf(term),
  }));
}

// What would it earn, starting today?
export function planTerm(amount, months) {
  if (!Number.isSafeInteger(amount) || amount < TERMS.min) throw new BankError(`a time deposit needs at least ${TERMS.min / 100} lira`);
  if (!Object.hasOwn(TERMS.rates, months)) throw new BankError(`a time deposit can take ${Object.keys(TERMS.rates).join(', ')} months`);
  const [start, end] = [today(), dayAfterMonths(today(), months)];
  return { endDay: end, rate: TERMS.rates[months], interest: interestOf({ amount, rate: TERMS.rates[months], start_day: start, end_day: end }) };
}
