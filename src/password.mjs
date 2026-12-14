import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const slowFingerprint = promisify(scrypt);

// The slow work runs in the background, so the server can answer other people meanwhile
function makeFingerprint(password, salt) {
  return slowFingerprint(samePassword(password), salt, 64, { p: 5 });
}

// Gives back the text that is saved in password_hash: "salt:fingerprint"
export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${(await makeFingerprint(password, salt)).toString('hex')}`;
}

// true if this password gives the same fingerprint as the saved one
export async function checkPassword(password, passwordHash) {
  const [salt, saved] = passwordHash.split(':');
  return timingSafeEqual(await makeFingerprint(password, salt), Buffer.from(saved, 'hex'));
}

// The same letter can be stored in two ways: some devices send "ş" as one sign, others as "s" + a small tail.
// NFKC makes them equal, so the password works on every device
function samePassword(password) {
  return password.normalize('NFKC');
}

// What people (and thieves) think of first
const COMMON = ['password', 'passwort', 'parola', 'sifre', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm', 'qwerty', 'asdfgh', 'zxcvb',
  '1q2w3e4r5t', 'q1w2e3r4t5', '1q2w3e4r', 'q1w2e3r4', '1q2w3e', 'iloveyou', 'seniseviyorum', 'welcome', 'letmein',
  'monkey', 'dragon', 'football', 'futbol', 'admin', 'user', 'login', 'bank', 'ledger', 'galatasaray', 'fenerbahce',
  'besiktas', 'trabzonspor', 'istanbul', 'ankara', 'izmir', 'turkiye', 'turkey', 'ataturk', 'askim', 'canim'];
const ROWS = ['0123456789', '9876543210', 'abcdefghijklmnopqrstuvwxyz'];

// Takes out every easy part: known words, the person's own names, years, 1234, aaaa.
// If fewer than 5 different characters are left, a thief guesses it quickly. mehmet1990 -> nothing left
export function isEasyToGuess(password, ...names) {
  const plain = (text) => text.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replaceAll('ı', 'i');
  const words = [...COMMON, ...names.flatMap((name) => plain(name).split(/[^a-z0-9]+/)).filter((word) => word.length >= 3)]
    .sort((a, b) => b.length - a.length);

  const leftOver = (text) => {
    for (const word of words) text = text.replaceAll(word, ' ');
    text = text.replace(/(19|20)\d\d/g, ' ').replace(/(.)\1\1+/g, ' ');
    for (const row of ROWS) {
      for (let size = row.length; size >= 3; size--) {
        for (let from = 0; from + size <= row.length; from++) text = text.replaceAll(row.slice(from, from + size), ' ');
      }
    }
    return new Set(text.replace(/\s/g, '')).size;
  };

  // p4ssw0rd is still "password"
  const text = plain(password);
  const swapped = text.replace(/[0134578@$!]/g, (sign) => ({ 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', '@': 'a', $: 's', '!': 'i' })[sign]);
  return Math.min(leftOver(text), leftOver(swapped)) < 5;
}
