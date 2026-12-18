# SQLite Basics: from zero to Step 1

Written before Step 1, to get ready for writing `schema.sql`. Step 1 is done now, and every idea in here
is used in the bank: the table at the end shows where. The examples use a **library** (members, books, loans)
on purpose, so you learned the ideas without me solving your bank schema for you.

Time needed: about 2–3 hours if you type every example yourself (do that, don't copy-paste).

Every section builds on the one before it: run them **in order**, in the same database
(`db\practice.db`), and each section will have data to work with.

---

## 0. What is SQLite?

- A **database** stores data in **tables** (like Excel sheets): columns = fields, rows = records.
- **SQL** is the language you use to talk to it (create tables, insert, query).
- **SQLite** is a database that lives in **one single file** (`practice.db`). No server, no setup.
  Your `hesaplar.txt` was a homemade database; SQLite is the real version of that idea.

Comparing with your C code:

| C program | SQL database |
|-----------|--------------|
| `struct musteriHesabi { ... }` (C uses curly braces) | `CREATE TABLE customers ( ... )` (SQL uses round brackets) |
| one element of `musteriler[50]` | one **row** |
| `fprintf` to the file | `INSERT` / `UPDATE` |
| `for` loop + `strcmp` to find a user | `SELECT ... WHERE username = 'ali'` |
| `if (musteriSayisi >= 50)` checks | **constraints** (`CHECK`, `UNIQUE`, `NOT NULL`) the database enforces for you |

---

## 1. The tool: DB Browser for SQLite

It's already installed. Open **DB Browser (SQLite)** from the Start menu →
**Open Database** → `ledger-service\db\practice.db`.

| What | How |
|------|-----|
| Write and run SQL | **Execute SQL** tab → type → **Ctrl+Enter** (runs everything, or only the selected lines) |
| Run only the line under the cursor | **Shift+F5** |
| See your tables and columns | **Database Structure** tab |
| See the rows inside a table | **Browse Data** tab |
| **Save** | **Ctrl+S** (Write Changes). Without it, changes are lost when you close the app |
| Undo everything since the last save | **Revert Changes** |

⚠️ **Press Ctrl+S before running `PRAGMA`, `BEGIN` or `COMMIT`.** DB Browser keeps your unsaved work
in its own hidden transaction, and these commands clash with it (you get a popup, and sometimes
"Execution aborted by user" even when you click Yes).

The Execute SQL box is only a scratchpad: deleting code there does **not** delete your tables.
Keep code you want to reuse in a `.sql` file.

### Starting over

If you already tried earlier sections and your data is messy, run this to wipe the practice tables,
then start again from section 2:

```sql
DROP TABLE IF EXISTS loans;
DROP TABLE IF EXISTS books;
DROP TABLE IF EXISTS members;
```

(`loans` first, because it points to the other two.)

---

## 2. Creating a table

```sql
CREATE TABLE members (
    id          INTEGER PRIMARY KEY,
    name        TEXT    NOT NULL,
    email       TEXT    NOT NULL UNIQUE,
    joined_at   TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
```

Line by line:

- `INTEGER PRIMARY KEY`: every row gets a unique number. If you don't give one, SQLite picks the next one (1, 2, 3…).
  This is like the array index in your C code, but it never changes or gets reused.
- `TEXT`: a string. SQLite's main types: `INTEGER`, `REAL` (= double, **never for money**), `TEXT`, `BLOB`.
- `NOT NULL`: this column must have a value.
- `UNIQUE`: no two rows can have the same value (two members can't share an email).
- `DEFAULT CURRENT_TIMESTAMP`: if you don't give a value, the current date-time is used.

Run it, press Ctrl+S, then look at the **Database Structure** tab: `members` is there with its 4 columns.

---

## 3. Inserting, reading, updating, deleting (CRUD)

**Quotes:** text values always go in **single quotes** `'Ali'`. Double quotes `"..."` mean a
table or column *name* in SQL. SQLite sometimes accepts `"Ali"` as text, but PostgreSQL won't.

Add four members (the last one is only there so we can delete it):

```sql
INSERT INTO members (name, email) VALUES ('Ali', 'ali@mail.com');
INSERT INTO members (name, email) VALUES ('Ayse', 'ayse@mail.com');
INSERT INTO members (name, email) VALUES ('Mehmet', 'mehmet@mail.com');
INSERT INTO members (name, email) VALUES ('Test', 'test@mail.com');
```

Read them:

```sql
SELECT * FROM members;                       -- all columns, all rows
SELECT name FROM members WHERE id = 2;       -- filter
SELECT * FROM members ORDER BY name;         -- sort
```

Change and delete:

```sql
UPDATE members SET name = 'Ali Veli' WHERE id = 1;
DELETE FROM members WHERE name = 'Test';
SELECT * FROM members;                       -- 3 members left: Ali Veli, Ayse, Mehmet
```

⚠️ `UPDATE` or `DELETE` **without** `WHERE` changes **every row**. Always write the `WHERE` first.

**Try to break it:**

1. Insert another member with `'ali@mail.com'`. → `UNIQUE constraint failed: members.email`
2. Insert a member with no email: `INSERT INTO members (name) VALUES ('Zeynep');` → `NOT NULL constraint failed`
3. Run `DELETE FROM members;` (no `WHERE`!), check that everything is gone, then press **Revert Changes**.
   (Only works if you pressed Ctrl+S after the inserts above.)

Read each error: it names the rule and the column. Nothing is saved from a row that fails.

---

## 4. Constraints: let the database protect your data

```sql
CREATE TABLE books (
    id      INTEGER PRIMARY KEY,
    title   TEXT    NOT NULL,
    pages   INTEGER NOT NULL CHECK (pages > 0),
    copies  INTEGER NOT NULL DEFAULT 1 CHECK (copies >= 0)
);
```

`CHECK (...)` is like an `if` the database runs on **every** insert/update.
In your C code you checked `cekilenTutar <= 0` by hand. A `CHECK` makes it impossible to forget.

Add some valid books (column names must match exactly: `pages`, not `page`):

```sql
INSERT INTO books (title, pages) VALUES ('Sefiller', 1500);
INSERT INTO books (title, pages) VALUES ('Kurk Mantolu Madonna', 160);
INSERT INTO books (title, pages, copies) VALUES ('Clean Code', 464, 3);
SELECT * FROM books;   -- the first two got copies = 1 from the DEFAULT
```

**Try to break it:**

1. `INSERT INTO books (title, pages) VALUES ('Empty Book', 0);` → `CHECK constraint failed: pages > 0`
2. `UPDATE books SET copies = -1 WHERE id = 1;` → `CHECK constraint failed: copies >= 0`

Press Ctrl+S.

---

## 5. Relationships: foreign keys

A loan connects a member and a book. First make sure foreign keys are on
(press **Ctrl+S first**, see section 1):

```sql
PRAGMA foreign_keys = ON;   -- SQLite has this OFF by default! (node:sqlite turns it on by itself, so the bank's code doesn't need it)
PRAGMA foreign_keys;        -- check: 1 = on, 0 = off
```

```sql
CREATE TABLE loans (
    id          INTEGER PRIMARY KEY,
    member_id   INTEGER NOT NULL REFERENCES members(id),
    book_id     INTEGER NOT NULL REFERENCES books(id),
    loaned_at   TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
```

- `REFERENCES members(id)`: `member_id` **must** be the id of a member that exists.
- This is a **one-to-many** relationship: one member → many loans. The "many" side holds the foreign key.

Add some loans. Check the ids in **Browse Data** first (yours should be: members 1, 2, 3 and books 1, 2, 3):

```sql
INSERT INTO loans (member_id, book_id) VALUES (1, 1);   -- Ali Veli  → Sefiller
INSERT INTO loans (member_id, book_id) VALUES (1, 3);   -- Ali Veli  → Clean Code
INSERT INTO loans (member_id, book_id) VALUES (2, 3);   -- Ayse      → Clean Code
INSERT INTO loans (member_id, book_id) VALUES (2, 2);   -- Ayse      → Kurk Mantolu Madonna
```

Mehmet (id 3) has no loans on purpose; you'll see why in section 6.

**Try to break it:**

1. `INSERT INTO loans (member_id, book_id) VALUES (999, 1);` → `FOREIGN KEY constraint failed` (no member 999)
2. `DELETE FROM members WHERE id = 1;` → `FOREIGN KEY constraint failed` (Ali still has loans pointing to him)

The second one matters for the bank: you can't delete an account that still has transactions.

Press Ctrl+S.

---

## 6. Combining tables: JOIN

```sql
SELECT members.name, books.title, loans.loaned_at
FROM loans
JOIN members ON members.id = loans.member_id
JOIN books   ON books.id   = loans.book_id;
```

Read it as: "for each loan, find its member and its book, show these columns." You should get 4 rows.

Where's Mehmet? A plain `JOIN` only keeps rows that have a match, and Mehmet has no loans.
To keep **every member**, even those without loans, use `LEFT JOIN`:

```sql
SELECT members.name, loans.book_id
FROM members
LEFT JOIN loans ON loans.member_id = members.id;
```

Mehmet now shows up with `NULL` for `book_id`.
(This query is kept small on purpose: only two tables, so you can see what `LEFT JOIN` does.)

Two things changed compared with the first query:

- `FROM members` instead of `FROM loans`: `LEFT JOIN` keeps every row of the table **before** it.
  We want every member, so `members` comes first.
- No `books` table, so no `books.title`: a column can only be shown if its table is in the query.

The full version with titles needs the books table too, also with `LEFT JOIN`.
With a plain `JOIN` there, Mehmet would disappear again, because he has no book to match:

```sql
SELECT members.name, books.title, loans.loaned_at
FROM members
LEFT JOIN loans ON loans.member_id = members.id
LEFT JOIN books ON books.id = loans.book_id;
```

---

## 7. Calculating: aggregate functions

```sql
SELECT COUNT(*) FROM loans;                               -- 4 loans in total
SELECT member_id, COUNT(*) FROM loans GROUP BY member_id; -- loans per member: 1 → 2, 2 → 2
SELECT SUM(pages) FROM books;                             -- total pages of all books
```

`SUM` over **no rows** gives `NULL`, not 0:

```sql
SELECT SUM(pages) FROM books WHERE id = 999;              -- NULL
SELECT COALESCE(SUM(pages), 0) FROM books WHERE id = 999; -- 0
```

`COALESCE(x, 0)` means "x, or 0 if x is NULL".
`SUM` + `WHERE` + `COALESCE` is exactly what the bank uses to add up an account's log
(a brand-new account with no entries must show 0, not NULL): see `checkLog` in `src/check-log.mjs`.

---

## 8. Transactions: all or nothing

Lending a book = add a loan **and** decrease the copies. Both must happen, or neither.

Press **Ctrl+S first** (section 1), then:

```sql
BEGIN;
INSERT INTO loans (member_id, book_id) VALUES (3, 3);    -- Mehmet borrows Clean Code
UPDATE books SET copies = copies - 1 WHERE id = 3;
COMMIT;      -- save both
```

If something goes wrong in the middle, use `ROLLBACK;` instead of `COMMIT;` and **nothing** is saved.

Compare with your C program: you wrote everything to the file only at exit.
If it crashed halfway, data was lost. A transaction fixes that.

**Try it:**

1. `BEGIN;` → `DELETE FROM loans;` → `SELECT * FROM loans;` (empty) → `ROLLBACK;` → `SELECT * FROM loans;` again. They're back.
2. **An error does not cancel the transaction by itself.** Run:
   ```sql
   BEGIN;
   UPDATE books SET copies = copies - 1 WHERE id = 1;   -- works
   UPDATE books SET copies = -5 WHERE id = 2;           -- fails the CHECK
   ```
   The second line fails, but the first change is **still waiting** inside the open transaction.
   You must decide: `ROLLBACK;` (undo both) or `COMMIT;` (keep the first). For a bank transfer the
   answer is always `ROLLBACK`: half a transfer is worse than none. The bank does this in `change()`
   in `src/db.mjs`: any error inside means `ROLLBACK`.

The bank starts with `BEGIN IMMEDIATE` instead of `BEGIN`: it takes the "I'm writing" lock at once, so two
servers can't both read 1000, both take 600, and both save.

---

## 9. Putting SQL in a file

Instead of typing every time, put all your `CREATE TABLE` statements in a `.sql` file.
That's what `db\schema.sql` is for in the bank project.

- **Bank database:** write your tables in `db\schema.sql`, then double-click `db\reset-db.bat`.
  It deletes `bank.db`, rebuilds it from the file, and shows your tables or the error.
- **Any other file in DB Browser:** Execute SQL tab → **Open SQL file** (folder icon) → run with Ctrl+Enter.

Tip: when experimenting, start the file with `DROP TABLE IF EXISTS ...;` lines so it can be re-run from scratch
(drop the "many" side tables first, e.g. `loans` before `members`). `reset-db.bat` already starts from an
empty database, so `schema.sql` doesn't need them.

---

## ✅ Practice before Step 1

Do these with the library tables, on your own (no copying from above):

1. Add 2 more members and 2 more books.
2. Inside one transaction, create 3 loans **and** decrease `copies` for each book. Commit.
3. Show each member's name with how many books they borrowed, **including members with 0**
   (hint: `LEFT JOIN` + `GROUP BY` + `COUNT(loans.id)`).
4. Try to lend a book whose `copies` is already 0. Which rule stops you? Roll back.
5. Show the total number of copies left across all books.

---

## Where each section is in the bank

| Section | In the bank |
|---------|-------------|
| 2. Creating a table | every `CREATE TABLE` in `db/schema.sql` |
| 3. `UPDATE` without `WHERE` | never used: every `UPDATE accounts` has `WHERE id = ?` |
| 4. `CHECK` | `amount > 0`, `balance >= 0`, `typeof(amount) = 'integer'`, "after = before - amount" in `schema.sql` |
| 5. Foreign keys | `accounts.user_id`, `transfers.sender_account_id`, `entries.cancels` … |
| 5. "Can't delete what others point to" | users and accounts are closed, never deleted (golden rule 5) |
| 6. `JOIN` / `LEFT JOIN` | `src/account-history.mjs` (the other person's name), `findRepeat` in `src/atm.mjs` |
| 7. `COALESCE(SUM(...), 0)` | `checkLog` in `src/check-log.mjs`, the 1000 limit in `src/approval.mjs` |
| 8. Transactions | `change()` in `src/db.mjs`, with `BEGIN IMMEDIATE` |
| 9. SQL in a file | `db/schema.sql` + `db/reset-db.bat` |

Things the bank uses that came later (see `02-sqlite-cheat-sheet.md`): triggers (logs can't be changed),
indexes (history without reading every row), `RETURNING`, `ON CONFLICT` and `UNION ALL`.

---

## Good free resources

- **SQLBolt** (sqlbolt.com): short interactive lessons in the browser, great for practice.
- **SQL Island** (sql-island.informatik.uni-kl.de): a game for practising `SELECT` queries.
- **SQLite docs: "SQL As Understood By SQLite"** (sqlite.org/lang.html): official reference.
