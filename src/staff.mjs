import { randomBytes } from 'node:crypto';
import { BankError } from './bank-error.mjs';
import { createUser } from './create-user.mjs';
import { change, db } from './db.mjs';

// A number in an address like /staff/withdrawals/7. Anything else is "not found", never a crash
export function numberFrom(text) {
  if (typeof text !== 'string' || !/^[0-9]{1,15}$/.test(text)) throw new BankError('not found');
  return Number(text);
}

// The staff looks for an account by its number, the owner's name or the owner's username. At most 50
export function findAccounts(search) {
  if (search !== undefined && (typeof search !== 'string' || search.length > 50)) throw new BankError('this search is not valid');
  // % and _ mean "anything" in LIKE: a name with them in it is searched as it is
  const like = search === undefined ? null : `%${search.replace(/[\\%_]/g, (sign) => `\\${sign}`)}%`;
  return db.prepare(`
    SELECT accounts.id, accounts.currency, accounts.balance, accounts.status,
      users.id AS userId, users.username, users.name, users.status AS userStatus, (
        SELECT COALESCE(SUM(amount), 0) FROM withdrawals JOIN entries ON entries.id = entry_id
        WHERE state = 'waiting' AND account_id = accounts.id
      ) AS onHold
    FROM accounts JOIN users ON users.id = accounts.user_id
    WHERE :like IS NULL OR users.name LIKE :like ESCAPE '\\' OR users.username LIKE :like ESCAPE '\\' OR CAST(accounts.id AS TEXT) = :search
    ORDER BY accounts.id LIMIT 50
  `).all({ like, search: search ?? null });
}

// Whose account is this? For the top of the staff's history page
export function accountOwner(accountId) {
  const owner = db.prepare(`
    SELECT accounts.id, accounts.currency, accounts.status, users.id AS userId, users.username, users.name
    FROM accounts JOIN users ON users.id = accounts.user_id WHERE accounts.id = ?
  `).get(accountId);
  if (owner === undefined) throw new BankError('account not found');
  return owner;
}

export function listAtms() {
  return db.prepare('SELECT id, place, status, created_date AS date FROM atms ORDER BY id').all();
}

// Staff is only made on the server: npm run staff add. The password is made up by the bank and shown once,
// or chosen with npm run staff add-own. A chosen one follows the same rules as a customer's password
export async function addStaff(username, name, password = randomBytes(12).toString('base64url')) {
  const userId = await createUser(username, password, name, 'staff');
  return { userId, password };
}

// When somebody leaves the bank: closed, never deleted, and every login of theirs ends now
export async function closeStaff(username) {
  await change(() => {
    const result = db.prepare("UPDATE users SET status = 'closed' WHERE username = ? AND role = 'staff' AND status = 'active' RETURNING id").get(username);
    if (result === undefined) throw new BankError('no active staff member with this username');
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(result.id);
  });
}
