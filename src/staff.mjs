import { randomBytes } from 'node:crypto';
import { CURRENCIES, countsOf, needsCount, seenNow } from './atm-count.mjs';
import { decidedOnHold, setUpThisAtm } from './atm.mjs';
import { BankError } from './bank-error.mjs';
import { isRealBoss } from './boss.mjs';
import { createUser } from './create-user.mjs';
import { change, db } from './db.mjs';
import { logStaff } from './staff-log.mjs';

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
    SELECT accounts.id, accounts.currency, accounts.balance, CASE WHEN accounts.id IN (SELECT account_id FROM frozen_accounts) THEN 'frozen' ELSE accounts.status END AS status,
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

// As long as a bag waits, nobody is told what should be in it: counted minus what stayed inside
const hideBag = (count) => (count.bag ? { ...count, leftInside: null } : count);

// The last count of every currency. mayCount: false = this staff member set up the machine, or is a boss. cantCount: the currencies
// they decided about money on hold in. No sums of the cash here: whoever counts could work out what should be inside
export function listAtms(staffId) {
  const had = db.prepare('SELECT EXISTS (SELECT 1 FROM entries JOIN accounts ON accounts.id = account_id WHERE atm_id = ? AND currency = ?) AS yes');
  return db.prepare('SELECT id, place, status, created_date AS date FROM atms ORDER BY id').all()
    .map((atm) => {
      const moved = CURRENCIES.filter((currency) => had.get(atm.id, currency).yes === 1).map((currency) => ({ currency }));
      const counts = countsOf(atm.id);
      const cantCount = CURRENCIES.filter((currency) => decidedOnHold(staffId, atm.id, currency));
      return { ...atm, counts: counts.map(hideBag), seen: seenNow(atm.id), mayCount: !setUpThisAtm(staffId, atm.id) && !isRealBoss(staffId), seesBooks: isRealBoss(staffId), cantCount, pleaseCount: needsCount(atm, moved, counts) };
    });
}

// Staff is only made on the server: npm run staff add. The password is made up by the bank and shown once,
// or chosen with npm run staff add-own. A chosen one follows the same rules as a customer's password
export async function addStaff(username, name, password = randomBytes(12).toString('base64url')) {
  const userId = await createUser(username, password, name, 'staff', (id) => logStaff(null, 'staff added', `${name} (${username})`, id));
  return { userId, password };
}

// When somebody leaves the bank: closed, never deleted, and every login of theirs ends now
export async function closeStaff(username) {
  await change(() => {
    const result = db.prepare("UPDATE users SET status = 'closed' WHERE username = ? AND role = 'staff' AND status = 'active' RETURNING id, name, username").get(username);
    if (result === undefined) throw new BankError('no active staff member with this username');
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(result.id);
    db.prepare('UPDATE bosses SET until = CURRENT_TIMESTAMP WHERE user_id = ? AND until IS NULL').run(result.id);
    logStaff(null, 'staff closed', `${result.name} (${result.username})`, result.id);
  });
}
