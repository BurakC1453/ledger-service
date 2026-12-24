import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { backupFolder, isDaily } from './backup.mjs';
import { db, file, readAll } from './db.mjs';

// A seal over the logs. The check adds up every account, but somebody who changes an old line AND the balance leaves no mistake
// to find. So every night gets a fingerprint of all movements since the night before, and of the seal before.
// Whoever can change the file can also calculate new seals. But every daily backup has the old ones, and those are compared too

const LOGS = ['entries', 'transfers', 'interest', 'exchanges', 'loan_moves'];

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
  return [...wrong, ...compareWithBackups(new Map(nights.map((night) => [night.day, night.seal])))];
}

// The seals in the newest daily backups must be the seals of today. After going back to a backup the days are closed again,
// with new seals: only backups made after that count
function compareWithBackups(seals) {
  const folder = backupFolder(file);
  const { since } = db.prepare("SELECT strftime('%Y-%m-%d_%H-%M-%S', MAX(created_date), 'localtime') AS since FROM staff_log WHERE what = 'bank restored'").get();
  const names = (existsSync(folder) ? readdirSync(folder) : []).filter((name) => isDaily(name) && (since === null || name.slice(5, 24) > since)).sort().slice(-3);
  const wrong = new Map();
  for (const name of names) {
    let copy;
    try {
      copy = new DatabaseSync(join(folder, name), { readOnly: true });
      if (copy.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'nights'").get() === undefined) continue; // from an older version
      for (const { day, seal } of copy.prepare('SELECT day, seal FROM nights ORDER BY day').all()) {
        if (seals.get(day) !== seal && !wrong.has(day)) wrong.set(day, `night ${day}: its seal is not the one in the backup ${name}. Somebody changed the bank and made new seals`);
      }
    } catch {
      // This backup can't be read. It says nothing about the bank of today, and going back to it says so
    } finally {
      copy?.close();
    }
  }
  return [...wrong.values()];
}
