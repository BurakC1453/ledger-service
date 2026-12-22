import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';

const SHOWN = 30;

// Use it inside change(), together with what it's about: either both are saved or nothing.
// Gives back its id
export function notify(userId, type, { accountId = null, amount = null, name = null, note = null } = {}) {
  return db.prepare('INSERT INTO notifications (user_id, type, account_id, amount, name, note) VALUES (?, ?, ?, ?, ?, ?)')
    .run(userId, type, accountId, amount, name, note).lastInsertRowid;
}

export function notifications(userId) {
  return {
    unseen: db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND seen = 0').get(userId).n,
    rows: db.prepare(`
      SELECT notifications.id, type, account_id AS accountId, amount, currency, name, note, seen, notifications.created_date AS date
      FROM notifications LEFT JOIN accounts ON accounts.id = account_id
      WHERE notifications.user_id = ? ORDER BY notifications.id DESC LIMIT ${SHOWN}
    `).all(userId),
  };
}

// upTo: the newest one the screen showed. One that arrived meanwhile stays new
export async function markSeen(userId, upTo) {
  if (!Number.isSafeInteger(upTo)) throw new BankError('this notification does not exist');
  await change(() => db.prepare('UPDATE notifications SET seen = 1 WHERE user_id = ? AND id <= ? AND seen = 0').run(userId, upTo));
}
