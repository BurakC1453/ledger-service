import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

// timeout: if another program is using the database, wait up to 5 seconds for our turn
// BANK_DB: the tests use their own temporary database
const file = process.env.BANK_DB ?? join(import.meta.dirname, '..', 'db', 'bank.db');
export const db = new DatabaseSync(file, { timeout: 5000 });
