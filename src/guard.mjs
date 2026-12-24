import { createHash, randomBytes } from 'node:crypto';
import { BankError } from './bank-error.mjs';
import { change, changesStopped, db, isBusy } from './db.mjs';

// For long random secrets only. Passwords need the slow fingerprint in password.mjs
export function fingerprint(secret) {
  return createHash('sha256').update(secret).digest('hex');
}

// After a correct login: make a token and save only its fingerprint.
// passwordHash: the password that was checked. If it was changed in the meantime, the old one opens nothing
export async function startSession({ userId, passwordHash }) {
  const token = randomBytes(32).toString('hex');
  await change(() => {
    db.exec("DELETE FROM sessions WHERE expires_at <= datetime('now')");
    const { changes } = db.prepare(`
      INSERT INTO sessions (token_hash, user_id, expires_at)
      SELECT ?, id, datetime('now', '+5 minutes') FROM users WHERE id = ? AND password_hash = ?
    `).run(fingerprint(token), userId, passwordHash);
    if (changes === 0) throw new BankError('the password was just changed, please log in again', 401);
  });
  return token;
}

// Whose token is this? undefined = nobody's
export function findSession(token) {
  if (typeof token !== 'string') return undefined;
  return db.prepare(`
    SELECT user_id, users.role, token_hash, user_id IN (SELECT user_id FROM password_resets WHERE changed = 0) AS must_change, expires_at <= datetime('now', '+4 minutes') AS needs_time FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE token_hash = ? AND users.status = 'active'
      AND expires_at > datetime('now') AND started_at > datetime('now', '-8 hours')
  `).get(fingerprint(token));
}

// With every message: who is this? Every use starts the 5 minutes again,
// but after 8 hours it's over anyway, so a stolen token can't be kept alive forever.
// role: who may send this message, 'customer' or 'staff' (null = both, like logging out)
export function checkSession(token, role = 'customer') {
  const session = findSession(token);
  if (session === undefined) throw new BankError('please log in again', 401);
  if (role !== null && session.role !== role) throw new BankError('this is not allowed with your login', 403);

  // Logged in with a password from the staff: it only opens the page for choosing an own one
  if (role !== null && session.must_change) throw new BankError('please choose your own password first', 409);

  // Writing is slow, so we do it at most once a minute. If somebody else is writing right now,
  // skip it: looking at a balance must work even then. The next message tries again
  // In a damaged bank nothing is written, so this login ends after its 5 minutes
  if (session.needs_time && !changesStopped()) {
    try {
      db.prepare("UPDATE sessions SET expires_at = datetime('now', '+5 minutes') WHERE token_hash = ?").run(session.token_hash);
    } catch (error) {
      if (!isBusy(error)) throw error;
    }
  }
  return session.user_id;
}

// Is this account really theirs?
export function checkOwner(userId, accountId) {
  if (!Number.isSafeInteger(accountId)) throw new BankError('account not found');

  const account = db.prepare('SELECT id FROM accounts WHERE id = ? AND user_id = ?').get(accountId, userId);
  if (account === undefined) throw new BankError('account not found');
}

export async function endSession(token) {
  await change(() => db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(fingerprint(token)));
}

// "Log out everywhere", for when somebody stole a login
export async function endAllSessions(userId) {
  await change(() => db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId));
}
