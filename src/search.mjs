import { newestRows } from './account-history.mjs';
import { BankError } from './bank-error.mjs';
import { db } from './db.mjs';
import { checkDay } from './statement.mjs';

const SHOWN = 50;
const PAGE = 500;
const MOST = 5000; // so many of the newest movements of each account are looked at, or one search could keep everybody waiting
const OUT = ['sent', 'withdrawal', 'exchanged out', 'loan payment'];

// "Yılmaz" and "YILMAZ" and "yilmaz" are the same for a search
const plain = (text) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ı', 'i');

function checkMoney(text) {
  if (text === undefined) return undefined;
  if (typeof text !== 'string' || !/^[0-9]{1,15}$/.test(text)) throw new BankError('the amount is not valid');
  return Number(text);
}

// All movements of all my accounts, newest first: by name or note, by day (both included), by amount, in or out.
// Everything is optional. more: there are older ones that fit too. complete: false = an account has so many
// movements that the oldest ones were not looked at
export function search(userId, { text = '', from, to, min, max, way }) {
  if (typeof text !== 'string' || text.length > 60) throw new BankError('this search is not valid');
  if (way !== undefined && way !== 'in' && way !== 'out') throw new BankError('this search is not valid');
  for (const day of [from, to]) if (day !== undefined) checkDay(day);
  const [least, most] = [checkMoney(min) ?? 0, checkMoney(max) ?? Number.MAX_SAFE_INTEGER];
  // The days are days on the bank's own clock, the log is written in UTC
  const start = from === undefined ? '' : db.prepare("SELECT strftime('%Y-%m-%d %H:%M:%f', ?, 'utc') AS t").get(from).t;
  const end = to === undefined ? '9' : db.prepare("SELECT strftime('%Y-%m-%d %H:%M:%f', ?, '+1 day', 'utc') AS t").get(to).t;
  const wanted = plain(text.trim());

  const fits = (row) => row.date < end && row.amount >= least && row.amount <= most
    && (way === undefined || (way === 'out') === OUT.includes(row.type))
    && (wanted === '' || plain(row.name ?? 'ATM').includes(wanted) || plain(row.note ?? '').includes(wanted));

  const found = [];
  let complete = true;
  for (const { id, currency } of db.prepare('SELECT id, currency FROM accounts WHERE user_id = ?').all(userId)) {
    let before = Number.MAX_SAFE_INTEGER;
    let here = 0; // how many of this account fit: more than one page of answers is never needed
    for (let looked = 0; ; looked += PAGE) {
      if (looked >= MOST) {
        complete = false;
        break;
      }
      const rows = newestRows(id, before, PAGE);
      for (const row of rows) {
        if (row.date >= start && here <= SHOWN && fits(row)) {
          found.push({ ...row, accountId: id, currency });
          here++;
        }
      }
      if (rows.length < PAGE || rows.at(-1).date < start || here > SHOWN) break;
      before = rows.at(-1).number;
    }
  }
  found.sort((a, b) => b.number - a.number);
  return {
    // The number stays here, or customers could count how busy the bank is
    rows: found.slice(0, SHOWN).map(({ accountId, currency, type, name, amount, date, state, note }) => ({ accountId, currency, type, name, amount, date, state, note })),
    more: found.length > SHOWN,
    complete,
  };
}
