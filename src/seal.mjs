import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { backupFolder, isDaily } from './backup.mjs';
import { db, file, readAll } from './db.mjs';

// A seal over the logs. The check adds up every account, but somebody who changes an old line AND the balance leaves no mistake
// to find. So every night gets a fingerprint of all movements since the night before, and of the seal before.
// The staff log, the counts of the ATMs, the safe and the exchange rates get one of their own
// Whoever can change the file can also calculate new seals. But every daily backup has the old ones, and those are compared too

// The seal reads WHOLE rows of these five: a new column in one of them would break every old seal. New things get new tables
const LOGS = ['entries', 'transfers', 'interest', 'exchanges', 'loan_moves'];

// The other logs somebody could change to hide something. Their lines go by their id, and the columns are named here.
// name: how the check calls them
const OTHER_LOGS = {
  staff_log: { name: 'the staff log', columns: 'id, staff_id, what, user_id, detail, created_date' },
  atm_counts: { name: 'the counts of the ATMs', columns: 'id, atm_id, currency, staff_id, expected, counted, left_inside, up_to, created_date' },
  safe_moves: { name: 'the safe', columns: 'id, currency, kind, count_id, expected, amount, staff_id, created_date' },
  exchange_rates: { name: 'the exchange rates', columns: 'id, currency, buy, sell, staff_id, created_date' },
};

// night: a row of nights, without its seal. before: the seal of the night before, '' for the first one
export function sealOf(night, bookRows, before, from) {
  const hash = createHash('sha256');
  const add = (row) => hash.update(`${JSON.stringify(Object.values(row).map(String))}\n`);
  add([before, night.day, night.up_to, night.checked, night.wrong, night.first_wrong]);
  for (const { currency, has, owes, own } of bookRows) add([currency, has, owes, own]);
  for (const log of LOGS) {
    const statement = db.prepare(`SELECT * FROM ${log} WHERE number > ? AND number <= ? ORDER BY number`);
    statement.setReadBigInts(true); // a number somebody made too big is a wrong seal, not a crash
    add([log]);
    for (const row of statement.iterate(from, night.up_to)) add(row);
  }
  return hash.digest('hex');
}

// The lines of one of the other logs after "from" up to "upTo", and the seal of the night before
export function logSeal(log, day, upTo, before, from) {
  const hash = createHash('sha256');
  const add = (row) => hash.update(`${JSON.stringify(Object.values(row).map(String))}\n`);
  add([before, log, day, upTo]);
  const statement = db.prepare(`SELECT ${OTHER_LOGS[log].columns} FROM ${log} WHERE id > ? AND id <= ? ORDER BY id`);
  statement.setReadBigInts(true);
  for (const row of statement.iterate(from, upTo)) add(row);
  return hash.digest('hex');
}

// Use it inside the change() that saves the night, after the night itself
export function sealLogs(day) {
  for (const log of Object.keys(OTHER_LOGS)) {
    const [last] = readAll('SELECT night_logs.up_to, night_logs.seal FROM night_logs JOIN nights USING (day) WHERE log = ? ORDER BY nights.id DESC LIMIT 1', log);
    const [{ newest }] = readAll(`SELECT COALESCE(MAX(id), 0) AS newest FROM ${log}`);
    const from = last?.up_to ?? 0;
    const upTo = newest > from ? newest : from;
    db.prepare('INSERT INTO night_logs (day, log, up_to, seal) VALUES (?, ?, ?, ?)').run(day, log, upTo, logSeal(log, day, upTo, last?.seal ?? '', from));
  }
}

// Nights from before these seals have none, that is no mistake
function checkLogSeals(nights) {
  const wrong = [];
  for (const [log, { name }] of Object.entries(OTHER_LOGS)) {
    let [before, from] = ['', 0];
    for (const { day } of nights) {
      const [row] = readAll('SELECT up_to, seal FROM night_logs WHERE day = ? AND log = ?', day, log);
      if (row === undefined) continue;
      if (logSeal(log, day, row.up_to, before, from) !== row.seal) {
        wrong.push(`${name}, night ${day}: the seal is broken. Somebody changed its lines ${BigInt(from) + 1n} to ${row.up_to}, or this night itself`);
      }
      [before, from] = [row.seal, row.up_to];
    }
  }
  return wrong;
}

export const booksOf = (day) => readAll('SELECT currency, has, owes, own FROM night_books WHERE day = ? ORDER BY currency', day);

// Every seal again. Gives back what is wrong, as text
export function checkSeals() {
  const wrong = [];
  let [before, from] = ['', 0];
  const nights = readAll('SELECT * FROM nights ORDER BY id');
  for (const night of nights) {
    if (sealOf(night, booksOf(night.day), before, from) !== night.seal) {
      wrong.push(`night ${night.day}: the seal is broken. Somebody changed the movements ${BigInt(from) + 1n} to ${night.up_to}, or this night itself`);
    }
    [before, from] = [night.seal, night.up_to];
  }
  return [...wrong, ...checkLogSeals(nights), ...compareWithBackups()];
}

// Every seal of one bank: 'night' or 'the staff log, night' -> day -> seal. A backup from before the other seals has only the nights
function sealsIn(bank) {
  const has = (table) => bank.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(table) !== undefined;
  const seals = new Map();
  const add = (kind, { day, seal }) => {
    if (!seals.has(kind)) seals.set(kind, new Map());
    seals.get(kind).set(day, seal);
  };
  if (has('nights')) for (const row of bank.prepare('SELECT day, seal FROM nights').all()) add('night', row);
  if (has('night_logs')) {
    for (const row of bank.prepare('SELECT day, log, seal FROM night_logs').all()) add(`${OTHER_LOGS[row.log]?.name}, night`, row);
  }
  return seals;
}

// The seals in all daily backups must be the seals of today. After going back to a backup, restore.mjs gives the newer
// ones another name, so they are not compared any more. The bank's own file has no say in which ones count
function compareWithBackups() {
  const folder = backupFolder(file);
  const today = sealsIn(db);
  const nights = new Set(today.get('night')?.keys());
  const differs = new Map(); // kind -> the days whose seal is not the one in some backup
  for (const name of (existsSync(folder) ? readdirSync(folder) : []).filter(isDaily)) {
    let copy;
    try {
      copy = new DatabaseSync(join(folder, name), { readOnly: true });
      for (const [kind, seals] of sealsIn(copy)) {
        for (const [day, seal] of seals) {
          nights.add(day);
          if (today.get(kind)?.get(day) === seal) continue;
          if (!differs.has(kind)) differs.set(kind, new Set());
          differs.get(kind).add(day);
        }
      }
    } catch {
      // This backup can't be read. It says nothing about the bank of today, and going back to it says so
    } finally {
      copy?.close();
    }
  }
  const inOrder = [...nights].sort();
  return [...differs].flatMap(([kind, days]) => oneTextForEachRun(kind, days, inOrder));
}

// Every seal has the one before in it, so one changed line breaks all the nights after it. Nights next to each other are one
// mistake. Where it ends is said: when a later crime makes the run longer, the text is new, and so is the alarm
function oneTextForEachRun(kind, days, inOrder) {
  const runs = [];
  let run;
  for (const day of inOrder) {
    if (!days.has(day)) run = undefined;
    else if (run === undefined) runs.push(run = { first: day, last: day });
    else run.last = day;
  }
  return runs.map(({ first, last }) => (first === last
    ? `${kind} ${first}: its seal is not the one in the backups. Somebody changed the bank and made new seals`
    : `${kind} ${first} to ${last}: the seals are not the ones in the backups. Somebody changed the bank and made new seals`));
}
