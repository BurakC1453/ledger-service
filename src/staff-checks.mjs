import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';

// Four eyes. Everything that can create money or let somebody in is shown to the others, and one of them says if it's right.
// It stops nothing: the bank would stand still when only one person is there. But nobody can do it unseen any more, not even a boss

const LATE_DAYS = 7;
const SHOWN = 50;
const WATCHED = ['ATM added', 'ATM new key', 'ATM closed', 'ATM counted', 'exchange rate', 'company added', 'loan', 'money on hold', 'password given', 'investigation closed', 'boss made', 'staff added', 'bank restored', 'alarm answered'];
const waiting = `staff_log LEFT JOIN staff_checks ON log_id = staff_log.id WHERE log_id IS NULL AND what IN (${WATCHED.map((what) => `'${what}'`)})`;

// Without the customer's name: to see what a colleague did, nobody has to know for whom.
// mine: what I did myself waits for somebody else. alone: there is nobody else
export function staffChecks(staffId) {
  const late = `staff_log.created_date < datetime('now', '-${LATE_DAYS} days')`;
  return {
    toLook: db.prepare(`
      SELECT staff_log.id, (SELECT name FROM users WHERE users.id = staff_log.staff_id) AS staff, what, detail, staff_log.created_date AS date, ${late} AS late
      FROM ${waiting} AND staff_log.staff_id IS NOT ? ORDER BY staff_log.id LIMIT ${SHOWN}
    `).all(staffId).map((row) => ({ ...row, late: row.late === 1 })),
    waiting: countFor(staffId),
    mine: db.prepare(`SELECT COUNT(*) AS n, MIN(staff_log.created_date) AS oldest FROM ${waiting} AND staff_log.staff_id = ?`).get(staffId),
    alone: db.prepare("SELECT 1 FROM users WHERE role = 'staff' AND status = 'active' AND id <> ?").get(staffId) === undefined,
    notRight: db.prepare(`
      SELECT staff_log.id, doer.name AS staff, what, detail, staff_log.created_date AS date, looker.name AS saidBy, staff_checks.created_date AS saidDate
      FROM staff_checks JOIN staff_log ON staff_log.id = log_id LEFT JOIN users AS doer ON doer.id = staff_log.staff_id JOIN users AS looker ON looker.id = staff_checks.staff_id
      WHERE fine = 0 ORDER BY log_id DESC LIMIT ${SHOWN}
    `).all(),
  };
}

// How many I should look at, for the first page
export const countFor = (staffId) => db.prepare(`SELECT COUNT(*) AS n FROM ${waiting} AND staff_log.staff_id IS NOT ?`).get(staffId).n;

// One answer for each, and it stays. fine = false: everybody sees it from now on, also the person who did it
export async function checkStaffWork(staffId, logId, fine) {
  if (typeof fine !== 'boolean') throw new BankError('fine must be true or false');
  await change(() => {
    const row = Number.isSafeInteger(logId) ? db.prepare(`SELECT staff_id FROM staff_log WHERE id = ? AND what IN (${WATCHED.map(() => '?')})`).get(logId, ...WATCHED) : undefined;
    if (row === undefined) throw new BankError('there is nothing to look at with this number');
    if (row.staff_id === staffId) throw new BankError('you did this yourself, so somebody else has to look at it', 403);
    if (db.prepare('SELECT 1 FROM staff_checks WHERE log_id = ?').get(logId) !== undefined) throw new BankError('somebody has already looked at this', 409);
    db.prepare('INSERT INTO staff_checks (log_id, staff_id, fine) VALUES (?, ?, ?)').run(logId, staffId, fine ? 1 : 0);
  });
}
