import { randomBytes } from 'node:crypto';
import { BankError } from './bank-error.mjs';
import { checkRealBoss } from './boss.mjs';
import { change, db } from './db.mjs';
import { fingerprint } from './guard.mjs';
import { checkRequestId } from './receipt.mjs';
import { logStaff } from './staff-log.mjs';

// When a machine is installed: make its own secret key and save only the fingerprint.
// Whoever has a key can say "somebody put 5000 in", so only a boss gets one. staffId null = a command on the server
export async function addAtm(place, staffId = null) {
  const key = randomBytes(32).toString('hex');
  const atmId = await change(() => {
    if (staffId !== null) checkRealBoss(staffId);
    const { lastInsertRowid } = db.prepare('INSERT INTO atms (place, key_hash) VALUES (?, ?)').run(place, fingerprint(key));
    logStaff(staffId, 'ATM added', `ATM ${lastInsertRowid}, ${place}`.slice(0, 200));
    return lastInsertRowid;
  });
  return { atmId, key };
}

// A new key for a machine we already have: somebody lost the old one, or another computer takes its place.
// The old key stops working at once, so there is never more than one computer that is this ATM
export async function newAtmKey(atmId, staffId) {
  const key = randomBytes(32).toString('hex');
  return change(() => {
    checkRealBoss(staffId);
    const atm = db.prepare("UPDATE atms SET key_hash = ? WHERE id = ? AND status = 'active' RETURNING place").get(fingerprint(key), atmId);
    if (atm === undefined) throw new BankError('no open ATM with this number');
    logStaff(staffId, 'ATM new key', `ATM ${atmId}, ${atm.place}`.slice(0, 200));
    return { atmId, place: atm.place, key };
  });
}

// Did this staff member add this ATM, or give it a new key? Then they could invent money with it, so others check it.
// The staff log knows (the two functions above write 'ATM 7, place'), and nobody can change it
export function setUpThisAtm(staffId, atmId) {
  return db.prepare(`
    SELECT 1 FROM staff_log WHERE staff_id = ? AND what IN ('ATM added', 'ATM new key') AND CAST(substr(detail, 5) AS INTEGER) = ?
  `).get(staffId, atmId) !== undefined;
}

// Did this staff member decide about money on hold of this ATM and currency since its last count? Then they could
// say "jammed" for cash that came out, and count it away, so somebody else counts. The staff log knows who
// (finishWithdrawal writes 'withdrawal 12, ...'). A count is refused while one is waiting, so "since" is exact
export function decidedOnHold(staffId, atmId, currency) {
  return db.prepare(`
    SELECT 1 FROM staff_log JOIN entries ON entries.id = CAST(substr(detail, 12) AS INTEGER) JOIN accounts ON accounts.id = account_id
    WHERE staff_id = :staffId AND what = 'money on hold' AND entries.atm_id = :atmId AND accounts.currency = :currency
      AND entries.id > COALESCE((SELECT up_to FROM atm_counts WHERE atm_id = :atmId AND currency = :currency ORDER BY id DESC LIMIT 1), 0)
  `).get({ staffId, atmId, currency }) !== undefined;
}

// When a machine is stolen: its key stops working, the other machines don't notice
export async function closeAtm(atmId, staffId = null) {
  await change(() => {
    const atm = db.prepare('SELECT place, status FROM atms WHERE id = ?').get(atmId);
    if (atm === undefined) throw new BankError('ATM not found');
    if (atm.status === 'closed') return; // closing it again changes nothing
    db.prepare("UPDATE atms SET status = 'closed' WHERE id = ?").run(atmId);
    logStaff(staffId, 'ATM closed', `ATM ${atmId}, ${atm.place}`.slice(0, 200));
  });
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
  checkRequestId(requestId);

  const entry = db.prepare(`
    SELECT type, account_id, amount, balance_after, state FROM entries
    LEFT JOIN withdrawals ON entry_id = entries.id WHERE atm_id = ? AND request_id = ?
  `).get(atmId, requestId);
  if (entry === undefined) return undefined;

  if (entry.type !== type || entry.account_id !== accountId || entry.amount !== amount) {
    throw new BankError('this receipt number belongs to something else');
  }
  // Our answer makes the ATM give out cash, so after "paid" or "jammed" it must not get that answer again
  if (entry.state === 'paid' || entry.state === 'jammed') throw new BankError('this withdrawal is already finished', 409);
  return entry.balance_after;
}
