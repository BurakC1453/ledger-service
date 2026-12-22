import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';
import { hashPassword, isEasyToGuess } from './password.mjs';

// Words that would make a customer look like the bank itself
const BANK_WORDS = ['ledger', 'bank', 'banka', 'bankasi', 'admin', 'administrator', 'support', 'service', 'security',
  'official', 'destek', 'guvenlik', 'resmi', 'yonetici', 'yonetim'];
const NAME_RULE = 'name must be 2 to 50 letters, with one space between the words';

// The rules for every new password, when joining and when changing it
export function checkNewPassword(password, username, name) {
  if (typeof password !== 'string' || password.length < 9) throw new BankError('password must be at least 9 characters');
  if (isEasyToGuess(password, username, name)) throw new BankError('this password is too easy to guess');
}

// username: secret enough to log in with, other customers never see it
// name: what other customers see
// role: 'staff' only from npm run staff add. Joining on the website always makes a customer
// also: something that has to be saved together with the new user
export async function createUser(username, password, name, role = 'customer', also = () => {}) {
  if (typeof username !== 'string' || !/^[A-Za-z0-9]{3,20}$/.test(username)) {
    throw new BankError('username must be 3 to 20 English letters or numbers');
  }
  if (typeof name !== 'string') throw new BankError(NAME_RULE);
  name = name.normalize('NFC');
  // Latin letters only: a Russian "А" looks exactly like ours, so "Аli" could pretend to be "Ali"
  if (name.length < 2 || name.length > 50 || !/^\p{Script=Latin}+\.?([ '-]\p{Script=Latin}+\.?)*$/u.test(name)) {
    throw new BankError(NAME_RULE);
  }
  const words = name.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ı', 'i').split(/[^a-z]+/);
  if (words.some((word) => BANK_WORDS.includes(word))) throw new BankError('this name looks like the bank, please use your own name');
  checkNewPassword(password, username, name);

  const passwordHash = await hashPassword(password);

  // Two people can ask for the same username at the same moment, so the table decides who was first
  const user = await change(() => {
    const made = db.prepare(`
      INSERT INTO users (username, password_hash, name, role) VALUES (?, ?, ?, ?)
      ON CONFLICT (username) DO NOTHING RETURNING id
    `).get(username, passwordHash, name, role === 'staff' ? 'staff' : 'customer');
    if (made !== undefined) also(made.id);
    return made;
  });
  if (user === undefined) throw new BankError('this username is taken');
  return user.id;
}
