import { decidedOnHold, setUpThisAtm } from './atm.mjs';
import { BankError } from './bank-error.mjs';
import { isRealBoss } from './boss.mjs';
import { change, db } from './db.mjs';
import { IS_BAG, fromSafeToAtm } from './safe.mjs';
import { logDifference, logNumber, logStaff } from './staff-log.mjs';

// Whoever has the key of an ATM can invent deposits, and a machine can pay out and then say "jammed".
// The bank's numbers look right both times. Only counting the real cash finds it

export const CURRENCIES = ['TRY', 'USD', 'EUR'];
// An ATM that nobody counted for so many days
const COUNT_EVERY_DAYS = 7;

// The newest movement of this machine, 0 = none yet
function lastEntry(atmId) {
  return db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM entries WHERE atm_id = ?').get(atmId).id;
}

// The newest movement, the newest count and which withdrawals are waiting: '57-3' or '57-3:12,13'. The staff page sends it back,
// so we notice a change in between. A count and a waiting withdrawal that is finished make no new movement, that's why they are
// in it too: two people who count the same cash would otherwise save it twice, and the second time it looks like too much
export function seenNow(atmId) {
  const waiting = db.prepare("SELECT entry_id AS id FROM withdrawals JOIN entries ON entries.id = entry_id WHERE state = 'waiting' AND atm_id = ? ORDER BY entry_id")
    .all(atmId).map((row) => row.id);
  const { id: lastCount } = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM atm_counts WHERE atm_id = ?').get(atmId);
  return `${lastEntry(atmId)}-${lastCount}${waiting.length === 0 ? '' : `:${waiting}`}`;
}

// The last count of each currency. staff is null for a command on the server. first: no count before it.
// bag: cash was taken out, and nobody counted it into the safe yet
export function countsOf(atmId) {
  return db.prepare(`
    SELECT currency, atm_counts.created_date AS date, users.name AS staff, counted, expected, counted - expected AS difference, left_inside AS leftInside, ${IS_BAG} AS bag,
      NOT EXISTS (SELECT 1 FROM atm_counts AS earlier WHERE earlier.atm_id = atm_counts.atm_id AND earlier.currency = atm_counts.currency AND earlier.id < atm_counts.id) AS first
    FROM atm_counts LEFT JOIN users ON users.id = staff_id
    WHERE atm_counts.id IN (SELECT MAX(id) FROM atm_counts WHERE atm_id = ? GROUP BY currency) ORDER BY currency DESC
  `).all(atmId).map((row) => ({ ...row, first: row.first === 1, bag: row.bag === 1 }));
}

// moved: the currencies this machine ever had cash of. A closed machine that was emptied needs nothing any more
export function needsCount(atm, moved, counts) {
  const old = db.prepare("SELECT strftime('%Y-%m-%d %H:%M:%f', 'now', ?) AS t").get(`-${COUNT_EVERY_DAYS} days`).t;
  return moved.some(({ currency }) => {
    const count = counts.find((row) => row.currency === currency);
    if (count === undefined) return true;
    if (atm.status === 'closed' && count.leftInside === 0) return false;
    return count.date < old;
  });
}

// counted: what was in the machine. leftInside: what stays there. seen: seenNow() from when the form was opened.
// staffId null = a command on the server. It always works, or a bank with one staff member could never count
export async function countAtm(atmId, { currency, counted, leftInside, seen }, staffId = null) {
  if (!CURRENCIES.includes(currency)) throw new BankError('the currency must be TRY, USD or EUR');
  for (const amount of [counted, leftInside]) {
    if (!Number.isSafeInteger(amount) || amount < 0) throw new BankError('an amount must be a whole number, 0 or above');
  }

  return change(() => {
    if (db.prepare('SELECT 1 FROM atms WHERE id = ?').get(atmId) === undefined) throw new BankError('ATM not found');
    const onServer = `On the server: npm run atm count ${atmId} ${currency} <counted> <left inside>`;
    if (staffId !== null && setUpThisAtm(staffId, atmId)) throw new BankError(`you set up this ATM, so somebody else has to count it. ${onServer}`, 403);
    if (staffId !== null && isRealBoss(staffId)) throw new BankError(`a boss sees the bank's books, so somebody else has to count it. ${onServer}`, 403);
    if (staffId !== null && decidedOnHold(staffId, atmId, currency)) {
      throw new BankError(`you decided about money on hold in this ATM, so somebody else has to count it. ${onServer}`, 403);
    }
    const upTo = lastEntry(atmId);
    if (staffId !== null && seen !== seenNow(atmId)) throw new BankError('somebody used or counted this ATM meanwhile, please look at the last count and count again', 409);
    // The next count says what stayed inside. Together with the count before, that is what should be in the bag
    const bag = db.prepare(`SELECT id FROM atm_counts WHERE atm_id = ? AND currency = ? AND ${IS_BAG}`).get(atmId, currency);
    if (staffId !== null && bag !== undefined) {
      throw new BankError(`first somebody has to count the bag of this ATM into the safe. On the server: npm run safe bag ${bag.id} <amount>`, 409);
    }
    // Nobody knows yet if this cash is still inside
    const waiting = db.prepare(`
      SELECT 1 FROM withdrawals JOIN entries ON entries.id = entry_id JOIN accounts ON accounts.id = account_id
      WHERE state = 'waiting' AND atm_id = ? AND currency = ?
    `).get(atmId, currency);
    if (waiting !== undefined) throw new BankError('first say what happened to the money on hold in this ATM', 409);

    const first = db.prepare('SELECT 1 FROM atm_counts WHERE atm_id = ? AND currency = ?').get(atmId, currency) === undefined;
    const expected = expectedInside(atmId, currency);
    const { lastInsertRowid } = db.prepare('INSERT INTO atm_counts (atm_id, currency, staff_id, expected, counted, left_inside, up_to) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(atmId, currency, staffId, expected, counted, leftInside, upTo);
    const difference = counted - expected;
    const countId = Number(lastInsertRowid);
    if (leftInside > counted) fromSafeToAtm(countId, currency, leftInside - counted, staffId);
    const isBag = counted > leftInside;
    // How much was taken out is not said: somebody else counts the bag into the safe, and must not know it before
    const moved = isBag ? ', cash taken out for the safe' : leftInside > counted ? `, ${logNumber(leftInside - counted)} put in` : '';
    logStaff(staffId, 'ATM counted', `ATM ${atmId}, ${currency}: ${logNumber(counted)} inside, ${logDifference(difference)}${moved}`);
    return { expected, counted, difference, first, bag: isBag ? countId : null };
  });
}

// What stayed inside at the last count, plus what came in since, minus what was paid out. atmId null = all machines together.
// A jammed withdrawal and its "money back" moved no cash
export function expectedInside(atmId, currency) {
  return db.prepare(`
    WITH last AS (
      SELECT atm_id, left_inside, up_to FROM atm_counts
      WHERE id IN (SELECT MAX(id) FROM atm_counts WHERE currency = :currency AND (:atmId IS NULL OR atm_id = :atmId) GROUP BY atm_id)
    )
    SELECT (SELECT COALESCE(SUM(left_inside), 0) FROM last)
      + COALESCE(SUM(CASE WHEN type = 'deposit' THEN amount WHEN type = 'withdrawal' AND state = 'paid' THEN -amount ELSE 0 END), 0) AS cash
    FROM entries JOIN accounts ON accounts.id = account_id LEFT JOIN withdrawals ON entry_id = entries.id LEFT JOIN last ON last.atm_id = entries.atm_id
    WHERE (:atmId IS NULL OR entries.atm_id = :atmId) AND currency = :currency AND entries.id > COALESCE(last.up_to, 0)
  `).get({ atmId, currency }).cash;
}
