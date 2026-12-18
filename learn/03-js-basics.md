# JavaScript Basics: from zero to Step 2

Everything you need to know in JavaScript for this project, starting from what you know in C.
The examples use a **library** on purpose.

**Optional.** This was written before Step 2, when the plan was that you write the bank's code. Since the
mystery game, Claude writes the code and you decide the rules, so you don't need this to play. It helps when
you want to read the bank's code yourself: the table at the end shows where each section is used.

**How to use it:** type the examples, don't copy-paste. Guess the output *before* you run it.
Don't do it all in one day. One part at a time is enough.

| Part | Sections | Where you see it in the bank |
|------|----------|------------------------------|
| **A. The language** | 0–6 | every file in `src/` |
| **B. Data** | 7–9 | database rows are objects, many rows are arrays |
| **C. Connecting to the database** | 10–11 | `src/db.mjs`, `src/bank-error.mjs` |
| **D. Files and waiting** | 12–13 | every `import`, and every `await` in `src/server.mjs` |

In the examples, `// →` shows what the line prints.

**Exercises:** each section from 1 to 13 has a file in `javascript/exercises/` with the same number and the
full instructions. Write your answer in that file, then check it (6 is the exercise number):

```powershell
node javascript/check.mjs 6
```

Without a number, it shows your progress on all of them.

---

# Part A: The language

## 0. Running a file

- JavaScript was made for web pages. **Node.js** runs it outside the browser, like any program.
- There's no compiling and no `main()`. The file runs from top to bottom.

Open `javascript/practice.mjs`, write one line in it and run it from the `ledger-service` folder:

```js
console.log('hello'); // → hello
```

```powershell
node javascript/practice.mjs
```

Use this file to try the examples. The `.mjs` ending means "modern JavaScript file" (it allows `import`).

## 1. Variables and types

```js
const title = 'Dune'; // const: can't be reassigned
let copies = 3;       // let: can be reassigned
copies = copies - 1;

console.log(title, copies); // → Dune 2
```

- Use `const` by default. Use `let` only when the value really changes.
- You'll see `var` in old code. Don't use it.
- You don't write types, but values still have them:

```js
console.log(typeof 'Dune');    // → string
console.log(typeof 412);       // → number
console.log(typeof true);      // → boolean
console.log(typeof undefined); // → undefined
```

It's the same idea as `typeof()` in SQLite, with different names.

**Exercise 1:** `javascript/exercises/01-variables.mjs`

## 2. Text (strings)

```js
const name = 'Ayse';
const books = 2;

console.log(`${name} has ${books} books`); // → Ayse has 2 books
console.log(name.length);                  // → 4
console.log(name.toUpperCase());           // → AYSE
console.log('  Ayse  '.trim());            // → Ayse
console.log(name === 'Ayse');              // → true
```

- `'single'` and `"double"` quotes are the same in JS (not in SQL!).
- **Backticks** `` ` `` let you put values inside with `${ }`. This replaces `%s` and `%d`.
  On a Turkish Q keyboard: **AltGr + ,** (then press space).
- You compare text with `===`. No `strcmp`, no `\0`, no buffer size.

**Exercise 2:** `javascript/exercises/02-text.mjs`

## 3. Numbers

```js
console.log(7 / 2);             // → 3.5
console.log(Math.floor(7 / 2)); // → 3
console.log(7 % 2);             // → 1
console.log(0.1 + 0.2);         // → 0.30000000000000004
```

- There's no `int`. A normal number is a C `double`, so fractions aren't exact.
  This is why money is stored as whole kuruş.
- Whole numbers are exact up to about 9 quadrillion (`Number.MAX_SAFE_INTEGER`), which is plenty for kuruş.

Text and numbers mix in a dangerous way:

```js
console.log('5' + 1);                // → 51
console.log(Number('5') + 1);        // → 6
console.log(Number('abc'));          // → NaN
console.log(Number.isInteger(10));   // → true
console.log(Number.isInteger(10.5)); // → false
console.log(Number.isInteger('10')); // → false
```

- `NaN` means "not a number". It's the result of broken math. It doesn't stop the program, so check your input.
- `Number.isInteger(x)` is the JS version of your `typeof(...) = 'integer'` check.

**Exercise 3:** `javascript/exercises/03-numbers.mjs`

## 4. Decisions

```js
const pages = 412;

if (pages > 500) {
  console.log('long');
} else if (pages > 300) {
  console.log('medium'); // → medium
} else {
  console.log('short');
}
```

- `&&`, `||` and `!` work like in C.
- Always use `===` and `!==`. The short `==` converts types first:

```js
console.log('5' == 5);  // → true
console.log('5' === 5); // → false
```

Like in C, an `if` accepts any value. These count as **false**: `0`, `''` (empty text), `null`, `undefined`, `NaN`.
Everything else counts as true.

**Trap:** `if (!copies)` is also true when `copies` is `0`, and 0 is a real value. When 0 is allowed, compare exactly.

**Exercise 4:** `javascript/exercises/04-decisions.mjs`

## 5. Loops

```js
for (let i = 1; i <= 3; i++) {
  console.log(i); // → 1 → 2 → 3
}
```

`while`, `break` and `continue` are the same as in C. For lists there's a shorter loop, `for...of`:

```js
const titles = ['Dune', 'Emma'];

for (const title of titles) {
  console.log(title); // → Dune → Emma
}
```

**Exercise 5:** `javascript/exercises/05-loops.mjs`

## 6. Functions

```js
function lateFee(days) {
  if (days <= 0) {
    return 0;
  }
  return days * 50;
}

console.log(lateFee(4));  // → 200
console.log(lateFee(-3)); // → 0
```

- There are no types on the parameters. `lateFee('abc')` is allowed and gives `NaN`.
- Forgetting an argument isn't an error either. The missing one is `undefined`.

**Arrow functions** are a shorter way to write the same thing. You'll see them everywhere:

```js
const double = (x) => x * 2;

console.log(double(5)); // → 10
```

Without `{ }`, the result is returned automatically. With `{ }`, you must write `return`.

**Exercise 6:** `javascript/exercises/06-functions.mjs`

---

# Part B: Data

## 7. Arrays

```js
const titles = ['Dune', 'Emma'];
titles.push('Ulysses'); // add to the end

console.log(titles.length); // → 3
console.log(titles[0]);     // → Dune
console.log(titles[10]);    // → undefined
```

- Arrays grow by themselves. No `malloc`, no fixed size.
- Reading past the end gives `undefined`, not random memory.

Three methods you'll meet often. Each one takes a function and runs it on every element:

```js
const pages = [412, 120, 730];

console.log(pages.filter((p) => p > 300)); // → [ 412, 730 ]
console.log(pages.find((p) => p > 300));   // → 412
console.log(pages.map((p) => p * 2));      // → [ 824, 240, 1460 ]
```

- `filter` keeps every match, `find` gives the first match, `map` changes every element.

**Exercise 7:** `javascript/exercises/07-arrays.mjs`

## 8. Objects

An object is like a struct, but you don't declare its shape first.

```js
const book = { title: 'Dune', pages: 412 };
book.pages = 500;      // change a field
book.author = 'Herbert'; // add a new field

console.log(book.title);  // → Dune
console.log(book.pages);  // → 500
console.log(book.author); // → Herbert
```

`const` only stops `book = somethingElse`. The fields inside can still change.

**A database row is an object, and many rows are an array of objects:**

```js
const books = [
  { title: 'Dune', pages: 412 },
  { title: 'Emma', pages: 120 },
];

for (const book of books) {
  console.log(`${book.title}: ${book.pages}`); // → Dune: 412 → Emma: 120
}
```

**Objects work like pointers in C.** Copying the variable doesn't copy the object:

```js
const a = { copies: 3 };
const b = a;        // same object, two names
const c = { ...a }; // a real copy
b.copies = 0;

console.log(a.copies); // → 0
console.log(c.copies); // → 3
```

**Shortcut:** take fields out into variables (called *destructuring*):

```js
const book = { title: 'Dune', pages: 412 };
const { title, pages } = book;

console.log(title, pages); // → Dune 412
```

**Exercise 8:** `javascript/exercises/08-objects.mjs`

## 9. "Nothing": undefined and null

- `undefined`: JS says "there's nothing here" (missing field, missing argument, row not found).
- `null`: a person wrote "empty" on purpose. SQL `NULL` arrives in JS as `null`.

```js
const book = { title: 'Dune' };

console.log(book.author);              // → undefined
console.log(book.author ?? 'unknown'); // → unknown
```

`??` means "use this if the left side is null or undefined", like `COALESCE` in SQL.

The most common error in JavaScript is reading a field of nothing:

```
TypeError: Cannot read properties of undefined (reading 'title')
```

It means the thing **before** `.title` is undefined. Usually a row wasn't found and you didn't check.

**Exercise 9:** `javascript/exercises/09-undefined.mjs`

---

# Part C: Connecting to the database

## 10. Errors: throw, try, catch

In C you return `-1` and hope someone checks it. In JS you **throw** an error, and it stops the
program unless someone catches it.

```js
function borrow(copies) {
  if (copies === 0) {
    throw new Error('no copies left');
  }
  return copies - 1;
}

try {
  console.log(borrow(2)); // → 1
  console.log(borrow(0)); // throws, so nothing is printed
  console.log('never runs');
} catch (error) {
  console.log(error.message); // → no copies left
}

console.log('program continues'); // → program continues
```

- When something throws, the rest of the `try` is skipped and `catch` runs.
- Don't leave `catch` empty. That hides bugs.

**Exercise 10:** `javascript/exercises/10-errors.mjs`

## 11. Using SQLite from Node

```js
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(':memory:'); // a temporary database, gone when the program ends

db.exec('CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT NOT NULL UNIQUE)');

const insert = db.prepare('INSERT INTO books (title) VALUES (?)');
insert.run('Dune');
insert.run('Emma');

const find = db.prepare('SELECT * FROM books WHERE title = ?');
console.log(find.get('Emma').id); // → 2
console.log(find.get('Ulysses')); // → undefined

const all = db.prepare('SELECT * FROM books').all();
console.log(all.length); // → 2

try {
  insert.run('Dune');
} catch (error) {
  console.log(error.message); // → UNIQUE constraint failed: books.title
}

db.close();
```

| Part | Meaning |
|------|---------|
| `import { X } from '...'` | like `#include`, but you pick what you want |
| `new DatabaseSync(path)` | opens the file, like `fopen`. It **creates** an empty one if the path is wrong |
| `db.exec(sql)` | runs SQL that has no values in it |
| `db.prepare(sql)` | prepares SQL with `?` gaps |
| `.run()` / `.get()` / `.all()` | run it / get one row / get all rows |

- Always use `?` for values. Never glue user input into the SQL text (SQL injection).
- A broken database rule becomes a JS error, so `try` / `catch` handles it.
- The bank protects itself from the wrong-path trap: `src/db.mjs` checks that `bank.db` exists before opening it,
  and refuses to start when its tables are old (`PRAGMA user_version`).

**Two kinds of errors in the bank** (`src/bank-error.mjs`): a `BankError` is a message the customer may see,
like "not enough balance". Any other error is a bug in our own code: the server logs it and only says
"something went wrong".

**Exercise 11:** `javascript/exercises/11-database.mjs`

---

# Part D: Later

## 12. Several files: import and export

`fees.mjs`:

```js
export function lateFee(days) {
  return days * 50;
}
```

`main.mjs`, in the same folder:

```js
import { lateFee } from './fees.mjs';

console.log(lateFee(4)); // → 200
```

- `export` makes something usable from other files.
- Your own files need `./` and the file ending. Built-in ones start with `node:`.

**Exercise 12:** `javascript/exercises/12-fees.mjs` and `12-modules.mjs`

## 13. Waiting: async and await

Some work takes time (network, big files). Node doesn't stop and wait for it. You get a **promise**,
meaning "the result will come later", and `await` waits for the real value.

```js
import { readFile } from 'node:fs/promises';

async function countLetters(path) {
  const text = await readFile(path, 'utf8');
  return text.length;
}

const letters = await countLetters('README.md');
console.log(letters > 0); // → true
```

- You can only use `await` inside an `async` function, or at the top level of a `.mjs` file.
- If you see `Promise { <pending> }` printed, you forgot an `await`.
- `node:sqlite` doesn't need `await` (that's the "Sync" in `DatabaseSync`). PostgreSQL will.
- The bank still uses `await` in two places: the slow password fingerprint (`src/password.mjs`), and `change()`
  in `src/db.mjs`, which waits a moment and tries again when another server is writing. While one message
  waits, the server answers the others.

**Exercise 13:** `javascript/exercises/13-async.mjs`

---

## What you can ignore for now

React, TypeScript, classes, `this`, `document` / DOM / HTML, jQuery, `var`, `require`, generators.
Many videos start with the DOM. That's for web pages, and you're building a backend.
(The bank has one tiny class, `BankError`: it's an `Error` that also carries a status number like 400.)

## Where each section is in the bank

| Section | Example in the bank |
|---------|---------------------|
| 1. `const` | `const MAX_ACCOUNTS = 10;` in `src/open-account.mjs` |
| 2. Backticks | `` `you can have at most ${MAX_ACCOUNTS} accounts` `` in the same file |
| 3. Whole numbers | `Number.isSafeInteger(amount)` in `src/deposit.mjs`: money is whole kuruş |
| 4. `===` / `!==` | `if (account.status !== 'active')` in `src/withdraw.mjs` |
| 6. Arrow functions | `change(() => { ... })` everywhere |
| 7. `includes`, `some`, `map` | `src/create-user.mjs`, `src/account-history.mjs` |
| 8. Destructuring | `const { senderId, receiverId, amount } = req.body;` in `src/server.mjs` |
| 9. `undefined` and `??` | `if (account === undefined) throw ...`, `req.body ??= {}` |
| 10. `throw` | `throw new BankError('not enough balance')` |
| 11. `prepare` with `?` | every query in `src/` |
| 12. `import` / `export` | the first lines of every file |
| 13. `async` / `await` | `src/server.mjs`, `src/db.mjs`, `src/password.mjs` |

## ✅ Ready to read the bank's code?

You're ready when you can do these without looking:

- [ ] Explain `const` vs `let`, and `===` vs `==`
- [ ] Write a function that takes a value and returns a result
- [ ] Loop over an array of objects and print one field
- [ ] Say what `undefined` means when you look for a row
- [ ] Catch an error and print its message
- [ ] Explain what the `?` does in a prepared statement

## Good free resources

- **javascript.info**: the best written course. Part 1, chapters 2, 4 and 5 are enough for now.
- **MDN** (developer.mozilla.org): the reference. Search for "mdn array filter" and so on.
- **Node.js docs**: nodejs.org/api/sqlite.html
