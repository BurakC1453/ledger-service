import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

function makeFingerprint(password, salt) {
  return scryptSync(password, salt, 64, { p: 5 });
}

// Gives back the text that is saved in password_hash: "salt:fingerprint"
export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${makeFingerprint(password, salt).toString('hex')}`;
}

// true if this password gives the same fingerprint as the saved one
export function checkPassword(password, passwordHash) {
  const [salt, saved] = passwordHash.split(':');
  return timingSafeEqual(makeFingerprint(password, salt), Buffer.from(saved, 'hex'));
}
