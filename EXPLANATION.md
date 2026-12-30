# How the bank works, and why

- [The whole bank, step by step](#the-whole-bank-step-by-step)
- [The features, and the reason for each rule](#the-features-and-the-reason-for-each-rule)
- [What the tests found](#what-the-tests-found)
- [What the bank can't do](#what-the-bank-cant-do)

---

# The whole bank, step by step

This part explains how everything works together, in simple words. After it come the single features, with the reason for each rule.
If a word is new, there is a small dictionary at the end of this part.

**How to read it:** first this part (about 15 minutes). Then start the test bank, click on a feature, and read about it while looking at it.

## 1. How to start it

| I want to... | Double-click | Address | Login |
|---|---|---|---|
| try everything with made-up people | `test-bank.bat` | http://127.0.0.1:3001 | `ali` (customer) or `zeynep` (staff, boss), password `1234` |
| start with an empty bank | `start.bat` | http://127.0.0.1:3000 | join as a customer. The first staff login: `npm run staff add <username> <name>`, and `npm run staff boss <username>` makes them a boss |

The browser opens by itself. A black window stays open: that window **is** the bank. Close it, and the bank is closed.
Nothing is lost, all the money is in a file. If the bank was made with an older version, `start.bat` makes a backup first and then adds the new tables.

`127.0.0.1` means "this computer". Nobody else can open the page, not even somebody on your Wi-Fi.

## 2. The three parts

```
 the browser (web/)          the server (src/)            the database (db/bank.db)
 what you see and click  ->  checks every rule       ->   remembers everything
                         <-  sends an answer         <-
```

- **The browser** shows pages and sends messages. It decides **nothing**. Anybody can change what runs in their own browser,
  so a rule that's only there is no rule. If the page hides a button, that's only to be friendly.
- **The server** is a program in Node.js. Every message comes in at `src/server.mjs`, and every rule is checked here.
- **The database** is one file. It has rules too, for example "a balance is never below zero". So even if the server had a mistake, the database would still say no.

Think of a real bank: the browser is the paper you fill in, the server is the person at the desk, the database is the big book in the safe.

## 3. One payment, from the click to the end

Ali has 500,00 ₺ and sends 100,00 ₺ to Ayşe. This is everything that happens:

| Step | What happens | Where | Why |
|---|---|---|---|
| 1 | Ali presses Continue, and the page asks "Send this money?" | `web/customer.js` | a wrong number can't be taken back |
| 2 | The page sends a message: from which account, to which, 10000 kuruş, **the balance Ali saw**, and **a receipt number** | `web/api.js` | steps 7 and 8 need the last two |
| 3 | Does the message come from our own page? | `src/server.mjs` | another website that is open in your browser must not move your money |
| 4 | Who is this? The message has Ali's login in it | `checkSession` in `src/guard.mjs` | after 5 quiet minutes, or 8 hours, the login is over |
| 5 | Is the account really Ali's? | `checkOwner` in `src/guard.mjs` | or Ali could write Ayşe's account number as the sender |
| 6 | **The door is locked**: nobody else can write now | `change` in `src/db.mjs` | two payments at the same moment can't get mixed up |
| 7 | Was this receipt number here before? Then: the first answer again, and stop | `findRepeat` in `src/transfer.mjs` | a double click pays only once |
| 8 | Is the account open and not frozen? Is the balance the one Ali saw? Is there enough money? The daily limit? Is a password needed? Can Ayşe's account get it? | `moveMoney` in `src/transfer.mjs` | every "no" comes **before** anything was changed |
| 9 | Does everything that ever happened on both accounts add up to their balances? | `src/check-log.mjs` | if somebody changed the file by hand, no money moves |
| 10 | Ali: 500 - 100 = 400. Ayşe: + 100. One line in the log. Ayşe gets a notification | `moveMoney` | |
| 11 | Both balances are read again and compared | `moveMoney` | the bank doesn't believe itself either |
| 12 | **Everything is saved at once**, and the door opens | `change` | see the next part |
| 13 | The page shows "Sent 100,00 ₺. Your balance is 400,00 ₺" | `web/customer.js` | |

If any step says no, Ali sees why, and **nothing** was changed. All of it takes a few thousandths of a second.

**Want to see it in the code?** Open `src/server.mjs`, search for `/transfers`, and follow the names from there. It's the best way into the code,
because almost everything else in the bank works the same way.

## 4. The eight big ideas

If you understand these, you understand the bank. Everything else is built from them.

**1. All or nothing.** Imagine the power goes out after Ali lost 100 and before Ayşe got it: the money would be gone. So both changes are one packet.
Either all of it is saved, or none. In a database this is called a *transaction*. Every change in the bank goes through one function, `change` in `src/db.mjs`.

**2. Money is a whole number.** 10,50 ₺ is saved as `1050` kuruş. Computers are bad at numbers with commas: in JavaScript `0.1 + 0.2` is
`0.30000000000000004`. In a bank such small mistakes would add up. With whole numbers there are none.

**3. The log is the truth.** The bank doesn't only save "Ali has 400". It saves every movement, with the balance before and after, and nobody can change or delete a line.
The balance must always be the sum of all lines. That's how a mistake or a cheater is noticed. There are five logs, because money can move in five ways:
at the ATM, between accounts, as interest, as an exchange, and with a loan.

**4. The same message twice counts once.** You press "Send", the internet is gone for a second, and you don't know if it worked. You press again. Did you pay twice?
No: each payment has its own receipt number, and the bank knows it already. (The real word is *idempotency*.)

**5. Check at the last moment.** Two people could take the last 100 ₺ at the same time. Both see "there is enough". So the bank first locks the door, then looks, then changes.
If it looked first and locked later, both could win.

**6. Count first, then check.** With passwords the bank writes down "one wrong try" **before** it looks if the password is right, and takes it back if it was.
That sounds strange, but otherwise somebody could send 100 guesses in the same moment, before the first one was counted.

**7. Never say too much.** "Wrong username or password", never which one. If you send money to an account that doesn't exist, it's the same answer as for one that is closed.
Every small hint helps a thief to find out who is a customer.

**8. Somebody with your open phone is not you.** Being logged in is enough for looking and for small payments. For more than 1000 in 24 hours, for loans, time deposits that end early,
or a new standing order, the bank asks for the password again. A thief with your phone doesn't know it.

## 5. How passwords and logins work

- **The bank doesn't know your password.** It saves only a *fingerprint* of it: the password is put through a calculation that nobody can turn around.
  When you log in, the bank does the same calculation again and compares. Even somebody who steals the whole file can't read a password in it.
- **The calculation is slow on purpose.** You don't notice it when you log in once. Somebody who wants to try a million passwords does.
- **After the login you get a ticket** (a *token*): 64 random letters and numbers. The browser sends it with every message, so you don't type your password each time.
  The bank saves only its fingerprint too. The ticket is gone when you log out, close the tab, or after 5 quiet minutes.
- **Guessing is stopped three times:** 3 wrong tries and that address waits 15 minutes. 20 logins a minute from one address.
  And 30 wrong tries from new places together close the door for all new places.

## 6. Who may do what

| | Customer | Staff | Boss |
|---|---|---|---|
| see and move money | only their own | never. Staff can't have accounts | never |
| look at a customer's account | | yes, and **the look itself is written down** | the same |
| money on hold, investigations | | yes, but not about an ATM they set up | the same |
| answer messages, give out a new password | | yes | yes |
| say yes to loans | | together up to 25.000 in 30 days, and not to somebody they gave a new password | more, but the password rule stays |
| set an exchange rate | | once a day. Everybody can stop a wrong one | also the first one, and one that was stopped |
| count the cash in an ATM | | only if somebody else set it up, with the password | the same |
| count a bag of cash into the safe | | only if somebody else took it out of the ATM | the same |
| see the bank's own books | | only who can't count any ATM | yes, and then they don't count |
| answer a payment a customer reported | | yes, but not for somebody they gave a new password | the same |
| add an ATM, or give it a new key | | | with the password |
| companies for bills, reading everything the staff did | | | yes |
| say if something another one did is right | | yes, never about their own work | the same |

There is one login page for everybody. The bank looks in its own table who you are. The browser never decides it.

## 7. Where everything is

| Folder or file | What it is | Read it when |
|---|---|---|
| `src/server.mjs` | the list of all messages the bank understands | first. It's like a table of contents |
| `src/` | one file per topic: `transfer.mjs`, `loans.mjs`, `bills.mjs`... | you want to know how one feature works |
| `web/customer.html`, `web/customer.js` | the customer's pages: `.html` is what is on the page, `.js` is what it does | you want to change how something looks or reads |
| `web/staff.html`, `web/staff.js` | the same for the staff | |
| `web/style.css` | colors and sizes, also for a phone | |
| `db/schema.sql` | every table of the database, with comments | you know SQL a bit already |
| `tests/*.test.mjs` | all the attacks, one file for each topic: thieves, customers, staff, night, restore, website, and the pages in a real browser. Their names read like a list of rules | you want to know if a rule is really tested |
| `tests/helpers.mjs` | what the tests share | you write a new test |
| `tests/pages.test.mjs` | opens the pages in a real browser and uses them | you change something in `web/` |
| `README.md` | the short version: what the bank can do and how to start it | you want an overview |

About 6700 lines are the server and its commands, 3800 the pages, and 8400 the tests. The tests are the biggest part, and that's normal for a bank.

## 8. How we know that it works

1. **Attacks.** The rules about money and logins have tests that try to break them. A test starts a small bank with made-up people, attacks it, and looks at the money afterwards. The real bank is never used.
2. **Breaking the rules on purpose.** A test that always says "fine" is worthless. So a rule is taken out of a copy of the bank, to see if a test notices.
   If none does, the test was too weak and gets stronger. This was done with about 900 places.
3. **Using the pages (#69).** A test opens them in the browser that is already on the computer, types, clicks twice and presses Escape. It also looks if something is cut off, on eight sizes of screen.
4. **Looking at it.** Some mistakes no test can see, for example a black QR code on a dark page. So the pages are also opened and clicked through.

What this does **not** prove: that there are no mistakes left. Tests only find what somebody thought of. One problem with the ATM was only found by a person using it.

## 9. A small dictionary

| Word | What it means here |
|---|---|
| server | the program that answers messages. Here it runs on your own PC |
| database, table | the file with everything in it. A table is like one sheet in Excel |
| request, message | what the browser sends: "give me my accounts", "send 100 to No. 2" |
| route | one kind of message the server understands, like `POST /transfers` |
| `GET` / `POST` | `GET` only looks, `POST` changes something |
| JSON | how messages are written: `{"amount": 10000, "receiverId": 2}` |
| `async` / `await` | "this takes a moment, do something else meanwhile". So one slow login doesn't stop everybody |
| transaction | several changes that are saved together or not at all |
| token | the ticket you get after logging in |
| hash, fingerprint | a calculation that only goes in one direction. The bank can compare, but not read back |
| standing order | a payment that the bank makes by itself, once or every month |
| case (#1 to #76) | one question about the bank, like "what if somebody clicks twice?", and its answer |

---

# The features, and the reason for each rule

The number behind a title, like (#16), is the *case*: one question about the bank and its answer. The tests in `tests/` use the same numbers.

All interest rates, limits and fees are made up for this project. Most are one line at the top of their file.

## Logging in and passwords

**Wrong passwords (#16, #48)**

| Rule | Why |
|---|---|
| 3 wrong tries from one address, and that address waits 15 minutes | guessing gets slow |
| only the address is locked, not the account | otherwise anybody who knows a username could lock that customer out |
| 30 wrong tries in 24 hours from places where the user never logged in before, and no new place gets in | a thief with a hundred addresses is still one thief |
| places the user knows always still work | the real customer notices almost nothing |
| the answer is the same for a wrong password, a locked address and a name that doesn't exist | a thief learns nothing from it |

The price of the last lock: a customer who is under attack can't log in on a **new** device for up to 24 hours, unless the staff gives them a new password.

**Changing the password (#21)**

- The old one is needed, or a thief at an open page could change it.
- Every other device is logged out, or the thief stays logged in.
- A login that is on its way at that moment is refused. The bank compares again when it opens the login.

**A forgotten password (#31)**

The dangerous part isn't the customer, it's the staff: whoever can give out a new password can open the account.

| Rule | Why |
|---|---|
| the staff member types their own password first | an open staff page that nobody watches is not enough |
| the new password only opens the page for choosing an own one | after that the staff doesn't know it any more |
| it works for 24 hours. For 24 hours no money can go to somebody else or out of an ATM, and nobody can ask for a loan | the real customer has a day to notice |
| the name of the staff member stays in a log, and the customer is told | nobody can do it secretly |
| for 30 days the same staff member can't say yes to a loan for this customer (#64) | they could log in as the customer, borrow 25.000 and say yes to themselves. A bank with only one staff member is not protected from this: nobody else could ever say yes |

## Sending money

**A stolen phone (#13, #14).** Up to 1000 in 24 hours leave without the password, per currency. Transfers and cash count together, and small slices count as one sum.
Money between the customer's own accounts doesn't count. Three wrong passwords log the phone out.

**A daily limit (#29).** Every customer can set their own. Making it lower works at once, making it higher needs the password: getting safer should be easy, getting less safe should not.

**Standing orders and payments on a later day (#25, #36)**

| Situation | What the bank does | Why |
|---|---|---|
| making one | always asks for the password | later nobody is at the screen to say yes |
| day 31 in February | pays on the last day | skipping the rent would be worse |
| not enough money | tries on 3 days, tells the customer, then skips the month | a salary may come a day later |
| the bank was off for 3 months | pays **once** | three rents on one morning could empty the account |
| the receiver's account is closed | stops the order and tells the customer | it would fail forever |

They only run while the bank is running.

**Bills (#45, #47)**

| Rule | Why |
|---|---|
| only a boss puts a company on the list | every customer trusts it. A false electricity company would be a good trick for a thief |
| the customer number must have the right length | one missing digit, and somebody pays another person's bill |
| a bill is a normal transfer | all the limits count here too, so bills are no way around them |
| for a monthly bill the company is checked again on every payment day | it may have been taken off the list for a reason |

The bank only checks how long a customer number is. Only the company knows if it exists.

**Asking for money (#27).** Asking is free, so somebody could ask account 1, 2, 3... to find out which exist. That's why a wrong number gets exactly the same answer as a right one.
A customer can send 10 requests a day, and each ends after 14 days. Paying one follows every transfer rule.

**Ask for it back (#85).** The money went to the wrong person. The bank could take it back, but then everybody could buy something and take the money back afterwards. So it only asks, and the receiver decides.

| Rule | Why |
|---|---|
| it is a normal money request, with a line that says which payment it is about | one set of rules, not two |
| once for each payment, also after a no | a no is a no |
| only for 30 days, not for bills, and not for money that answered a request | two people could ask each other for ever |

**"This wasn't me" (#86).** One click at a payment or a withdrawal, without a password, because every second counts.

| Rule | Why |
|---|---|
| all accounts are frozen and all other devices are logged out, in one step | a thief can't be faster than half of it |
| unfreezing needs a **new** password, chosen after the report (#88) | whoever made the payment may know the old one |
| pressing it again freezes nothing | maybe the customer unfroze an account on purpose |
| the window says before what will happen | nobody freezes everything by accident |
| the staff sees how many others reported the same receiver, and everybody who gave this customer a password before the payment (#88) | a thief has more than one victim, and may work in the bank |
| those people can't answer. If that is everybody, the command on the server can | they could have made the payment |
| in the list, every customer has their turn | fifty reports of one kuruş can't hide a big one |
| "it was made with your password" can only be said when that is true | the bank must not guess against its customer |
| no money comes back by itself, and the receiver hears nothing | the bank can't know who is right |

**Notes (#24).** A note can't be changed later, or "loan" could become "gift" after a month. Invisible letters are refused, because some of them turn text around on the screen.

## Accounts and overview

**What counts as "in" and "out" (#20)**

| What happened | In | Out | Why |
|---|---|---|---|
| a deposit of 1000 | 1000 | | |
| 400 to an own second account | | | nobody got richer or poorer |
| 100 to somebody else | | 100 | |
| the ATM jammed on 20 | | | the cash never came out |
| 30 on hold | | 30 | it already left the balance |

- **Statements** must add up: start + in - out = end. If not, there is an error instead of a wrong statement.
- **Closing an account** only works when it's empty and nothing is on hold.
- **People somebody paid before** are shown, but never who paid *them*: that would tell an account number.

**Freezing an account (#26).** Freezing needs no password, unfreezing does. If a phone is gone, every second counts, and a thief who freezes an account only helps.
No money leaves, not even to the customer's other account. Money still comes in.

**Coming up (#76).** What the bank will do by itself in the next 31 days: time deposits that end, instalments, standing orders and monthly bills.
If the money for one of them won't be there, it says so now and not on that day.
It uses the same functions that really pay later. A second calculation, only for the list, could say something else. And it is called "planned", because the customer can still stop or spend.

**Categories and budgets (#30, #41). The bank remembers a category per receiver, so the rent is "Home" every month. Only the sender sees it.
A budget never stops a payment, it only says so once when it's passed. What really stops money is the daily limit.

**Search (#38).** "isil", "ISIL" and "Işıl" find the same, because most programs get the Turkish ı and İ wrong. When the search didn't look at everything, it says so.

## Interest, exchange and loans

**Savings (#32).** 20% a year for lira, 2% for dollars, 1% for euros.

Example: 10.000 lira for all of October = 10.000 x 20% x 31 / 365 = **169,86 lira**.

| Rule | Why |
|---|---|
| every day counts with its **lowest** balance | otherwise borrowing money from 23:59 to 00:01 would earn a whole day |
| always rounded down | the bank never pays a kuruş too much |
| money only goes out to own accounts | savings are the biggest sum, so a thief needs one more step |

A big balance times the rate doesn't fit into a normal JavaScript number, so this calculation uses BigInt.

**Time deposits (#44).** Lira locked for 3, 6 or 12 months, for 24, 27 or 30% a year.

| Rule | Why |
|---|---|
| ended early: all the money back, but no interest | money is always reachable in an emergency, but it has a price |
| opening needs no password, ending early does | a thief wins nothing by locking money, but could destroy months of interest |
| the interest is lower than what a loan costs | or people would borrow only to put it here |

Inside, a time deposit is its own locked account. The money moves with normal transfers, so it's in the same logs as everything else.

**Exchange (#33)**

| Rule | Why |
|---|---|
| the bank sells for 1% to 5% more than it buys (#57) | otherwise exchanging in circles wins every time |
| always rounded down | otherwise a thousand tiny exchanges win a thousand kuruş |
| the customer gets the rate they saw, or an error | the staff may change it while somebody reads |
| always with the password | "1000 without a password" counts per currency, so a thief could take it once in each |
| the bank never buys for more than it sold for in the last 24 hours, not even if a boss wants it (#57) | a dishonest staff member with a friend could move the rate up and down and empty the bank |
| once somebody has used a rate, only a boss can change it twice in 24 hours (#57) | one change a day is enough for normal work |

**Wrong rates (#63).**

| Rule | Why |
|---|---|
| the first rate of a currency needs a boss, or the command on the server | there is no older rate to compare it with. With 1 euro = 0,01 lira a friend got 99.009 euros for 1000 lira |
| everybody on the staff can stop a currency at once | stopping can't lose money, waiting can |
| only a boss, or the server, opens it again with a new rate | whoever typed the mistake shouldn't correct it alone |
| the command on the server doesn't compare with the wrong rate | otherwise 4,21 instead of 42,10 needs 48 days until it's right again |

An older rule allowed a rate to move 20% a day. That was enough to turn 10.000 into 61.908 in a few minutes. The new rule has a price: when the real rate jumps, the bank needs a few days to follow.

The rates are typed in by the staff. Getting them from the internet would mean trusting another website.

**Loans (#35).** 1.000 to 100.000 lira, for 3, 6, 12 or 24 months, 3% interest a month.

Example: 10.000 lira for 12 months = 1.004,62 lira a month, 12.055,38 lira together.

| Rule | Why |
|---|---|
| a loan costs more than savings earn | otherwise somebody borrows 100.000, saves it, and the bank pays them for it |
| the staff decides. All loans one staff member says yes to in 30 days may be 25.000 lira together, above that only a boss (#64) | many small loans to invented customers are as bad as a big one |
| asking needs the customer's password | a thief with the phone shouldn't borrow in their name |
| interest only on what is still owed | so every payment brings the debt down a bit faster |
| not enough money: nothing is taken, and the bank keeps trying | a balance never goes below zero |

The school formula for the monthly payment uses numbers with commas. Instead the bank plays all the months with a sum and searches for the smallest one that is enough.

## Cash

**The ATM (#8, #12).** The machine and the customer both have to prove who they are. A withdrawal is on hold until the machine says if the cash came out.

| What the machine says | What happens |
|---|---|
| paid | the withdrawal is finished |
| jammed | the money goes back, as a new line in the log |
| nothing, because of a power cut | it stays on hold until the staff looks into the machine and decides |

**A computer as an ATM (#49).** Whoever has the key of an ATM can say "somebody put 5000 in", so a key is as good as money.

| Rule | Why |
|---|---|
| only a boss adds an ATM or gives it a new key, and types the password for it | one staff member could make a machine and invent money with it |
| in a bank without a boss nobody can do it on the website | here "no boss yet" must not mean "everybody". The command on the server still works |
| only one computer can be the same ATM: a new key stops the old one | a lost key is worth nothing afterwards |

**After F5 (#52).** The ATM page asks the bank what is still coming out of this machine for this customer, instead of remembering it.
A deposit whose answer got lost is remembered in the browser and sent once more with the same receipt number, so it counts exactly once.
After 15 minutes the page doesn't ask about a withdrawal any more, because the customer isn't at the machine. Then the staff decides.

**Unusual deposits (#15).** A deposit is at most 5000. 20 deposits by one customer in 30 minutes open an investigation, and so do 50.000 in 24 hours, even slowly (#53). The deposits keep working, and the customer isn't told.
Another 50.000 opens the next investigation, and an open one shows everything up to now (#58). Otherwise the first one would hide what comes after it.
Whoever added one of these ATMs, or made a new key for it, can't close the investigation (#49): nobody checks their own work. A bank with only one staff member uses the command on the server, and the message says which one (#67).
If more money comes in while somebody looks at an investigation, closing it is refused, and they look again (#65).

**A full machine (#53).** One ATM takes at most 100.000 of each currency in 24 hours. A stolen key spread over many customers stops there.

**Counting the cash (#54).** The program can't see if there is really money in a machine. Somebody with a key can invent a deposit, and a machine can pay out and then say "jammed". In both cases every number in the bank looks right.

| Rule | Why |
|---|---|
| the bank knows what should be inside: what stayed after the last count, plus deposits, minus what was paid out | the difference is the cheat |
| whoever set up the ATM can't count it | nobody checks their own work |
| the form doesn't show the expected sum | otherwise it could just be copied |
| if somebody uses or counts the ATM while it's being counted, the count is refused (#65) | the numbers wouldn't belong together, and the same cash counted twice looks like too much |
| whoever decided "it jammed" can't do the next count of that currency (#59) | they could keep the cash and count it away |
| the list of ATMs shows no sums of cash (#59) | whoever counts could work out the expected amount and type it in |
| "too much" is a warning, not good news, and the first count says that money can still be missing (#59) | the bank never knew how much cash was put in at the start |
| a count is never changed or deleted, and "Please count" comes back after 7 days | |

**The safe (#83).** Cash that was taken out of an ATM used to be nowhere: the count said "10.000 taken out", and nobody asked where it went. Now it is a bag on its way, until it is counted into the safe.

| Rule | Why |
|---|---|
| somebody else counts the bag, never who took it out | one person alone could take a note |
| nobody hears before what should be in it | otherwise it could just be copied |
| the machine isn't counted again while its bag waits (#89) | the two counts together would say what is in the bag |
| an ATM is only filled with what is in the safe | cash can't come from nowhere |
| the bank's own cash comes in or goes out only on the server (`npm run safe`) | the website can't invent money |

**Money on hold (#55).** The staff needs the own password to say "it came out" or "it jammed", because that answer moves money. Whoever set up the ATM can't decide about it (#59).

**A lost answer (#62).** If a deposit gets no answer and the computer stops being an ATM in that moment, the page asks the bank and tells the customer if the money was counted. It says "no money was moved" only when that is sure.

## The staff

- **Staff logins are only made on the server**, never on the website. Staff can't have accounts.
- **What the staff changes is written down (#37)**, together with the action or not at all. Opening a customer's page or history counts too: somebody could be curious what a neighbour earns.
  Two things are not written down: searching for a name, and opening a conversation.
- **If a look can't be written down, the history isn't shown.** Otherwise a full disk would be a way to look in secret.
- **A boss (#39)** reads that log, decides about big loans, and adds companies. When the last boss leaves, the others do **not** get these rights. Otherwise getting rid of the boss would be a way to win them.
- **Check each other (#75, #79):** whatever can create money or let somebody in is shown to all the others, and one of them says "it is right" or "not right". See below.
- **Messages (#34):** an answer only works if the staff member saw the newest message, so two colleagues don't both answer.

**Check each other (#75, #79).** Before this, only a boss could read what the staff did. So nobody read what the boss did.

| Rule | Why |
|---|---|
| new ATMs, keys, rates, companies, loans, counts, money on hold, new passwords, new staff and new bosses are shown | these are the ways to money from nowhere |
| never my own work | nobody checks themselves |
| without the customer's name | to see what a colleague did, nobody has to know for whom |
| it stops nothing | with one person in the bank, everything would stand still |
| after 7 days it says "waiting for more than 7 days", and it never goes away by itself | otherwise waiting would be a way around it |
| "not right" stays, for everybody | the person who did it can't make it disappear |
| "right" is shown with a name, and somebody else can still say "not right" (#79) | two friends could wave everything through |

In a bank with one staff member nobody can do this, and the page says exactly that.

## The website

| Rule | Why |
|---|---|
| only the bank's own pages may talk to the server | another website in the same browser must not move money |
| data is shown as text, never as code | a customer called `<script>` stays a name |
| no code from other websites, the charts and QR codes are drawn here | it would be somebody else's program inside a bank page |
| after 5 quiet minutes the page leaves by itself | no balance stays on the screen of somebody who walked away |
| after a lost answer the page repeats the same receipt number | pressing the button again must not pay twice |

**Windows and messages (#69).** Counting an ATM is one form. After a wrong password it stays open with everything that was typed, because counting a machine twice is a lot of work.
Messages are marked for screen readers, and after a window closes, the keyboard is back on the button that opened it.

**On a small screen (#22)** the same pages change their shape: the menu moves to the bottom, and a table row becomes a card. A separate app would be a second place where a mistake with money can hide.
There is no offline mode, because an old balance is worse than none.

**On a phone over the Wi-Fi (#46), switched off.** `phone-test-bank.bat` can open the test bank to a home network. It's off until `PHONES=off` in that file is changed to `on`.

| Rule | Why |
|---|---|
| its own encrypted door, only for customers | a stolen staff password is worth nothing there |
| the phone has to trust a certificate once | that's how it knows that it talks to the right bank |
| the key that signed the certificate is thrown away | whoever has it could make false websites that the phone believes |
| only on a home network, never in a cafe | the first step isn't encrypted, so a stranger on the same Wi-Fi could swap the certificate |

The server refuses to open this door for any bank but the test bank (#56). A label typed by hand isn't enough: the test bank has a mark inside its own file (#61). It hasn't been tried on a real phone yet.

## New tables for an old bank (#23)

`start.bat` upgrades an older bank without emptying it:

1. It makes a backup and checks that it opens.
2. It adds the new tables as **one** change: everything or nothing.
3. It compares every old table with before. One difference, and everything goes back.

New features get new tables instead of new columns in the tables with the money. A table next to them can't break them.

## Backups (#23, #51, #60)

| Rule | Why |
|---|---|
| the bank makes one backup a day by itself, and the last 14 stay | nobody remembers to do it by hand. Until #74 only `start.bat` did it, so a bank that was open for weeks had none |
| all other backups are never deleted by the bank | somebody wanted exactly that one |
| emptying the bank makes a backup first | a wrong double-click is not the end |
| `npm run restore` only works when the bank is closed, and it checks the backup first | a broken backup must not replace a working bank |
| the bank of today moves to the backups, together with its helper files | SQLite keeps the newest changes in a second file. An older `bank.db` next to that file is destroyed by it |
| a backup gets its name only when it is complete and checked | a power cut must not leave half a backup that looks like a good one |
| if `bank.db` is missing but there are backups, `start.bat` stops | an empty bank would quietly take the place of the lost one |

**Going back must not wake anybody up (#60).** A backup is from before. So these things from today are carried into it, and the bank says which ones:

- closed ATMs, staff and customers stay closed, and somebody who isn't a boss any more doesn't become one again
- an ATM whose key was changed needs a new key
- new passwords, frozen accounts and lower daily limits stay
- companies taken off the list stay off
- stopped payment orders stay stopped. A payment for one single day also ends when it was paid, and then the backup has to pay it again. The receipt number of the payment tells which of the two it was (#71)
- a loan that was cancelled or refused doesn't wait for a yes again (#71)
- a currency whose rate has changed since then, or was stopped, is stopped (#66): nobody exchanges with an old rate
- who gave a customer a new password in the last 30 days (#66)
- everybody has to log in again

It only works in this direction: going back never opens or unfreezes anything. If there is no bank of today, for example after a power cut in the middle of going back, it asks the newest backup that isn't older than the chosen one (#66). If that doesn't help either, it says that nothing could be compared.
It also counts what is lost: movements of money, lines of the staff log, and payments that customers reported.
Whatever the customer ended stays ended (#82): requests, closed accounts. And every "not right" comes along.

**A damaged `bank.db` (#66).** Every program that opens the bank says that it's damaged and names the file to double-click, instead of showing SQLite's own words.

## Checking everything (#50)

`npm run check` compares every balance with its log, and every loan too: how much was lent, how much came back, how many instalments. So "paid, 0 left" can't be written into the file unnoticed.

It compares every time deposit with the money that filled it (#72): the amount, the days, and a rate that the bank really gave. The bank pays the interest from that one row, so a changed row would look right for ever. For the same reason it's checked again right before the interest is paid.

One mistake never hides the others: a number that is too big is reported with its account, and the check goes on (#72). Only a damaged file stops it, because then nothing in it can be believed.

It also looks at every exchange (did the customer get exactly what the rate gives?) and at every withdrawal (jammed means that the money came back, once and to the same account) (#68).
All of it reads the bank of one single moment. Otherwise a payment in between would look like a mistake.

## The bank's night (#74)

Once on every day the bank is open, it closes the day before, without anybody doing something: right after the start, or in the first minute after midnight.

1. It checks everything.
2. It writes down its own books (next chapter).
3. It puts a **seal** on all movements since the last night.
4. It makes the daily backup.

The staff see it on their first page. "Nothing happened" is a bad sign too: if the last night is from yesterday, or the backup is missing, the tile is orange.
Another process does the work, so nobody has to wait. With several servers only one closes the day.

**A night that doesn't work (#77)** says so on the first page. If the file is damaged, the bank writes nothing any more, but reading still works. It doesn't matter who finds it first: the night, a staff member or a customer who opens a page (#90).

**A mistake it found (#78)** stays until somebody writes down what it was. It never goes quiet by itself: before, the next good night hid the bad one. The same text is only one alarm, so a book that doesn't fit says by how much. Otherwise a second, bigger mistake would be silent (#89). Going back to a backup says how many open ones are only in the bank of before (#91).

**Is today really today? (#87)** A wrong clock is dangerous here: one year ahead, and every time deposit is paid and every rent is sent. So when the last closed day is more than 10 days ago, or in the future, the bank asks.
Until a staff member says yes with their password, nothing happens by date. Payments, cash and the backup go on. A holiday of 11 days costs one click.

**The page "Checks" (#84)** shows the days the bank closed, and also the days in between that nobody checked.

**The seal.** A seal is a fingerprint of all the lines and of the seal before. If somebody changes one old line, it doesn't fit any more, and the check says between which two nights.
This finds something the check can't: somebody changes an old deposit from 1.000 to 9.000 **and** the balance. All sums fit, but the seal doesn't.

Whoever can write into the file can also calculate new seals. That's why the check compares them with the seals in all daily backups it still has. Whoever changes those too, or changes something before the first night, isn't found.

## The bank's own books (#73)

Until now the bank only knew what every customer has. The books show the other side, for every currency on its own:

| | Example |
|---|---|
| the bank **has**: cash, and what customers still owe | 73.300 + 3.000 = 76.300 |
| the bank **owes**: all balances, and money on hold | 75.342 + 300 = 75.642 |
| the difference is **its own** | 658 |

Whoever counts cash can't see the books (#80): together with the safe they would tell what should be in a machine. The sums on the first page are hidden from them too (#89), because all balances minus all loans is almost the same number.

Then it calculates the same number a second time, from what it won and lost: interest from loans, interest it paid, exchanges, and cash that was missing at a count. If the two are different, somebody changed a balance or a loan by hand.

- **Nothing is saved for this.** It all comes from the logs, so it can't say something else than they do.
- **Lira and dollars are never added.** An exchange goes through two books: one gets the lira, the other gives the dollars. The last line shows everything in lira, at the rates of now.
- **The cash a new machine starts with isn't a win.** The first count finds it, and it has its own line.
- **Counting the machine of the crime below** makes 50.000 appear as a loss. That's what it really is: the bank owes them to a customer and never got them.

The bank's own money may go below zero. A real bank would have to close. This one only shows it.

## A crime to solve (#70)

The test bank is not honest. The boss set up a second ATM, and a friend "put in" 55.000 lira there. Only 5.000 of it are real. How to prove it, step by step, is in `README.md`.
This is why it shows so well what the bank can do and what it can't:

| Who looks | What they find | Why |
|---|---|---|
| the check | nothing | it compares numbers with numbers, and all of them fit together |
| the limit for deposits | an open investigation | 50.000 in 24 hours is unusual. It says "look here", not "this is a thief" |
| somebody who counts the cash | 50.000 are missing | the cash is the only thing that isn't in the computer |
| the boss, counting the own machine | refused | nobody checks their own work |

There is ordinary work in it too: a count with 200 lira missing, a withdrawal on hold after a power cut, a loan and a message that wait for an answer.

## All limits in one place

Every number is made up, and every one can be changed in its file. The tests know the old numbers, so some of them will complain. That's their job.

| Limit | Number | File in `src/` |
|---|---|---|
| wrong passwords from one address | 3, then 15 minutes of waiting | `login.mjs` |
| wrong passwords from new places | 30 in 24 hours | `login.mjs` |
| logins from one address | 20 a minute | `login.mjs` |
| a login ends | after 5 quiet minutes, or 8 hours | `guard.mjs` |
| money that leaves without the password | 1.000 in 24 hours, per currency | `approval.mjs` |
| receivers that don't exist | 10 wrong ones a minute | `transfer.mjs` |
| accounts of one customer | 10 | `open-account.mjs` |
| time deposits | 5 open ones, and 5 new ones in 24 hours | `term-deposits.mjs` |
| standing orders | 20 | `standing-orders.mjs` |
| asking for money | 10 in 24 hours, each ends after 14 days | `money-requests.mjs` |
| asking for a payment back | 30 days, once | `payment-returns.mjs` |
| "This wasn't me" | 90 days, 10 in 24 hours | `reports.mjs` |
| messages to the bank | 20 in 24 hours | `messages.mjs` |
| a statement | one year, 1.000 movements | `statement.mjs` |
| one deposit | 5.000 | `deposit.mjs` |
| an investigation opens | 20 deposits in 30 minutes, or 50.000 in 24 hours | `deposit.mjs` |
| what one ATM takes | 100.000 in 24 hours, per currency | `deposit.mjs` |
| "Please count" | after 7 days | `atm-count.mjs` |
| asking for a loan again after a "no" | 24 hours | `loans.mjs` |
| loans one staff member says yes to | 25.000 in 30 days | `loans.mjs` |
| no loan from whoever gave the password | 30 days | `password-reset.mjs` |
| check each other: "waiting for more than" | 7 days | `staff-checks.mjs` |
| the list "Coming up" | 31 days | `upcoming.mjs` |
| the bank asks which day it is | more than 10 days after the last closed one | `clock.mjs` |
| the night didn't work: try again | after 1 hour | `night.mjs` |
| no money leaves after a new password from the staff | 24 hours | `password-reset.mjs` |
| the bank sells for more than it buys | 1% to 5% | `exchange.mjs` |

---

# What the tests found

Some mistakes that attacking the bank brought to light. They are all fixed.

| Mistake | What could have happened |
|---|---|
| after a lost answer the page made a new receipt number | the same cash could be counted twice |
| "too many messages" after a lost answer made a new receipt number too | the same, one step later |
| the instruction for going back to a backup forgot SQLite's second file | the bank would not open any more |
| one staff member could add an ATM, invent deposits and close the investigation alone | money from nowhere, and the check said everything is fine |
| the first investigation of a customer hid everything that came after it | 95.000 more could be invented, and the boss who did it closed the investigation |
| going back to a backup opened a stolen ATM again | its old key would work again |
| a savings account could be closed before last month's interest was paid | the customer lost a month of interest |
| the interest read every movement an account ever had | with 60 000 movements everybody had to wait |
| a deposit with an old ATM key logged the customer out | the ATM looked broken |
| one staff member could give a customer a new password, borrow 25.000 in their name and say yes | the money was gone, and every number looked right |
| a typing mistake in an exchange rate couldn't be corrected once somebody had used it | 48 days with a wrong rate |
| two people counted the same cash, and both counts were saved | the second one said "too much" for ever |
| on a middle-sized screen "Log out" was cut off for the staff | somebody walks away without logging out |
| going back to a backup paid an order the customer had stopped, once its day had come | money left that nobody wanted to send |
| going back made a refused loan wait again | somebody else could say yes to it |
| nothing compared a time deposit with what was agreed | a changed rate paid 3.000.000 interest, and the check said 0 wrong |
| Escape while a count was being saved closed the window | "50.000 are missing" was never seen |
| three daily backups at the same moment | three backups instead of one, and older ones were deleted for them |
| one good night after a bad one made the warning disappear | nobody would have asked what was wrong |
| whoever counted the cash could read in the books what should be there | the count would prove nothing |
| the clock one year ahead for a minute paid every time deposit and sent every rent | and the check said 0 wrong |
| after "This wasn't me" the old password was enough to unfreeze everything | the thief just logs in again |
| a dishonest staff member waited 35 days and answered the report about their own theft | "it was made with your password", and it stays |
| all balances minus all loans, both on the first page, gave the cash in the ATM | the count would prove nothing, again |
| going back to a backup lost mistakes that nobody had answered yet | after the restore nothing said that they ever existed |
| the file broke after the day was closed | the page said "nothing was changed", and the next deposit was saved |
| a test tried to pay from a friend's account that was empty | it failed for the wrong reason, so it proved nothing |

The last one is a mistake in a test. That's why the newer rules are also taken out on purpose, one at a time: a test that can't fail is worth nothing.

# What the bank can't do

- **It's not made for the internet.** It only answers the computer it runs on.
- **Whoever can edit the database file can cheat.** A changed balance is noticed. A changed old line is noticed by its seal (#74), as long as the daily backups still know the old seals. A false new line, written today with everything that belongs to it, isn't.
- **A stolen ATM key** can still create up to 100.000 of each currency a day. It's found when somebody else counts the cash, not before.
- **A dishonest boss** can do more: add several machines, set the first exchange rate, say yes to big loans. The bank writes it all down, shows it to all the others and somebody else has to count. But a person has to look.
- **A staff member who adds up all balances by hand**, customer by customer, can still work out what should be in the ATMs. Every look is in the staff log.
- **Nobody counts the safe.** The bank knows what should be in it, but no command compares it with the real cash.
- **A wrong clock that is a few days ahead** can close a day too early. When that day really comes, it isn't checked again.
- **A count is only as honest as the person who counts.** Two people who cheat together aren't found.
- **The ID card** for a new password is checked by a person, not by the program.
- **The exchange rate can still be moved slowly**, a few percent a day. Over several weeks a dishonest staff member can help a friend win with it. Every change is in the staff log.
- **Money on hold** stays there until somebody looks into the machine and decides.
- **Being late with a loan** costs nothing extra.
- **The bank's own money can go below zero.** The books show it, but nothing stops.
- **Not tested:** a real phone, Safari, a real printer, and statements in real Excel.
