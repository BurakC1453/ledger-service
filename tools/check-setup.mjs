// Does this computer have everything the bank needs? start.bat runs this, or: node tools/check-setup.mjs
// Only looks, never changes anything. Exit code 0 = ready, 1 = something is missing (it says what)
//   node tools/check-setup.mjs node   only checks if this Node.js is new enough

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DAMAGED, isDamaged } from '../src/damaged.mjs';

const root = join(import.meta.dirname, '..');
const NEEDED_NODE = 24; // the bank is tested on Node.js 26
const TABLES_VERSION = 24;
const CAN_UPGRADE_FROM = 8;
const problems = [];
const ok = (text) => console.log(`  OK    ${text}`);
const missing = (text, fix) => {
  console.log(`  NO    ${text}\n        -> ${fix}`);
  problems.push(text);
};

// 1. Node.js with its own SQLite. The bank uses isTransaction, which only newer versions have:
// a real (in-memory) database is opened to see if it's there
const major = Number(process.versions.node.split('.')[0]);
let sqlite;
let hasEverything = false;
try {
  sqlite = await import('node:sqlite');
  const test = new sqlite.DatabaseSync(':memory:', { timeout: 1 });
  hasEverything = typeof test.isTransaction === 'boolean';
  test.close();
} catch {
  hasEverything = false;
}
if (major >= NEEDED_NODE && hasEverything) {
  ok(`Node.js ${process.versions.node} with SQLite`);
} else {
  missing(`Node.js ${process.versions.node} is too old (needs ${NEEDED_NODE} or newer)`, 'start.bat can update it, or get the LTS version from https://nodejs.org');
}

if (process.argv[2] !== 'node') {
  // 2. Express, from npm install
  const express = join(root, 'node_modules', 'express', 'package.json');
  if (existsSync(express) && JSON.parse(readFileSync(express, 'utf8')).version.startsWith('5.')) {
    ok('Express 5');
  } else {
    missing('Express 5 is not installed', 'npm install (start.bat does it, needs the internet once)');
  }

  // 3. The bank itself, with the tables of this version
  const file = process.env.BANK_DB ?? join(root, 'db', 'bank.db');
  if (!existsSync(file)) {
    missing('there is no bank yet (db/bank.db)', 'node tools/build-db.mjs --if-missing (start.bat does it)');
  } else if (sqlite !== undefined) {
    const db = new sqlite.DatabaseSync(file, { readOnly: true });
    let version;
    try {
      // An empty file has no tables at all
      version = db.prepare('SELECT COUNT(*) AS n FROM sqlite_schema').get().n === 0 ? undefined : db.prepare('PRAGMA user_version').get().user_version;
    } catch (error) {
      if (!isDamaged(error)) throw error;
    }
    if (version === undefined) {
      missing('the bank can not be read', DAMAGED);
    } else if (version !== TABLES_VERSION) {
      missing(`the bank has old tables (version ${version}, needs ${TABLES_VERSION})`, version >= CAN_UPGRADE_FROM && version < TABLES_VERSION
        ? 'node tools/upgrade-db.mjs (start.bat does it, nothing is lost)' : 'double-click db\\reset-db.bat (it EMPTIES the bank)');
    } else {
      ok(`the bank (${process.env.TEST_BANK === '1' ? 'TEST bank, db/test/bank.db' : 'db/bank.db'}) has the right tables`);
      // 4. Somebody who can log in as staff. Not needed to start, so only a tip
      const staff = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'staff' AND status = 'active'").get().n;
      if (staff > 0) ok(`${staff} staff ${staff === 1 ? 'login' : 'logins'}`);
      else console.log('  TIP   there is no staff login yet: npm run staff add <username> <name>');
    }
    db.close();
  }
}

if (problems.length > 0) process.exitCode = 1;
