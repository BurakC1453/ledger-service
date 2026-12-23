// A backup is from before. What was locked out since then must stay locked out, or going back would wake up
// a stolen ATM key, a staff member who left, or an old password. The COPY of the backup is changed, only in
// that direction: nothing is ever opened, unfrozen or given rights. Used by restore.mjs

import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const NOT_COMPARED = 'Nothing could be compared with the bank of today.\nBefore you open the bank, look at the ATMs and the staff: somebody who was locked out may be back.';

// Gives back the lines to print. copyFile: the backup that is about to take its place. todayFile: the bank of
// today, or null if there is none. backupName: for the staff log
export function keepLockedOut(copyFile, todayFile, backupName) {
  const copy = new DatabaseSync(copyFile);
  let today;
  try {
    copy.exec('PRAGMA journal_mode = DELETE'); // everything stays in the one file that takes the bank's place
    try {
      if (todayFile === null || !existsSync(todayFile)) return notCompared(copy, backupName);
      today = new DatabaseSync(todayFile, { readOnly: true });
      return inOneStep(copy, () => compare(copy, today, backupName)) ?? notCompared(copy, backupName);
    } catch (error) {
      return [...notCompared(copy, backupName), `(${error.message})`];
    }
  } finally {
    today?.close();
    copy.close();
  }
}

// All of it is saved in the copy, or nothing
function inOneStep(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

// The logins end and the log says it, also when there was nothing to compare with
function notCompared(copy, backupName) {
  try {
    inOneStep(copy, () => {
      endLogins(copy);
      log(copy, `${backupName}: nothing could be compared with the bank of today, look at the ATMs and the staff`);
    });
  } catch (error) {
    return [NOT_COMPARED, `The staff log of the backup could not be written: ${error.message}`];
  }
  return [NOT_COMPARED];
}

// Banks can be from different versions (8 and newer): only what both of them have is used
const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name);
const has = (db, table) => columns(db, table).length > 0;
const rows = (db, table) => (has(db, table) ? db.prepare(`SELECT * FROM ${table}`).all() : []);

function endLogins(copy) {
  if (has(copy, 'sessions')) copy.exec('DELETE FROM sessions');
}

function log(copy, detail) {
  if (has(copy, 'staff_log')) copy.prepare("INSERT INTO staff_log (staff_id, what, detail) VALUES (NULL, 'bank restored', ?)").run(detail.slice(0, 200));
}

// undefined = the bank of today has none of these people, it is another bank
function compare(copy, today, backupName) {
  // The same person or machine: not only the same number, an emptied bank gives the numbers out again
  const same = (a, b) => b !== undefined && a.created_date === b.created_date;
  const todayUsers = new Map(rows(today, 'users').map((user) => [user.id, user]));
  const people = rows(copy, 'users')
    .map((user) => [user, todayUsers.get(user.id)])
    .filter(([user, now]) => same(user, now) && user.username === now.username);
  if (people.length === 0) return undefined;

  const closed = [];
  const atmKeys = [];
  const todayAtms = new Map(rows(today, 'atms').map((atm) => [atm.id, atm]));
  for (const atm of rows(copy, 'atms')) {
    const now = todayAtms.get(atm.id);
    if (!same(atm, now) || atm.place !== now.place || atm.status === 'closed') continue;
    if (now.status === 'closed') {
      copy.prepare("UPDATE atms SET status = 'closed' WHERE id = ?").run(atm.id);
      closed.push(`ATM ${atm.id} (${atm.place})`);
    } else if (now.key_hash !== atm.key_hash) {
      // A fingerprint of no key at all. A boss gives it a new key, so the log knows who
      copy.prepare('UPDATE atms SET key_hash = ? WHERE id = ?').run(randomBytes(32).toString('hex'), atm.id);
      atmKeys.push(atm.id);
    }
  }

  let passwords = 0;
  const lockedPasswords = [];
  for (const [user, now] of people) {
    if (user.status !== 'closed' && now.status === 'closed') {
      copy.prepare("UPDATE users SET status = 'closed' WHERE id = ?").run(user.id);
      closed.push(`${user.role === 'staff' ? 'staff member' : 'customer'} ${user.username}`);
    }
    if (user.password_hash !== now.password_hash) {
      const kept = keepResets(copy, today, user.id);
      // random bytes in the shape of a fingerprint: no password fits it
      const hash = kept ? now.password_hash : `${randomBytes(16).toString('hex')}:${randomBytes(64).toString('hex')}`;
      copy.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, user.id);
      if (!kept) lockedPasswords.push(user.username);
      passwords++;
    }
  }

  const notBoss = endBosses(copy, today, people);
  const frozen = keepFrozen(copy, today, people);
  const companies = endCompanies(copy, today, people);
  const orders = stopOrders(copy, today, people);
  const limits = keepLimits(copy, today, people);
  // Without any boss row the old rule holds: everybody on the staff may do a boss's work
  const noBoss = has(copy, 'bosses') && rows(copy, 'bosses').length === 0 && rows(today, 'bosses').length > 0;
  endLogins(copy);
  const lost = onlyToday(copy, today);
  log(copy, `${backupName}: ${closed.length} closed, ${passwords} new passwords, ${atmKeys.length} ATM keys, ${notBoss.length} no boss, ${frozen.accounts.length} frozen, ${companies.length} companies, ${orders} orders, ${limits} limits, ${lost} movements lost`);

  return [
    closed.length > 0 && `Closed again: ${closed.join(', ')}`,
    notBoss.length > 0 && `No boss any more: ${notBoss.join(', ')}`,
    frozen.accounts.length > 0 && `Frozen again: account ${frozen.accounts.join(', ')}`,
    companies.length > 0 && `Off the list of companies again: account ${companies.join(', ')}`,
    orders > 0 && `Stopped payment orders stay stopped: ${orders}`,
    limits > 0 && `Lower daily limits stay: ${limits}`,
    noBoss && 'This backup is from before the bank had a boss: every staff member can do most of a boss\'s work until you choose one (npm run staff boss <username>).',
    passwords > 0 && `New passwords stay: ${passwords} ${passwords === 1 ? 'person' : 'people'}`,
    lockedPasswords.length > 0 && `Needs a new password from the staff (who gave the last one is not in the backup): ${lockedPasswords.join(', ')}`,
    ...atmKeys.map((id) => `ATM ${id} needs a new key`),
    frozen.tooOld > 0 && `The backup is too old to remember frozen accounts. Freeze them again after the upgrade: ${frozen.tooOld}`,
    lost > 0 && `${lost} ${lost === 1 ? 'movement is' : 'movements are'} only in the bank of before.`,
  ].filter(Boolean);
}

// A password from the staff only works until the customer has chosen an own one. The row that says so comes along,
// or it would work without being changed. false = it can't come along, the staff member is not in the backup
function keepResets(copy, today, userId) {
  if (!has(copy, 'password_resets') || !has(today, 'password_resets')) return true;
  const waiting = today.prepare('SELECT * FROM password_resets WHERE user_id = ? AND changed = 0 ORDER BY id').all(userId);
  // An own password of today: an old row of the backup must not say that it has run out
  if (waiting.length === 0) {
    copy.prepare('UPDATE password_resets SET changed = 1 WHERE user_id = ?').run(userId);
    return true;
  }
  const shared = columns(copy, 'password_resets').filter((name) => name !== 'id' && columns(today, 'password_resets').includes(name));
  const known = copy.prepare('SELECT 1 FROM password_resets WHERE user_id = ? AND staff_id = ? AND created_date = ? AND changed = 0');
  const staff = copy.prepare('SELECT 1 FROM users WHERE id = ? AND username = ? AND created_date = ?');
  const staffToday = today.prepare('SELECT id, username, created_date FROM users WHERE id = ?');
  const add = copy.prepare(`INSERT INTO password_resets (${shared}) VALUES (${shared.map(() => '?')})`);
  for (const row of waiting) {
    const { id, username, created_date: created } = staffToday.get(row.staff_id);
    if (staff.get(id, username, created) === undefined) return false;
    if (known.get(row.user_id, row.staff_id, row.created_date) === undefined) add.run(...shared.map((name) => row[name]));
  }
  return true;
}

function endBosses(copy, today, people) {
  if (!has(copy, 'bosses') || !has(today, 'bosses')) return [];
  const bossToday = today.prepare('SELECT 1 FROM bosses WHERE user_id = ? AND until IS NULL');
  const end = copy.prepare('UPDATE bosses SET until = CURRENT_TIMESTAMP WHERE user_id = ? AND until IS NULL');
  return people.filter(([user]) => bossToday.get(user.id) === undefined && end.run(user.id).changes === 1).map(([user]) => user.username);
}

function keepFrozen(copy, today, people) {
  const accounts = [];
  const frozenToday = rows(today, 'frozen_accounts');
  if (!has(copy, 'frozen_accounts')) return { accounts, tooOld: frozenToday.length };
  const owners = new Set(people.map(([user]) => user.id));
  const find = (db, id) => db.prepare('SELECT * FROM accounts WHERE id = ?').get(id);
  const shared = columns(copy, 'frozen_accounts').filter((name) => columns(today, 'frozen_accounts').includes(name));
  for (const row of frozenToday) {
    const [before, now] = [find(copy, row.account_id), find(today, row.account_id)];
    if (before === undefined || !owners.has(before.user_id) || before.user_id !== now.user_id || before.created_date !== now.created_date) continue;
    const added = copy.prepare(`INSERT OR IGNORE INTO frozen_accounts (${shared}) VALUES (${shared.map(() => '?')})`).run(...shared.map((name) => row[name]));
    if (added.changes === 1) accounts.push(row.account_id);
  }
  return { accounts, tooOld: 0 };
}

// The bank took this company off the list, for example because it was a fraud
function endCompanies(copy, today, people) {
  const owners = new Set(people.map(([user]) => user.id));
  const account = copy.prepare('SELECT user_id FROM accounts WHERE id = ?');
  return rows(today, 'companies').filter((now) => now.status === 'closed' && rows(copy, 'companies')
    .some((row) => row.account_id === now.account_id && row.created_date === now.created_date && row.status === 'active' && owners.has(account.get(row.account_id).user_id)))
    .map((now) => {
      copy.prepare("UPDATE companies SET status = 'closed' WHERE account_id = ?").run(now.account_id);
      return now.account_id;
    });
}

// Or the bank would pay again what the customer stopped. A one-time order also closes when it was paid, and that payment
// is not in the backup, so it has to be paid again: only one whose day hasn't come yet was surely stopped
function stopOrders(copy, today, people) {
  const known = new Set(people.map(([user]) => user.id));
  const before = new Map(rows(copy, 'standing_orders').map((order) => [order.id, order]));
  const once = new Set(rows(today, 'one_time_orders').map((row) => row.order_id));
  const { day } = today.prepare("SELECT date('now', 'localtime') AS day").get();
  return rows(today, 'standing_orders').filter((now) => {
    const order = before.get(now.id);
    if (now.status !== 'closed' || order?.status !== 'active' || !known.has(order.user_id) || order.user_id !== now.user_id || order.request_id !== now.request_id) return false;
    if (once.has(now.id) && now.next_date <= day) return false;
    return copy.prepare("UPDATE standing_orders SET status = 'closed' WHERE id = ?").run(now.id).changes === 1;
  }).length;
}

// Only a lower limit comes along. A higher one needs the customer's password again
function keepLimits(copy, today, people) {
  if (!has(copy, 'daily_limits')) return 0;
  const known = new Set(people.map(([user]) => user.id));
  const keep = copy.prepare(`
    INSERT INTO daily_limits (user_id, currency, amount) VALUES (?, ?, ?)
    ON CONFLICT (user_id, currency) DO UPDATE SET amount = excluded.amount WHERE excluded.amount < amount
  `);
  return rows(today, 'daily_limits').filter((row) => known.has(row.user_id) && keep.run(row.user_id, row.currency, row.amount).changes === 1).length;
}

// How many movements of money the bank of today has and the backup doesn't
function onlyToday(copy, today) {
  let count = 0;
  for (const table of ['entries', 'transfers', 'interest', 'exchanges', 'loan_moves']) {
    const known = new Set(rows(copy, table).map((row) => `${row.number} ${row.created_date}`));
    count += rows(today, table).filter((row) => !known.has(`${row.number} ${row.created_date}`)).length;
  }
  return count;
}
