import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';
import { checkText } from './notes.mjs';
import { notify } from './notifications.mjs';
import { logStaff } from './staff-log.mjs';

const MAX_LETTERS = 300;
const PER_DAY = 20; // for one customer, so nobody can bury the staff in messages
const SHOWN = 50;

function clean(text) {
  const checked = checkText(text, 'message', MAX_LETTERS);
  if (checked === null) throw new BankError('please write a message');
  return checked;
}

export async function writeToBank(userId, text) {
  const checked = clean(text);
  await change(() => {
    const { n } = db.prepare("SELECT COUNT(*) AS n FROM messages WHERE user_id = ? AND staff_id IS NULL AND created_date > datetime('now', '-1 day')").get(userId);
    if (n >= PER_DAY) throw new BankError(`you can write at most ${PER_DAY} messages in 24 hours`);
    db.prepare('INSERT INTO messages (user_id, text) VALUES (?, ?)').run(userId, checked);
  });
}

// lastSeen: the newest message the staff had on the screen. If the customer wrote again meanwhile,
// or a colleague was faster, the answer may not fit any more
export async function answer(staffId, userId, text, lastSeen) {
  const checked = clean(text);
  await change(() => {
    const { last } = db.prepare('SELECT MAX(id) AS last FROM messages WHERE user_id = ?').get(userId);
    if (last === null) throw new BankError('this customer has not written anything');
    if (last !== lastSeen) throw new BankError('there is a newer message, please read it first', 409);
    db.prepare('INSERT INTO messages (user_id, staff_id, text) VALUES (?, ?, ?)').run(userId, staffId, checked);
    notify(userId, 'answer');
    logStaff(staffId, 'message', 'answered the customer', userId);
  });
}

// The newest 50 of one customer, oldest first. The customer sees "the bank", only the staff sees which colleague it was
export function conversation(userId, forStaff = false) {
  return db.prepare(`
    SELECT messages.id, staff_id IS NOT NULL AS fromBank, staff.name AS staff, text, messages.created_date AS date
    FROM messages LEFT JOIN users AS staff ON staff.id = staff_id WHERE user_id = ? ORDER BY messages.id DESC LIMIT ${SHOWN}
  `).all(userId).reverse().map(({ id, fromBank, staff, text, date }) => ({ fromBank: fromBank === 1, text, date, ...(forStaff ? { id, staff } : {}) }));
}

// For the staff: everybody who wrote, the ones without an answer first, and of those the one who waits longest
export function conversations() {
  return db.prepare(`
    SELECT users.id AS userId, users.name, users.username, last.text, last.created_date AS date, last.staff_id IS NULL AS waiting
    FROM messages AS last JOIN users ON users.id = last.user_id
    WHERE last.id IN (SELECT MAX(id) FROM messages GROUP BY user_id)
    ORDER BY waiting DESC, CASE WHEN last.staff_id IS NULL THEN last.id ELSE -last.id END LIMIT 100
  `).all().map((row) => ({ ...row, waiting: row.waiting === 1 }));
}
