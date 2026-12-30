# Ledger Bank

A small bank that runs on your own computer: a server, a website for customers and staff, and a database that never loses a kuruş.

It's a learning project about one question: **what can go wrong with money in a program, and how do you stop it?**
Double clicks, power cuts, two people taking the last 100 lira at the same moment, a stolen phone, a dishonest employee: each one has a rule here, and a test that attacks it.

**Built with** Node.js, Express 5, SQLite (`node:sqlite`) and plain HTML, CSS and JavaScript. Express is the only package it needs.

> Not a real bank. All money is made up, and the server only answers the computer it runs on.

![The first page of a customer: the balance, and what came in and went out](pictures/customer.png)

## Try it

You need Windows for the double-click files. They check your computer and ask before they install Node.js.

1. Download or clone this project.
2. Double-click **`test-bank.bat`**. It makes a bank with made-up people and opens the browser.
3. Log in. Every password is `1234`:

| Login | Who |
|---|---|
| `ali`, `ayse`, `mehmet`, `kerem` | customers |
| `elektrik` | a company that gets bills paid |
| `zeynep` | staff, and a boss |
| `can` | staff |

### Catch the cheating boss

There is a crime in the test bank. The boss `zeynep` set up a second ATM, and a friend got money that nobody ever put in. Every balance fits its log, so the check finds nothing. Can you prove it?

1. Log in as `can` and press **Check every account** on the page **Checks**: 0 wrong.
2. Open **Investigations**: somebody put in 55.000 lira within a day, at one machine.
3. Open **ATMs** and count that machine. You open it and find 5.000 lira: type `5000` in both fields. The bank says how much is missing.
4. Log in as `zeynep` and try to count the same machine, or to close the investigation. The bank refuses: whoever set up a machine can't check it.
5. Still as `zeynep`, open **Checks**: the staff log says who added the machine and who counted it, and **the bank's own books** show the loss.
6. Back as `can`: under **Checks**, **Check each other**, you can say that this machine is not right. The boss can't take that away. (`can` counts cash, so the books stay hidden from them: they would tell what should be in the machines.)

![Can counted the machine: 50.000 lira are missing](pictures/caught.png)

For an empty bank of your own, double-click **`start.bat`** and join as a customer. The first staff login is made on the command line:

```powershell
npm run staff add <username> <name>
npm run staff boss <username>
```

The second line makes them a boss: only a boss can add an ATM and set the first exchange rate.
Then log in as staff, open **ATMs**, add one and choose **Use this computer**. Now customers can put in cash on their ATM page.

On another system, with Node.js 24 or newer (only tested on Windows). This makes an empty bank, without the made-up people and the crime:

```sh
npm install
node tools/build-db.mjs --if-missing
npm start
```

Then open http://127.0.0.1:3000.

## What it can do

**Customers**
- accounts in lira, dollars and euros, savings accounts with interest, time deposits
- send money now, on a later day or every month, pay bills, ask somebody for money
- ask for a payment back that went to the wrong person: the receiver decides
- "This wasn't me": everything is frozen and the other devices are logged out, in one click
- loans, currency exchange, savings goals, budgets, spending by category
- a list of what the bank will do by itself in the next 31 days, and if the money for it will be there
- history, search, statements and receipts to print
- freeze an account, set a daily limit, log out other devices, write to the bank

![A customer says that a payment was not theirs: everything is frozen at once](pictures/wasnt-me.png)

**Staff**
- find customers and accounts, answer messages, decide about loans
- money on hold after an ATM problem, investigations of unusual deposits, counting the cash in an ATM
- a safe: cash from an ATM is a bag, and somebody else counts it into the safe
- payments that customers say they did not make
- set exchange rates and stop a wrong one; a boss can also turn a computer into an ATM
- check each other: whatever can create money is shown to the others, and one of them says if it's right
- the bank's own books: what it has, what it owes, and what it won or lost
- a boss also sees a log of what the staff did, even who opened which account

![Whatever can create money waits until somebody else says that it is right](pictures/checks.png)

![The bank's own books, after the 50.000 lira of the cheating boss were found missing](pictures/books.png)

**The bank by itself**
- pays interest, instalments and standing orders on their day
- closes every day: checks everything, puts a seal on the log and makes a backup
- asks if today is really today, when the clock jumped or the bank was closed for long, before it pays anything by date

The pages also fit a phone screen.

## How it works

```
browser (web/)              server (src/)                database (db/)
shows pages, decides    ->  checks every rule        ->  remembers everything,
nothing                 <-  and answers              <-  and refuses impossible data
```

A transfer goes through these checks, and all of it is saved together or not at all:

1. Who is this, and is it their account?
2. Lock the database, so nobody else can write.
3. Was this message here before? Then give the first answer again.
4. Is the balance the one the customer saw? Is there enough money? Does it need the password?
5. Does the whole log of both accounts still add up to their balances?
6. Move the money, write the log, read both balances again.

[EXPLANATION.md](EXPLANATION.md) follows one payment through the code, explains the ideas in simple words, and gives the reason for the rules.

## Golden rules

1. **Money is never a number with a comma.** Amounts are whole kuruş: 100,50 lira is `10050`.
2. **A balance never changes without a line in the log**, with the balance before and after.
3. **Every money operation is one transaction.** Everything is saved, or nothing.
4. **A transfer never creates or destroys money.**
5. **History is never changed or deleted.** A mistake gets a new line.
6. **Passwords are never stored**, only a slow, salted fingerprint (scrypt).
7. **An error means nothing happened.** A repeated message gets the first answer again.
8. **When not sure, take the money first and give it back later.**

## Tests

```powershell
npm test
```

About 400 tests attack the bank: the same payment sent many times at once, four servers on one database, guessed passwords, foreign accounts, broken messages, a changed database file.
Thirteen more open the pages in a real browser (Edge or Chrome, if there is one) and use them like a person.
They only use temporary banks, never your own, and take a few minutes.

The newer rules were also taken out one at a time, to see that a test really notices.

## Folders

| Folder | What is in it |
|---|---|
| `src/` | the server, one file per topic. Start with `server.mjs`: it lists every message the bank understands |
| `web/` | the pages for customers and staff |
| `db/` | `schema.sql` with all tables, and the upgrades for older banks |
| `tools/` | commands for the staff, backups, building and upgrading the bank |
| `tests/` | the attacks, and the tests of the pages |
| `pictures/` | the pictures on this page, made with the test bank |

Some useful commands:

| Command | What it does |
|---|---|
| `npm run check` | compares every balance and every loan with its log, every exchange with its rate, looks if the money of every jammed withdrawal came back, and if the seals of the log are whole |
| `npm run night` | closes the day by hand. The bank does it by itself once a day |
| `npm run night today-is-right` | the bank is not sure which day it is, and you looked: the clock of the computer is right |
| `npm run backup` | makes a copy of the bank, also while it's open. The bank makes one a day by itself |
| `npm run restore` | goes back to a backup. The bank must be closed, the one of today is kept too, and what was locked out since then stays locked out |
| `npm run staff boss <username>` | makes a staff member a boss |
| `npm run rate set <USD or EUR> <buy> <sell> <username>` | sets an exchange rate, also after a typing mistake |
| `npm run atm add <place>` | adds an ATM and shows its key once |
| `npm run atm count <number> TRY <counted> <left inside>` | compares the real cash in an ATM with what the bank expects |
| `npm run reports` | shows payments that customers say they did not make. `reports come` and `reports yours <number> <username>` answer one, when nobody on the website may |
| `npm run safe` | shows the safe and the bags on their way. `safe bag <number> <amount>` counts a bag, `safe in` and `safe out <TRY, USD or EUR> <amount>` move the bank's own cash |

## What it can't do

- **It's not for the internet.** The server only answers `127.0.0.1`. A test version for phones on a home Wi-Fi is in the code, encrypted but switched off.
- **Whoever can edit the database file can cheat.** A changed balance is noticed, and a changed old line too, as long as the daily backups still have the old seals. A complete false line written today isn't.
- **A dishonest boss can cheat for a while.** Everything is written down and shown to the others, and somebody else has to count the cash, but a person has to look.
- **Payments on a later day only run while the bank is running.**
- **The bank can owe more than it has.** Its books show it, but nothing stops. A real bank would have to close.

## How it was made

I decide the rules and design the database. The code is written with Claude, an AI by Anthropic. Then we try to break it together.

## Licence

[MIT](LICENSE): use the code for whatever you like, but keep the name in it.
