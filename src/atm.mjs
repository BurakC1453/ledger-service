import { randomBytes } from 'node:crypto';
import { BankError } from './bank-error.mjs';
import { db } from './db.mjs';
import { fingerprint } from './guard.mjs';

// When a machine is installed: make its own secret key and save only the fingerprint
export function addAtm(place) {
  const key = randomBytes(32).toString('hex');
  const result = db.prepare('INSERT INTO atms (place, key_hash) VALUES (?, ?)').run(place, fingerprint(key));
  return { atmId: result.lastInsertRowid, key };
}

// When a machine is stolen: its key stops working, the other machines don't notice
export function closeAtm(atmId) {
  const result = db.prepare("UPDATE atms SET status = 'closed' WHERE id = ?").run(atmId);
  if (result.changes === 0) throw new BankError('ATM not found');
}

// With every cash message: is this really one of our machines?
export function checkAtm(key) {
  const atm = typeof key !== 'string' ? undefined
    : db.prepare("SELECT id FROM atms WHERE key_hash = ? AND status = 'active'").get(fingerprint(key));
  if (atm === undefined) throw new BankError('this machine is not allowed', 401);
  return atm.id;
}

// Every deposit and withdrawal has its own receipt number (requestId). If the answer got lost, the ATM
// sends the same message again. Then we give the first answer again, and the money doesn't move twice
export function findRepeat(atmId, requestId, type, accountId, amount) {
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(requestId)) {
    throw new BankError('a receipt number is needed');
  }

  const entry = db.prepare(`
    SELECT type, account_id, amount, balance_after FROM entries WHERE atm_id = ? AND request_id = ?
  `).get(atmId, requestId);
  if (entry === undefined) return undefined;

  if (entry.type !== type || entry.account_id !== accountId || entry.amount !== amount) {
    throw new BankError('this receipt number belongs to something else');
  }
  return entry.balance_after;
}
