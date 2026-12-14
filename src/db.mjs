import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

export const db = new DatabaseSync(join(import.meta.dirname, '..', 'db', 'bank.db'));
