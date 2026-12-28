import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';
import { logStaff } from './staff-log.mjs';

// The bank believes the clock of this computer. With a clock one year ahead, a time deposit paid its interest a year early,
// and no check found it, because every number fit. So the bank compares today with the last day it closed

const MAX_DAYS_OFF = 10; // a holiday is normal, more is a question

// undefined = today looks right. day: what the clock says, lastClosed: the newest day the bank closed
export function strangeDay() {
  const { day, lastClosed, strange } = db.prepare(`
    WITH now AS (SELECT date('now', 'localtime') AS day), last AS (SELECT day FROM nights ORDER BY id DESC LIMIT 1)
    SELECT now.day, last.day AS lastClosed,
      julianday(now.day) - julianday(last.day) NOT BETWEEN 0 AND ${MAX_DAYS_OFF} AND now.day NOT IN (SELECT day FROM clock_checks) AS strange
    FROM now LEFT JOIN last
  `).get();
  return strange === 1 ? { day, lastClosed } : undefined; // no closed day yet: nothing to compare with
}

// For everything that counts days from today. Sending money and taking cash don't, so they always work
export function checkClock() {
  if (strangeDay() !== undefined) throw new BankError('the bank is not sure which day it is, a staff member has to look first', 409);
}

// Somebody looked at a calendar. day: what they saw on the screen, it may be past midnight by now. staffId null = on the server
export async function sayDayIsRight(day, staffId = null) {
  return change(() => {
    const today = db.prepare("SELECT date('now', 'localtime') AS day").get().day;
    if (day !== today) throw new BankError('it is another day now, please look again', 409);
    // Not strange, or two people at once: the answer is the same, and there is one line
    if (strangeDay() !== undefined) {
      db.prepare('INSERT INTO clock_checks (day, staff_id) VALUES (?, ?)').run(day, staffId);
      logStaff(staffId, 'day confirmed', day);
    }
    return { day };
  });
}
