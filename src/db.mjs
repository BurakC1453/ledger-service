import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

// timeout: if another program is using the database, wait up to 5 seconds for our turn
export const db = new DatabaseSync(join(import.meta.dirname, '..', 'db', 'bank.db'), { timeout: 5000 });
