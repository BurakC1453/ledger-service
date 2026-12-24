import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';
import { endSession, fingerprint } from './guard.mjs';
import { readLimit } from './limits.mjs';
import { limitTries } from './login.mjs';
import { checkPassword } from './password.mjs';

// So much may leave in 24 hours without the password, in kuruş (or cents). 100 000 = 1000.00, each currency on its own
const FREE_PER_DAY = readLimit('FREE_PER_DAY', 100_000);
const MAX_WRONG = 3;

// A thief with the phone has the login, but not the password.
// Transfers and ATM withdrawals share the same 1000, or the thief would get 1000 of each.
// All accounts of the customer count together, and slices count as one sum. Money that stayed with
// the same customer doesn't count, a jammed withdrawal doesn't, and neither does what was already approved
export function needsApproval(userId, currency, amount) {
  return goneIn24Hours(userId, currency, true) + amount > FREE_PER_DAY;
}

// How much left in the last 24 hours. onlyFree: without what the password approved
export function goneIn24Hours(userId, currency, onlyFree = false) {
  return goneSince(userId, currency, db.prepare("SELECT strftime('%Y-%m-%d %H:%M:%f', 'now', '-24 hours') AS t").get().t, onlyFree);
}

// since: a time like in the log, in UTC
export function goneSince(userId, currency, since, onlyFree = false) {
  const { gone } = db.prepare(`
    SELECT (
      SELECT COALESCE(SUM(transfers.amount), 0)
      FROM accounts AS mine
      JOIN transfers ON transfers.sender_account_id = mine.id
      JOIN accounts AS other ON other.id = transfers.receiver_account_id
      WHERE mine.user_id = :userId AND mine.currency = :currency AND other.user_id <> :userId
        AND (approved = 0 OR :onlyFree = 0) AND transfers.created_date > :since
    ) + (
      SELECT COALESCE(SUM(entries.amount), 0)
      FROM accounts AS mine
      JOIN entries ON entries.account_id = mine.id
      JOIN withdrawals ON withdrawals.entry_id = entries.id
      WHERE mine.user_id = :userId AND mine.currency = :currency AND type = 'withdrawal' AND (approved = 0 OR :onlyFree = 0)
        AND state <> 'jammed' AND entries.created_date > :since
    ) AS gone
  `).get({ userId, currency, onlyFree: onlyFree ? 1 : 0, since });
  return gone;
}

// Is it really the customer? The 3rd wrong password logs this phone out.
// Strangers can't use this up, because they don't have the login
export async function approve(userId, token, password) {
  if (typeof password !== 'string') throw new BankError('wrong password', 403);
  await limitTries('approval', userId);

  // Counted BEFORE checking, like in login: 100 guesses at the same moment are still only 3 tries
  const session = await change(() => db.prepare(`
    UPDATE sessions SET wrong_approvals = wrong_approvals + 1
    WHERE token_hash = ? AND wrong_approvals < ${MAX_WRONG} RETURNING wrong_approvals
  `).get(fingerprint(token)));
  if (session === undefined) throw new BankError('wrong password', 403);

  const user = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId);
  if (!await checkPassword(password, user.password_hash)) {
    if (session.wrong_approvals < MAX_WRONG) throw new BankError('wrong password', 403);
    await endSession(token);
    throw new BankError('3 wrong passwords, please log in again', 401);
  }
  await change(() => db.prepare('UPDATE sessions SET wrong_approvals = 0 WHERE token_hash = ?').run(fingerprint(token)));
}
