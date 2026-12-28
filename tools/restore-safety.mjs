// A backup is from before. What was locked out since then must stay locked out, or going back would wake up
// a stolen ATM key, a staff member who left, or an old password. The COPY of the backup is changed, only in
// that direction: nothing is ever opened, unfrozen or given rights. Used by restore.mjs

import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const NOT_COMPARED = 'Nothing could be compared with the bank of today.\nBefore you open the bank, look at the ATMs and the staff: somebody who was locked out may be back.';

// Gives back the lines to print. copyFile: the backup that is about to take its place. todayFile: the bank of
// today, or null if there is none. backupName: for the staff log. others: newer backups, tried in this order
// if there is no bank of today or it can't be read. After a power cut in the middle of a restore, the first one IS the bank of today
export function keepLockedOut(copyFile, todayFile, backupName, others = []) {
  const copy = new DatabaseSync(copyFile);
  try {
    copy.exec('PRAGMA journal_mode = DELETE'); // everything stays in the one file that takes the bank's place
    const problems = [];
    for (const file of [todayFile, ...others]) {
      if (file === null || !existsSync(file)) continue;
      const instead = file === todayFile ? undefined : basename(file);
      let today;
      try {
        today = new DatabaseSync(file, { readOnly: true });
        const lines = inOneStep(copy, () => compare(copy, today, backupName, instead));
        if (lines !== undefined) return lines;
      } catch (error) {
        problems.push(`(${error.message})`);
      } finally {
        today?.close();
      }
    }
    return [...notCompared(copy, backupName), ...problems.slice(0, 1)];
  } finally {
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

// [[2, 'closed'], [0, 'frozen']] -> 'backup: 2 closed'. Only what happened. A line of the log has 200 letters:
// what doesn't fit is left out whole, so the most important numbers come first and none is cut in the middle
function inOneLine(backupName, numbers) {
  const parts = numbers.filter(([n]) => n > 0).map(([n, what]) => `${n} ${what}`);
  while (parts.length > 0 && `${backupName}: ${parts.join(', ')}`.length > 200) parts.pop();
  return `${backupName}: ${parts.length > 0 ? parts.join(', ') : 'nothing had to be locked again'}`;
}

// undefined = the bank of today has none of these people, it is another bank.
// instead: the name of a newer backup, if that is what we compare with
function compare(copy, today, backupName, instead) {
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
  const loans = endLoans(copy, today, people);
  const limits = keepLimits(copy, today, people);
  const requests = endRequests(copy, today, people);
  const accounts = closeAccounts(copy, today, people); // after the frozen ones, the orders and the loans
  closed.push(...accounts.closed.map((id) => `account ${id}`));
  const terms = brokenTerms(copy, today, people);
  const notRight = keepNotRight(copy, today, people);
  // Without any boss row the old rule holds: everybody on the staff may do a boss's work
  const noBoss = has(copy, 'bosses') && rows(copy, 'bosses').length === 0 && rows(today, 'bosses').length > 0;
  endLogins(copy);
  const rates = stopOldRates(copy, today);
  const lost = onlyToday(copy, today);
  const actions = actionsOnlyToday(copy, today);
  const reports = reportsOnlyToday(copy, today);
  const alarms = alarmsOnlyToday(copy, today);
  const where = instead ?? 'the bank of before';
  if (instead !== undefined) log(copy, `${backupName}: compared with ${instead}, not with the bank of today`);
  log(copy, inOneLine(backupName, [
    [alarms, 'open mistakes lost'], [reports, 'reports lost'], [lost, 'movements lost'], [actions, 'staff actions lost'], [closed.length, 'closed'], [passwords, 'new passwords'], [atmKeys.length, 'ATM keys'], [notBoss.length, 'no boss'],
    [frozen.accounts.length, 'frozen'], [notRight.kept, 'not right'], [companies.length, 'companies'], [orders, 'orders'], [loans, 'loans'], [limits, 'limits'], [requests, 'requests'],
  ]));

  return [
    instead !== undefined && `There was no good bank of today. The newest backup was used to see who is locked out: ${instead}`,
    closed.length > 0 && `Closed again: ${closed.join(', ')}`,
    notBoss.length > 0 && `No boss any more: ${notBoss.join(', ')}`,
    frozen.accounts.length > 0 && `Frozen again: account ${frozen.accounts.join(', ')}`,
    companies.length > 0 && `Off the list of companies again: account ${companies.join(', ')}`,
    orders > 0 && `Stopped payment orders stay stopped: ${orders}`,
    loans > 0 && `Loans that were cancelled or refused stay that way: ${loans}`,
    limits > 0 && `Lower daily limits stay: ${limits}`,
    requests > 0 && `Money requests that were cancelled or refused stay that way: ${requests}`,
    accounts.open.length > 0 && `Closed by the customer, but open again because something is still in it in the backup: account ${accounts.open.join(', ')}`,
    terms > 0 && `Time deposits that were ended early run again, with their money in them: ${terms}. The customer can end them again`,
    notRight.kept > 0 && `What somebody said is not right stays not right: ${notRight.kept}`,
    notRight.lost > 0 && `Somebody said that something is not right, but this backup can't remember it: ${notRight.lost}. Look at "Check each other" in ${instead ?? 'the bank of before'}`,
    noBoss && 'This backup is from before the bank had a boss: every staff member can do most of a boss\'s work until you choose one (npm run staff boss <username>).',
    passwords > 0 && `New passwords stay: ${passwords} ${passwords === 1 ? 'person' : 'people'}`,
    lockedPasswords.length > 0 && `Needs a new password from the staff (who gave the last one is not in the backup): ${lockedPasswords.join(', ')}`,
    ...atmKeys.map((id) => `ATM ${id} needs a new key`),
    frozen.tooOld > 0 && `The backup is too old to remember frozen accounts. Freeze them again after the upgrade: ${frozen.tooOld}`,
    ...rates.map(({ currency, stopped }) => (stopped
      ? `Exchanging ${currency} is stopped, the rate in the backup is not the one of today. A boss sets the new one, or: npm run rate set ${currency} <buy> <sell> <username>`
      : `The backup has an old rate for ${currency}. Set the new one before somebody uses it`)),
    lost > 0 && `${lost} ${lost === 1 ? 'movement is' : 'movements are'} only in ${where}.`,
    alarms > 0 && `The night found mistakes that nobody answered, and this backup doesn't know them: ${alarms}. Look at "Checks" in ${where}`,
    reports > 0 && `Customers reported payments they did not make, and this backup doesn't know it: ${reports}. Look at "Reported payments" in ${where}`,
    actions > 0 && `${actions} ${actions === 1 ? 'thing' : 'things'} the staff did ${actions === 1 ? 'is' : 'are'} only in ${where}.`,
    instead !== undefined && 'Somebody who was locked out after that backup may be back: look at the ATMs and the staff before you open the bank.',
  ].filter(Boolean);
}

// A password from the staff only works until the customer has chosen an own one. The row that says so comes along,
// or it would work without being changed. A finished one comes along too: the bank still looks at who gave it (30 days,
// see password-reset.mjs). false = it can't come along, the staff member is not in the backup
const RESET_DAYS = 30;
const FRESH_HOURS = 24; // so long the bank is careful with somebody who got a new password. Without the row it wouldn't be
function keepResets(copy, today, userId) {
  if (!has(copy, 'password_resets') || !has(today, 'password_resets')) return true;
  const resets = today.prepare(`
    SELECT *, created_date > datetime('now', '-${FRESH_HOURS} hours') AS fresh FROM password_resets
    WHERE user_id = ? AND (changed = 0 OR created_date > datetime('now', '-${RESET_DAYS} days')) ORDER BY id
  `).all(userId);
  const shared = columns(copy, 'password_resets').filter((name) => name !== 'id' && columns(today, 'password_resets').includes(name));
  const known = copy.prepare('SELECT 1 FROM password_resets WHERE user_id = ? AND staff_id = ? AND created_date = ?');
  const staff = copy.prepare('SELECT 1 FROM users WHERE id = ? AND username = ? AND created_date = ?');
  const staffToday = today.prepare('SELECT id, username, created_date FROM users WHERE id = ?');
  const add = copy.prepare(`INSERT INTO password_resets (${shared}) VALUES (${shared.map(() => '?')})`);
  const unknown = ({ staff_id: staffId }) => {
    const { id, username, created_date: created } = staffToday.get(staffId);
    return staff.get(id, username, created) === undefined;
  };
  if (resets.some((row) => (row.changed === 0 || row.fresh === 1) && unknown(row))) return false;
  // An own password of today: an old row of the backup must not say that it has run out
  if (!resets.some((row) => row.changed === 0)) copy.prepare('UPDATE password_resets SET changed = 1 WHERE user_id = ?').run(userId);
  for (const row of resets) {
    if (unknown(row)) continue;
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

// Or the bank would pay what the customer stopped. A one-time order also closes when it was paid, and that payment is
// not in the backup, so it has to be paid again. The bank of today knows which of the two it was: the receipt number of the payment
function stopOrders(copy, today, people) {
  const known = new Set(people.map(([user]) => user.id));
  const before = new Map(rows(copy, 'standing_orders').map((order) => [order.id, order]));
  const once = new Set(rows(today, 'one_time_orders').map((row) => row.order_id));
  const payment = today.prepare('SELECT 1 FROM transfers WHERE sender_account_id = ? AND request_id = ?');
  return rows(today, 'standing_orders').filter((now) => {
    const order = before.get(now.id);
    if (now.status !== 'closed' || order?.status !== 'active' || !known.has(order.user_id) || order.user_id !== now.user_id || order.request_id !== now.request_id) return false;
    if (once.has(now.id) && payment.get(now.sender_account_id, `order:${now.id}:${now.next_date}`) !== undefined) return false;
    return copy.prepare("UPDATE standing_orders SET status = 'closed' WHERE id = ?").run(now.id).changes === 1;
  }).length;
}

// A loan the customer cancelled or the staff refused must not wait for a yes again. When it was decided comes along too:
// after a no the customer waits a day before asking again
function endLoans(copy, today, people) {
  const known = new Set(people.map(([user]) => user.id));
  const before = new Map(rows(copy, 'loans').map((loan) => [loan.id, loan]));
  return rows(today, 'loans').filter((now) => {
    const loan = before.get(now.id);
    if (!['cancelled', 'refused'].includes(now.state) || loan?.state !== 'waiting') return false;
    if (!known.has(loan.user_id) || loan.user_id !== now.user_id || loan.created_date !== now.created_date) return false;
    return copy.prepare('UPDATE loans SET state = ?, decided_date = ? WHERE id = ?').run(now.state, now.decided_date, now.id).changes === 1;
  }).length;
}

// Somebody said no to it, or took it back: it must not wait for the money again. One that was paid does wait again,
// because the payment is gone with the rest
function endRequests(copy, today, people) {
  const known = new Set(people.map(([user]) => user.id));
  const before = new Map(rows(copy, 'money_requests').map((request) => [request.id, request]));
  return rows(today, 'money_requests').filter((now) => {
    const request = before.get(now.id);
    if (!['refused', 'cancelled'].includes(now.status) || request?.status !== 'waiting' || !known.has(request.user_id)) return false;
    if (request.user_id !== now.user_id || request.request_id !== now.request_id || request.created_date !== now.created_date) return false;
    return copy.prepare('UPDATE money_requests SET status = ? WHERE id = ?').run(now.status, now.id).changes === 1;
  }).length;
}

// An account the customer closed is closed again, if closing it would work in the backup too: the same questions, and the same
// things end with it, as in src/close-account.mjs. If money is in it or something still needs it, it's open again and we say so
function closeAccounts(copy, today, people) {
  const known = new Set(people.filter(([, now]) => now.status !== 'closed').map(([user]) => user.id));
  const before = new Map(rows(copy, 'accounts').map((account) => [account.id, account]));
  const terms = new Set([...rows(copy, 'term_deposits'), ...rows(today, 'term_deposits')].map((term) => term.account_id)); // the bank closes those itself
  const finds = (id, table, where, from = table) => has(copy, table) && copy.prepare(`SELECT 1 FROM ${from} WHERE ${where}`).get(id) !== undefined;
  const closed = [];
  const open = [];
  for (const now of rows(today, 'accounts')) {
    const account = before.get(now.id);
    if (now.status !== 'closed' || account?.status !== 'active' || !known.has(account.user_id) || terms.has(now.id)) continue;
    if (account.user_id !== now.user_id || account.created_date !== now.created_date) continue;
    const isNeeded = account.balance !== 0
      || finds(now.id, 'frozen_accounts', 'account_id = ?')
      || finds(now.id, 'withdrawals', "account_id = ? AND state = 'waiting'", 'withdrawals JOIN entries ON entries.id = entry_id')
      || finds(now.id, 'savings_accounts', "account_id = ? AND next_month < strftime('%Y-%m', 'now', 'localtime')")
      || finds(now.id, 'term_deposits', "from_account_id = ? AND state = 'active'")
      || finds(now.id, 'loans', "account_id = ? AND state = 'active'");
    if (isNeeded) {
      open.push(now.id);
      continue;
    }
    copy.prepare("UPDATE accounts SET status = 'closed' WHERE id = ?").run(now.id);
    if (has(copy, 'standing_orders')) copy.prepare("UPDATE standing_orders SET status = 'closed' WHERE sender_account_id = ?").run(now.id);
    if (has(copy, 'money_requests')) copy.prepare("UPDATE money_requests SET status = 'cancelled' WHERE receiver_account_id = ? AND status = 'waiting'").run(now.id);
    if (has(copy, 'savings_goals')) copy.prepare('DELETE FROM savings_goals WHERE account_id = ?').run(now.id);
    if (has(copy, 'loans')) copy.prepare("UPDATE loans SET state = 'cancelled' WHERE account_id = ? AND state = 'waiting'").run(now.id);
    closed.push(now.id);
  }
  return { closed, open };
}

// The customer took the money out before the last day. In the backup it's still in there, so the deposit has to run too
function brokenTerms(copy, today, people) {
  const known = new Set(people.map(([user]) => user.id));
  const owner = copy.prepare('SELECT user_id FROM accounts WHERE id = ?');
  const before = new Map(rows(copy, 'term_deposits').map((term) => [term.account_id, term]));
  return rows(today, 'term_deposits').filter((now) => {
    const term = before.get(now.account_id);
    return now.state === 'broken' && term?.state === 'active' && term.created_date === now.created_date && known.has(owner.get(term.account_id).user_id);
  }).length;
}

const logLine = (row) => JSON.stringify([row.id, row.staff_id, row.what, row.created_date]);

// Going back must not be a way to lose a "not right". A "right" is not taken along: it's asked again.
// lost: the backup is from before the bank could remember it, or whoever said it is not in the backup
function keepNotRight(copy, today, people) {
  const known = new Set(people.map(([user]) => user.id));
  const lines = new Map(rows(copy, 'staff_log').map((row) => [row.id, logLine(row)]));
  const same = new Set(rows(today, 'staff_log').filter((row) => lines.get(row.id) === logLine(row)).map((row) => row.id));
  const checks = new Map(rows(today, 'staff_checks').map((check) => [check.log_id, check]));
  const doubts = new Map(rows(today, 'staff_doubts').map((doubt) => [doubt.log_id, doubt]));
  const before = new Map(rows(copy, 'staff_checks').map((check) => [check.log_id, check]));
  const doubted = new Set(rows(copy, 'staff_doubts').map((doubt) => doubt.log_id));
  const add = (table, { log_id: id, staff_id: staffId, created_date: date }, fine) => (fine === undefined
    ? copy.prepare(`INSERT INTO ${table} (log_id, staff_id, created_date) VALUES (?, ?, ?)`).run(id, staffId, date)
    : copy.prepare(`INSERT INTO ${table} (log_id, staff_id, fine, created_date) VALUES (?, ?, ?, ?)`).run(id, staffId, fine, date));
  const result = { kept: 0, lost: 0 };
  for (const [id, check] of checks) {
    const doubt = doubts.get(id);
    if (!same.has(id) || (check.fine === 1 && doubt === undefined) || before.get(id)?.fine === 0 || doubted.has(id)) continue;
    const who = doubt ?? check; // who said that it is not right
    if (!has(copy, 'staff_checks') || !known.has(who.staff_id) || (before.has(id) && !has(copy, 'staff_doubts'))) {
      result.lost++;
      continue;
    }
    if (before.has(id)) add('staff_doubts', who);
    else add('staff_checks', who, 0);
    result.kept++;
  }
  return result;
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

// The rate of the backup is from another day, or it was a wrong one that was stopped since then: nobody exchanges with it
function stopOldRates(copy, today) {
  const newest = (db, currency) => (has(db, 'exchange_rates') ? db.prepare('SELECT * FROM exchange_rates WHERE currency = ? ORDER BY id DESC LIMIT 1').get(currency) : undefined);
  const isStopped = (db, rate) => has(db, 'exchange_stops') && db.prepare('SELECT 1 FROM exchange_stops WHERE rate_id = ?').get(rate.id) !== undefined;
  const found = [];
  for (const currency of ['USD', 'EUR']) {
    const [before, now] = [newest(copy, currency), newest(today, currency)];
    if (before === undefined || now === undefined || isStopped(copy, before)) continue;
    const sameRate = before.id === now.id && before.created_date === now.created_date && before.buy === now.buy && before.sell === now.sell;
    if (sameRate && !isStopped(today, now)) continue;
    const stopped = has(copy, 'exchange_stops');
    if (stopped) copy.prepare('INSERT INTO exchange_stops (rate_id, staff_id) VALUES (?, NULL)').run(before.id);
    found.push({ currency, stopped });
  }
  return found;
}

// What the staff did since the backup, and what they said about the work of the others. Who it was can only be read in the bank of before
function actionsOnlyToday(copy, today) {
  const answer = (row) => JSON.stringify([row.log_id, row.staff_id, row.created_date]);
  const onlyIn = (tables, line) => {
    const known = new Set(tables.flatMap((table) => rows(copy, table)).map(line));
    return tables.flatMap((table) => rows(today, table)).filter((row) => row.staff_id !== null || tables[0] === 'staff_log').filter((row) => !known.has(line(row))).length;
  };
  return onlyIn(['staff_log'], logLine) + onlyIn(['staff_checks', 'staff_doubts'], answer);
}

function reportsOnlyToday(copy, today) {
  const known = new Set(rows(copy, 'payment_reports').map((row) => `${row.number} ${row.created_date}`));
  return rows(today, 'payment_reports').filter((row) => !known.has(`${row.number} ${row.created_date}`)).length;
}

// Mistakes a night found and nobody answered. In the backup the mistake itself may be gone, so no later night would find it again
function alarmsOnlyToday(copy, today) {
  const answered = new Set(rows(today, 'alarm_answers').map((row) => row.alarm_id));
  const known = new Set(rows(copy, 'alarms').map((row) => row.text));
  return rows(today, 'alarms').filter((row) => !answered.has(row.id) && !known.has(row.text)).length;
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
