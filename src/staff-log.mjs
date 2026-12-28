import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';

const PAGE_SIZE = 20;
const LOOK_MINUTES = 60; // reading the same account again within an hour is the same look

// Use it inside change(), together with what the staff did: either both are saved or nothing.
// staffId null = somebody at the server itself, with an npm run command
export function logStaff(staffId, what, detail, userId = null) {
  db.prepare('INSERT INTO staff_log (staff_id, what, user_id, detail) VALUES (?, ?, ?, ?)').run(staffId, what, userId, detail);
}

// 12345 -> "123.45", for the log. Only for amounts that are not below 0
export const logNumber = (kurus) => `${Math.floor(kurus / 100)}.${String(kurus % 100).padStart(2, '0')}`;
// 12345 -> "123.45 TRY"
export const logMoney = (kurus, currency) => `${logNumber(kurus)} ${currency}`;

// What a count of cash found
export const logDifference = (difference) => (difference === 0 ? 'nothing missing' : `${logNumber(Math.abs(difference))} ${difference < 0 ? 'missing' : 'too much'}`);

// Somebody at the bank reads a customer's history. Nothing changes, but it must not happen in secret:
// a staff member could look at what a neighbour earns.
// Saved BEFORE they see it. detail: what they looked at, like 'account 7'
export async function logLook(staffId, detail, userId) {
  const seen = () => db.prepare(`
    SELECT 1 FROM staff_log WHERE user_id = ? AND what = 'looked' AND staff_id IS ? AND detail = ? AND created_date > datetime('now', '-${LOOK_MINUTES} minutes')
  `).get(userId, staffId, detail) !== undefined;
  if (seen()) return; // without waiting for our turn to write
  await change(() => {
    if (!seen()) logStaff(staffId, 'looked', detail, userId);
  });
}

// Newest first, 20 rows, with a bookmark like in account-history.mjs
export function staffLog(bookmark) {
  if (bookmark !== undefined && (typeof bookmark !== 'string' || !/^[0-9]{1,15}$/.test(bookmark))) throw new BankError('this bookmark is not valid');
  const rows = db.prepare(`
    SELECT staff_log.id, staff.name AS staff, staff.username AS staffUsername, what, customer.id AS userId, customer.name, customer.username, detail, staff_log.created_date AS date
    FROM staff_log LEFT JOIN users AS staff ON staff.id = staff_id LEFT JOIN users AS customer ON customer.id = user_id AND customer.role = 'customer'
    WHERE staff_log.id < ? ORDER BY staff_log.id DESC LIMIT ${PAGE_SIZE + 1}
  `).all(bookmark === undefined ? Number.MAX_SAFE_INTEGER : Number(bookmark));
  const shown = rows.slice(0, PAGE_SIZE);
  return { rows: shown, next: rows.length > PAGE_SIZE ? String(shown.at(-1).id) : null };
}
