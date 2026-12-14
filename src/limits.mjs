import { BankError } from './bank-error.mjs';
import { db } from './db.mjs';

// Reads a limit from the settings. A typing mistake must stop the server, not switch the limit off
export function readLimit(name, normal) {
  const text = process.env[name];
  if (text === undefined) return normal;
  if (!/^[1-9][0-9]{0,8}$/.test(text)) throw new Error(`${name} must be a whole number above 0, not "${text}"`);
  return Number(text);
}

const thisMinute = () => Math.floor(Date.now() / 60_000);

export function tooManyTries(who, max) {
  const row = db.prepare('SELECT count FROM tries WHERE who = ? AND minute = ?').get(who, thisMinute());
  return row !== undefined && row.count >= max;
}

// Counts in the database, so all servers count together. Use it inside change()
export function countTry(who) {
  const minute = thisMinute();
  db.prepare('DELETE FROM tries WHERE minute < ?').run(minute);
  db.prepare(`
    INSERT INTO tries (who, minute, count) VALUES (?, ?, 1)
    ON CONFLICT (who, minute) DO UPDATE SET count = count + 1
  `).run(who, minute);
}

// Against floods: counts every message in memory, because writing each one down would be slower
// than answering it. who(req) says whose counter it is
export function floodLimit(max, who) {
  const counts = new Map();
  setInterval(() => counts.clear(), 60_000).unref();

  return (req, res, next) => {
    const key = who(req);
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    if (count > max) throw new BankError('too many messages, please wait a minute', 429);
    next();
  };
}
