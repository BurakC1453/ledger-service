import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';
import { logStaff } from './staff-log.mjs';

// May this staff member do a boss's work? A bank that never had a boss works like before: everybody may.
// Asked with every message, so it ends at once when somebody isn't a boss any more
export function isBoss(staffId) {
  if (db.prepare('SELECT 1 FROM bosses LIMIT 1').get() === undefined) return true;
  return db.prepare('SELECT 1 FROM bosses WHERE user_id = ? AND until IS NULL').get(staffId) !== undefined;
}

export function checkBoss(staffId) {
  if (!isBoss(staffId)) throw new BankError('only a boss can do this', 403);
}

export const isRealBoss = (staffId) => db.prepare('SELECT 1 FROM bosses WHERE user_id = ? AND until IS NULL').get(staffId) !== undefined;

// For work that can create money (an ATM, a first exchange rate, much lent money). Here "no boss yet" doesn't mean everybody: until there is one, only the server can do it
export function checkRealBoss(staffId) {
  if (isRealBoss(staffId)) return;
  if (db.prepare('SELECT 1 FROM bosses WHERE until IS NULL').get() !== undefined) throw new BankError('only a boss can do this', 403);
  throw new BankError('only a boss can do this, and this bank has none. On the server: npm run staff boss <username>', 403);
}

// Only on the server: npm run staff boss zeynep / npm run staff no-boss zeynep
export async function setBoss(username, boss) {
  await change(() => {
    const user = db.prepare("SELECT id, name, username FROM users WHERE username = ? AND role = 'staff' AND status = 'active'").get(username);
    if (user === undefined) throw new BankError('no active staff member with this username');
    const now = db.prepare('SELECT 1 FROM bosses WHERE user_id = ? AND until IS NULL').get(user.id) !== undefined;
    if (now === boss) throw new BankError(boss ? 'this staff member is already a boss' : 'this staff member is not a boss');
    if (boss) db.prepare('INSERT INTO bosses (user_id) VALUES (?) ON CONFLICT (user_id) DO UPDATE SET since = CURRENT_TIMESTAMP, until = NULL').run(user.id);
    else db.prepare('UPDATE bosses SET until = CURRENT_TIMESTAMP WHERE user_id = ?').run(user.id);
    logStaff(null, boss ? 'boss made' : 'boss ended', `${user.name} (${user.username})`, user.id);
  });
}
