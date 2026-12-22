# What I built on 2026-12-22, how, and why this way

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
