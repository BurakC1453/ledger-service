import { createHash, randomBytes } from 'node:crypto';
import { db } from './db.mjs';

function fingerprint(token) {
  return createHash('sha256').update(token).digest('hex');
}

// After a correct login: make a token and save only its fingerprint
export function startSession(userId) {
  db.exec("DELETE FROM sessions WHERE expires_at <= datetime('now')");

  const token = randomBytes(32).toString('hex');
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, datetime('now', '+5 minutes'))")
    .run(fingerprint(token), userId);
  return token;
}

// With every message: who is this? Every use starts the 5 minutes again
export function checkSession(token) {
  if (typeof token !== 'string') throw new Error('please log in again');

  const hash = fingerprint(token);
  const session = db.prepare(`
    SELECT sessions.user_id FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE token_hash = ? AND expires_at > datetime('now') AND users.status = 'active'
  `).get(hash);
  if (session === undefined) throw new Error('please log in again');

  db.prepare("UPDATE sessions SET expires_at = datetime('now', '+5 minutes') WHERE token_hash = ?").run(hash);
  return session.user_id;
}

// Is this account really theirs?
export function checkOwner(userId, accountId) {
  const account = db.prepare('SELECT id FROM accounts WHERE id = ? AND user_id = ?').get(accountId, userId);
  if (account === undefined) throw new Error('account not found');
}

export function endSession(token) {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(fingerprint(token));
}
