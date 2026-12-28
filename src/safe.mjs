import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';
import { logDifference, logMoney, logNumber, logStaff } from './staff-log.mjs';

// The bank's safe. Cash that somebody takes out of a machine at a count is in a bag, and SOMEBODY ELSE counts it into the safe.
// Before this, that cash was just gone from the bank's eyes, and whoever counted a machine could take it home

const MOVES_SHOWN = 10;

// A bag is a count that took cash out and was not counted into the safe yet. For every SQL that has atm_counts in it
export const IS_BAG = '(atm_counts.counted > atm_counts.left_inside AND NOT EXISTS (SELECT 1 FROM safe_moves WHERE count_id = atm_counts.id))';

export const inSafe = (currency) => db.prepare('SELECT COALESCE(SUM(amount), 0) AS n FROM safe_moves WHERE currency = ?').get(currency).n;

// Use it inside change(). amount below 0 = out of the safe
function moveSafe({ currency, kind, countId = null, expected = null, amount, staffId = null }) {
  const inside = inSafe(currency);
  if (inside + amount < 0) throw new BankError(`there are only ${logMoney(inside, currency)} in the safe`, 409);
  if (!Number.isSafeInteger(inside + amount)) throw new BankError('this is more cash than a safe can hold');
  db.prepare('INSERT INTO safe_moves (currency, kind, count_id, expected, amount, staff_id) VALUES (?, ?, ?, ?, ?, ?)').run(currency, kind, countId, expected, amount, staffId);
}

// Cash that is put into a machine at a count comes out of the safe. Use it inside the change() of that count
export const fromSafeToAtm = (countId, currency, amount, staffId) => moveSafe({ currency, kind: 'to ATM', countId, amount: -amount, staffId });

// What should be in a bag is not said before somebody counted it, or they could just write that number down.
// Whoever counted this machine and currency since then knows it too: the next count starts from what stayed inside
const knowsBag = (staffId, bag) => db.prepare('SELECT 1 FROM atm_counts WHERE id >= ? AND atm_id = ? AND currency = ? AND staff_id = ?')
  .get(bag.id, bag.atmId, bag.currency, staffId) !== undefined;

const waitingBags = () => db.prepare(`
  SELECT atm_counts.id, atm_id AS atmId, place, currency, users.name AS staff, atm_counts.created_date AS date
  FROM atm_counts JOIN atms ON atms.id = atm_id LEFT JOIN users ON users.id = staff_id WHERE ${IS_BAG} ORDER BY atm_counts.id
`).all();

// staffId null = on the server
export function safeNow(staffId = null) {
  return {
    safe: db.prepare('SELECT currency, SUM(amount) AS amount FROM safe_moves GROUP BY currency ORDER BY currency DESC').all(),
    bags: waitingBags().map((bag) => ({ ...bag, mayCount: staffId === null || !knowsBag(staffId, bag) })),
    moves: db.prepare(`
      SELECT safe_moves.currency, kind, atm_id AS atmId, amount, amount - safe_moves.expected AS difference, users.name AS staff, safe_moves.created_date AS date
      FROM safe_moves LEFT JOIN atm_counts ON atm_counts.id = count_id LEFT JOIN users ON users.id = safe_moves.staff_id
      ORDER BY safe_moves.id DESC LIMIT ${MOVES_SHOWN}
    `).all(),
  };
}

// countId: the count that made the bag. The server command always works, or a bank with one staff member could never count one
export async function countBag(countId, amount, staffId = null) {
  if (!Number.isSafeInteger(amount) || amount < 0) throw new BankError('the amount must be a whole number, 0 or above');
  return change(() => {
    const bag = db.prepare(`
      SELECT id, atm_id AS atmId, currency, counted - left_inside AS expected, ${IS_BAG} AS waiting FROM atm_counts WHERE id = ? AND counted > left_inside
    `).get(countId);
    if (bag === undefined) throw new BankError('there is no bag with this number');
    if (staffId !== null && knowsBag(staffId, bag)) {
      throw new BankError(`you counted this ATM, so somebody else has to count the bag. On the server: npm run safe bag ${countId} <amount>`, 403);
    }
    if (bag.waiting === 0) throw new BankError('this bag is in the safe already', 409);
    moveSafe({ currency: bag.currency, kind: 'from ATM', countId, expected: bag.expected, amount, staffId });
    const difference = amount - bag.expected;
    logStaff(staffId, 'bag counted', `ATM ${bag.atmId}, ${bag.currency}: ${logNumber(amount)} in the bag, ${logDifference(difference)}`);
    return { atmId: bag.atmId, currency: bag.currency, expected: bag.expected, counted: amount, difference };
  });
}

// The owner of the bank brings cash, or takes some home (below 0). Only on the server: nobody on the staff page can make money
export async function moveOwnMoney(currency, amount) {
  if (!['TRY', 'USD', 'EUR'].includes(currency)) throw new BankError('the currency must be TRY, USD or EUR');
  if (!Number.isSafeInteger(amount) || amount === 0) throw new BankError('the amount must be a whole number, and not 0');
  return change(() => {
    moveSafe({ currency, kind: 'own money', amount });
    logStaff(null, 'own money', `${logMoney(Math.abs(amount), currency)} ${amount > 0 ? 'into' : 'out of'} the safe`);
    return inSafe(currency);
  });
}
