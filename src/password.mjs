import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const slowFingerprint = promisify(scrypt);

// The slow work runs in the background, so the server can answer other people meanwhile
function makeFingerprint(password, salt) {
  return slowFingerprint(password, salt, 64, { p: 5 });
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

const COMMON = ['123456789', '1234567890', '12345678910', '0123456789', '987654321', '9876543210', '123123123',
  '123456789a', 'password1', 'password12', 'password123', 'qwerty123', 'qwerty1234', 'qwertyuiop', 'abcd12345',
  'abc123456', 'iloveyou1', 'galatasaray', 'galatasaray1905', 'fenerbahce', 'fenerbahce1907', 'besiktas1903'];

// Passwords a thief tries first on everybody
export function isEasyToGuess(password, username) {
  const lower = password.toLowerCase();
  return COMMON.includes(lower) || lower.includes(username.toLowerCase()) || new Set(lower).size < 4;
}
