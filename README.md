# Ledger Service

A banking backend built from scratch: the grown-up version of `bankmechanism.c`.
I design it, and I must be able to explain every line. I wrote most of the database schema myself.
From Step 2 on, Claude writes the code from my decisions, and I explain it and try to break it.

**Stack:** Node.js (v26) · SQLite (built-in `node:sqlite` module, no install needed) → PostgreSQL later

## Folder structure

```
ledger-service/
├── README.md            ← plan + roadmap (this file)
├── .gitignore           ← keeps *.db files and node_modules out of git
├── db/
│   ├── schema.sql       ← Step 1: I write the tables here
│   ├── bank.db          ← the real database, built from schema.sql
│   ├── practice.db      ← playground for learning SQL (break anything here)
│   ├── reset-db.bat     ← double-click: rebuilds bank.db from schema.sql
│   └── reset-db.ps1     ← the script reset-db.bat runs
├── src/
│   ├── db.mjs           ← opens bank.db; every change to it goes through change()
│   ├── deposit.mjs      ← Case #1
│   ├── withdraw.mjs     ← Case #2
│   ├── transfer.mjs     ← Case #3
│   ├── create-user.mjs  ← Case #4
│   ├── password.mjs     ← makes and checks password fingerprints
│   ├── login.mjs        ← Case #5
│   ├── open-account.mjs ← Case #6
│   ├── guard.mjs        ← Case #7: who is asking, and is it their account?
│   ├── server.mjs       ← Case #7: receives the messages and calls the functions above
│   ├── atm.mjs          ← Case #8: the machines and their secret keys
│   ├── withdrawal-result.mjs ← Case #12: did the cash come out? If not, give the money back
│   ├── account-history.mjs ← Case #10: what happened on an account, 20 rows at a time
│   ├── approval.mjs     ← Case #13: the password for more than 1000 in 24 hours
│   ├── receipt.mjs      ← checks the receipt number of a message
│   ├── check-log.mjs    ← is the balance exactly what the log says?
│   ├── limits.mjs       ← only so many logins, messages and wrong receivers per minute
│   └── bank-error.mjs   ← errors the customer may see
├── tools/
│   ├── atm.mjs          ← for the bank's staff: npm run atm add <place>, npm run atm close <id>, waiting, paid <nr>, jammed <nr>
│   └── check.mjs        ← npm run check: compares every balance with its log
├── package.json         ← what the project uses (Express) and how to start it
├── tests/               ← Case #11: every attack we know, run with npm test
├── javascript/          ← JavaScript practice (not part of the bank)
│   ├── practice.mjs     ← playground
│   ├── exercises/       ← 13 exercises, same numbers as the guide's sections
│   ├── data/            ← small files the exercises read
│   └── check.mjs        ← checks my answers: node javascript/check.mjs
└── learn/
    ├── 01-sqlite-basics.md
    ├── 02-sqlite-cheat-sheet.md
    └── 03-js-basics.md  ← JavaScript guide, read before Step 2
```

**Rule:** never edit `bank.db` by hand to change tables. Change `schema.sql`, then run `reset-db.bat`.
`schema.sql` is the source of truth; `bank.db` can always be thrown away and rebuilt.
Later, the Node.js code will connect to `db/bank.db`.

---

## Starting the server

```powershell
npm install
```

```powershell
npm start
```

`npm install` is only needed once on a new computer. Ctrl+C stops the server.

## Attacking the bank

```powershell
npm test
```

Starts temporary banks and runs every attack in `tests/attack.test.mjs` against them. The real `bank.db` is never touched.
Run it after every change. If a new weakness is found, add the attack first, then fix it.

### Before this bank may ever be on the internet

- **HTTPS.** Messages aren't encrypted yet, so the server only accepts this computer (`127.0.0.1`).
- **Locking somebody out on purpose.** Anyone who knows a username can type 3 wrong passwords every 15 minutes, and the
  real customer can't log in. We now remember the addresses where a customer logged in before (`known_places`), so those
  could get their own 3 tries. Asking the customer's phone would help too.
- **Who may open the file `bank.db`.** Every Windows user of this computer can change it. A changed balance is noticed
  (`npm run check`, and the account stops moving money), but somebody who also adds a fitting log row isn't.
- **A stolen phone at an ATM.** Transfers above 1000 a day need the password, but a withdrawal doesn't yet.
- **No highest amount** for one deposit or withdrawal.
- **Two customers can have the same name**, and the history shows only the name.
- **A stolen ATM key** can create money until the machine is closed. A limit per machine and per day would help.
- **Signing up tells if a username is taken.** Only the limit of 20 per minute slows that down.

---

## Golden rules (read before every step)

1. **Money is never a `double`.** Store amounts as integer **kuruş** (100.50 TL = `10050`).
2. **A balance never changes without a log row.** Every change records the balance before and after.
3. **Every money operation runs inside a transaction.** Either everything is saved or nothing is.
4. **Money is never created or destroyed by a transfer.** Sender + receiver total is the same before and after.
5. **History is never deleted or changed.** Users and accounts are closed, not deleted; logs are never edited.
6. **Passwords are never stored as plain text.**

---

## Roadmap

| Step | Topic | What I learn | Done |
|------|-------|--------------|------|
| 1 | Database design | Tables, primary/foreign keys, constraints | ✅ |
| 2 | Connect from Node | `node:sqlite`, running SQL from JS, prepared statements | ✅ |
| 3 | Deposit & withdraw | Transactions (`BEGIN` / `COMMIT` / `ROLLBACK`) | ✅ |
| 4 | Transfers | Atomic operations, before-check and after-check, balance log | ✅ |
| 5 | HTTP API | Express, routes, JSON, status codes, input validation | ✅ |
| 6 | Auth | Password hashing (`scrypt`, built into Node), login tokens | ✅ |
| 7 | Concurrency test | Many requests at once, SQLite locking (`BEGIN IMMEDIATE`) | ✅ |
| 8 | Statements & audit log | Queries, indexes, pagination (the new `dekont.txt`) | ✅ |
| 9 | Tests | Automated tests with `node:test` | ✅ |
| 10 | Migrate to PostgreSQL | Differences between databases, row locking, `BIGINT` ids | ☐ |

---

## Step 1: Database design

**Goal:** write a file called `schema.sql` that creates the tables for the bank.
No JavaScript yet. Only SQL.

> 📘 New to SQL? First work through [`learn/01-sqlite-basics.md`](learn/01-sqlite-basics.md).
> Quick reference while writing queries: [`learn/02-sqlite-cheat-sheet.md`](learn/02-sqlite-cheat-sheet.md).

### Progress (2026-12-08)

| Part | Status |
|------|--------|
| `users` | ✅ done and tested |
| `accounts` | ✅ done and tested |
| `transfers` | ✅ done and tested |
| `entries` (deposits / withdrawals log) | ✅ written and tested |
| Money columns must be whole numbers (`typeof`) | ✅ added and tested |
| Break every rule by hand (see "How to test it") | ☐ |

Written by me, except three changes Claude made because I asked: `COLLATE NOCASE` on `username`,
the transfer snapshots changed from 2 "total" columns to 4 per-account columns with the row checks,
and `typeof(...) = 'integer'` added to the 9 money columns.

### The design (decided)

Each account **stores its balance**. Every change to a balance is **logged** with the
balance before and after, so the full history is always visible. Checks before and after
every change keep the balance and the log correct.

### Tables

| Table | Holds |
|-------|-------|
| `users` | username, password hash, name (what other customers see), created date, status, failed logins, last wrong try, locked until |
| `sessions` | who is logged in: fingerprint of the token, user, started at (8 hours at most), expires at (5 minutes after the last use), wrong approvals |
| `accounts` | owner (user), currency, balance, status. One user can have several accounts |
| `known_places` | addresses where a user has logged in before |
| `tries` | how often somebody tried something this minute |
| `transfers` | sender account, receiver account, receipt number, amount, approved, sender's balance before/after, receiver's balance before/after, number, date |
| `atms` | place, fingerprint of the machine's secret key, status |
| `withdrawals` | did the cash come out: waiting (on hold), paid or jammed, who said so, when |
| `entries` | deposits, withdrawals and money back: account, ATM, receipt number, type, amount, balance before/after, number, date |

### Rules the database enforces (constraints in `schema.sql`)

- **Ids:** exactly `INTEGER PRIMARY KEY` (auto-numbered). `BIGINT PRIMARY KEY` does **not** auto-number in SQLite.
- **Money columns** (balance, amount, before/after) are `BIGINT` kuruş, never `REAL`.
  SQLite doesn't enforce column types by itself (`'abc'` and `10.5` would get in), so every money
  column also has `CHECK (typeof(col) = 'integer' AND ...)`.
- **Balance never goes negative.** No credit or overdraft in version 1.
- **Amounts are greater than 0.**
- **A transfer's sender and receiver must be different accounts.**
- **Status** is only `'active'` or `'closed'` (soft delete: users and accounts are never deleted).
- **Currency** is only a known code: `'TRY'`, `'USD'`, `'EUR'`.
- **Every transfer row adds up:** sender after = sender before − amount, and
  receiver after = receiver before + amount (table-level `CHECK`s). Because of this, the
  total can't change inside a row, so a buggy row is rejected by the database itself.
- **Usernames are unique, ignoring case** (`Ali` and `ali` are the same user).
  Note: `NOCASE` only folds English A–Z. Turkish letters (`İ`/`i`, `I`/`ı`, `Ş`/`ş`) are still compared exactly.
- **Every movement has its own number**, one line for deposits, withdrawals and transfers. The history is sorted by it,
  because two movements can happen in the same millisecond.
- **Logs can't be changed or deleted** (triggers on `transfers` and `entries`).
- **Every reference points to a real row** (foreign keys, `PRAGMA foreign_keys = ON`).

### Rules the code enforces (later steps, not in `schema.sql`)

- **Every balance change runs in one transaction** that also writes its log row.
  Transfers start with `BEGIN IMMEDIATE`, so they are processed strictly one at a time.
- **Before-check (stops duplicates and double-clicks):** the request carries the balance
  the app showed. If the current balance is different, the transfer is rejected.
- **After-check (stops bugs):** both balances are read again before `COMMIT`, and each one must be
  exactly what it should be. That also keeps the sender + receiver total the same.
  If not → `ROLLBACK`. The database already checks that the transfer row adds up; the code must
  also check that the "before" values match the real `accounts.balance`, and that the new
  balances in `accounts` match the "after" values. The database can't see that link by itself.
- **Lost and repeated messages:** every deposit, withdrawal and transfer has a receipt number. If the same number
  comes again, the money doesn't move again and the first answer is given again. An error always
  means "nothing happened".
- **Jammed ATM:** after a withdrawal the money is **on hold** until the ATM says `paid` or `jammed`. Jammed → a new row
  `money back`. If the ATM never answers (power cut), it stays on hold until the staff has counted the machine
  (`npm run atm waiting`, then `paid` or `jammed`). The first answer counts.
- **Approval:** a customer can send 1000 in 24 hours without the password (for each currency, all their accounts
  together). Above that, every transfer needs the password. Approved transfers and money between their own accounts
  don't count. 3 wrong passwords log that phone out.
- **The log check:** before money moves, the account's whole log is added up. It must be exactly the balance, or
  somebody changed the database by hand, and the account stops until a person has looked at it.
- **Waiting for a busy database** never stops the server: people can keep reading, and a change is tried again for
  5 seconds. Then the answer is "the bank is busy" and nothing was changed.
- **Limits per minute:** 20 logins and 20 new customers per address, 10 wrong receivers per customer (counted in the
  database, for all servers together), 1000 messages per customer or address (each server counts its own).
- **Only our own programs** may talk to the server, not websites in a browser.
- **No transfers between different currencies** (TRY → USD). Exchange comes later.
- **Closed accounts** can't send or receive: that one request is rejected with an error;
  the server keeps running for everyone else.
- **Logs are never changed or deleted.** A mistake is fixed with a new transfer that reverses it.

### Not in version 1

Interest, fees, debit/credit cards, currency exchange, payments.

### Example: how a transfer looks

Ali (1000 TL) sends 250 TL to Ayşe (500 TL). Amounts in kuruş:

| sender | receiver | amount | sender before → after | receiver before → after |
|--------|----------|--------|-----------------------|-------------------------|
| Ali's TRY account | Ayşe's TRY account | 25000 | 100000 → 75000 | 50000 → 75000 |

Total before: 100000 + 50000 = 150000. Total after: 75000 + 75000 = 150000. ✔

### Things to look up

- `CREATE TABLE`, `INTEGER PRIMARY KEY`, `BIGINT`
- `FOREIGN KEY ... REFERENCES`, two foreign keys to the same table
- `NOT NULL`, `UNIQUE`, `CHECK (...)`, `CHECK (column IN (...))`, `DEFAULT CURRENT_TIMESTAMP`
- `COLLATE NOCASE`
- A `CHECK` that compares two columns of the same row

### How to test it

1. Write your tables in `db/schema.sql`.
2. Double-click `db/reset-db.bat`. It rebuilds `bank.db` and lists the tables, or shows the error.
3. Open `db/bank.db` in DB Browser for SQLite → Database Structure tab to see your tables.

Then try the example above by hand in DB Browser:

- Insert two users and one TRY account each, with balances 100000 and 50000.
- Inside `BEGIN` … `COMMIT`, update both balances and insert the transfer row.
- Try to break every rule in the list above once (negative balance, amount 0,
  sending to yourself, status `'deleted'`, currency `'TL'`, user `ali` when `Ali` exists,
  a transfer to account `999`, a transfer row where the receiver gets 24900 instead of 25000).
  Every one must fail.
- In DB Browser, press Ctrl+S, then run `PRAGMA foreign_keys = ON;` in the same window first,
  or the account-`999` test won't fail.

### When you're done

Ask Claude to review `schema.sql`. Then move on to step 2.

---

## Notes / things I learned

- 
