import { randomBytes } from 'node:crypto';
import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';
import { notify } from './notifications.mjs';
import { hashPassword } from './password.mjs';
import { logStaff } from './staff-log.mjs';

const HOURS = 24;

// The customer forgot the password and came to the bank with an ID card. The staff gets a password that is shown once.
// It works for 24 hours, and only for choosing an own one. A dishonest staff member could use it too, so:
// their name stays in the log, the customer is told, and no money can leave for 24 hours (checkNoReset)
export async function resetPassword(staffId, userId) {
  const password = randomBytes(9).toString('base64url');
  const hash = await hashPassword(password);
  await change(() => {
    const { changes } = db.prepare("UPDATE users SET password_hash = ? WHERE id = ? AND role = 'customer' AND status = 'active'").run(hash, userId);
    if (changes === 0) throw new BankError('customer not found');
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM wrong_logins WHERE user_id = ?').run(userId); // they forgot it, so they typed it wrong many times
    db.prepare('DELETE FROM guesses WHERE user_id = ?').run(userId); // the new password was never guessed at
    db.prepare('INSERT INTO password_resets (user_id, staff_id) VALUES (?, ?)').run(userId, staffId);
    notify(userId, 'password reset');
    logStaff(staffId, 'password given', 'the customer forgot it', userId);
  });
  return password;
}

// Use it inside change(), before money goes to somebody else or out of an ATM
export function checkNoReset(userId) {
  const reset = db.prepare(`SELECT 1 FROM password_resets WHERE user_id = ? AND created_date > datetime('now', '-${HOURS} hours')`).get(userId);
  if (reset !== undefined) throw new BankError(`the bank gave you a new password, so no money can leave for ${HOURS} hours`);
}

// Whoever gives a customer a new password can log in as them. So for 30 days the same person doesn't lend them money too.
// In a bank with one staff member nobody else could, and there it's allowed
const LEND_DAYS = 30;
export function gavePassword(staffId, userId) {
  return db.prepare(`
    SELECT 1 FROM password_resets WHERE user_id = :userId AND staff_id = :staffId AND created_date > datetime('now', '-${LEND_DAYS} days')
      AND EXISTS (SELECT 1 FROM users WHERE role = 'staff' AND status = 'active' AND id <> :staffId)
  `).get({ userId, staffId }) !== undefined;
}

// Who gave this customer the last new password in those 30 days, and when
export const lastReset = (userId) => db.prepare(`
  SELECT users.name AS passwordFrom, password_resets.created_date AS passwordDate FROM password_resets JOIN users ON users.id = staff_id
  WHERE user_id = ? AND password_resets.created_date > datetime('now', '-${LEND_DAYS} days') ORDER BY password_resets.id DESC LIMIT 1
`).get(userId);

// Everybody who gave this customer a new password before that moment, the newest first. They could have made a payment after it.
// There is no end after 30 days: a report comes up to 90 days later, and by then the thief would be allowed to answer it
export const passwordGivers = (userId, date) => db.prepare(`
  SELECT staff_id AS staffId, users.name, password_resets.created_date AS date FROM password_resets JOIN users ON users.id = staff_id
  WHERE user_id = ? AND password_resets.created_date <= ? ORDER BY password_resets.id DESC
`).all(userId, date);

// The password from the staff was not used in time
export function hasRunOut(userId) {
  const { changed, late } = db.prepare(`
    SELECT changed, created_date <= datetime('now', '-${HOURS} hours') AS late FROM password_resets WHERE user_id = ? ORDER BY id DESC LIMIT 1
  `).get(userId) ?? {};
  return changed === 0 && late === 1;
}

// For the staff: who gave whom a new password, the newest 10
export function listResets() {
  return db.prepare(`
    SELECT customer.id AS userId, customer.name, customer.username, staff.name AS staff, changed, password_resets.created_date AS date
    FROM password_resets JOIN users AS customer ON customer.id = user_id JOIN users AS staff ON staff.id = staff_id ORDER BY password_resets.id DESC LIMIT 10
  `).all();
}
