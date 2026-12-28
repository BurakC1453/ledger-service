import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';
import { notify } from './notifications.mjs';
import { checkNotTerm } from './term-deposits.mjs';

// Use it inside change(), before money leaves an account. Money can always come in
export function checkNotFrozen(accountId) {
  const frozen = db.prepare('SELECT 1 FROM frozen_accounts WHERE account_id = ?').get(accountId);
  if (frozen !== undefined) throw new BankError('this account is frozen, no money can leave it until you unfreeze it');
}

// No password: it has to be fast, and a thief who freezes an account only helps
export async function freeze(accountId) {
  await change(() => {
    if (db.prepare('SELECT status FROM accounts WHERE id = ?').get(accountId).status !== 'active') throw new BankError('account is closed');
    checkNotTerm(accountId); // it is locked already, and its money has to come back on the last day
    db.prepare('INSERT OR IGNORE INTO frozen_accounts (account_id) VALUES (?)').run(accountId);
  });
}

// Everything of one customer at once ("This wasn't me", reports.mjs). Use it inside change(). A time deposit is locked anyway
export function freezeAll(userId) {
  db.prepare(`INSERT OR IGNORE INTO frozen_accounts (account_id)
    SELECT id FROM accounts WHERE user_id = ? AND status = 'active' AND id NOT IN (SELECT account_id FROM term_deposits)`).run(userId);
}

// The server asks for the password first, see server.mjs. After "This wasn't me" the old password is not enough: whoever made that
// payment may know it. So first a new one, and that also logs everybody else out
export async function unfreeze(userId, accountId) {
  await change(() => {
    const { reported, changed } = db.prepare(`
      SELECT (SELECT MAX(created_date) FROM payment_reports WHERE user_id = :userId) AS reported,
        (SELECT MAX(created_date) FROM notifications WHERE user_id = :userId AND type = 'password changed') AS changed
    `).get({ userId });
    if (reported !== null && (changed === null || changed < reported)) {
      throw new BankError('you reported a payment, so somebody may know your password. Change it on the Profile page first, then unfreeze', 409);
    }
    const { changes } = db.prepare('DELETE FROM frozen_accounts WHERE account_id = ?').run(accountId);
    if (changes > 0) notify(userId, 'unfrozen', { accountId });
  });
}
