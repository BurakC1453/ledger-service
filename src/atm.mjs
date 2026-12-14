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
