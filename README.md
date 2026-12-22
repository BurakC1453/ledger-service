# Ledger Service

A banking backend built from scratch: the grown-up version of `bankmechanism.c`.
I wrote most of the database schema myself. From Step 2 on, Claude writes the code and I decide the rules,
explain the code and try to break it (the "mystery game", see `HANDOFF.md`).

**Stack:** Node.js v26 · Express 5 · SQLite (built-in `node:sqlite`) → PostgreSQL later (not in the next 1-2 months)

**State (2026-12-22):** steps 1-9 and cases #1-#48 are done. 212 automatic attacks, all of them fail.
Every new rule is also broken on purpose, one at a time, to see that a test notices (422 places for #20-#48 and the one login).
Why the pages, the new modules and the phone version are built this way: `EXPLANATION.md`.

---

## Starting

**Double-click `start.bat`** (Windows). It checks this computer and sets up what is missing:

| Needed | If it's missing |
|---|---|
| Node.js 24 or newer (tested on 26) | it asks, and installs the LTS version with winget only after you type `y` |
| Express (`npm install`) | installs it (needs the internet once) |
| the bank, `db/bank.db` | builds an empty one. A bank that is already there is never emptied |
| the newest tables | upgrades an older bank: first a backup in `db/backups`, then the new tables. Nothing is lost |
| a staff login | tells you to make one: `npm run staff add <username> <name>` |

Then it starts the bank and opens the browser. Keep the window open, Ctrl+C stops the bank.
`node tools/check-setup.mjs` only looks and changes nothing.

Without start.bat: `npm install`, then `npm start`.

When the server says "the tables are old", double-click `start.bat`: it upgrades them and keeps everything.
To start again with an **empty bank** (it shows what is in it and only does it after a typed `yes`):

```powershell
db\reset-db.bat
```

Then open **http://127.0.0.1:3000** in the browser (for a PC screen and for a phone screen):

- **Only trying it out?** Double-click `test-bank.bat`: a second bank on http://127.0.0.1:3001 with made-up people, every password is `1234`.
  Your own bank isn't touched. From zero again: close it and delete the folder `db\test`.
- **One login for everybody:** the bank sees by itself who is a customer and who is staff, and opens the right pages.
- **Customers:** join, an overview with a chart of the last 30 days, open and close accounts, history, statements
  (print or save for Excel), send money (people you sent to before are one click away) with a note, now or every month, names and savings goals for accounts, savings accounts with interest, exchange lira, dollars and euros, loans, payments on a later day, a search through all movements, messages to the bank, freeze an account, an own daily limit, spending by category, ask somebody for money, notifications, change the password, see and log out other devices.
- **Staff:** an overview of the whole bank, find accounts and see who is who, money on hold, investigations,
  ATMs with the cash that went in and out, the log check.
  The first staff login is made on the server: `npm run staff add <username> <name>`.
- **This PC as an ATM:** log in as staff → ATMs → add an ATM → "Use this computer" (also later, for an ATM whose key is lost). From then on the
  customer page of this browser can deposit and withdraw, and after a withdrawal asks "did the cash come out?".

**As an app:** in Chrome or Edge choose "Install as an app" on the login page (or in the browser's menu). It gets its own
icon and window. The bank must be running (`start.bat`). To see the phone version on the PC, make the window narrow (or press F12, then Ctrl+Shift+M).

**On a real phone (test bank only):** switched off for now, change `PHONES=off` to `on` in `phone-test-bank.bat` to use it. Then double-click `phone-test-bank.bat`, only on your own Wi-Fi at home. It asks first, then shows two QR codes:
one sets up the phone (once), one opens the bank. Encrypted, customers only: the staff and the ATM stay on the PC. Closing the window closes it.
`start.bat` never opens your own bank to the Wi-Fi.

Attack it (about 2 minutes, uses temporary banks, never the real `bank.db`):

```powershell
npm test
```

For the bank's staff:

| Command | What it does |
|---|---|
| `npm run atm add Kizilay` | installs an ATM and shows its secret key once |
| `npm run atm close 1` | closes a stolen or broken ATM |
| `npm run atm waiting` | withdrawals on hold: the ATM never said if the cash came out |
| `npm run atm paid 7` / `jammed 7` | after counting the machine: the cash came out / give the money back |
| `npm run backup` | a copy of the whole bank in `db/backups`, also while it's open |
| `npm run check` | compares every balance with its log |
| `npm run history 5` | account 5 with who is who behind every name (user and account numbers), 20 rows at a time |
| `npm run investigate` / `investigate done 3` | customers with 20 deposits in 30 minutes: where did the money come from? / finished |
| `npm run staff add zeynep Zeynep Kaya` | a new staff login. The bank makes up the password and shows it once |
| `npm run staff add-own zeynep Zeynep Kaya` | the same, but it asks you for a password you choose (at least 9 characters, not easy to guess) |
| `npm run staff boss zeynep` / `no-boss zeynep` | Zeynep is a boss: reads the staff log and lends more than 25 000 lira / not any more |
| `npm run staff close zeynep` | a staff member left: closed, and logged out everywhere |

Staff can also do all of this (except adding staff) with a staff login, through the `/staff/…` messages.

---

## Folder structure

```
ledger-service/
├── README.md               ← this file
├── HANDOFF.md              ← for Claude: where we are and how we work
├── db/
│   ├── schema.sql          ← all tables, mostly written by me
│   ├── bank.db             ← the real database (not in git, can always be rebuilt)
│   ├── upgrades/           ← what is new in each version of the tables, for upgrading an old bank
│   ├── backups/            ← copies of the bank (not in git)
│   ├── practice.db         ← my SQL playground
│   └── reset-db.bat / .ps1 ← rebuilds bank.db from schema.sql (with Node, nothing else needed)
├── src/
│   ├── server.mjs          ← receives the messages and calls everything below
│   ├── db.mjs              ← opens bank.db; every change goes through change()
│   ├── deposit.mjs         ← Case #1, #15: at most 5000, 20 in 30 minutes are looked into
│   ├── withdraw.mjs        ← Case #2
│   ├── transfer.mjs        ← Case #3
│   ├── create-user.mjs     ← Case #4
│   ├── login.mjs           ← Case #5, #16: 3 wrong passwords lock that address, not the account
│   ├── password.mjs        ← password fingerprints, easy-to-guess check
│   ├── open-account.mjs    ← Case #6
│   ├── guard.mjs           ← Case #7: who is asking, and is it their account?
│   ├── atm.mjs             ← Case #8: the machines and their secret keys
│   ├── account-history.mjs ← Case #10, #17: what happened on an account, 20 rows at a time
│   ├── withdrawal-result.mjs ← Case #12: did the cash come out? If not, give the money back
│   ├── overview.mjs        ← Case #20: the first pages: in and out per day, newest movements, the whole bank
│   ├── statement.mjs       ← Case #20: one account from one day to another, it must add up
│   ├── close-account.mjs   ← Case #20: only an empty account, never deleted
│   ├── security.mjs        ← Case #21: my password and my devices
│   ├── notes.mjs           ← Case #24: checks notes and account names
│   ├── notifications.mjs   ← Case #24: what the bank tells a customer
│   ├── freeze.mjs          ← Case #26: no money can leave a frozen account
│   ├── money-requests.mjs  ← Case #27: "please send me 150"
│   ├── daily-limit.mjs     ← Case #29: at most so much in 24 hours, chosen by the customer
│   ├── spending.mjs        ← Case #30: categories, and where the money of a month went
│   ├── exchange.mjs        ← Case #33: exchange rates, and exchanging money between own accounts
│   ├── loans.mjs           ← Case #35: loans, the monthly rate, and taking the instalments
│   ├── staff-log.mjs       ← Case #37: who of the staff did what, and who looked at which account
│   ├── term-deposits.mjs   ← Case #44: money locked for some months, with more interest
│   ├── bills.mjs           ← Case #45: companies the bank checked, and paying their bills
│   ├── wifi.mjs            ← Case #46: the second door, for phones on the same Wi-Fi
│   ├── certificate.mjs     ← Case #46: makes the certificate for the encryption
│   ├── budgets.mjs         ← Case #41: a plan per category, it warns but never stops a payment
│   ├── transfer-receipt.mjs ← Case #42: a receipt for money I sent
│   ├── customer-page.mjs   ← Case #43: everything about one customer, for the staff
│   ├── boss.mjs            ← Case #39: what only a boss may do
│   ├── search.mjs          ← Case #38: find a movement in all my accounts
│   ├── messages.mjs        ← Case #34: messages between customers and the staff
│   ├── savings.mjs         ← Case #32: savings accounts, the rates, and paying the interest
│   ├── password-reset.mjs  ← Case #31: a new password from the staff
│   ├── standing-orders.mjs ← Case #25: the same transfer every month
│   ├── backup.mjs          ← Case #23: a copy of the whole bank
│   ├── approval.mjs        ← Case #13-14: the password above 1000 in 24 hours
│   ├── check-log.mjs       ← does the balance match the log? Numbers every movement
│   ├── limits.mjs          ← how many tries and messages per minute
│   ├── receipt.mjs         ← checks receipt numbers
│   ├── bank-error.mjs      ← errors the customer may see
│   └── staff.mjs           ← Case #18: staff logins and what the staff can look at
├── web/                    ← Case #19, #22: the website and phone app (login, customer, staff pages; api.js talks to the bank)
├── EXPLANATION.md          ← what was built in #20-#22, how, and why this way
├── start.bat / start.ps1   ← double-click: checks this computer, sets it up, starts the bank
├── tools/                  ← the staff commands above, build-db and check-setup (a refused one says why in one line, nothing changed)
├── tests/                  ← Case #11: every attack we know (bank.mjs starts temporary banks)
├── learn/                  ← SQLite guide, cheat sheet, JavaScript guide (each shows where it's used in the bank)
└── javascript/             ← optional JavaScript exercises (not part of the bank)
```

---

## Golden rules

1. **Money is never a `double`.** Amounts are integer **kuruş** (100.50 TL = `10050`).
2. **A balance never changes without a log row** with the balance before and after.
3. **Every money operation runs inside a transaction.** Either everything is saved or nothing is.
4. **Money is never created or destroyed by a transfer.**
5. **History is never deleted or changed.** Users and accounts are closed, not deleted. A mistake gets a new row.
6. **Passwords are never stored**, only their slow, salted fingerprint.
7. **An error means nothing happened.** A repeated message gets the first answer again.
8. **When not sure, take the money first and give it back later.**

---

## Roadmap

| Step | Topic | Done |
|------|-------|------|
| 1 | Database design (`schema.sql`) | ✅ |
| 2 | Connect from Node (`node:sqlite`, prepared statements) | ✅ |
| 3 | Deposit & withdraw (transactions) | ✅ |
| 4 | Transfers (before-check, after-check, balance log) | ✅ |
| 5 | HTTP API (Express, routes, JSON, status codes) | ✅ |
| 6 | Auth (password fingerprints, login tokens) | ✅ |
| 7 | Concurrency (many requests at once, `BEGIN IMMEDIATE`) | ✅ |
| 8 | Statements & audit log (indexes, history) | ✅ |
| 9 | Tests (`node:test`, attacks) | ✅ |
| 10 | Migrate to PostgreSQL | ☐ later |

### The cases (mystery game)

| # | Case | My rule |
|---|------|---------|
| 1-3 | deposit, withdraw, transfer | check first, save the game (`COMMIT`) only if everything worked |
| 4-6 | sign-up, login, open account | 3 wrong passwords = wait 15 minutes (since #16: only that address); a closed user only after the right password |
| 7 | the server and logins | a login ends 5 minutes after the last use |
| 8 | ATMs | the machine and the customer both have to prove who they are |
| 9 | rush hour | 100 withdrawals at once pay only the money that is there |
| 10 | account history | the other person's name, never their balance |
| 11 | rob your own bank | every attack becomes a test |
| 12 | the ATM jams | give the money back; after a power cut, hold it until checked |
| 13 | a thief has the phone | password above 1000 in 24 hours, slices count together |
| 14 | the thief walks to an ATM | the same 1000, shared with transfers |
| 15 | a stolen ATM key | at most 5000 per deposit, no daily limit; 20 deposits in 30 minutes = we look where the money came from |
| 16 | a stranger locks Ali out | lock the address, not the whole account |
| 17 | two customers called Ali Yılmaz | customers see the name, the staff sees the ids behind it |
| 18 | the staff needs a login for the website | staff is made only on the server; two entries, the wrong one looks like a wrong password; staff can't own accounts |
| 19 | a website for the bank | the bank's own pages only; data is always text, never code; money typed becomes whole kuruş |
| 20 | overview, statements, closing accounts | own transfers and jammed cash are not "in" or "out"; a statement adds up or is refused; only an empty account closes |
| 21 | Ali thinks somebody knows his password | the old password is needed, and every other device is logged out |
| 22 | the bank on a phone | the same pages, not a second app; after a lost answer the page repeats the same receipt number |
| 23 | new tables, but people are in the bank | a backup, then upgrade everything or nothing |
| 24 | notes, account names, notifications | a note is part of the log; the customer hears about money, locks and a new password |
| 25 | the rent, every month | the password once; tried on 3 days without money; late months aren't paid all at once |
| 26 | freeze an account | at once without a password, unfreeze only with it; money still comes in |
| 27 | ask somebody for money | a wrong number gets the same answer as a right one; paid once; ends after 14 days; 10 a day |
| 28 | savings goals | only a number next to the balance, it never moves money |
| 29 | my own daily limit | every way out counts together; lower at once, higher only with the password |
| 30 | where the money went | a category per transfer, remembered per receiver; cash is its own category |
| 31 | a forgotten password | the staff gives one that works for 24 hours; the customer must choose an own one; no money leaves for 24 hours |
| 32 | savings with interest | TRY 20%, USD 2%, EUR 1% a year; the lowest balance of every day; paid once per month; out only to own accounts |
| 33 | exchange money | the staff sets the rates; always rounded down; always with the password; a used currency moves at most 20% in 24 hours |
| 34 | messages | customer and staff write to each other; at most 20 a day per customer; an answer must fit the newest message |
| 35 | loans | the staff decides; 3% a month on what is still owed; taken every month by itself; one at a time; can be paid back early |
| 36 | pay on a later day | one payment on a chosen day, with the password, tried on 3 days like a standing order |
| 37 | staff log | every decision of the staff and every look at a customer's history is saved with the name, together with what was done |
| 38 | search | by name, note, day, amount, in or out; only my own accounts; says when it didn't look at everything |
| 39 | a boss | only a boss reads the staff log and says yes to a loan above 25 000 lira. Made on the server only. A bank that never had a boss works like before |
| 40 | test bank | made-up people with easy passwords in their own file on their own port. An existing bank is never filled |
| 41 | budgets | per category and month, in lira. One message when it is passed, a payment is never stopped |
| 42 | receipts | only for the sender, only for money to somebody else, to print or save as PDF |
| 43 | one customer | accounts, loans, open questions and warnings on one page for the staff. Opening it is saved in the staff log |
| 44 | time deposits | lira locked for 3, 6 or 12 months at 24, 27 or 30% a year. Paid once, on the last day. Ended early (with the password): all the money, no interest |
| 45 | bills | only to companies a boss put on the list. A normal transfer with all its rules, and the customer number must have the right length |
| 46 | the bank on a phone | a second, encrypted door on the home Wi-Fi, closed unless asked for. Customers only, a staff password is worth nothing there |
| 47 | monthly bills | the same amount every month, always with the password. The company is checked again on every payment day |
| 48 | guessing from many places | 30 wrong passwords from new places in 24 hours, and no new place gets in. Places the customer knows still work |

---

## Messages the server understands

Only programs on this computer (`127.0.0.1`) and the bank's own pages, never another website in a browser. With `WIFI=1` also phones on the home Wi-Fi (https), customers only. Login token in `Authorization: Bearer …`,
ATM key in `Atm-Key`. Every message that moves money has a receipt number `requestId`.

| Message | What it does |
|---|---|
| `POST /users` | join: `username`, `password`, `name` |
| `POST /sessions` | log in: `username`, `password` → `token`, `role` (customer or staff, from the bank's own table) |
| `GET /this-atm` | is this computer's `Atm-Key` still good? |
| `DELETE /sessions` / `DELETE /sessions/all` | log out here / everywhere |
| `DELETE /sessions/others` | log out every other device |
| `GET /me` | username, name, and where I am logged in (customers and staff) |
| `POST /password` | `oldPassword`, `newPassword`; every other device is logged out (customers and staff) |
| `GET /overview` | in and out per day for 30 days, and the 8 newest movements |
| `GET /recipients` | the last 8 accounts I sent money to |
| `POST /accounts` | open an account: `currency` |
| `GET /accounts` | my accounts: balance, money on hold |
| `GET /accounts/:id/history?before=` | 20 rows, then `next` for the older ones |
| `GET /accounts/:id/statement?from=&to=` | days like `2026-12-01`: balance at the start, in, out, at the end, and every row (1 year, 1000 rows at most) |
| `POST /accounts/:id/close` | close an empty account |
| `POST /accounts/:id/name` | `name` for my account, only I see it (empty = none) |
| `POST /accounts/:id/goal` | `amount`, or `null` for no goal |
| `POST /accounts/:id/freeze` / `unfreeze` | nothing / `password` |
| `GET /search?text=&from=&to=&min=&max=&way=` | find movements in all my accounts, the newest 50 that fit |
| `GET /staff/companies` / `POST /staff/companies` / `.../:id/end` | companies for bills / a boss adds one: `accountId`, `digits`, `password` / take it off |
| `GET /staff/customers/:id` | everything about one customer |
| `GET /staff/log?before=` | a boss: who did what, 20 at a time |
| `GET /loans` / `POST /loans` | my loans and what the bank offers / ask for one, with the password |
| `GET /loans/plan?amount=&months=` | what it would cost |
| `POST /loans/:id/cancel`, `POST /loans/:id/pay-off` | take a waiting one back / pay everything back early |
| `GET /staff/loans`, `POST /staff/loans/:id` | staff: who waits and who owes / yes or no, with the own password |
| `GET /exchange-rates` / `POST /exchanges` | the rates in 1/10000 lira, and exchange between two of my own accounts |
| `GET /messages` / `POST /messages` | what I and the bank wrote to each other |
| `POST /staff/exchange-rates` | staff: a new rate, with the own password |
| `GET /staff/messages`, `GET` / `POST /staff/messages/:id` | staff: who wrote, one conversation, answer it |
| `GET /rates` | interest per year in hundredths of a percent. `POST /accounts` with `savings: true` opens a savings account |
| `GET /limits` / `POST /limits` | my daily limits / `currency`, `amount` or `null`, `password` to raise it |
| `GET /spending?month=2026-12` / `POST /accounts/:id/category` | where the money went / `ref` (from the history), `category` |
| `GET /terms` / `GET /terms/plan?amount=&months=` | my time deposits / what would it earn? |
| `POST /terms` / `POST /terms/:id/end` | lock money: `fromId`, `amount`, `months`, `shownBalance`, `requestId` / end it early: `password` |
| `GET /companies` / `POST /bills` | who can I pay? / `senderId`, `companyId`, `number`, `amount`, `shownBalance`, `requestId`, `password` above 1000. With `day` (1-31): every month, always with `password` |
| `POST /budgets` | a budget in lira: `category`, `amount` (`null` = none) |
| `GET /accounts/:id/receipt?ref=` | a receipt for money I sent |
| `GET /bank` | is this the test bank? |
| `POST /staff/users/:id/password` / `GET /staff/resets` | staff: `password` (their own), the answer has the new one once / who gave whom a new one |
| `GET /requests` / `POST /requests` | what I'm asked for and what I asked for / `receiverId` (mine), `payerId` (theirs), `amount`, `note`, `requestId` |
| `POST /requests/:id/pay` / `refuse` / `cancel` | `shownBalance`, `password` above the limit / nothing / nothing |
| `GET /notifications` / `POST /notifications/seen` | the newest 30, and how many are new / `upTo` = seen up to this one |
| `GET /orders` / `POST /orders` / `POST /orders/:id/stop` | standing orders / a new one: `senderId`, `receiverId`, `amount`, `day`, `note`, `requestId`, `password` / stop it |
| `POST /transfers` | `senderId`, `receiverId`, `amount`, `shownBalance`, `requestId`, `note`, `password` above the limit |
| `POST /deposits`, `POST /withdrawals` | from an ATM: `accountId`, `amount`, `requestId`, `password` above the limit |
| `POST /withdrawals/result` | the ATM: `requestId`, `result` = `paid` or `jammed` |

With a staff login only (a customer login gets 403, and a staff login can't use the customer messages):

| Message | What it does |
|---|---|
| `GET /staff/overview` | customers, accounts, ATMs, what waits for the staff, all money per currency, movements per day |
| `GET /staff/accounts?search=` | accounts by number, owner's name or username (at most 50) |
| `GET /staff/accounts/:id/history?before=` | the owner, and the history with who is who behind every name |
| `GET /staff/withdrawals` / `POST /staff/withdrawals/:id` | money on hold / `result` = `paid` or `jammed` after counting the machine |
| `GET /staff/investigations` / `POST /staff/investigations/:id/done` | open investigations / finished |
| `GET /staff/check` | every balance against its log → `checked`, `wrong` |
| `GET /staff/atms` / `POST /staff/atms` / `POST /staff/atms/:id/key` / `…/close` | the ATMs / a new one: `place` → `atmId`, `key` once / a new `key`, the old one stops working / close it |

---

## Tables

| Table | Holds |
|-------|-------|
| `users` | username (unique, ignoring case), password fingerprint, name (what others see), status, role (customer or staff, never changes) |
| `wrong_logins` | wrong passwords for one user from one address: how many, last wrong try, locked until |
| `sessions` | fingerprint of a login token, user, started at (8 hours at most), expires at, wrong approvals |
| `known_places` | addresses where a user has logged in before |
| `tries` | how often somebody tried something this minute, for all servers together |
| `accounts` | owner, currency (TRY/USD/EUR), balance, status |
| `transfers` | sender, receiver, receipt number, amount, approved, both balances before/after, number, date |
| `entries` | deposits, withdrawals and money back: account, ATM, receipt number, amount, approved, balance before/after, number, date |
| `withdrawals` | did the cash come out: waiting (on hold), paid or jammed, who said so |
| `atms` | place, fingerprint of the secret key, status |
| `transfer_notes` | what a transfer was for, never changed |
| `account_names` | what the customer calls an account |
| `notifications` | what happened, for one customer, seen or not |
| `term_deposits` | locked money: from which account, months, rate, first and last day |
| `companies` | accounts that bills can be paid to |
| `budgets` | how much a customer wants to spend per category |
| `bosses` | which staff members are a boss, and until when |
| `staff_log` | everything the staff did, and whose account they looked at, never changed |
| `loans` | who borrowed how much, what is still owed, and which staff member said yes |
| `loan_moves` | the fifth log: the loan coming in and every payment back, never changed |
| `one_time_orders` | which standing orders pay only once |
| `exchange_rates` | every rate the staff ever set, and who set it. The newest one counts |
| `exchanges` | the fourth log: two accounts of one customer, two currencies, two amounts, never changed |
| `messages` | what customers and staff wrote, never changed |
| `savings_accounts` | which accounts get interest, and the next month to pay |
| `interest` | the third log, next to transfers and entries: money from the bank itself, never changed |
| `daily_limits` | the customer's own limit per currency |
| `transfer_categories` | what a transfer was for: home, food, ... |
| `password_resets` | which staff member gave which customer a new password, never deleted |
| `frozen_accounts` | accounts no money can leave |
| `savings_goals` | how much the customer wants to have on an account |
| `money_requests` | who asks, which account should pay, waiting / paid / refused / cancelled |
| `standing_orders` | from, to, amount, day of the month, next date, how often it failed this month |
| `investigations` | a customer with 20 deposits in 30 minutes: how many, when, open or closed (never deleted) |

**The database itself refuses:** negative balances, amounts of 0 or less, fractions and text in money columns,
log rows that don't add up, sending to yourself, unknown statuses and currencies, changing or deleting a log row,
deciding a withdrawal twice. `PRAGMA user_version` is the tables' version; the server refuses to start with old tables.

Example: Ali (1000 TL) sends 250 TL to Ayşe (500 TL), in kuruş:

| sender | receiver | amount | sender before → after | receiver before → after |
|--------|----------|--------|-----------------------|-------------------------|
| Ali | Ayşe | 25000 | 100000 → 75000 | 50000 → 75000 |

---

## How the bank protects itself

- **Before-check:** a transfer carries the balance the app showed. If it's different now, nothing happens.
- **After-check:** both balances are read again before `COMMIT` and must be exactly right.
- **Log check:** before money moves, the account's whole log is added up. If it isn't the balance, somebody changed
  the file by hand, and the account stops until a person has looked at it (`npm run check`).
- **Receipt numbers:** the same message twice moves the money once and gets the first answer twice.
- **Rush hour:** one change at a time (`BEGIN IMMEDIATE`). A busy database never stops the server: people can keep
  reading, a change is tried again for 5 seconds, then "the bank is busy" and nothing was changed.
- **Jammed ATM:** a withdrawal is on hold until the ATM says `paid` or `jammed`. Jammed → a `money back` row.
  The first answer counts. A finished withdrawal never makes an ATM pay again.
- **Deposits:** at most 5000 at once, as often as you want. 20 deposits of one customer in 30 minutes (all accounts
  together) open an investigation for the staff. The deposits keep working and the customer isn't told.
- **Stolen phone:** 1000 in 24 hours without the password, transfers and ATM together, all accounts of a currency
  together. Approved money and money between your own accounts don't count. 3 wrong passwords log that phone out.
- **Logins:** slow fingerprints that work on every device, easy passwords refused, 3 wrong tries from one address =
  that address waits 15 minutes and the customer can still log in from anywhere else (wrong tries are forgotten
  after 15 quiet minutes), tokens die after 5 quiet minutes or 8 hours.
- **Limits per minute:** 20 logins and 20 sign-ups per address (a known place gets its own 20), 20 password
  approvals per customer, 10 wrong receivers, 1000 messages per customer or address. At most 10 accounts per customer.
- **The website:** only pages from exactly this address and port may talk to the bank (`Sec-Fetch-Site` and
  `Origin`, which the browser fills in and a website can't change). The browser may run only the bank's own files
  (`Content-Security-Policy`), no other website can show our pages inside its own, and only the `web/` folder is
  served. The pages put data on the screen only as text, so a name like `<script>` stays a name.
  The login lives in the tab (`sessionStorage`) and is gone when the tab closes.
- **A new password** needs the old one (3 wrong = logged out), and logs out every other device. A login with the old
  password that is on its way at that moment is refused too.
- **An unwatched screen:** after 5 quiet minutes the page goes back to the login by itself.
- **Staff:** only `npm run staff add` on the server makes staff, joining always makes a customer. Logging in at the
  wrong entry gets the same answer as a wrong password and counts as one. Staff can't own accounts, and a role never
  changes (the database itself refuses both).
- **Standing orders:** paid by the server when it starts and then every minute. Payment, next date and notification are
  saved together, so two servers never pay twice.
- **Nothing to collect:** the same answer for every wrong receiver; login doesn't tell if a username exists.
  Names can't look like the bank or mix alphabets.

## Still open (before this bank may ever be on the internet)

- **HTTPS.** Messages aren't encrypted, so the server only accepts this computer. That's also why a real phone can't use it yet.
- **Many addresses, many guesses:** since case 16 each address gets its own 3 tries, so a thief with 1000 addresses
  gets 3000 guesses every 15 minutes. A MAC address never reaches the server over the internet, so it can't be used.
  Behind one home or school router, many people share one address and lock each other.
- **Editing `bank.db`:** every Windows user of this computer can. A changed balance is noticed, a changed balance
  plus a matching fake log row is not.
- **A stolen ATM key** can still create money until the machine is closed: 5000 at a time, and 19 deposits per
  customer every 30 minutes go unnoticed (spread over many customers, even more). **A hacked ATM** can pay and then say "jammed".
- **Without a boss everybody may do everything.** Until the first `npm run staff boss`, every staff member reads the staff log and lends any amount.
- **A command on the server has no name in the staff log.** It only says "On the server": whoever sits there can do everything anyway.
- **A late loan costs nothing extra.** The bank keeps trying and the staff sees "Late", but nothing more happens.
- **The bank has no own pile of dollars or euros.** An exchange takes lira away and makes dollars, as if the bank always had enough.
- **Rates don't come from the internet.** If the staff forgets them, customers exchange at old rates.
- **Interest is money the bank makes up.** There is no account it comes from, only its own log. The staff overview shows the sum.
- **Late interest earns no interest:** if the bank was off on the 1st, the month is paid later, but from that day on.
- **Standing orders only run while the bank is running.** If it was off, the payment is made late, but only once.
- **Backups are not locked:** a copy in `db/backups` has every name and balance in it, like `bank.db` itself.
- **A forgotten password** needs the staff. The program can't check the ID card: a dishonest staff member could take over
  an account, but their name stays in the log, the customer is told, and no money can leave for 24 hours.
  A staff member who forgot theirs needs a new login from the server (`npm run staff`).
- **Sign-up tells if a username is taken.** Two customers can have the same name: the customer can't tell them
  apart in the history, only the staff can (`npm run history`).
- **The ATM key of a browser-ATM** sits in that browser (`localStorage`): whoever uses that Windows account can read it.
  A real ATM would keep it in a locked box. "Did the cash come out?" is answered by the person at the PC.
- **Different currencies have their own 1000**, because there are no exchange rates yet.
- Money may stay on hold forever if nobody counts the machine.
- No interest, fees, cards, exchange or payments in version 1.
