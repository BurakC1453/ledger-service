// Checks your exercises by running them and comparing what they print.
//   node javascript/check.mjs        all exercises
//   node javascript/check.mjs 6      only exercise 6, with details
//
// You don't need to understand this file yet.

import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');

const expected = {
  '01-variables': ['Dune 2'],
  '02-text': ['Dune (412 pages)'],
  '03-numbers': ['9', '101'],
  '04-decisions': ['odd'],
  '05-loops': ['3', '6', '9', '12', '15', '18'],
  '06-functions': ['0', '0', '200', '1000'],
  '07-arrays': ['1262'],
  '08-objects': ['Ayse', 'Mehmet'],
  '09-undefined': ['not found'],
  '10-errors': ['200', 'days must be a whole number'],
  '11-database': memberNames,
  '12-modules': ['200'],
  '13-async': ['4'],
};

// The members can change, so read the right answer from the database itself.
function memberNames() {
  const db = new DatabaseSync(join(root, 'db', 'practice.db'), { readOnly: true });
  const rows = db.prepare('SELECT name FROM members ORDER BY id').all();
  db.close();
  return rows.map((row) => row.name);
}

function check(name) {
  const file = join(root, 'javascript', 'exercises', `${name}.mjs`);
  const result = spawnSync(process.execPath, [file], { cwd: root, encoding: 'utf8', timeout: 5000 });
  const printed = result.stdout.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '');

  if (result.error) {
    const slow = result.error.code === 'ETIMEDOUT';
    return { status: 'wrong', printed, problem: slow ? 'It never finished. Is there an endless loop?' : result.error.message };
  }
  if (result.status !== 0) return { status: 'wrong', printed, problem: result.stderr.trim() };
  if (printed.length === 0) return { status: 'empty', printed };

  const wanted = typeof expected[name] === 'function' ? expected[name]() : expected[name];
  const same = printed.length === wanted.length && printed.every((line, i) => line === wanted[i]);
  return { status: same ? 'done' : 'wrong', printed, wanted };
}

const names = Object.keys(expected);
const only = process.argv[2];

if (only === undefined) {
  const icons = { done: '✅', wrong: '❌', empty: '⬜' };
  let done = 0;
  for (const name of names) {
    const { status } = check(name);
    if (status === 'done') done++;
    console.log(`${icons[status]} ${name}`);
  }
  console.log(`\n${done} of ${names.length} done. Details for one: node javascript/check.mjs 1`);
} else {
  const name = names.find((n) => Number(n.slice(0, 2)) === Number(only));
  if (name === undefined) {
    console.log(`There is no exercise ${only}. Choose a number from 1 to ${names.length}.`);
  } else {
    const { status, printed, wanted, problem } = check(name);
    if (status === 'done') console.log(`✅ ${name} is right.`);
    if (status === 'empty') console.log(`⬜ ${name} prints nothing yet.`);
    if (status === 'wrong') {
      console.log(`❌ ${name}`);
      if (printed.length > 0) console.log(`\nYours printed:\n  ${printed.join('\n  ')}`);
      if (wanted) console.log(`\nShould print:\n  ${wanted.join('\n  ')}`);
      if (problem) console.log(`\nThe error:\n${problem}`);
    }
  }
}
