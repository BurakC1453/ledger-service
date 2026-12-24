import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { dailyBackup, hasDailyBackup } from './backup.mjs';
import { books } from './books.mjs';
import { checkAllAccounts } from './check-all.mjs';
import { nextNumber } from './check-log.mjs';
import { change, db, file } from './db.mjs';
import { sealOf } from './seal.mjs';

// The bank's night. A bank that is open for weeks got no backup and no check, because only start.bat and a button did that.
// Now it happens on every day the bank is open: the first round after midnight, or right after the start

const TRY_AGAIN = 60 * 60_000; // it didn't work: not again every minute
const today = () => db.prepare("SELECT date('now', 'localtime') AS day").get().day;
const isClosed = (day) => db.prepare('SELECT 1 FROM nights WHERE day = ?').get(day) !== undefined;
const needsBackup = () => process.env.TEST_BANK !== '1'; // made-up people need none
const isEmpty = () => db.prepare('SELECT 1 FROM users LIMIT 1').get() === undefined;

// tools/night.mjs. Check, books and seal are saved together, then the backup, so it has the seal of today in it.
// Gives back what it did; undefined where there was nothing to do any more
export async function closeDay() {
  if (isEmpty()) return {};
  const day = today();
  const night = isClosed(day) ? undefined : await saveNight(day, checkAllAccounts());
  return { night, backup: needsBackup() ? dailyBackup(file) : undefined };
}

function saveNight(day, { checked, wrong }) {
  return change(() => {
    if (isClosed(day)) return undefined; // another server was faster
    const last = db.prepare('SELECT up_to, seal FROM nights ORDER BY id DESC LIMIT 1').get();
    const night = { day, up_to: nextNumber() - 1, checked, wrong: wrong.length, first_wrong: wrong[0]?.slice(0, 200) ?? null };
    const rows = books().map(({ currency, has, owes, own }) => ({ currency, has, owes, own })).sort((a, b) => (a.currency < b.currency ? -1 : 1));
    const seal = sealOf(night, rows, last?.seal ?? '', last?.up_to ?? 0);
    db.prepare('INSERT INTO nights (day, up_to, checked, wrong, first_wrong, seal) VALUES (?, ?, ?, ?, ?, ?)').run(day, night.up_to, checked, night.wrong, night.first_wrong, seal);
    for (const { currency, has, owes, own } of rows) db.prepare('INSERT INTO night_books (day, currency, has, owes, own) VALUES (?, ?, ?, ?, ?)').run(day, currency, has, owes, own);
    return { ...night, seal };
  });
}

// The server asks this every minute. The work is done by another process, or nobody could use the bank meanwhile
let nextTry = 0;
export function startNight() {
  if (process.env.NIGHT === 'off' || Date.now() < nextTry || isEmpty() || (isClosed(today()) && (!needsBackup() || hasDailyBackup(file)))) return;
  nextTry = Date.now() + TRY_AGAIN;
  const program = spawn(process.execPath, [join(import.meta.dirname, '..', 'tools', 'night.mjs')], { stdio: ['ignore', 'ignore', 'inherit'] });
  program.on('error', (error) => console.error('the night could not start:', error));
}

// For the staff page: the last closed day, and how the books were then. Silence is a bad sign too: isToday says if it's old
export function lastNight() {
  const night = db.prepare('SELECT day, checked, wrong, first_wrong AS firstWrong, created_date AS date FROM nights ORDER BY id DESC LIMIT 1').get();
  const backup = needsBackup() ? hasDailyBackup(file) : null; // null = this bank needs none
  if (night === undefined) return { day: null, isToday: false, backup, books: [] };
  return { ...night, isToday: night.day === today(), backup, books: db.prepare('SELECT currency, own FROM night_books WHERE day = ?').all(night.day) };
}
