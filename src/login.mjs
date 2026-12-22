import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';
import { countTry, readLimit, tooManyTries } from './limits.mjs';
import { notify } from './notifications.mjs';
import { hasRunOut } from './password-reset.mjs';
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

// role: which entry was used. The wrong entry gets the same answer as a wrong password,
// so the customer entry can't be used to find out who is staff
export async function login(username, password, address, role = 'customer') {
  if (typeof username !== 'string' || typeof password !== 'string') throw new BankError(REFUSED, 401);
  await limitTries(counterName(username, address), address);

  // Count this try as wrong BEFORE checking the password. Checking is slow, and a thief could
  // send 100 guesses at the same moment, before the first wrong one is counted.
  // Counted for this user AT THIS ADDRESS only: a stranger's wrong passwords lock the stranger's address,
  // and the customer can still log in from their own. The 3rd try starts the 15 minutes.
  // Wrong tries older than 15 minutes don't count any more. undefined = the user doesn't exist or this address has to wait
  const user = await change(() => {
    const found = db.prepare('SELECT id, password_hash, status, role FROM users WHERE username = ?').get(username);
    if (found === undefined) return undefined;
    const counted = db.prepare(`
      INSERT INTO wrong_logins (user_id, address, failed, last_wrong_try) VALUES (:userId, :address, 1, datetime('now'))
      ON CONFLICT (user_id, address) DO UPDATE SET
        failed = CASE WHEN last_wrong_try <= datetime('now', '-15 minutes') THEN 1 WHEN failed >= 2 THEN 0 ELSE failed + 1 END,
        locked_until = CASE WHEN last_wrong_try > datetime('now', '-15 minutes') AND failed >= 2 THEN datetime('now', '+15 minutes') END,
        last_wrong_try = datetime('now')
      WHERE locked_until IS NULL OR locked_until <= datetime('now')
      RETURNING locked_until
    `).get({ userId: found.id, address });
    // Somebody tried 3 times: the customer should know, maybe it wasn't them
    if (counted?.locked_until && found.role === 'customer') found.warning = notify(found.id, 'locked');
    return counted === undefined ? undefined : found;
  });

  const correct = await checkPassword(password, user === undefined ? nobody : user.password_hash);
  if (user === undefined || !correct || user.role !== role) throw new BankError(REFUSED, 401);
  if (user.status !== 'active') throw new BankError('this user is closed');
  if (hasRunOut(user.id)) throw new BankError('this password from the bank has run out, please go to the bank again', 401);

  // It was right after all: forget the wrong tries at this address and remember the place.
  // Wrong tries somewhere else stay: those may be the thief's
  await change(() => {
    db.prepare('DELETE FROM wrong_logins WHERE user_id = ? AND address = ?').run(user.id, address);
    // The 3rd try was counted as wrong before it was checked, but it was right: no false alarm
    if (user.warning !== undefined) db.prepare('DELETE FROM notifications WHERE id = ?').run(user.warning);
    db.prepare(`
      DELETE FROM wrong_logins WHERE last_wrong_try <= datetime('now', '-15 minutes') AND (locked_until IS NULL OR locked_until <= datetime('now'))
    `).run();
    db.prepare('INSERT OR IGNORE INTO known_places (user_id, address) VALUES (?, ?)').run(user.id, address);
  });
  return { userId: user.id, passwordHash: user.password_hash };
}
