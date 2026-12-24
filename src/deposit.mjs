import { findRepeat, setUpThisAtm } from './atm.mjs';
import { BankError } from './bank-error.mjs';
import { checkLog, nextNumber } from './check-log.mjs';
import { change, db } from './db.mjs';
import { checkRequestId } from './receipt.mjs';
import { logMoney, logStaff } from './staff-log.mjs';
import { checkNotTerm } from './term-deposits.mjs';

// One deposit is at most 5000.00, in kuruş (or cents, each currency on its own).
// A stolen ATM key can't create a fortune with one message
const MAX_DEPOSIT = 500_000;
// So many deposits in 30 minutes, and the staff looks at where the money came from.
// The customer isn't stopped and isn't told
const SUSPICIOUS_DEPOSITS = 20;
// So much money in 24 hours, also slowly, and the staff looks too. In kuruş (or cents), each currency on its own.
// What an earlier investigation already added up doesn't count again
const SUSPICIOUS_DAY = 5_000_000;
// One machine takes at most so much in 24 hours, per currency. A stolen key spread over many customers stops here
const MAX_ATM_DAY = 10_000_000;

// An investigation is about what happened before it: 24 hours for the slow kind, 30 minutes for the other.
// While it is open, everything that came later is shown too, so money invented afterwards is not hidden.
// Use it in a query that reads the table investigations
const WINDOW_START = `strftime('%Y-%m-%d %H:%M:%f', investigations.created_date,
  CASE WHEN investigations.id IN (SELECT investigation_id FROM long_investigations) THEN '-24 hours' ELSE '-30 minutes' END)`;

export async function deposit(userId, accountId, amount, atmId, requestId) {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new BankError('amount must be a whole number above 0');
  }
  if (amount > MAX_DEPOSIT) throw new BankError(`one deposit can be at most ${MAX_DEPOSIT / 100}.00`);

  return change(() => {
    // Check again now that the door is locked: the same message may have just been handled by another server
    const firstAnswer = findRepeat(atmId, requestId, 'deposit', accountId, amount);
    if (firstAnswer !== undefined) return firstAnswer;

    const account = db.prepare('SELECT balance, status FROM accounts WHERE id = ?').get(accountId);
    if (account === undefined) throw new BankError('account not found');
    if (account.status !== 'active') throw new BankError('account is closed');
    checkNotTerm(accountId);
    checkAtmNotFull(atmId, accountId, amount);
    checkLog(accountId, account.balance);

    const newBalance = account.balance + amount;
    if (!Number.isSafeInteger(newBalance)) throw new BankError('the balance would be too high');
    db.prepare('UPDATE accounts SET balance = ? WHERE id = ?').run(newBalance, accountId);
    db.prepare(`
      INSERT INTO entries (number, account_id, atm_id, request_id, type, amount, balance_before, balance_after)
      VALUES (?, ?, ?, ?, 'deposit', ?, ?, ?)
    `).run(nextNumber(), accountId, atmId, requestId, amount, account.balance, newBalance);
    watchDeposits(userId, accountId);
    return newBalance;
  });
}

export function wasCounted(userId, atmId, requestId) {
  checkRequestId(requestId);
  return db.prepare(`
    SELECT 1 FROM entries JOIN accounts ON accounts.id = account_id
    WHERE atm_id = ? AND request_id = ? AND type = 'deposit' AND user_id = ?
  `).get(atmId, requestId, userId) !== undefined;
}

// Use it inside change(), so two servers can't both fill the last place.
// MIN: a sum too big for JavaScript must not crash, and above the limit it doesn't matter how far above
function checkAtmNotFull(atmId, accountId, amount) {
  const { total } = db.prepare(`
    SELECT MIN(COALESCE(SUM(entries.amount), 0), ${MAX_ATM_DAY}) AS total FROM entries
    CROSS JOIN accounts ON accounts.id = entries.account_id
    WHERE entries.atm_id = :atmId AND type = 'deposit' AND entries.created_date > :since
      AND accounts.currency = (SELECT currency FROM accounts WHERE id = :accountId)
  `).get({ atmId, accountId, since: ago('-24 hours') });
  if (total + amount > MAX_ATM_DAY) throw new BankError('this machine is full, please use another one');
}

const ago = (time) => db.prepare("SELECT strftime('%Y-%m-%d %H:%M:%f', 'now', ?) AS t").get(time).t;

// All accounts of the customer count together, so a second account doesn't hide anything.
// One deposit can open one of each kind: the short one alone would hide money that came in slowly. Use it inside change()
function watchDeposits(userId, accountId) {
  watchMany(userId);
  watchMuch(userId, accountId);
}

// Many deposits in 30 minutes. No new one while the last one of this kind is younger than 30 minutes
function watchMany(userId) {
  const since = ago('-30 minutes');
  const { deposits } = countDeposits(userId, since);
  if (deposits < SUSPICIOUS_DEPOSITS) return;

  db.prepare(`
    INSERT INTO investigations (user_id, deposits)
    SELECT :userId, :deposits WHERE NOT EXISTS (SELECT 1 FROM investigations WHERE user_id = :userId AND created_date > :since
      AND id NOT IN (SELECT investigation_id FROM long_investigations))
  `).run({ userId, deposits, since });
}

// Much money in 24 hours, in the currency of this deposit. Only what no earlier investigation of this customer
// added up, so another 50 000 opens the next one
function watchMuch(userId, accountId) {
  const since = ago('-24 hours');
  const { currency } = db.prepare('SELECT currency FROM accounts WHERE id = ?').get(accountId);
  const { seen } = db.prepare(`
    SELECT COALESCE(MAX(up_to), 0) AS seen FROM investigation_sums JOIN investigations ON investigations.id = investigation_id
    WHERE user_id = ? AND currency = ?
  `).get(userId, currency);
  const { total } = db.prepare(`
    SELECT MIN(COALESCE(SUM(entries.amount), 0), ${SUSPICIOUS_DAY}) AS total FROM accounts
    JOIN entries ON entries.account_id = accounts.id AND type = 'deposit' AND entries.created_date > :since AND entries.id > :seen
    WHERE accounts.user_id = :userId AND accounts.currency = :currency
  `).get({ userId, currency, since, seen });
  if (total < SUSPICIOUS_DAY) return;

  const { lastInsertRowid } = db.prepare('INSERT INTO investigations (user_id, deposits) VALUES (?, ?)').run(userId, countDeposits(userId, since).deposits);
  db.prepare('INSERT INTO long_investigations (investigation_id) VALUES (?)').run(lastInsertRowid);
  db.prepare('INSERT INTO investigation_sums (investigation_id, currency, up_to) VALUES (?, ?, (SELECT MAX(id) FROM entries))').run(lastInsertRowid, currency);
}

function countDeposits(userId, since) {
  return db.prepare(`
    SELECT COUNT(*) AS deposits FROM accounts
    JOIN entries ON entries.account_id = accounts.id AND type = 'deposit' AND entries.created_date > :since
    WHERE accounts.user_id = :userId
  `).get({ userId, since });
}

// Nobody checks their own work: did this staff member set up a machine that took these deposits?
// Also the ones after it was opened
function setUpTheAtm(staffId, investigationId) {
  return db.prepare(`
    SELECT DISTINCT entries.atm_id AS atmId FROM investigations JOIN accounts ON accounts.user_id = investigations.user_id
    JOIN entries ON entries.account_id = accounts.id AND type = 'deposit'
    WHERE investigations.id = ?
      AND entries.created_date > ${WINDOW_START}
  `).all(investigationId).some(({ atmId }) => setUpThisAtm(staffId, atmId));
}

// '11 deposits, 55000.00 TRY': what an investigation was about
function investigatedDeposits(investigationId) {
  const sums = db.prepare(`
    SELECT accounts.currency, COUNT(*) AS deposits, SUM(entries.amount) AS total FROM investigations
    JOIN accounts ON accounts.user_id = investigations.user_id
    JOIN entries ON entries.account_id = accounts.id AND type = 'deposit' AND entries.created_date > ${WINDOW_START}
    WHERE investigations.id = ? GROUP BY accounts.currency
  `).all(investigationId);
  const deposits = sums.reduce((n, sum) => n + sum.deposits, 0);
  return [`${deposits} ${deposits === 1 ? 'deposit' : 'deposits'}`, ...sums.map((sum) => logMoney(sum.total, sum.currency))].join(', ');
}

// The newest deposit of this customer. The staff page sends it back when somebody closes the investigation,
// so money that came in after they looked is not closed with it
const seenDeposit = (userId) => db.prepare(`
  SELECT COALESCE(MAX(entries.id), 0) AS id FROM accounts JOIN entries ON entries.account_id = accounts.id AND type = 'deposit' WHERE accounts.user_id = ?
`).get(userId).id;

// Everything the staff still has to look at, oldest first, with what happened from 30 minutes or 24 hours before it (minutes says which) until now.
// mayClose: false = this staff member set up the machine, somebody else has to look
export function openInvestigations(staffId = null) {
  return db.prepare(`
    SELECT investigations.id, users.id AS user_id, users.username, users.name, (
        SELECT COUNT(*) FROM accounts JOIN entries ON entries.account_id = accounts.id AND type = 'deposit'
        WHERE accounts.user_id = users.id AND entries.created_date > ${WINDOW_START}
      ) AS deposits,
      investigations.created_date AS date,
      CASE WHEN investigations.id IN (SELECT investigation_id FROM long_investigations) THEN 1440 ELSE 30 END AS minutes,
      (SELECT group_concat(currency || ' ' || total, ', ') FROM (
        SELECT accounts.currency, printf('%.2f', SUM(entries.amount) / 100.0) AS total
        FROM accounts JOIN entries ON entries.account_id = accounts.id AND type = 'deposit'
        WHERE accounts.user_id = users.id
          AND entries.created_date > ${WINDOW_START}
        GROUP BY accounts.currency
      )) AS totals,
      (SELECT group_concat(DISTINCT entries.atm_id) FROM accounts JOIN entries ON entries.account_id = accounts.id AND type = 'deposit'
        WHERE accounts.user_id = users.id
          AND entries.created_date > ${WINDOW_START}) AS atms
    FROM investigations JOIN users ON users.id = investigations.user_id
    WHERE state = 'open' ORDER BY investigations.id
  `).all().map((row) => ({ ...row, seen: seenDeposit(row.user_id), mayClose: staffId === null || !setUpTheAtm(staffId, row.id) }));
}

// seen: from openInvestigations, when the person looked. staffId null = a command on the server, without seen.
// It always works, or a bank with one staff member could never finish
export async function closeInvestigation(id, staffId = null, seen = undefined) {
  await change(() => {
    if (staffId !== null && setUpTheAtm(staffId, id)) throw new BankError(`you set up this ATM, so somebody else has to close this investigation. On the server: npm run investigate done ${id}`, 403);
    const closed = db.prepare(`
      UPDATE investigations SET state = 'closed', closed_date = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE id = ? AND state = 'open' RETURNING user_id
    `).get(id);
    if (closed === undefined) throw new BankError('no open investigation with this number');
    if (staffId !== null && seen !== seenDeposit(closed.user_id)) throw new BankError('more money came in meanwhile, please look at it again', 409);
    // With the numbers, so whoever checks this sees what was closed. No name
    logStaff(staffId, 'investigation closed', `investigation ${id}: ${investigatedDeposits(id)}`, closed.user_id);
  });
}
