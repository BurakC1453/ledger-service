import { BankError } from './bank-error.mjs';
import { db } from './db.mjs';
import { hashPassword } from './password.mjs';

export function createUser(username, password) {
  if (typeof username !== 'string' || !/^[A-Za-z0-9]{3,20}$/.test(username)) {
    throw new BankError('username must be 3 to 20 English letters or numbers');
  }
  if (typeof password !== 'string' || password.length < 9) {
    throw new BankError('password must be at least 9 characters');
  }

  const taken = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (taken !== undefined) throw new BankError('this username is taken');

  const result = db.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)')
    .run(username, hashPassword(password));
  return result.lastInsertRowid;
}
