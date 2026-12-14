import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';
import { countTry, readLimit, tooManyTries } from './limits.mjs';
import { checkPassword, hashPassword } from './password.mjs';

const REFUSED = 'wrong username or password. After 3 wrong tries you have to wait 15 minutes';

// Used when the username doesn't exist, so both cases take the same time
const nobody = await hashPassword('nobody');

const PER_MINUTE = readLimit('LOGIN_LIMIT', 20);

// Joining and logging in are slow on purpose, so nobody may ask for them nonstop
export async function limitTries(what, address) {
  const who = `${what} ${address}`;
  const full = () => new BankError('too many tries, please wait a minute', 429);
  if (tooManyTries(who, PER_MINUTE)) throw full(); // cheap, without waiting for our turn to write
  await change(() => {
    if (tooManyTries(who, PER_MINUTE)) throw full();
    countTry(who);
  });
}

// Somebody who logged in from this address before gets their own counter there.
// Otherwise a thief in the same cafe could use up all 20 tries, and nobody else could log in
function counterName(username, address) {
  const known = db.prepare(`
    SELECT users.id FROM users JOIN known_places ON user_id = users.id WHERE username = ? AND address = ?
  `).get(username, address);
  return known === undefined ? 'login' : `login of ${known.id}`;
}

export async function login(username, password, address) {
  if (typeof username !== 'string' || typeof password !== 'string') throw new BankError(REFUSED, 401);
  await limitTries(counterName(username, address), address);

  // Count this try as wrong BEFORE checking the password. Checking is slow, and a thief could
  // send 100 guesses at the same moment, before the first wrong one is counted.
  // The 3rd try starts the 15 minutes. Wrong tries older than 15 minutes don't count any more. No row comes back if the user doesn't exist or has to wait
  const user = await change(() => db.prepare(`
    UPDATE users SET
      (failed_logins, locked_until) = (
        SELECT CASE WHEN recent >= 2 THEN 0 ELSE recent + 1 END, CASE WHEN recent >= 2 THEN datetime('now', '+15 minutes') END
        FROM (SELECT CASE WHEN last_wrong_try > datetime('now', '-15 minutes') THEN failed_logins ELSE 0 END AS recent)
      ),
      last_wrong_try = datetime('now')
    WHERE username = ? AND (locked_until IS NULL OR locked_until <= datetime('now'))
    RETURNING id, password_hash, status
  `).get(username));

  const correct = await checkPassword(password, user === undefined ? nobody : user.password_hash);
  if (user === undefined || !correct) throw new BankError(REFUSED, 401);
  if (user.status !== 'active') throw new BankError('this user is closed');

  // It was right after all: forget the wrong tries and remember the place
  await change(() => {
    db.prepare('UPDATE users SET failed_logins = 0, last_wrong_try = NULL, locked_until = NULL WHERE id = ?').run(user.id);
    db.prepare('INSERT OR IGNORE INTO known_places (user_id, address) VALUES (?, ?)').run(user.id, address);
  });
  return user.id;
}
