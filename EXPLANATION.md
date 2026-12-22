# Start here: the whole bank, step by step

This part explains how everything works together. The "rounds" after it explain single features: what I built, which rules I chose, and why.
You don't have to read them in order. If a word is new, look at the small dictionary at the end of this part.

**How to read it:** first this part (about 15 minutes). Then start the test bank, click on a feature, and read its round while you look at it.

## 1. How to start it

| I want to... | Double-click | Address | Login |
|---|---|---|---|
| try everything with made-up people | `test-bank.bat` | http://127.0.0.1:3001 | `ali` (customer) or `zeynep` (staff, boss), password `1234` |
| use my own bank | `start.bat` | http://127.0.0.1:3000 | your own logins |

The browser opens by itself. A black window stays open: that window **is** the bank. Close it, and the bank is closed.
Nothing is lost, all the money is in a file. When the tables of your bank are old, `start.bat` makes a backup first and then adds the new ones.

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
  And 30 wrong tries from new places together close the door for all new places (round fourteen).

## 6. Who may do what

| | Customer | Staff | Boss |
|---|---|---|---|
| see and move money | only their own | never. Staff can't have accounts | never |
| look at a customer's account | | yes, and **the look itself is written down** | the same |
| money on hold, investigations, messages, small loans | | yes | yes |
| big loans, companies for bills, reading what the staff did | | | yes |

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
| `tests/attack.test.mjs` | all the attacks. Their names read like a list of rules | you want to know if a rule is really tested |
| `README.md` | the short version: the rules, the messages, how to start | you search for something |

About 3700 lines are the server, 2300 the pages, and 4100 the tests. The tests are the biggest part, and that's normal for a bank.

## 8. How I know that it works

1. **Attacks.** Every rule has a test that tries to break it. It starts a small bank with made-up people, attacks it, and looks at the money afterwards. Your own bank is never used.
2. **Breaking my own rules.** A test that always says "fine" is worthless. So I take a rule out of a copy of the bank, on purpose, and look if a test notices.
   If none does, the test was too weak, and I make it stronger. I did this with 422 places.
3. **Looking at it.** Some mistakes no test can see, for example a black QR code on a dark page. So I also open the pages and click.

What this does **not** prove: that there are no mistakes left. Tests only find what somebody thought of. That's why your own testing is useful: you found the ATM problem, not me.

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
| case (#1 to #48) | one question we asked about the bank, like "what if somebody clicks twice?", and its answer |
| commit | a saved version of the project. You can always go back to it |

---

# What I built on 2026-12-22, how, and why this way

Two rounds: cases #20-#22 first, then #23-#25 after you said "add anything that is suitable for a normal bank app"
(they're at the end, under **Second round**). The numbers in the first part are from the first round.

Written by Claude. You were away, so I made the decisions myself. Every one can still be changed:
the list at the end shows the ones worth a look.

## The short version

| Case | What is new | Main reason |
|---|---|---|
| before | staff can choose their password; emptying the bank needs a typed `yes` | you lost a password, and the bank was emptied by a wrong double-click |
| #20 | overview with a chart, statements, people you sent to before, closing an account, overview for the staff | a bank page should answer "how much do I have and where did it go" at once |
| #21 | change the password, see and log out other devices | it was on your "later" list, and it's the first thing you need when somebody knows your password |
| #22 | phone version, installable as an app | you asked for the mobile app |

127 attacks, all of them fail. I broke 29 of the new rules on purpose, one at a time. The tests noticed 28.
The missing one (the order of the newest movements) got a check, and now that's noticed too.
**The tables didn't change**, so you don't have to empty your bank.

## The phone app: why not a "real" app?

| Way | Good | Bad |
|---|---|---|
| Android/iPhone app (Kotlin, Swift) | feels the most native | two more languages, two more programs, app stores, and every rule built again |
| React Native / Flutter | one program for both phones | a huge install (you only approved Express), and still a second app |
| **The same pages, fitting themselves to the phone (chosen)** | one program, one set of rules; new pages are on the phone at once | needs a browser underneath |

A second app is a second place where a mistake with money can hide. With one set of pages, a fix is a fix everywhere.

What changes below 760 pixels of width:

- **The menu moves to the bottom**, where the thumb is.
- **A table row becomes a small card.** Six columns don't fit on a phone, and scrolling sideways is annoying.
- **Buttons are bigger**, because a finger is less exact than a mouse. Text in fields is 16 pixels, or an iPhone zooms in.
- **The back button works.** Each page has its own address (`#/send`), so "back" goes to the page before.

`app.webmanifest` holds the name and icon, so Chrome and Edge can install it with its own window.

**What it can't do yet: run on your real phone.** The bank only answers this computer (`127.0.0.1`), because messages
aren't encrypted. If I opened it to the Wi-Fi, anybody in the same cafe could read passwords. That's your decision,
and HTTPS has to come first. On the PC: make the window narrow, or press F12 and then Ctrl+Shift+M.

I also left out **offline mode**. It would keep a copy of the pages, maybe old ones, and an old balance is worse than none.

## Case #20: overview, statements, closing

**What counts as "in" and "out"?**

| What happened to Ali | In | Out | Why |
|---|---|---|---|
| deposit 1000 | 1000 | | |
| 400 to his own second account | | | he isn't richer or poorer |
| 100 to Ayşe | | 100 | |
| the ATM jammed on 20 | | | he never got the cash |
| 30 on hold | | 30 | it already left the balance (golden rule 8) |

- **The chart is drawn by our own code**, about 100 lines. A chart library is easier, but it's somebody else's code inside a bank page.
- **Blue and orange, not green and red.** About 1 in 12 men can't tell red from green well. I checked the two colors with a program.
- **One currency at a time.** 100 lira and 100 dollars must not be bars of the same height.

**Statements** must add up: start + in − out = end. If they don't, you get an error, not a wrong statement. Above 1000
rows the bank says "choose fewer days", because a statement with rows quietly missing looks complete.
The Excel file uses `;` and decimal commas, as Turkish Excel expects. Text that starts with `=` is made harmless,
because Excel would run it as a formula.

**People you sent to before** shows only accounts *you* sent to. Somebody who sent money to *you* isn't in the list,
because then you would learn their account number.

**Closing an account** works only at 0,00 and with nothing on hold. Otherwise a jammed ATM would give money back into a closed account.

**The staff's overview** starts with what is waiting for them. The ATM list shows cash in and out per machine.
It isn't what is *inside* the machine, because the bank doesn't know how much was in it at the start.

## Case #21: "somebody knows my password"

1. **The old password is needed.** Otherwise a thief at an open page could change it and lock Ali out. 3 wrong ones log that page out.
2. **Every other device is logged out.** Otherwise the thief just stays logged in.
3. **A login that is on its way at that moment is refused.** The check of the old password takes a moment. If the change
   lands exactly in between, the old password would still open a door. The bank now compares again when it opens the login.

The device list shows only the time, not "Chrome in Ankara", because the bank doesn't save that. Saving it would need
new tables (= emptying your bank), and it's one more private thing to protect.

## Mistakes and holes I found on the way

- **An old mistake of mine on the website:** if the bank's answer got lost (connection gone for a second), the page made
  a new receipt number. Pressing "Deposit" again could then count the same cash twice. Now it repeats the same number.
- **Money on hold was shown without its currency.** The staff saw "200,00" and had to guess: lira or dollar?
- **I wrote one line with wrong quotes** and the server didn't start. The tests showed it at once.
- **The first phone cards were too tall**, five lines for one movement. Now it's three.

Two more small things: before sending money you see from, to and amount once more. And after 5 quiet minutes the page
leaves by itself, so no balance stays on the screen.

## How I worked

1. Server first, pages second. The rules must hold even if somebody never opens our page.
2. Attacks for every new rule, then breaking each rule on purpose.
3. Every page looked at in a browser, at PC and phone size, with a made-up bank. Your real `bank.db` was not touched.
4. Commits only on this computer. Nothing was pushed to GitHub.

**Not tested:** a real phone, Safari, printing on paper, opening the statement in real Excel, and the install button itself.

## Decisions you may want to change

| I chose | It could also be |
|---|---|
| the confirm box before every transfer | only for big amounts |
| closed accounts still count for the limit of 10 | closing one makes room for a new one |
| a statement is at most 1 year and 1000 rows | more |
| changing the password logs out all other devices | ask first |
| a forgotten password can't be reset | the staff resets it after seeing an ID card |

---

# Second round: cases #23-#25

| Case | What is new | Main reason |
|---|---|---|
| #23 | your bank gets new tables **without being emptied**, and `npm run backup` | every new feature used to cost you all your customers |
| #24 | notes on transfers, names for accounts, notifications with a bell | "150,00 from Ayşe" means little without "rent" |
| #25 | standing orders: the same transfer every month | the most normal thing a bank does by itself |

141 attacks now. I broke 30 more rules on purpose; 29 were noticed at once. The missing one was "look again before
paying a standing order". Without it, two servers could pay the same rent twice. Now 4 servers are made to collide, and it's noticed.

## Case #23: upgrade, don't empty

What `start.bat` does with an older bank:

1. a backup into `db/backups`, and it checks that the backup can be opened
2. the new tables, as **one** change: everything or nothing
3. it compares every user, account and movement with before. One difference = everything goes back

**Why only new tables?** I could have added a column "note" to `transfers`. But that touches the table with the money.
A new table next to it can't break the old one. The price: one more `JOIN` when reading.

## Case #24: notes, names, notifications

- **A note can't be changed later**, like the rest of the log. Otherwise "loan" could become "gift" after a month.
- **Invisible characters are refused.** Some of them turn text around on the screen, so 001 could look like 100.
- **You hear about:** money from others, money back from a jammed ATM, a changed password, 3 wrong passwords, standing orders.
  You don't hear about your own transfers, because you just made them.
- **The bell doesn't check every few seconds.** Every message keeps the login alive, so the "5 quiet minutes" would never come.

## Case #25: standing orders

| Situation | What the bank does | Why |
|---|---|---|
| making one | always asks for the password | later nobody is at the screen to say yes |
| day 31 in February | pays on the last day | skipping the rent in February would be worse |
| not enough money | tries on 3 days, tells you each time, then skips the month | your salary may come a day later |
| the PC was off for 3 months | pays **once** | three rents on one morning could empty the account |
| the receiver's account is closed | stops the order and tells you | it would fail forever |

They're paid only while the bank is running. A real bank never sleeps, your PC does.

## What I left out on purpose

- **HTTPS and your real phone.** It would let other devices reach the bank. That's a clear yes or no from you, not something I decide.
- **Exchanging currencies.** It needs real rates from the internet, so the bank would have to trust another website.
- **Cards and interest.** Both need rules from you first (which rate? who pays?). Good next cases for the mystery game.

## Decisions you may want to change

| I chose | It could also be |
|---|---|
| an order is tried on 3 days | only once, or a whole week |
| late months are not paid | every missed month is paid |
| at most 20 standing orders | more or fewer |
| the newest 30 notifications are shown | all of them, page by page |

## Mistakes I found when I read it all again

| Mistake | What could happen | Now |
|---|---|---|
| the ATM page made a new receipt number when you left it and came back | the answer gets lost, you look at your accounts, try again: the same cash counts twice | the number stays until the bank answers. Reloading the whole page still forgets it, so look at your balance first |
| a note with two spaces was refused | "at most 60 letters" for a short note, which makes no sense | two spaces become one |
| `npm run backup` needed a newer Node.js than the bank itself | on an older one it did nothing and didn't say so | it works on every version the bank accepts |

The first one is only in the page, so the automatic tests don't see it. I tried it by hand in the browser.

---

# Third round: cases #26-#28

You said: add anything, we can delete or change it later. So each of these has its own table and can be taken out again.

| Case | What is new | Where |
|---|---|---|
| #26 | freeze an account | Accounts → Freeze |
| #27 | ask somebody for money | Send money → Money requests |
| #28 | savings goals with a bar | Accounts → Goal, shown on the Overview |

151 attacks now. I broke 33 more rules on purpose, and 2 weren't noticed at first: a request to a closed account, and an upgrade that
changes old data. Both protections worked, but no test looked at them. Now there is one for each.

## Case #26: freeze an account

- **Freezing needs no password, unfreezing does.** If your phone is gone, every second counts. A thief who freezes your account only helps you.
- **Nothing leaves:** no transfer, no ATM, no standing order, no paid request. Also not to your own other account, or a thief would just use that one.
- **Money still comes in,** so your salary isn't sent back.
- You get a notification when it's unfrozen, in case it wasn't you.

## Case #27: ask for money

The dangerous part: asking is free. For a transfer you need money, but anybody could *ask* accounts 1, 2, 3... and learn which exist.
So a wrong number gets **exactly the same answer** as a right one, and it also stays "Waiting" in your list. The price: if you type a wrong number, the bank can't tell you.

| Rule | Why |
|---|---|
| 10 requests in 24 hours, one open request per account | nobody can flood you |
| it ends after 14 days | an old, forgotten request shouldn't be paid by accident |
| paying follows every transfer rule | password above 1000, frozen accounts, the balance on the screen |
| the page says "only pay people you know" | tricking people with requests is a real kind of theft |

## Case #28: savings goals

Only a number next to the balance. The money isn't locked and never moves by itself. The bar says 100% only when all of it is really there: 99,9% shows as 99%.

## The upgrade

The notifications table had a fixed list of types, so I had to make it again and copy everything over. That was my mistake in the second round:
now it takes any type. The upgrade compares **every** old table before and after, not only the ones with money.

## Decisions you may want to change

| I chose | It could also be |
|---|---|
| a wrong number is never told | tell it, but then account numbers can be tried out |
| 10 requests a day, 14 days | more, fewer, longer |
| a frozen account blocks standing orders too | let the rent through |
| the staff only sees "Frozen" | the staff can freeze an account too |

---

# Fourth round: cases #29-#31

You said: keep all of them and continue.

| Case | What is new | Where |
|---|---|---|
| #29 | your own daily limit | Accounts → My daily limit |
| #30 | spending by category, month by month | Overview, and the Category in the history |
| #31 | a new password from the staff, when a customer forgot theirs | log in as staff → Accounts → New password |

157 attacks now. I broke 33 more rules on purpose, and one wasn't noticed: a stranger changing the category of somebody else's
transfer. The bank refused it, but no test tried it. Now one does.

## Case #29: your own daily limit

- **Every way out counts together:** transfers, cash, requests, standing orders, from all your accounts. Otherwise a thief would just use the next way.
- **Money between your own accounts doesn't count**, and a jammed ATM gives the room back.
- **Lower works at once, higher needs the password.** Making it safer should be easy, making it less safe should not.

## Case #30: where the money went

- You choose a category when you send, or later in the history. **The bank remembers it per receiver**, so the rent is "Home" every month without a click.
- Cash is its own category. The bank can't know what you bought with it.
- **Only you see it.** The receiver never learns that you called them "Fun".
- All bars have the same color, because the length already says everything.

## Case #31: a forgotten password

The dangerous part here isn't the customer. It's the **staff**: whoever can give a new password can open the account. So:

| Rule | Why |
|---|---|
| the staff member types their own password | an open staff page that nobody is watching is not enough |
| the new password only opens the page for choosing an own one | after that the staff doesn't know it any more |
| it works for 24 hours | a paper in a bag shouldn't open an account next month |
| no money leaves for 24 hours, and no new standing order | the real customer has a day to notice and come to the bank |
| their name stays in a log that can't be deleted, and the customer is told | nobody can do it secretly |
| standing orders from before still pay | the rent was approved long ago |

What it can't do: check the ID card. That's the job of the person at the desk.

## Decisions you may want to change

| I chose | It could also be |
|---|---|
| raising the limit works at once with the password | only after 24 hours, like some real banks |
| 7 categories | your own names |
| 24 hours without money after a new password | shorter, or only above an amount |
| one staff member is enough for a new password | two people have to agree |

---

# Fifth round: case #32, savings with interest

You said: you choose the rate and build it. **TRY 20%, USD 2%, EUR 1% a year.** Prices in lira rise much faster than in dollars or euros,
so a lira account needs a higher rate. They're my numbers for this game, not the rates of a real bank. All three are in one line in `src/savings.mjs`.

Example: 10.000 ₺ for all of October = 10.000 x 20% x 31 / 365 = **169,86 ₺**.

| Rule | Why |
|---|---|
| every day counts with its **lowest** balance | otherwise you borrow 50.000 ₺ at 23:59, give it back at 00:01, and get interest for a whole day |
| paid once a month, for the month before | the bank can only count days that are over |
| rounded down | the bank never pays a kuruş too much, and never half a kuruş |
| one savings account per currency | one place to look, and nobody opens ten |
| money goes out only to your own accounts | savings are the biggest sum, so a thief needs one more step |

**The third log.** Until now money came from an ATM or from another customer. Interest comes from the bank itself, so it fits neither log.
I made a new one instead of calling it a "deposit", because then the bank could never say how much it gave away. The staff sees that sum on the Overview.

**If your PC was off on the 1st:** nothing is lost. The interest is worked out from the log, so the bank can still count October in January.

**Whole numbers only.** A big balance x 2000 doesn't fit into a normal JavaScript number any more, it would silently get wrong at the end.
So this one sum uses BigInt, which has no limit.

**Tests:** 161 attacks now. I broke 26 interest rules on purpose. 6 weren't noticed: 3 of them change nothing (a second check behind them
catches it, or the money comes a minute later), and 3 were gaps in my tests: midnight on our clock instead of UTC, a huge sum that is
1 kuruş wrong with normal numbers, and interest in the chart. The bank did all three right, and now tests watch them.

## Decisions you may want to change

| I chose | It could also be |
|---|---|
| 20% / 2% / 1% | any other rate |
| closing the account in the middle of a month loses that month's interest (the page says so first) | pay it for the days until then |
| no tax on the interest | real banks in Turkey take some of it for the state |

---

# Sixth round: cases #33 and #34, while you were in class

## #33 Exchange lira, dollars and euros

The staff sets two rates on its Overview: what the bank **pays** for a dollar and what it **wants** for one. For example 42,10 and 42,90.
Customers exchange between their own accounts on the Accounts page.

| Rule | Why |
|---|---|
| the bank always sells for more than it buys | otherwise you exchange in circles and win every time |
| always rounded down | otherwise a thousand tiny exchanges win a thousand kuruş |
| you get the rate you saw, or an error | the staff can change it while you read the screen |
| always with the password | "1000 without a password" counts per currency. A thief could take 1000 lira, exchange the rest and take 1000 dollars too |
| a rate that somebody used can move at most 20% in 24 hours | a typing mistake (4,21 instead of 42,1), or a dishonest staff member with a friend, would empty the bank |

**Why no rates from the internet?** The bank would need another company's website, and would stop or be wrong whenever that one is.
You also said nothing leaves localhost.

**Where do the dollars come from?** Nowhere. A real bank has its own pile of dollars, this one acts as if it always had enough.
It has its own log, the fourth one, so the check of every account still works.

## #34 Messages with the bank

A customer writes at the bottom of the notifications page (the bell). The staff has a Messages page, and who waits longest is at the top.

| Rule | Why |
|---|---|
| at most 20 messages in 24 hours per customer | nobody can bury the staff |
| an answer only works if the staff saw the newest message | two colleagues don't both answer, and nobody answers an old question |
| the customer sees "Ledger Bank", colleagues see the name | customers don't need to know who works here |
| messages are never changed or deleted | later nobody can say "I never wrote that" |

**Tests:** 168 attacks now. I broke 35 of the new rules on purpose. 3 weren't really noticed: rounding up from dollars to lira, a huge sum
with normal numbers, and dollars to euros directly. The bank did all three right, and now tests watch them.

## Decisions you may want to change

| I chose | It could also be |
|---|---|
| dollars to euros only through lira | directly, with a third rate |
| exchanging doesn't count for the daily limit | count it: but the money stays yours |
| 20% in 24 hours | any other number |
| messages can't have pictures or files | allow them, but files are a common way to attack a bank |

---

# Seventh round: cases #35 and #36

## #35 Loans

A customer asks on the new Loans page, the staff says yes or no, and the bank takes the money back every month by itself.
**3% interest a month, 1.000 to 100.000 ₺, for 3, 6, 12 or 24 months.** My numbers for this game, all in one line in `src/loans.mjs`.

Example: 10.000 ₺ for 12 months = 1.004,62 ₺ every month, 12.055,38 ₺ together.

| Rule | Why |
|---|---|
| a loan costs more than savings earn (3% a month against 20% a year) | otherwise you borrow 100.000 ₺, put it into savings, and the bank pays you for it |
| the staff decides, with their own password, and their name stays with the loan | this is the only place where somebody gets a lot of money that isn't theirs |
| asking needs the customer's password | a thief with the phone shouldn't borrow in your name |
| one loan at a time, and 24 hours of waiting after a no | nobody borrows from the bank to pay the bank, and the staff isn't asked every minute |
| interest only on what is still owed | that's why every payment brings the debt down a bit faster than the one before |
| not enough money: nothing is taken, you're told once, and the bank tries again every minute | a balance never goes below zero |
| paying back early costs only this month's interest | it's fair, and the bank still earns something |
| the account can't close while it pays a loan | otherwise you take the money and close the door |

**How is the monthly sum found?** There is a school formula for it, but it uses numbers with commas, and those get wrong at the end.
The bank simply tries: it plays all the months with a sum, and looks for the smallest one that is enough. So it's exact to the kuruş.

**The fifth log.** Like interest and exchanges, loans have their own. The debt is checked against it before every payment, exactly like a balance.
If somebody changes the debt inside the database, the bank stops taking money and writes an error.

## #36 Pay on a later day

On the Send money page, "When" has a third choice now: once, on a later day. For a bill that is due on the 5th, for example.
It's a standing order that stops after one payment, so it got all the old rules for free: password, notifications, and 3 days of trying.

**Tests:** 176 attacks now. I broke 39 of the new rules on purpose. One wasn't noticed: a payment planned more than a month away
could have left a month too early, and no test looked. The bank did it right, and now a test watches it.

## Decisions you may want to change

| I chose | It could also be |
|---|---|
| 3% a month, up to 100.000 ₺ | any other numbers |
| being late costs nothing extra | a fee, or more interest. Real banks do both |
| a frozen account doesn't pay its loan | take it anyway: but the page promises that nothing leaves a frozen account |
| only the staff says yes | small loans automatically, for customers who paid one back before |

---

# Eighth round: cases #37 and #38

## #37 What the staff did

I looked at every button the staff has and asked: does the bank know who pressed it? For money on hold, investigations and ATMs
the answer was **no**. Somebody could say "the machine jammed", a friend gets the money back, and nobody could find out who did it.

Now there is one list for everything, at the bottom of the staff's Overview: who, what, which customer, when.

| Rule | Why |
|---|---|
| the line is saved together with the action, or neither of them | otherwise a power cut leaves an action without a name |
| **looking** at a customer's history is saved too | a staff member could be curious what a neighbour earns. Real banks watch this |
| if the look can't be saved, the history isn't shown | otherwise a full disk would be a way to look in secret |
| looking again within an hour is one line | turning pages isn't a new look, and the list stays short enough to read |
| the text of a message isn't copied into it | it's already saved once, and private things shouldn't lie around twice |
| commands like `npm run atm` say "On the server" | they have no login, so the bank can't know the name |

The list starts with this upgrade. What the staff did before isn't in it.

## #38 Find a movement

On the customer's Overview: by name or note, day, amount, money in or out, in all accounts at once.

| Rule | Why |
|---|---|
| "isil", "ISIL" and "Işıl" find the same | most programs get the Turkish ı and İ wrong |
| only my own accounts, and only names I could already see | a search must not become a way to find other people |
| the newest 50 that fit, and it says when there are more | you should never think that you saw everything when you didn't |
| at most 5000 movements of each account are looked at, and it says so | one person with a huge account must not keep everybody else waiting |

**Tests:** 181 attacks now. I broke 37 of the new rules on purpose, and all 37 were noticed.

## Decisions you may want to change

| I chose | It could also be |
|---|---|
| every staff member can read the whole staff log | only a boss. Built in the ninth round |
| customers don't see who looked at their account | show it to them, some banks do |
| looking at the list of accounts (with balances) isn't saved, only opening a history | save every search too, but then the list gets very long |

---

# Ninth round: my own mistakes, and case #39

## Three mistakes I found in today's work

I built seven things quickly, so I read them again before adding more.

| Mistake | What could happen | Now |
|---|---|---|
| the interest read **every** movement a savings account ever had | with 60 000 movements the Accounts page took 44 ms instead of 4, and everybody else waits meanwhile | it reads back only to the start of the month |
| a savings account could be closed when last month's interest wasn't paid yet | in the first minute of a month, or after the bank was off, **the customer lost a whole month of interest** | closing says "try again in a few minutes" |
| loan payments weren't in "Where the money went" | the biggest payment of the month was missing in the chart | they have their own line |

## #39 A boss

| Rule | Why |
|---|---|
| only a boss reads the staff log | it shows what colleagues do |
| only a boss says yes to a loan above 25.000 lira | one person alone shouldn't give away 100.000. Anybody may say no, that can't cost the bank money |
| a boss is only made on the server (`npm run staff boss zeynep`) | otherwise a stolen staff login could make itself a boss |
| it ends at once, without logging out | it's looked up again with every message |
| no boss yet = everything works like before | the upgrade must not lock you out of your own bank |
| when the last boss leaves, it does **not** go back to "everybody may" | otherwise getting rid of the boss would be a way to get more rights |

**Tests:** 187 attacks now. I broke 23 of the new rules on purpose, and all 23 were noticed.

## Decisions you may want to change

| I chose | It could also be |
|---|---|
| 25.000 lira | any other amount, it's one number in `src/loans.mjs` |
| new passwords, exchange rates and ATMs: every staff member | only a boss |
| a boss may decide a big loan alone | two people have to say yes |

---

# Tenth round: what you found while testing

## The ATM didn't work

Three problems, all mine:

| Problem | Now |
|---|---|
| "Make this computer this ATM" was shown only once, right after adding the ATM. Missed it = that ATM could never be used | every open ATM has a button **Use this computer** |
| the browser kept the key of an ATM from before the bank was emptied, and still said "this computer is ATM 1" | the page asks the bank first if the key is still good |
| a deposit with such an old key **logged the customer out** | the customer stays logged in and reads what's wrong |

The bank only saves a fingerprint of the key, so it can't show the old key again. The button makes a **new** key, and the old one
stops at once. So there are never two computers that are the same ATM. It's also saved in the list of what the staff did.

## One login for everybody

| Rule | Why |
|---|---|
| the bank looks in its own table who is staff | if the page could say "I am staff", a thief would just say it |
| every staff page checks it again, not only the login | somebody could open the staff page's address directly |
| a wrong password gets the same answer for customers, staff and names that don't exist | otherwise a thief could find out who works at the bank |
| 3 wrong tries lock staff logins too | they can do more, so they need it even more |

**Tests:** 188 attacks now. I broke 11 of these rules on purpose, and all 11 were noticed.

---

# Eleventh round: cases #40 to #43

## #40 A test bank

Double-click `test-bank.bat`. It opens a **second** bank with made-up people, past movements, a question and a loan that waits for an answer.
Every password is `1234`.

| Rule | Why |
|---|---|
| its own file (`db/test`) and its own address (port 3001) | nothing you try there can touch your real bank, and both can be open together |
| the login page says "TEST bank" | so nobody mixes them up |
| a bank with people in it is never filled | even if somebody points the tool at the real bank by mistake |
| the easy password is only for the made-up people | somebody who joins the test bank still needs a good one |

## #41 Budgets

"At most 2.000 lira for food every month", under "Where the money went".

It **never stops a payment**, it only tells you once when you go over it. Standing at the till without money because of your own plan would be
worse. If you want something that really stops money, that's the daily limit. Budgets are in lira only.

## #42 Receipts

A button next to every payment to somebody else. Only the sender gets one, and it can be printed or saved as a PDF.

## #43 Everything about one customer

A staff member had to look at four pages to understand one customer. Now the **Customer** button shows accounts, loans, a locked login,
an unanswered question and an open investigation together. Opening it is saved in the list of what the staff did.

## What I did not build, and why

I wanted to show customers when the bank looked at their account. But then somebody under investigation would notice it, and your rule is that they
aren't told. So I left it out.

**Tests:** 194 attacks now. I broke 27 of the new rules on purpose. The first time 6 weren't noticed, and one only by luck: the code was right, but
my tests were too weak. I made them stronger, and now all 27 are noticed.

## Decisions you may want to change

| I chose | It could also be |
|---|---|
| a message only when the budget is passed | also at 80% |
| budgets are the same every month | another one for each month |
| every staff member sees the customer page | only a boss |

---

# Twelfth round: cases #44 and #45

First I read the files that move money again and looked for mistakes, like the last times. This time I found none.

## #44 Time deposits

You lock lira for 3, 6 or 12 months and earn more than on a savings account (24, 27 or 30% a year, savings give 20%).

| Rule | Why |
|---|---|
| nothing goes in or out before the last day | that's the deal: the bank pays more because it knows the money stays |
| ended early: all the money back, but no interest | you can always reach your money in an emergency, but it has a price |
| ending it early needs the password | somebody with your open phone could destroy months of interest |
| opening it needs no password | the money stays yours, so a thief wins nothing |
| the bank pays by itself on the last day, once | also when it was closed that day, and with 3 servers at the same time |
| the interest is less than a loan costs (36%) | or people would borrow money just to put it here |
| at most 5 open, at least 1000 lira | every deposit is a new account inside the bank |

**How it works inside:** a time deposit is its own locked account. The money goes in with a normal transfer and comes back with a normal transfer.
So it is in the same logs as everything else, and "does every balance match its log?" checks it too, without anything new.

## #45 Paying bills

On "Send money": choose the company, type your customer number, pay.

| Rule | Why |
|---|---|
| only a boss puts a company on the list, with the password | every customer trusts that list. A fake "Ankara Elektrik" would be the best trick for a thief |
| anybody of the staff can take one off | that only makes things safer, and it should be fast |
| the customer number must have the right length | one missing digit, and you pay somebody else's bill |
| the 1000 without a password and your daily limit count here too | or bills would be a way around them |

A company is a normal customer. It sees the payments in its history, with the customer number as the note.

**Tests:** 201 attacks now. I broke 49 of the new rules on purpose. 6 weren't noticed the first time. One was a weak test: it tried to pay a bill
from a friend's account, but that account was empty, so it failed for the wrong reason. It's stronger now. One more got a clearer test. The other four have two
locks each, so breaking one alone changes nothing. For "not before the last day" I broke both locks together, and then the test notices.

## What it can't do

- The bank checks how **long** a customer number is, not if it really exists. Only the company knows that.
- A bill can't be paid by itself every month yet. (Now it can: round fourteen.)

## Decisions you may want to change

| I chose | It could also be |
|---|---|
| 24, 27 and 30% | any other rates: they are at the top of `src/term-deposits.mjs` |
| lira only | dollars and euros too, with less interest |
| on the last day the money comes back | it is locked again by itself until you say stop |

---

# Thirteenth round: case #46, the bank on a real phone

**Switched off for now.** `phone-test-bank.bat` only says so and opens nothing. To use it again, change `PHONES=off` to `PHONES=on` in that file.

Double-click `phone-test-bank.bat`. The PC shows two QR codes. The first one sets up the phone (once), the second one opens the bank.

| Rule | Why |
|---|---|
| its own start file, and only the test bank | your own bank stays closed, like you said |
| it asks "is this your own Wi-Fi at home?" first | everybody on the Wi-Fi can open the login page. No answer is a no |
| everything is encrypted (HTTPS) | on a Wi-Fi other people could read your password |
| customers only, no staff and no ATM | a stolen staff password is worth nothing from a phone, and cash is only at the machine |
| the phone must trust a certificate once | that's how it knows it talks to your bank and not to somebody pretending |
| the key that signed the certificate is thrown away | whoever has it could make a false website that your phone believes |
| the same certificate for the whole home network, about 2 years | the router may give the PC a new number tomorrow, and you don't want to set up the phone again |

**How it works inside:** the bank has two doors now. The old one only answers this PC. The new one opens only when it's asked for, and
both lead to the same bank with the same rules. A third tiny page gives the phone the certificate. It knows nothing about the bank.
The QR codes and the certificate are made by our own code, so nothing new had to be installed.

**Tests:** 208 attacks now. I broke 25 of the new rules on purpose. One wasn't noticed: the certificate has two locks against signing others, and the test
only looked at one. It looks at both now. The QR codes were compared with a well-known program (72 codes, all the same). Looking at the page
found a mistake no test could see: the codes were black on dark blue. Not tried: a real phone.

## What it can't do

- The PC must be on, and the phone on the same Wi-Fi. Outside your home it doesn't work.
- The first step (getting the certificate) isn't encrypted, it can't be. Whoever is careful compares the fingerprint on the PC with the one on the phone.
- The phone keeps trusting the certificate until you delete it in its settings.

---

# Fourteenth round: cases #47 and #48

## #47 The same bill every month

On "Send money", at "Pay a bill": When → "Every month, the same amount". It's good for things that always cost the same, like internet.
The bank can't know how much your electricity costs next month, so for that you still pay each bill yourself.

| Rule | Why |
|---|---|
| always with the password, also for 10 ₺ | later nobody is at the screen to say yes |
| the company is checked again on **every** payment day | a boss may have taken it off the list, because something was wrong with it. Then your money must not go there any more |
| it also stops if the company now has longer or shorter customer numbers | your old number would be somebody else's, or nobody's |
| when it stops, you're told | or you think your internet is paid |
| it's a standing order inside | so it got the old rules for free: 3 days of trying, once a month, two servers never pay twice |

## #48 Guessing a password from many places

Case #16 stops somebody after 3 wrong passwords, but only at **their address**. Somebody with 100 addresses had 300 tries every 15 minutes.

| Rule | Why |
|---|---|
| wrong tries from places where you **never logged in before** count together | one thief with many addresses is still one thief |
| after 30 in 24 hours no new place gets in, not even with the right password | the thief may have found it by now |
| places you logged in from before always work | otherwise anybody who knows your username could lock you out |
| a right login doesn't count, and your own mistakes at home don't either | only strangers fill this counter |
| you get a notification, and the staff sees it on your page | you can choose a better password |
| a new password from the staff opens the door again | the guesses were about the old one |

**The price:** if somebody attacks your name today, you can't log in from a **new** phone for up to 24 hours, only from the old places. I think that's fair,
because the other way is a thief who can guess forever.

On your PC you see little of this: everything comes from the same address, `127.0.0.1`. It matters the day other devices can reach the bank.

**Tests:** 212 attacks now. I broke 25 of the new rules on purpose, and all 25 were noticed.

## Decisions you may want to change

| I chose | It could also be |
|---|---|
| 30 wrong tries, 24 hours | fewer is safer, but then a stranger blocks new phones faster |
| a monthly bill always has the same amount | the company sends the amount, and you only say yes. That's a bigger thing: companies would need their own page |
