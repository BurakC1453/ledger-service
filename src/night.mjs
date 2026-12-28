import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { addAlarms, countOpenAlarms } from './alarms.mjs';
import { dailyBackup, hasDailyBackup, hasDailyBackupSince } from './backup.mjs';
import { books } from './books.mjs';
import { checkAllAccounts } from './check-all.mjs';
import { nextNumberAsItIs } from './check-log.mjs';
import { strangeDay } from './clock.mjs';
import { DAMAGED, isDamaged, isTooBig } from './damaged.mjs';
import { change, db, file, readAll, stopChanges } from './db.mjs';
import { sealLogs, sealOf } from './seal.mjs';

// The bank's night. A bank that is open for weeks got no backup and no check, because only start.bat and a button did that.
// Now it happens on every day the bank is open: the first round after midnight, or right after the start

const TRY_AGAIN = 60 * 60_000; // it didn't work: not again every minute
const today = () => db.prepare("SELECT date('now', 'localtime') AS day").get().day;
const isClosed = (day) => db.prepare('SELECT 1 FROM nights WHERE day = ?').get(day) !== undefined;
const needsBackup = () => process.env.TEST_BANK !== '1'; // made-up people need none
const isEmpty = () => db.prepare('SELECT 1 FROM users LIMIT 1').get() === undefined;

// The one answer to "is the work of this night in a backup?": a daily one that was made after it was saved
function hasNightBackup(day) {
  const night = db.prepare("SELECT strftime('%Y-%m-%d_%H-%M-%S', created_date, 'localtime') AS saved FROM nights WHERE day = ?").get(day);
  return night !== undefined && hasDailyBackupSince(file, night.saved);
}

// Reads every page of the file. SQLite itself only sees a broken page when somebody needs it
function checkFile() {
  const { quick_check: result } = db.prepare('PRAGMA quick_check(1)').get();
  if (result !== 'ok') throw new Error(DAMAGED);
}

// tools/night.mjs. Check, books and seal are saved together, then the backup, so it has the seal of today in it.
// Gives back what it did; undefined where there was nothing to do any more.
// strange: nobody knows if today is really today. A day that is closed can't be opened again, so there is only a backup
export async function closeDay() {
  // Also when today is closed already: the file can break after that, and then nobody would look before tomorrow
  checkFile();
  if (isEmpty()) return {};
  const strange = strangeDay();
  if (strange !== undefined) return { strange, backup: needsBackup() ? dailyBackup(file) : undefined };
  const day = today();
  let night;
  try {
    night = isClosed(day) ? undefined : await saveNight(day, checkAllAccounts());
  } catch (error) {
    // It did not work, but the bank can be read: then today still gets its backup
    if (!isDamaged(error) && needsBackup()) backupAnyway();
    throw error;
  }
  if (!needsBackup()) return { night };
  // A night that was just saved gets a backup with its seal in it, also when today has one already
  return { night, backup: dailyBackup(file, night === undefined ? () => hasNightBackup(day) : () => false) };
}

function backupAnyway() {
  try {
    dailyBackup(file);
  } catch (error) {
    if (isDamaged(error)) throw error;
    console.error(`The backup did not work: ${error.message}`); // the first mistake is the one to show
  }
}

function saveNight(day, { checked, wrong }) {
  return change(() => {
    if (isClosed(day)) return undefined; // another server was faster
    const [last] = readAll('SELECT up_to, seal FROM nights ORDER BY id DESC LIMIT 1');
    const night = { day, up_to: nextNumberAsItIs() - 1n, checked, wrong: wrong.length, first_wrong: wrong[0]?.slice(0, 200) ?? null };
    const rows = booksTonight();
    const seal = sealOf(night, rows, last?.seal ?? '', last?.up_to ?? 0);
    db.prepare('INSERT INTO nights (day, up_to, checked, wrong, first_wrong, seal) VALUES (?, ?, ?, ?, ?, ?)').run(day, night.up_to, checked, night.wrong, night.first_wrong, seal);
    for (const { currency, has, owes, own } of rows) db.prepare('INSERT INTO night_books (day, currency, has, owes, own) VALUES (?, ?, ?, ?, ?)').run(day, currency, has, owes, own);
    sealLogs(day);
    addAlarms(day, wrong);
    return { ...night, up_to: Number(night.up_to), seal };
  });
}

// A book that can't be added up is one of the mistakes already, and the night has no books then
function booksTonight() {
  try {
    return books().map(({ currency, has, owes, own }) => ({ currency, has, owes, own })).sort((a, b) => (a.currency < b.currency ? -1 : 1));
  } catch (error) {
    if (!isTooBig(error)) throw error;
    return [];
  }
}

// What happened to the last night this server started. It is for the staff page
const trouble = { failed: false, damaged: false };

// Whoever finds it first, the night or a customer who opens a page: from now on nothing is changed any more
export function fileIsDamaged() {
  trouble.damaged = true;
  stopChanges();
}

// The server asks this every minute. The work is done by another process, or nobody could use the bank meanwhile
let nextTry = 0;
let wasStrange = false;
// Is there something to do? On a strange day only the backup
const nightIsDone = (strange) => (strange ? !needsBackup() || hasDailyBackup(file) : isClosed(today()) && (!needsBackup() || hasNightBackup(today())));
export function startNight() {
  const strange = strangeDay() !== undefined;
  if (wasStrange && !strange) nextTry = 0; // somebody just said that the day is right: now, not in an hour
  wasStrange = strange;
  if (process.env.NIGHT === 'off' || Date.now() < nextTry || isEmpty() || nightIsDone(strange)) return;
  nextTry = Date.now() + TRY_AGAIN;
  const program = spawn(process.execPath, [join(import.meta.dirname, '..', 'tools', 'night.mjs')], { stdio: ['ignore', 'ignore', 'inherit'] });
  program.on('error', (error) => console.error('the night could not start:', error));
  program.on('exit', (code) => {
    trouble.failed = code !== 0;
    if (code === 2) fileIsDamaged(); // 2 = the file is damaged, see tools/night.mjs
  });
}

// For the staff page: the last closed day, and how the books were then. Silence is a bad sign too: isToday says if it's old
export function lastNight() {
  const [night] = readAll('SELECT day, checked, wrong, first_wrong AS firstWrong, created_date AS date FROM nights ORDER BY id DESC LIMIT 1');
  const backup = needsBackup() ? night !== undefined && hasNightBackup(night.day) : null; // null = this bank needs none
  const alarms = countOpenAlarms();
  if (night === undefined) return { day: null, isToday: false, backup, alarms, books: [], ...trouble };
  return {
    ...night, checked: Number(night.checked), wrong: Number(night.wrong), isToday: night.day === today(), backup, alarms, ...trouble,
    books: readAll('SELECT currency, own FROM night_books WHERE day = ?', night.day).filter((book) => typeof book.own === 'number'),
  };
}
