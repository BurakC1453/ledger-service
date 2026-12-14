import { BankError } from './bank-error.mjs';
import { db } from './db.mjs';
import { checkPassword, hashPassword } from './password.mjs';

const MAX_TRIES = 3;
const REFUSED = 'wrong username or password. After 3 wrong tries you have to wait 15 minutes';

// Used when the username doesn't exist, so both cases take the same time
const nobody = hashPassword('nobody');

export function login(username, password) {
  if (typeof username !== 'string' || typeof password !== 'string') throw new BankError(REFUSED, 401);

  const user = db.prepare(`
    SELECT id, password_hash, status, failed_logins, locked_until > datetime('now') AS is_locked
    FROM users WHERE username = ?
  `).get(username);
  const correct = checkPassword(password, user === undefined ? nobody : user.password_hash);

  // Still waiting: refuse, even if the password is right
  if (user === undefined || user.is_locked) throw new BankError(REFUSED, 401);

  if (!correct) {
    const tries = user.failed_logins + 1;
    if (tries < MAX_TRIES) {
      db.prepare('UPDATE users SET failed_logins = ? WHERE id = ?').run(tries, user.id);
    } else {
      db.prepare("UPDATE users SET failed_logins = 0, locked_until = datetime('now', '+15 minutes') WHERE id = ?")
        .run(user.id);
    }
    throw new BankError(REFUSED, 401);
  }

  if (user.status !== 'active') throw new BankError('this user is closed');

  db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?').run(user.id);
  return user.id;
}
