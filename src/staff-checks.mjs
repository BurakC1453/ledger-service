import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';

// Check each other. Everything that can create money or let somebody in is shown to the others, and one of them says if it's right.
// It stops nothing: the bank would stand still when only one person is there. But nobody can do it unseen any more, not even a boss

const LATE_DAYS = 7;
const SHOWN = 50;
const WATCHED = ['ATM added', 'ATM new key', 'ATM closed', 'ATM counted', 'bag counted', 'own money', 'exchange rate', 'company added', 'loan', 'money on hold', 'password given', 'investigation closed', 'boss made', 'staff added', 'bank restored', 'alarm answered', 'day confirmed', 'report answered'];
const waiting = `staff_log LEFT JOIN staff_checks ON log_id = staff_log.id WHERE log_id IS NULL AND what IN (${WATCHED.map((what) => `'${what}'`)})`;

// A line is mine when I did it, or when it is about me: a command on the server has no staff_id, but says who it is about
const MINE = '(staff_log.staff_id IS :me OR staff_log.user_id IS :me)';
const NOT_MINE = `NOT ${MINE}`;
const RIGHT_DAYS = 30;
const RIGHT_SHOWN = 20;
// The number of the customer a line is about, for the button. Never the name: to see what a colleague did, nobody has to know for whom
const CUSTOMER = "(SELECT id FROM users WHERE users.id = staff_log.user_id AND role = 'customer') AS customerId";

// mine: what waits for somebody else. alone: there is nobody else
export function staffChecks(staffId) {
  const me = { me: staffId };
  return {
    toLook: toLook(me),
    waiting: countFor(staffId),
    mine: db.prepare(`SELECT COUNT(*) AS n, MIN(staff_log.created_date) AS oldest FROM ${waiting} AND ${MINE}`).get(me),
    alone: db.prepare("SELECT 1 FROM users WHERE role = 'staff' AND status = 'active' AND id <> ?").get(staffId) === undefined,
    notRight: notRight(),
    right: calledRight(me),
  };
}

// The oldest of every kind and person first, then the second oldest of every one, and so on:
// fifty small things can't hide a big one behind them
function toLook(me) {
  const late = `created_date < datetime('now', '-${LATE_DAYS} days')`;
  return db.prepare(`
    SELECT id, (SELECT name FROM users WHERE users.id = staff_id) AS staff, what, detail, customerId, created_date AS date, ${late} AS late
    FROM (
      SELECT staff_log.id, staff_log.staff_id, what, detail, staff_log.created_date, ${CUSTOMER},
        ROW_NUMBER() OVER (PARTITION BY what, staff_log.staff_id ORDER BY staff_log.id) AS turn
      FROM ${waiting} AND ${NOT_MINE}
    )
    ORDER BY turn, id LIMIT ${SHOWN}
  `).all(me).map((row) => ({ ...row, late: row.late === 1 }));
}

// What somebody said is not right, at once or later
function notRight() {
  return db.prepare(`
    SELECT staff_log.id, doer.name AS staff, what, detail, staff_log.created_date AS date,
      COALESCE(doubter.name, looker.name) AS saidBy, COALESCE(staff_doubts.created_date, staff_checks.created_date) AS saidDate,
      CASE WHEN staff_doubts.log_id IS NOT NULL THEN looker.name END AS rightBy
    FROM staff_checks JOIN staff_log ON staff_log.id = staff_checks.log_id
    LEFT JOIN users AS doer ON doer.id = staff_log.staff_id
    LEFT JOIN users AS looker ON looker.id = staff_checks.staff_id
    LEFT JOIN staff_doubts ON staff_doubts.log_id = staff_checks.log_id
    LEFT JOIN users AS doubter ON doubter.id = staff_doubts.staff_id
    WHERE fine = 0 OR staff_doubts.log_id IS NOT NULL ORDER BY saidDate DESC, staff_log.id DESC LIMIT ${SHOWN}
  `).all();
}

// Who said "right", so this is seen by everybody too. Lines from before the bank had this have nobody and are not shown.
// mayDoubt: it is not about me, so I may still say it is not right
function calledRight(me) {
  return db.prepare(`
    SELECT staff_log.id, doer.name AS staff, what, detail, ${CUSTOMER}, staff_log.created_date AS date,
      looker.name AS saidBy, staff_checks.created_date AS saidDate, ${NOT_MINE} AS mayDoubt
    FROM staff_checks JOIN staff_log ON staff_log.id = staff_checks.log_id
    LEFT JOIN users AS doer ON doer.id = staff_log.staff_id
    JOIN users AS looker ON looker.id = staff_checks.staff_id
    WHERE fine = 1 AND staff_checks.created_date > datetime('now', '-${RIGHT_DAYS} days') AND staff_checks.log_id NOT IN (SELECT log_id FROM staff_doubts)
    ORDER BY staff_checks.created_date DESC, staff_log.id DESC LIMIT ${RIGHT_SHOWN}
  `).all(me).map((row) => ({ ...row, mayDoubt: row.mayDoubt === 1 }));
}

// How many I should look at, for the first page
export const countFor = (staffId) => db.prepare(`SELECT COUNT(*) AS n FROM ${waiting} AND ${NOT_MINE}`).get({ me: staffId }).n;

// One answer for each, and it stays. fine = false: everybody sees it from now on, also the person who did it.
// "Right" is not the end: once, somebody may still say that it is not. Never the other way round
export async function checkStaffWork(staffId, logId, fine) {
  if (typeof fine !== 'boolean') throw new BankError('fine must be true or false');
  await change(() => {
    const row = Number.isSafeInteger(logId) ? db.prepare(`SELECT staff_id, user_id FROM staff_log WHERE id = ? AND what IN (${WATCHED.map(() => '?')})`).get(logId, ...WATCHED) : undefined;
    if (row === undefined) throw new BankError('there is nothing to look at with this number');
    if (row.staff_id === staffId || row.user_id === staffId) throw new BankError('this is your own work or about you, so somebody else has to look at it', 403);
    const before = db.prepare('SELECT fine FROM staff_checks WHERE log_id = ?').get(logId);
    if (before === undefined) return db.prepare('INSERT INTO staff_checks (log_id, staff_id, fine) VALUES (?, ?, ?)').run(logId, staffId, fine ? 1 : 0);
    const doubted = db.prepare('SELECT 1 FROM staff_doubts WHERE log_id = ?').get(logId) !== undefined;
    if (fine || before.fine === 0 || doubted) throw new BankError('somebody has already looked at this', 409);
    db.prepare('INSERT INTO staff_doubts (log_id, staff_id) VALUES (?, ?)').run(logId, staffId);
  });
}
