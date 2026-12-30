// What more than one of the test files needs. The bank itself starts in bank.mjs

import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { PASSWORD, root, startBank } from './bank.mjs';

// Runs one attack against its own fresh bank
// SHARD=2/4: only every 4th attack, starting with the 2nd. Four of these at once are much faster than one long run
const [shard, shards] = (process.env.SHARD ?? '1/1').split('/').map(Number);
let attackNumber = 0;

export function attack(name, options, run) {
  if (run === undefined) [options, run] = [{}, options];
  if (attackNumber++ % shards !== shard - 1) return;
  test(name, { timeout: 90_000, skip: options.skip }, async () => {
    // The limits start again every minute, so these attacks must not run while the minute changes
    if (options.loginLimit || options.sameMinute) {
      const second = new Date().getSeconds();
      if (second > 35) await new Promise((resolve) => setTimeout(resolve, (61 - second) * 1000));
    }
    const bank = await startBank(options);
    let problem;
    try {
      await run(bank);
    } catch (error) {
      problem = error;
    }
    // If the attack failed, that's the error to show, not a file that can't be deleted because of it
    await bank.stop().catch((error) => { problem ??= error; });
    if (problem !== undefined) throw problem;
  });
}

export const count = (answers, status) => answers.filter((answer) => answer.status === status).length;

export const many = (times, run) => Promise.all(Array.from({ length: times }, (_, i) => run(i)));
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export async function timed(run) {
  const start = performance.now();
  const answer = await run();
  return { ms: performance.now() - start, answer };
}

export const LIRA = 100;
export const send = (bank, from, to, lira, more) => bank.transfer(from, { receiverId: to.accountId, amount: lira * LIRA, shownBalance: bank.balance(from), ...more });

export const deposit = (bank, who, lira = 10) => bank.cash('deposits', who, lira * LIRA);

export const STAFF_PAGES = [['GET', '/staff/overview'], ['GET', '/staff/accounts'], ['GET', '/staff/accounts/1/history'], ['GET', '/staff/withdrawals'], ['POST', '/staff/withdrawals/1'],
  ['GET', '/staff/investigations'], ['POST', '/staff/investigations/1/done'], ['POST', '/staff/exchange-rates/stop'], ['GET', '/staff/check'], ['GET', '/staff/atms'], ['POST', '/staff/atms'], ['POST', '/staff/atms/1/close'], ['POST', '/staff/atms/1/key'], ['POST', '/staff/atms/1/count'],
  ['GET', '/staff/log'], ['GET', '/staff/customers/1'], ['GET', '/staff/companies'], ['POST', '/staff/companies'], ['POST', '/staff/companies/1/end'], ['GET', '/staff/loans'], ['POST', '/staff/loans/1']];

export const refusal = (promise) => promise.then(() => assert.fail('it was not refused'), (error) => error);

export const localDay = (move = 0) => {
  const day = new Date();
  day.setDate(day.getDate() + move);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
};
export const get = (bank, path, token) => bank.send('GET', path, { token });

export const NEW_PASSWORD = 'yesil-ordek-kosar';
export const changePassword = (bank, token, oldPassword, newPassword) => bank.send('POST', '/password', { token, body: { oldPassword, newPassword } });

export const schemaText = () => readFileSync(join(root, 'db', 'schema.sql'), 'utf8').replaceAll('\r\n', '\n');
export const upgradeText = (version) => readFileSync(join(root, 'db', 'upgrades', `${version}.sql`), 'utf8').replaceAll('\r\n', '\n').trim();
export const NEWEST = Number(/user_version = (\d+)/.exec(schemaText())[1]);
// What a bank looks like: every table, index and trigger
export const shape = (db) => db.prepare("SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => ({ ...row }));

// schema.sql as it was at that version
export function schemaOf(version) {
  let text = schemaText().replace(`user_version = ${NEWEST}`, `user_version = ${version}`);
  for (let newer = version + 1; newer <= NEWEST; newer++) {
    assert.ok(text.includes(upgradeText(newer)), `schema.sql and upgrades/${newer}.sql are not the same`);
    text = text.replace(upgradeText(newer), '');
  }
  return text;
}
// A bank from before the upgrades, with people and money in it
export async function oldBank(bank, version = 8) {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 500);
  await bank.transfer(ali, { receiverId: ayse.accountId, amount: 300, shownBalance: 1000 });
  await bank.cash('withdrawals', ali, 100, 'W-old');
  const file = join(bank.dir, 'old.db');
  const db = new DatabaseSync(file);
  db.exec(schemaOf(version));
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare('ATTACH ? AS live').run(bank.file);
  for (const table of ['users', 'atms', 'accounts', 'transfers', 'entries', 'withdrawals']) db.exec(`INSERT INTO main.${table} SELECT * FROM live.${table}`);
  if (version === 9) for (const table of ['notifications', 'transfer_notes']) db.exec(`INSERT INTO main.${table} SELECT * FROM live.${table}`);
  db.exec('DETACH live');
  return { db, file };
}
export const contents = (db) => ['users', 'atms', 'accounts', 'transfers', 'entries', 'withdrawals'].map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map((row) => ({ ...row })));

export const news = async (bank, who) => (await get(bank, '/notifications', who.token)).body;

export const order = (bank, who, body) => bank.send('POST', '/orders', { token: who.token, body: { senderId: who.accountId, amount: 100, day: 1, requestId: randomUUID(), password: PASSWORD, ...body } });
// The calendar moves: this order is due since "days" days
export const makeDue = (bank, id, days = 0) => bank.db.prepare("UPDATE standing_orders SET next_date = date('now', 'localtime', ?) WHERE id = ?").run(`-${days} days`, id);
export async function until(what, seconds = 15) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(50)) if (await what()) return;
  assert.fail(`it never happened: ${what}`);
}

export const act = (bank, who, path, body = {}) => bank.send('POST', path, { token: who.token, body });

export const askFor = (bank, who, payerId, more = {}) => act(bank, who, '/requests', { receiverId: who.accountId, payerId, amount: 150, requestId: randomUUID(), ...more });

export const giveNew = (bank, staff, userId, password = staff.password) => bank.send('POST', `/staff/users/${userId}/password`, { token: staff.token, body: { password } });

export const openSavings = async (bank, who, currency = 'TRY') => (await act(bank, who, '/accounts', { currency, savings: true })).body.accountId;
export const interestRows = (bank, accountId) => bank.db.prepare('SELECT month, amount, rate FROM interest WHERE account_id = ? ORDER BY number').all(accountId).map((row) => ({ ...row }));

export const newRate = (bank, staff, currency, buy, sell, password = staff.password) => bank.send('POST', '/staff/exchange-rates', { token: staff.token, body: { currency, buy, sell, password } });
export const rateIdOf = (bank, currency) => bank.db.prepare('SELECT MAX(id) AS id FROM exchange_rates WHERE currency = ?').get(currency).id;
export const swap = (bank, who, fromId, toId, amount, more = {}) => act(bank, who, '/exchanges', {
  fromId, toId, amount, shownBalance: bank.balance({ accountId: fromId }), rateId: rateIdOf(bank, 'USD'), requestId: randomUUID(), password: PASSWORD, ...more,
});

export const askLoan = (bank, who, more = {}) => act(bank, who, '/loans', { accountId: who.accountId, amount: 1_000_000, months: 3, password: PASSWORD, ...more });
export const decide = (bank, staff, id, yes = true, password = staff.password) => bank.send('POST', `/staff/loans/${id}`, { token: staff.token, body: { yes, password } });

export const staffLog = async (bank, staff) => (await get(bank, '/staff/log', staff.token)).body.rows.map((row) => [row.staffUsername, row.what, row.username, row.detail]);

export const lock = (bank, who, more = {}) => act(bank, who, '/terms', { fromId: who.accountId, amount: 100_000, months: 3, shownBalance: bank.balance(who), requestId: randomUUID(), ...more });
export const termOf = (bank, id) => ({ ...bank.db.prepare('SELECT * FROM term_deposits WHERE account_id = ?').get(id) });
// Moves the deposit into the past, together with the money that filled it, so that it ends about so many days from today.
// 30 November + 3 months is not 30 February, so not every day can be the last one: days above 0 = then or a bit later, others = then or a bit earlier
export function endsIn(bank, id, days) {
  const { months } = termOf(bank, id);
  const plus = (day, n) => {
    const [year, month, date] = day.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1 + n, Math.min(date, new Date(Date.UTC(year, month + n, 0)).getUTCDate()))).toISOString().slice(0, 10);
  };
  for (let away = days; ; away += days > 0 ? 1 : -1) {
    const end = localDay(away);
    for (let back = 0; back < 4; back++) {
      const start = new Date(Date.parse(plus(end, -months)) + back * 86_400_000).toISOString().slice(0, 10);
      if (plus(start, months) !== end) continue;
      const { sql } = bank.db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'transfers_no_update'").get();
      bank.db.exec(`BEGIN IMMEDIATE; DROP TRIGGER transfers_no_update;
        UPDATE transfers SET created_date = strftime('%Y-%m-%d %H:%M:%f', '${start} 12:00', 'utc') WHERE receiver_account_id = ${id};
        UPDATE term_deposits SET start_day = '${start}', end_day = '${end}' WHERE account_id = ${id}; ${sql}; COMMIT`);
      return;
    }
  }
}

export const addCompany = (bank, staff, accountId, digits = 8, password = staff.password) => bank.send('POST', '/staff/companies', { token: staff.token, body: { accountId, digits, password } });

export const address = (i) => `127.0.1.${i + 1}`;

export const newAtm = (bank, staff, body = {}) => bank.send('POST', '/staff/atms', { token: staff.token, body: { place: 'My room', password: staff.password, ...body } });
export const newAtmKey = (bank, staff, id, body = {}) => bank.send('POST', `/staff/atms/${id}/key`, { token: staff.token, body: { password: staff.password, ...body } });
// seen: what the staff page shows at this moment
export const finishCase = async (bank, staff, id, seen) => bank.send('POST', `/staff/investigations/${id}/done`, {
  token: staff.token, body: { seen: seen ?? (await get(bank, '/staff/investigations', staff.token)).body.find((row) => row.id === id)?.seen },
});
// All deposits so far are moved into the past
export const age = (bank, time) => {
  bank.db.exec('DROP TRIGGER IF EXISTS entries_no_update');
  bank.db.prepare("UPDATE entries SET created_date = strftime('%Y-%m-%d %H:%M:%f', 'now', ?)").run(time);
};
export const long = (bank) => bank.db.prepare('SELECT user_id, deposits, state FROM investigations JOIN long_investigations ON investigation_id = id ORDER BY id').all().map((row) => ({ ...row }));
export const short = (bank) => bank.db.prepare('SELECT user_id, deposits FROM investigations WHERE id NOT IN (SELECT investigation_id FROM long_investigations) ORDER BY id').all().map((row) => ({ ...row }));

export const countIt = (bank, staff, id, body = {}) => bank.send('POST', `/staff/atms/${id}/count`, { token: staff.token, body: { currency: 'TRY', counted: 0, leftInside: 0, seen: seenOf(bank, id), password: staff.password, ...body } });
export const seenOf = (bank, id) => {
  const waiting = bank.db.prepare("SELECT entry_id FROM withdrawals JOIN entries ON entries.id = entry_id WHERE state = 'waiting' AND atm_id = ? ORDER BY entry_id").all(id).map((row) => row.entry_id);
  const lastCount = bank.db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM atm_counts WHERE atm_id = ?').get(id).id;
  return `${lastOf(bank, id)}-${lastCount}${waiting.length === 0 ? '' : `:${waiting}`}`;
};
export const lastOf = (bank, id) => bank.db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM entries WHERE atm_id = ?').get(id).id;
// The owner of the bank brings cash: an ATM is only filled from the safe
export const intoSafe = (bank, amount, currency = 'TRY') => bank.db.prepare("INSERT INTO safe_moves (currency, kind, amount) VALUES (?, 'own money', ?)").run(currency, amount);
// Every bag is counted into the safe, with nothing missing
export const bagsIn = (bank) => bank.db.exec(`INSERT INTO safe_moves (currency, kind, count_id, expected, amount) SELECT currency, 'from ATM', id, counted - left_inside, counted - left_inside
  FROM atm_counts WHERE counted > left_inside AND id NOT IN (SELECT count_id FROM safe_moves WHERE count_id IS NOT NULL)`);
export const atmRow = async (bank, staff, id) => (await get(bank, '/staff/atms', staff.token)).body.find((atm) => atm.id === id);
export const found = async (answer) => { const { status, body } = await answer; return status === 201 ? [body.expected, body.counted, body.difference] : [status, body.error]; };
export const oldRates = (bank, time) => {
  bank.db.exec('DROP TRIGGER IF EXISTS exchange_rates_no_update');
  bank.db.prepare("UPDATE exchange_rates SET created_date = datetime('now', ?)").run(time);
};
// Only a boss or the server sets the first rate of a currency
export const firstRate = (bank, staff, currency, buy, sell) => bank.tool('rate', 'set', currency, String(buy / 10_000), String(sell / 10_000), staff.username);
// A friend with 10 000 lira and a dollar account, and a rate that was used once
export async function circle(bank, buy = 421_000, sell = 429_000) {
  const friend = await bank.customer('friend', 1_000_000);
  const dollars = (await act(bank, friend, '/accounts', { currency: 'USD' })).body.accountId;
  const can = await bank.staff('can', 'Can Demir');
  await firstRate(bank, can, 'USD', buy, sell);
  return { friend, dollars, can };
}
export const said = async (answer) => { const { status, body } = await answer; return [status, body.error]; };

export const read = (file, sql) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare(sql).all().map((row) => ({ ...row }));
  } finally {
    db.close();
  }
};
export const run = (file, sql) => {
  const db = new DatabaseSync(file);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
};
// A folder with a backup of now, and later a "bank of today". What happens in between happens in the real test bank
export function restoring(bank, name = 'x') {
  const dir = join(bank.dir, name);
  mkdirSync(join(dir, 'backups'), { recursive: true });
  const file = join(dir, 'bank.db');
  const backup = join(dir, 'backups', 'bank-2026-12-22_10-00-00-daily.db');
  const copyTo = (to) => bank.db.prepare('VACUUM INTO ?').run(to);
  return {
    dir, file, backup,
    then: () => copyTo(backup),
    today: () => {
      for (const end of ['', '-wal', '-shm']) rmSync(file + end, { force: true });
      copyTo(file);
    },
    // Always this backup: after a restore the bank of before is in the list too
    go: (more = {}) => {
      const list = readdirSync(join(dir, 'backups')).filter((name) => name.endsWith('.db')).sort().reverse();
      return bank.tool('restore', String(list.indexOf('bank-2026-12-22_10-00-00-daily.db') + 1), { BANK_DB: file, input: 'yes\n', ...more });
    },
    logged: () => read(file, "SELECT staff_id, detail FROM staff_log WHERE what = 'bank restored'"),
  };
}
export const idOf = (bank, username) => bank.db.prepare('SELECT id FROM users WHERE username = ?').get(username).id;

// The test bank as it is now, but with the tables of an older version
export function writeAsVersion(bank, file, version) {
  const db = new DatabaseSync(file);
  db.exec(schemaOf(version));
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare('ATTACH ? AS live').run(bank.file);
  const tables = db.prepare("SELECT name FROM main.sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all();
  for (const { name } of tables) db.exec(`INSERT OR REPLACE INTO main.${name} SELECT * FROM live.${name}`);
  db.exec('DETACH live');
  db.close();
}

// Makes one function of node:fs fail for the files that match, inside a tool we start
export function failing(bank, name, pattern) {
  const file = join(bank.dir, `fail-${name}.mjs`);
  writeFileSync(file, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const real = fs.${name};
fs.${name} = (...args) => {
  if (${pattern}.test(String(args[0]))) throw new Error('the disk said no');
  return real(...args);
};
syncBuiltinESMExports();
`);
  return { NODE_OPTIONS: `--import=${pathToFileURL(file).href}` };
}

export const booksNow = async (bank, staff) => Object.fromEntries((await get(bank, '/staff/books', staff.token)).body.books.map((book) => [book.currency, book]));
// The last night was so many days ago
export const moveNights = (bank, days) => bank.db.exec(`DROP TRIGGER IF EXISTS nights_no_update; DROP TRIGGER IF EXISTS night_books_no_update;
  DROP TRIGGER IF EXISTS night_logs_no_update; DROP TRIGGER IF EXISTS alarms_no_update; PRAGMA foreign_keys = OFF;
  ${['night_books', 'night_logs', 'alarms', 'nights'].map((table) => `UPDATE ${table} SET day = date(day, '${-days} days');`).join(' ')} PRAGMA foreign_keys = ON`);

// New seals for all nights, calculated like the bank does it
export async function sealAgain(bank, onlyFirst = false) {
  const code = `
    const { db } = await import(${JSON.stringify(pathToFileURL(join(root, 'src', 'db.mjs')).href)});
    const { booksOf, logSeal, sealOf } = await import(${JSON.stringify(pathToFileURL(join(root, 'src', 'seal.mjs')).href)});
    db.exec('DROP TRIGGER IF EXISTS night_logs_no_update');
    // The seals of the other logs too
    for (const log of ['staff_log', 'atm_counts', 'exchange_rates', 'safe_moves']) {
      let [logBefore, logFrom] = ['', 0];
      for (const night of db.prepare('SELECT night_logs.day, night_logs.up_to FROM night_logs JOIN nights USING (day) WHERE log = ? ORDER BY nights.id').all(log)) {
        logBefore = logSeal(log, night.day, night.up_to, logBefore, logFrom);
        db.prepare('UPDATE night_logs SET seal = ? WHERE day = ? AND log = ?').run(logBefore, night.day, log);
        logFrom = night.up_to;
      }
    }
    let [before, from] = ['', 0];
    for (const night of db.prepare('SELECT * FROM nights ORDER BY id').all()) {
      before = sealOf(night, booksOf(night.day), before, from);
      db.prepare('UPDATE nights SET seal = ? WHERE day = ?').run(before, night.day);
      from = night.up_to;
      if (${onlyFirst}) break;
    }`;
  await once(spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, BANK_DB: bank.file }, stdio: 'ignore' }), 'close');
}

export const checksOf = async (bank, staff) => (await get(bank, '/staff/checks', staff.token)).body;
export const answerCheck = (bank, staff, id, fine = true) => bank.send('POST', `/staff/checks/${id}`, { token: staff.token, body: { fine } });

export const backupsOf = (bank) => (existsSync(join(bank.dir, 'backups')) ? readdirSync(join(bank.dir, 'backups')).sort() : []);
export const dailiesOf = (bank) => backupsOf(bank).filter((name) => name.endsWith('-daily.db'));

export const wrongNow = async (bank, staff) => (await get(bank, '/staff/check', staff.token)).body.wrong;
export const alarmsOf = async (bank, staff) => (await get(bank, '/staff/alarms', staff.token)).body;
export const answerIt = (bank, staff, id, text = 'I looked, it was a typing mistake', password = staff.password) => bank.send('POST', `/staff/alarms/${id}`, { token: staff.token, body: { text, password } });

export const booksFor = (bank, staff) => get(bank, '/staff/books', staff.token);

export const done = async (answer) => { const { status, body } = await answer; assert.ok(status < 300, `${status} ${body.error}`); return body; };
export const answers = (file) => read(file, 'SELECT log_id, staff_id, fine FROM staff_checks ORDER BY log_id').map((row) => Object.values(row));
export const countBag = (bank, staff, id, amount, password = staff.password) => bank.send('POST', `/staff/safe/bags/${id}`, { token: staff.token, body: { amount, password } });

export const NEW = 'Dolmabahce-7-boats';
export const newPassword = (bank, who) => bank.send('POST', '/password', { token: who.token, body: { oldPassword: PASSWORD, newPassword: NEW } });
