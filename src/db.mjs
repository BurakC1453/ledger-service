import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { BankError } from './bank-error.mjs';
import { DAMAGED, isDamaged } from './damaged.mjs';

const TABLES_VERSION = 23; // the same number as in schema.sql
const MAX_WAIT = 5000;
const SQLITE_BUSY = 5;

// BANK_DB: the tests use their own temporary database
export const file = process.env.BANK_DB ?? join(import.meta.dirname, '..', 'db', 'bank.db');
// Without this check, a typing mistake in the name would quietly make a new, empty bank
if (!existsSync(file)) throw new Error(`there is no database at ${file}`);

export const db = new DatabaseSync(file, { timeout: MAX_WAIT });
let version;
try {
  version = db.prepare('PRAGMA user_version').get().user_version;
} catch (error) {
  throw isDamaged(error) ? new Error(DAMAGED) : error;
}
if (version !== TABLES_VERSION) {
  throw new Error('the tables are old. Double-click start.bat, it upgrades them and nothing is lost');
}

// WAL: others can keep reading while somebody writes. FULL: a saved change survives a power cut
db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 0');

export function isBusy(error) {
  return error.code === 'ERR_SQLITE_ERROR' && (error.errcode & 0xff) === SQLITE_BUSY;
}

// Every change goes through here: all of it is saved, or nothing.
// If another program is writing, we try again for 5 seconds. Between the tries the server can
// answer other people, that's why we don't let SQLite do the waiting.
// work must not use await. If it GIVES BACK a BankError, the changes are saved and then it's thrown
export async function change(work) {
  const end = Date.now() + MAX_WAIT;
  while (true) {
    try {
      const result = runOnce(work);
      if (result instanceof BankError) throw result;
      return result;
    } catch (error) {
      if (!isBusy(error)) throw error;
      if (Date.now() > end) throw new BankError('the bank is busy, nothing was changed, please try again', 503);
    }
    await sleep(5 + Math.random() * 20);
  }
}

function runOnce(work) {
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
