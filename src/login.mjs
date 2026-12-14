import { BankError } from './bank-error.mjs';
import { db } from './db.mjs';
import { checkPassword, hashPassword } from './password.mjs';

const REFUSED = 'wrong username or password. After 3 wrong tries you have to wait 15 minutes';

// Used when the username doesn't exist, so both cases take the same time
const nobody = await hashPassword('nobody');

export async function login(username, password) {
  if (typeof username !== 'string' || typeof password !== 'string') throw new BankError(REFUSED, 401);

  // Count this try as wrong BEFORE checking the password. Checking is slow, and a thief could
  // send 100 guesses at the same moment, before the first wrong one is counted.
  // The 3rd try starts the 15 minutes. No row comes back if the user doesn't exist or has to wait
  const user = db.prepare(`
    UPDATE users SET
      locked_until = CASE WHEN failed_logins >= 2 THEN datetime('now', '+15 minutes') END,
      failed_logins = CASE WHEN failed_logins >= 2 THEN 0 ELSE failed_logins + 1 END
    WHERE username = ? AND (locked_until IS NULL OR locked_until <= datetime('now'))
    RETURNING id, password_hash, status
  `).get(username);

  const correct = await checkPassword(password, user === undefined ? nobody : user.password_hash);
  if (user === undefined || !correct) throw new BankError(REFUSED, 401);
  if (user.status !== 'active') throw new BankError('this user is closed');

  // It was right after all: forget the wrong tries
  db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?').run(user.id);
  return user.id;
}
