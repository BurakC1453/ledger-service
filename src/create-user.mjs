import { BankError } from './bank-error.mjs';
import { db } from './db.mjs';
import { hashPassword, isEasyToGuess } from './password.mjs';

// username: secret enough to log in with, other customers never see it
// name: what other customers see
export async function createUser(username, password, name) {
  if (typeof username !== 'string' || !/^[A-Za-z0-9]{3,20}$/.test(username)) {
    throw new BankError('username must be 3 to 20 English letters or numbers');
  }
  if (typeof password !== 'string' || password.length < 9) {
    throw new BankError('password must be at least 9 characters');
  }
  if (isEasyToGuess(password, username)) throw new BankError('this password is too easy to guess');
  if (typeof name !== 'string' || !/^\p{L}[\p{L} .'-]{1,49}$/u.test(name)) {
    throw new BankError('name must be 2 to 50 letters');
  }

  const passwordHash = await hashPassword(password);

  // Two people can ask for the same username at the same moment, so the table decides who was first
  const user = db.prepare(`
    INSERT INTO users (username, password_hash, name) VALUES (?, ?, ?)
    ON CONFLICT (username) DO NOTHING RETURNING id
  `).get(username, passwordHash, name);
  if (user === undefined) throw new BankError('this username is taken');
  return user.id;
}
