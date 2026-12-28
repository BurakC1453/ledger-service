import { strangeText } from './strange-text.mjs';
import express from 'express';
import { join } from 'node:path';
import { accountHistory } from './account-history.mjs';
import { approve } from './approval.mjs';
import { addAtm, checkAtm, closeAtm, findRepeat, newAtmKey } from './atm.mjs';
import { countAtm } from './atm-count.mjs';
import { closedDays } from './bank-days.mjs';
import { BankError } from './bank-error.mjs';
import { DAMAGED, isDamaged } from './damaged.mjs';
import { checkBoss } from './boss.mjs';
import { addCompany, endCompany, listCompanies, payBill, staffCompanies } from './bills.mjs';
import { listBudgets, setBudget } from './budgets.mjs';
import { answerAlarm, listAlarms } from './alarms.mjs';
import { customerPage } from './customer-page.mjs';
import { transferReceipt } from './transfer-receipt.mjs';
import { checkAllAccounts } from './check-all.mjs';
import { sayDayIsRight, strangeDay } from './clock.mjs';
import { closeAccount } from './close-account.mjs';
import { createUser } from './create-user.mjs';
import { listLimits, setLimit } from './daily-limit.mjs';
import { db } from './db.mjs';
import { closeInvestigation, deposit, openInvestigations, wasCounted } from './deposit.mjs';
import { exchange, listExchangeRates, setRate, stopExchange } from './exchange.mjs';
import { freeze, unfreeze } from './freeze.mjs';
import { checkOwner, checkSession, endAllSessions, endSession, findSession, startSession } from './guard.mjs';
import { floodLimit, readLimit } from './limits.mjs';
import { askLoan, cancelLoan, decideLoan, listLoans, payLoans, payOff, plan, staffLoans } from './loans.mjs';
import { limitTries, login } from './login.mjs';
import { answer, conversation, conversations, writeToBank } from './messages.mjs';
import { askBack } from './payment-returns.mjs';
import { answerReport, listReports, report } from './reports.mjs';
import { askForMoney, cancelRequest, listRequests, payRequest, refuseRequest } from './money-requests.mjs';
import { markSeen, notifications } from './notifications.mjs';
import { nameAccount, openAccount, setGoal } from './open-account.mjs';
import { overview, recipients, staffOverview, bankBooks } from './overview.mjs';
import { fileIsDamaged, startNight } from './night.mjs';
import { checkStaffWork, staffChecks } from './staff-checks.mjs';
import { upcoming } from './upcoming.mjs';
import { listResets, resetPassword } from './password-reset.mjs';
import { RATES, payInterest, savingsOf } from './savings.mjs';
import { changePassword, endOtherSessions, me } from './security.mjs';
import { countBag, safeNow } from './safe.mjs';
import { search } from './search.mjs';
import { logLook, staffLog } from './staff-log.mjs';
import { accountOwner, findAccounts, listAtms, numberFrom } from './staff.mjs';
import { changeCategory, spending } from './spending.mjs';
import { addBillOrder, addOrder, listOrders, payOrders, stopOrder } from './standing-orders.mjs';
import { statement } from './statement.mjs';
import { TEST_BANK_MARK } from './test-mark.mjs';
import { TERMS, breakTerm, isTerm, listTerms, openTerm, payTerms, planTerm } from './term-deposits.mjs';
import { transfer } from './transfer.mjs';
import { customersOnly, openWifi, overWifi, phoneInfo, wifiHost } from './wifi.mjs';
import { withdraw } from './withdraw.mjs';
import { atmResult, comingOut, finishWithdrawal, waitingWithdrawals } from './withdrawal-result.mjs';

const PORT = readLimit('PORT', 3000);
const ORDER_SECONDS = readLimit('ORDER_SECONDS', 60); // how often standing orders are looked at
const OUR_NAMES = ['127.0.0.1', 'localhost'];
// Only made-up people may ever be on the Wi-Fi. Stop here, before any door opens
if (process.env.WIFI === '1' && process.env.TEST_BANK !== '1') {
  console.error('Only the test bank may be on the Wi-Fi: set TEST_BANK=1 (phone-test-bank.bat does), or leave WIFI off.');
  process.exit(1);
}
// The bank that is open has to say it itself, too
if (process.env.WIFI === '1' && db.prepare('PRAGMA application_id').get().application_id !== TEST_BANK_MARK) {
  console.error('Only the test bank may be on the Wi-Fi, and this bank has no mark of one. Delete the folder db\\test and start again.');
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');

// Browsers and programs in between must not keep private answers.
// The rest is for our own pages: the browser runs only our own files (no code written into a page,
// nothing from other websites), no other website may show our pages inside its own,
// and the address of a page is never sent along to another website
app.use((req, res, next) => {
  res.set({
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'; object-src 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  next();
});

// Only our own programs and our own pages may talk to the bank, never another website that is open
// in somebody's browser. Browsers add these headers by themselves, and a website can't change them:
//   Sec-Fetch-Site: none = typed into the address bar, or not a browser at all (our programs)
//   Sec-Fetch-Site: same-origin = one of our own pages, from exactly this address and port
//   Origin = which website sent it. If there is one, it must be exactly us too
app.use((req, res, next) => {
  const site = req.get('Sec-Fetch-Site') ?? 'none';
  const origin = req.get('Origin');
  const us = `${req.protocol}://${req.get('Host')}`;
  // Each door has its own names: http on this computer, https on the Wi-Fi (wifi.mjs)
  const names = overWifi(req) ? [wifiHost()] : OUR_NAMES;
  // A link may open our first page, like the button on the phone's setup page. Only the page: it's the same for everybody
  if (overWifi(req) && names.includes(req.hostname) && req.method === 'GET' && req.url === '/' && req.get('Sec-Fetch-Mode') === 'navigate') return next();
  if (!names.includes(req.hostname) || !['none', 'same-origin'].includes(site)
    || (origin !== undefined && (site !== 'same-origin' || origin !== us))) {
    throw new BankError('websites may not talk to the bank', 403);
  }
  next();
});

// Our pages: the files in web/ and nothing else. A path like /../db/bank.db never leaves that folder
app.use(express.static(join(import.meta.dirname, '..', 'web'), { index: 'index.html', dotfiles: 'ignore', redirect: false }));

// Somebody who is logged in has their own counter, so a flood of strangers can't use it up.
// Joining and logging in have their own, much lower limit
const flood = floodLimit(readLimit('MESSAGE_LIMIT', 1000), (req) => {
  const session = findSession(tokenFrom(req));
  return session === undefined ? `address ${req.ip}` : `user ${session.user_id}`;
});
app.use((req, res, next) => {
  if (req.method === 'POST' && ['/users', '/sessions'].includes(req.path)) return next();
  flood(req, res, next);
});

// Over the Wi-Fi only customers: no staff, no ATM
app.use(['/staff', '/deposits', '/withdrawals', '/this-atm', '/phone-info'], customersOnly);
app.use((req, res, next) => {
  if (overWifi(req) && findSession(tokenFrom(req))?.role === 'staff') return customersOnly(req, res, next);
  next();
});

// Turn the message's JSON text into an object in req.body. Our messages are all short
app.use(express.json({ limit: '2kb' }));
app.use((req, res, next) => {
  req.body ??= {};
  next();
});

// The phone sends its token in a header: "Authorization: Bearer f81c0e..."
function tokenFrom(req) {
  return req.get('Authorization')?.replace('Bearer ', '');
}

// Join
app.post('/users', async (req, res) => {
  await limitTries('join', req.ip);
  const userId = await createUser(req.body.username, req.body.password, req.body.name);
  res.status(201).json({ userId });
});

// Is this the test bank (test-bank.bat)? Then the login page says so, and which made-up people are in it
app.get('/bank', (req, res) => {
  res.json({ test: process.env.TEST_BANK === '1' });
});

// The page on this computer that shows how to open the bank on a phone
app.get('/phone-info', (req, res) => {
  res.json(phoneInfo());
});

// Log in, one entry for everybody. role in the answer: which pages to open. It comes from the bank's own table,
// never from the message, and every /staff message checks it again
app.post('/sessions', async (req, res) => {
  const user = await login(req.body.username, req.body.password, req.ip);
  if (user.role === 'staff') customersOnly(req, res, () => {});
  res.status(201).json({ token: await startSession(user), role: user.role });
});

// Log out
app.delete('/sessions', async (req, res) => {
  const token = tokenFrom(req);
  checkSession(token, null);
  await endSession(token);
  res.json({ message: 'logged out' });
});

// Log out on every device
app.delete('/sessions/all', async (req, res) => {
  await endAllSessions(checkSession(tokenFrom(req), null));
  res.json({ message: 'logged out everywhere' });
});

// Log out everywhere except here
app.delete('/sessions/others', async (req, res) => {
  const token = tokenFrom(req);
  await endOtherSessions(checkSession(token, null), token);
  res.json({ message: 'the other devices are logged out' });
});

// Who am I, and on which devices am I logged in? Customers and staff
app.get('/me', (req, res) => {
  const token = tokenFrom(req);
  res.json(me(checkSession(token, null), token));
});

// Change my password: oldPassword, newPassword. Every other device is logged out
app.post('/password', async (req, res) => {
  const token = tokenFrom(req);
  await changePassword(checkSession(token, null), token, req.body.oldPassword, req.body.newPassword);
  res.json({ message: 'the password is changed' });
});

// What the bank will do by itself in the next 31 days
app.get('/upcoming', (req, res) => {
  res.json(upcoming(checkSession(tokenFrom(req))));
});

// The first page: in and out per day, and the newest movements of all my accounts
app.get('/overview', (req, res) => {
  res.json(overview(checkSession(tokenFrom(req))));
});

// Find a movement in all my accounts: /search?text=kira&from=2026-12-01&to=2026-12-31&min=1000&max=5000&way=out
app.get('/search', (req, res) => {
  res.json(search(checkSession(tokenFrom(req)), req.query));
});

// People I sent money to before
app.get('/recipients', (req, res) => {
  res.json(recipients(checkSession(tokenFrom(req))));
});

// Open an account
app.post('/accounts', async (req, res) => {
  const userId = checkSession(tokenFrom(req));
  const accountId = await openAccount(userId, req.body.currency, req.body.savings);
  res.status(201).json({ accountId });
});

// Interest per year on a savings account, in hundredths of a percent
app.get('/rates', (req, res) => {
  checkSession(tokenFrom(req));
  res.json(RATES);
});

// Dollars and euros: what the bank pays (buy) and wants (sell), in 1/10000 lira
app.get('/exchange-rates', (req, res) => {
  checkSession(tokenFrom(req), null);
  res.json(listExchangeRates());
});

// Exchange between two of my own accounts, always with the password
app.post('/exchanges', async (req, res) => {
  const token = tokenFrom(req);
  const userId = checkSession(token);
  checkOwner(userId, req.body.fromId);
  checkOwner(userId, req.body.toId);
  res.status(201).json(await exchange(req.body, () => {
    if (req.body.password === undefined) throw new BankError('please type your password to exchange money', 403);
    return approve(userId, token, req.body.password);
  }));
});

// Loans: ask (with the password), take it back, pay everything back early. The staff decides
app.get('/loans', (req, res) => {
  res.json(listLoans(checkSession(tokenFrom(req))));
});
// What would it cost? /loans/plan?amount=1000000&months=12
app.get('/loans/plan', (req, res) => {
  checkSession(tokenFrom(req));
  res.json(plan(Number(req.query.amount), Number(req.query.months)));
});
app.post('/loans', async (req, res) => {
  const token = tokenFrom(req);
  const userId = checkSession(token);
  checkOwner(userId, req.body.accountId);
  if (req.body.password === undefined) throw new BankError('please type your password to ask for a loan', 403);
  await approve(userId, token, req.body.password);
  res.status(201).json({ loanId: await askLoan(userId, req.body) });
});
app.post('/loans/:id/cancel', async (req, res) => {
  await cancelLoan(checkSession(tokenFrom(req)), numberFrom(req.params.id));
  res.json({ message: 'cancelled' });
});
app.post('/loans/:id/pay-off', async (req, res) => {
  res.json(await payOff(checkSession(tokenFrom(req)), numberFrom(req.params.id), req.body.amount));
});

// Time deposits: money locked for some months, with more interest. Ending one early needs the password
app.get('/terms', (req, res) => {
  res.json({ offer: TERMS, terms: listTerms(checkSession(tokenFrom(req))) });
});
// What would it earn? /terms/plan?amount=1000000&months=6
app.get('/terms/plan', (req, res) => {
  checkSession(tokenFrom(req));
  res.json(planTerm(Number(req.query.amount), Number(req.query.months)));
});
app.post('/terms', async (req, res) => {
  const userId = checkSession(tokenFrom(req));
  checkOwner(userId, req.body.fromId);
  res.status(201).json(await openTerm(userId, req.body));
});
app.post('/terms/:id/end', async (req, res) => {
  const token = tokenFrom(req);
  const userId = checkSession(token);
  const accountId = numberFrom(req.params.id);
  checkOwner(userId, accountId);
  await approve(userId, token, req.body.password);
  res.json(await breakTerm(userId, accountId));
});

// Bills: the companies the bank checked, and paying one (a normal transfer, the password above 1000).
// With a day it's paid every month (a standing order, always with the password)
app.get('/companies', (req, res) => {
  res.json(listCompanies(checkSession(tokenFrom(req))));
});
app.post('/bills', async (req, res) => {
  const token = tokenFrom(req);
  const userId = checkSession(token);
  checkOwner(userId, req.body.senderId);
  if (req.body.day !== undefined) { // every month
    return res.status(201).json(await addBillOrder(userId, req.body, () => {
      if (req.body.password === undefined) throw new BankError('please type your password to approve this monthly bill', 403);
      return approve(userId, token, req.body.password);
    }));
  }
  const checkApproval = req.body.password === undefined ? undefined : () => approve(userId, token, req.body.password);
  res.status(201).json({ balance: await payBill(userId, req.body, checkApproval) });
});

// Write to the bank, and read what it answered
app.get('/messages', (req, res) => {
  res.json(conversation(checkSession(tokenFrom(req))));
});
app.post('/messages', async (req, res) => {
  await writeToBank(checkSession(tokenFrom(req)), req.body.text);
  res.status(201).json({ message: 'sent' });
});

// See my accounts. savings = the rate and this month's interest so far. onHold = withdrawals where we don't know yet if the cash came out
app.get('/accounts', (req, res) => {
  const userId = checkSession(tokenFrom(req));
  res.json(db.prepare(`
    SELECT id, name, currency, balance, status, savings_goals.amount AS goal, frozen_accounts.account_id IS NOT NULL AS frozen, (
      SELECT COALESCE(SUM(amount), 0) FROM withdrawals JOIN entries ON entries.id = entry_id
      WHERE state = 'waiting' AND account_id = accounts.id
    ) AS onHold
    FROM accounts LEFT JOIN account_names ON account_names.account_id = accounts.id LEFT JOIN savings_goals ON savings_goals.account_id = accounts.id
      LEFT JOIN frozen_accounts ON frozen_accounts.account_id = accounts.id WHERE user_id = ? ORDER BY id
  `).all(userId).map((account) => ({ ...account, frozen: account.frozen === 1, term: isTerm(account.id), savings: savingsOf(account.id, account.currency) })));
});

// See what happened on my account: /accounts/1/history, and older rows with ?before=<next>
app.get('/accounts/:id/history', (req, res) => {
  const userId = checkSession(tokenFrom(req));
  const accountId = Number(req.params.id);
  checkOwner(userId, accountId);
  res.json(accountHistory(accountId, req.query.before));
});

// A statement: /accounts/1/statement?from=2026-12-01&to=2026-12-31
app.get('/accounts/:id/statement', (req, res) => {
  const userId = checkSession(tokenFrom(req));
  const accountId = numberFrom(req.params.id);
  checkOwner(userId, accountId);
  res.json(statement(accountId, req.query.from, req.query.to));
});

// Close an empty account
app.post('/accounts/:id/close', async (req, res) => {
  const userId = checkSession(tokenFrom(req));
  const accountId = numberFrom(req.params.id);
  checkOwner(userId, accountId);
  await closeAccount(accountId);
  res.json({ message: 'closed' });
});

// Give an account a name, like "Savings". Only its owner sees it
app.post('/accounts/:id/name', async (req, res) => {
  const userId = checkSession(tokenFrom(req));
  const accountId = numberFrom(req.params.id);
  checkOwner(userId, accountId);
  await nameAccount(accountId, req.body.name);
  res.json({ message: 'saved' });
});

// A savings goal: amount, or null for none
app.post('/accounts/:id/goal', async (req, res) => {
  const userId = checkSession(tokenFrom(req));
  const accountId = numberFrom(req.params.id);
  checkOwner(userId, accountId);
  await setGoal(accountId, req.body.amount ?? null);
  res.json({ message: 'saved' });
});

// Freeze: at once, without a password. Unfreeze: always with the password
app.post('/accounts/:id/freeze', async (req, res) => {
  const userId = checkSession(tokenFrom(req));
  const accountId = numberFrom(req.params.id);
  checkOwner(userId, accountId);
  await freeze(accountId);
  res.json({ message: 'frozen' });
});
app.post('/accounts/:id/unfreeze', async (req, res) => {
  const token = tokenFrom(req);
  const userId = checkSession(token);
  const accountId = numberFrom(req.params.id);
  checkOwner(userId, accountId);
  await approve(userId, token, req.body.password);
  await unfreeze(userId, accountId);
  res.json({ message: 'unfrozen' });
});

// My own daily limit per currency: amount, or null for none. Raising it needs the password
app.get('/limits', (req, res) => {
  res.json(listLimits(checkSession(tokenFrom(req))));
});
app.post('/limits', async (req, res) => {
  const { currency, amount, password } = req.body;
  const token = tokenFrom(req);
  const userId = checkSession(token);
  await setLimit(userId, currency, amount ?? null, password === undefined ? undefined : () => approve(userId, token, password));
  res.json({ message: 'saved' });
});

// Where the money went: /spending?month=2026-12
app.get('/spending', (req, res) => {
  const userId = checkSession(tokenFrom(req));
  res.json({ ...spending(userId, req.query.month), budgets: listBudgets(userId) });
});
// A plan for one category in lira: amount, or null for none
app.post('/budgets', async (req, res) => {
  await setBudget(checkSession(tokenFrom(req)), req.body.category, req.body.amount ?? null);
  res.json({ message: 'saved' });
});
// A receipt for money I sent: /accounts/1/receipt?ref=...
app.get('/accounts/:id/receipt', (req, res) => {
  res.json(transferReceipt(checkSession(tokenFrom(req)), numberFrom(req.params.id), req.query.ref));
});
app.post('/accounts/:id/category', async (req, res) => {
  const userId = checkSession(tokenFrom(req));
  const accountId = numberFrom(req.params.id);
  checkOwner(userId, accountId);
  await changeCategory(userId, accountId, req.body.ref, req.body.category);
  res.json({ message: 'saved' });
});

// Ask somebody for money: receiverId = my account, payerId = theirs
app.get('/requests', (req, res) => {
  res.json(listRequests(checkSession(tokenFrom(req))));
});
app.post('/requests', async (req, res) => {
  const userId = checkSession(tokenFrom(req));
  checkOwner(userId, req.body.receiverId);
  res.status(201).json({ id: await askForMoney(userId, req.body) });
});
// "I sent this to the wrong person": ref = the receipt number of the payment
app.post('/accounts/:id/ask-back', async (req, res) => {
  const userId = checkSession(tokenFrom(req));
  const accountId = numberFrom(req.params.id);
  checkOwner(userId, accountId);
  res.status(201).json({ id: await askBack(userId, accountId, req.body) });
});
// "This wasn't me": everything of mine is frozen and the other devices are logged out. ref comes from the history
app.post('/accounts/:id/report', async (req, res) => {
  const token = tokenFrom(req);
  const userId = checkSession(token);
  const accountId = numberFrom(req.params.id);
  checkOwner(userId, accountId);
  await report(userId, accountId, req.body.ref, token);
  res.status(201).json({ message: 'reported' });
});
app.post('/requests/:id/pay', async (req, res) => {
  const { shownBalance, password } = req.body;
  const token = tokenFrom(req);
  const userId = checkSession(token);
  const checkApproval = password === undefined ? undefined : () => approve(userId, token, password);
  res.status(201).json({ balance: await payRequest(userId, numberFrom(req.params.id), shownBalance, checkApproval) });
});
app.post('/requests/:id/refuse', async (req, res) => {
  await refuseRequest(checkSession(tokenFrom(req)), numberFrom(req.params.id));
  res.json({ message: 'refused' });
});
app.post('/requests/:id/cancel', async (req, res) => {
  await cancelRequest(checkSession(tokenFrom(req)), numberFrom(req.params.id));
  res.json({ message: 'cancelled' });
});

// What the bank tells me, and "I have seen everything up to this one"
app.get('/notifications', (req, res) => {
  res.json(notifications(checkSession(tokenFrom(req))));
});
app.post('/notifications/seen', async (req, res) => {
  await markSeen(checkSession(tokenFrom(req)), req.body.upTo);
  res.json({ message: 'seen' });
});

// Standing orders: the same transfer every month (day), or once on a later day (date). A new one always needs the password
app.get('/orders', (req, res) => {
  res.json(listOrders(checkSession(tokenFrom(req))));
});
app.post('/orders', async (req, res) => {
  const token = tokenFrom(req);
  const userId = checkSession(token);
  checkOwner(userId, req.body.senderId);
  const order = await addOrder(userId, req.body, () => {
    if (req.body.password === undefined) throw new BankError('please type your password to approve this standing order', 403);
    return approve(userId, token, req.body.password);
  });
  res.status(201).json(order);
});
app.post('/orders/:id/stop', async (req, res) => {
  await stopOrder(checkSession(tokenFrom(req)), numberFrom(req.params.id));
  res.json({ message: 'stopped' });
});

// Send money. Above 1000 in 24 hours the customer has to type the password too
app.post('/transfers', async (req, res) => {
  const { senderId, receiverId, amount, shownBalance, requestId, password, note, category } = req.body;
  const token = tokenFrom(req);
  const userId = checkSession(token);
  checkOwner(userId, senderId);
  const checkApproval = password === undefined ? undefined : () => approve(userId, token, password);
  const balance = await transfer(userId, senderId, receiverId, amount, shownBalance, requestId, checkApproval, note, category);
  res.status(201).json({ balance });
});

// Cash only moves through an ATM, so the machine and the customer must both prove who they are
function cashRequest(type, moveMoney) {
  return async (req, res) => {
    const { accountId, amount, requestId, password } = req.body;
    const atmId = checkAtm(req.get('Atm-Key'));

    // Before the login check: an error must mean "nothing happened", even if the login has run out since
    const firstAnswer = findRepeat(atmId, requestId, type, accountId, amount);
    if (firstAnswer !== undefined) return res.status(201).json({ balance: firstAnswer });

    const token = tokenFrom(req);
    const userId = checkSession(token);
    checkOwner(userId, accountId);
    // Above the limit the customer types the password at the ATM (withdrawals only)
    const approved = type === 'withdrawal' && password !== undefined;
    if (approved) await approve(userId, token, password);
    res.status(201).json({ balance: await moveMoney(userId, accountId, amount, atmId, requestId, approved) });
  };
}

app.post('/deposits', cashRequest('deposit', deposit));

// A computer that is no ATM any more asks if a deposit with no answer was counted: /deposits/<receipt number>?atm=1
// Only about my own accounts, for everybody else's it says no and nothing more
app.get('/deposits/:requestId', (req, res) => {
  const userId = checkSession(tokenFrom(req));
  res.json({ counted: wasCounted(userId, numberFrom(req.query.atm), req.params.requestId) });
});
app.post('/withdrawals', cashRequest('withdrawal', withdraw));

// Is this computer still an ATM? Its key may be too old, for example after the bank was emptied
app.get('/this-atm', (req, res) => {
  res.json({ atmId: checkAtm(req.get('Atm-Key')) });
});

// The page was loaded again (or the answer got lost): what is still coming out of this machine for this customer?
app.get('/withdrawals/waiting', (req, res) => {
  const atmId = checkAtm(req.get('Atm-Key'));
  res.json(comingOut(atmId, checkSession(tokenFrom(req))));
});

// The ATM tells if the cash came out. No customer login needed: it may have run out by now
app.post('/withdrawals/result', async (req, res) => {
  const atmId = checkAtm(req.get('Atm-Key'));
  res.json({ result: await atmResult(atmId, req.body.requestId, req.body.result) });
});

// ---------- The staff: the same work as the commands on the server, with a staff login ----------

const staffOnly = (req) => checkSession(tokenFrom(req), 'staff');

// The whole bank at a glance
app.get('/staff/overview', (req, res) => {
  res.json(staffOverview(staffOnly(req)));
});

// The bank's own books: what it has, what it owes, what is left
app.get('/staff/books', (req, res) => {
  res.json(bankBooks(staffOnly(req)));
});

// "Yes, today is really this day." With the own password: everything that waited for this day happens after it
app.post('/staff/clock', async (req, res) => {
  const staffId = staffOnly(req);
  await approve(staffId, tokenFrom(req), req.body.password);
  res.json(await sayDayIsRight(req.body.day, staffId));
});

// The days the bank closed, 31 at a time
app.get('/staff/days', (req, res) => {
  res.json(closedDays(staffOnly(req), req.query.before));
});

// What the nights found wrong. One answer for each, with the staff member's own password
app.get('/staff/alarms', (req, res) => {
  staffOnly(req);
  res.json(listAlarms());
});
app.post('/staff/alarms/:id', async (req, res) => {
  const staffId = staffOnly(req);
  await approve(staffId, tokenFrom(req), req.body.password);
  await answerAlarm(staffId, numberFrom(req.params.id), req.body.text);
  res.status(201).json({ message: 'answered' });
});

// Check each other: what the others did, and is it right?
app.get('/staff/checks', (req, res) => {
  res.json(staffChecks(staffOnly(req)));
});
app.post('/staff/checks/:id', async (req, res) => {
  await checkStaffWork(staffOnly(req), Number(req.params.id), req.body?.fine);
  res.json({});
});

// Everything about one customer
app.get('/staff/customers/:id', async (req, res) => {
  const staffId = staffOnly(req);
  const customer = customerPage(numberFrom(req.params.id));
  await logLook(staffId, 'the customer page', customer.id);
  res.json(customer);
});
// Accounts by number, owner's name or username: /staff/accounts?search=yilmaz
app.get('/staff/accounts', (req, res) => {
  staffOnly(req);
  res.json(findAccounts(req.query.search));
});

// One account's history with who is who behind every name
app.get('/staff/accounts/:id/history', async (req, res) => {
  const staffId = staffOnly(req);
  const accountId = numberFrom(req.params.id);
  const owner = accountOwner(accountId);
  const page = accountHistory(accountId, req.query.before, true);
  await logLook(staffId, `account ${accountId}`, owner.userId);
  res.json({ owner, ...page });
});

// A customer forgot the password. The staff member types their OWN password, so an open page is not enough
app.post('/staff/users/:id/password', async (req, res) => {
  const staffId = staffOnly(req);
  await approve(staffId, tokenFrom(req), req.body.password);
  res.status(201).json({ password: await resetPassword(staffId, numberFrom(req.params.id)) });
});
app.get('/staff/resets', (req, res) => {
  staffOnly(req);
  res.json(listResets());
});

// A new exchange rate, with the staff member's own password
app.post('/staff/exchange-rates', async (req, res) => {
  const staffId = staffOnly(req);
  await approve(staffId, tokenFrom(req), req.body.password);
  await setRate(staffId, req.body.currency, req.body.buy, req.body.sell);
  res.status(201).json({ message: 'saved' });
});

// The rate is wrong: nobody exchanges this currency until there is a new one. Without a password, it has to be quick
app.post('/staff/exchange-rates/stop', async (req, res) => {
  await stopExchange(staffOnly(req), req.body.currency);
  res.json({ message: 'stopped' });
});

// Loans: who waits, who owes, and yes or no with the staff member's own password
app.get('/staff/loans', (req, res) => {
  res.json(staffLoans(staffOnly(req)));
});
app.post('/staff/loans/:id', async (req, res) => {
  const staffId = staffOnly(req);
  await approve(staffId, tokenFrom(req), req.body.password);
  await decideLoan(staffId, numberFrom(req.params.id), req.body.yes);
  res.json({ message: 'decided' });
});

// Companies for bills. A new one: for a boss, with the own password
app.get('/staff/companies', (req, res) => {
  staffOnly(req);
  res.json(staffCompanies());
});
app.post('/staff/companies', async (req, res) => {
  const staffId = staffOnly(req);
  await approve(staffId, tokenFrom(req), req.body.password);
  await addCompany(staffId, req.body.accountId, req.body.digits);
  res.status(201).json({ message: 'added' });
});
app.post('/staff/companies/:id/end', async (req, res) => {
  await endCompany(staffOnly(req), numberFrom(req.params.id));
  res.json({ message: 'ended' });
});

app.get('/staff/messages', (req, res) => {
  staffOnly(req);
  res.json(conversations());
});
app.get('/staff/messages/:id', (req, res) => {
  staffOnly(req);
  res.json(conversation(numberFrom(req.params.id), true));
});
app.post('/staff/messages/:id', async (req, res) => {
  await answer(staffOnly(req), numberFrom(req.params.id), req.body.text, req.body.lastSeen);
  res.status(201).json({ message: 'sent' });
});

// Money on hold: the ATM never said if the cash came out
app.get('/staff/withdrawals', (req, res) => {
  res.json(waitingWithdrawals(staffOnly(req)));
});

// The staff counted the machine: result = paid or jammed
app.post('/staff/withdrawals/:id', async (req, res) => {
  const staffId = staffOnly(req);
  const entryId = numberFrom(req.params.id);
  // Money moves with this answer, so an open page is not enough
  await approve(staffId, tokenFrom(req), req.body.password);
  res.json({ result: await finishWithdrawal(entryId, req.body.result, 'staff', staffId) });
});

// Payments that customers say they did not make. Reading the list is written down for every customer on it
app.get('/staff/reports', async (req, res) => {
  res.json(await listReports(staffOnly(req)));
});
app.post('/staff/reports/:id', async (req, res) => {
  const staffId = staffOnly(req);
  await approve(staffId, tokenFrom(req), req.body.password);
  await answerReport(staffId, numberFrom(req.params.id), req.body.answer);
  res.json({ message: 'saved' });
});

app.get('/staff/investigations', (req, res) => {
  res.json(openInvestigations(staffOnly(req)));
});

app.post('/staff/investigations/:id/done', async (req, res) => {
  const staffId = staffOnly(req);
  await closeInvestigation(numberFrom(req.params.id), staffId, req.body.seen);
  res.json({ message: 'closed' });
});

// Who of the staff did what, newest first. For a boss
app.get('/staff/log', (req, res) => {
  checkBoss(staffOnly(req));
  res.json(staffLog(req.query.before));
});

// Does every balance match its log?
app.get('/staff/check', (req, res) => {
  staffOnly(req);
  res.json(checkAllAccounts());
});

app.get('/staff/atms', (req, res) => {
  res.json(listAtms(staffOnly(req)));
});

// Somebody opened the machine and counted the cash. With the own password, and the answer shows what is missing
app.post('/staff/atms/:id/count', async (req, res) => {
  const staffId = staffOnly(req);
  const atmId = numberFrom(req.params.id);
  await approve(staffId, tokenFrom(req), req.body.password);
  res.status(201).json(await countAtm(atmId, req.body, staffId));
});

// The bank's safe, and the bags that are on their way to it
app.get('/staff/safe', (req, res) => {
  res.json(safeNow(staffOnly(req)));
});
app.post('/staff/safe/bags/:id', async (req, res) => {
  const staffId = staffOnly(req);
  const countId = numberFrom(req.params.id);
  await approve(staffId, tokenFrom(req), req.body.password);
  res.status(201).json(await countBag(countId, req.body.amount, staffId));
});

// A new machine: for a boss, with the own password. Its key is in this answer only, the bank keeps just the fingerprint
app.post('/staff/atms', async (req, res) => {
  const staffId = staffOnly(req);
  const { place } = req.body;
  if (typeof place !== 'string' || !/^[\p{L}0-9 .'-]{2,40}$/u.test(place)) throw new BankError('the place must be 2 to 40 letters or numbers');
  await approve(staffId, tokenFrom(req), req.body.password);
  res.status(201).json(await addAtm(place, staffId));
});

app.post('/staff/atms/:id/key', async (req, res) => {
  const staffId = staffOnly(req);
  await approve(staffId, tokenFrom(req), req.body.password);
  res.status(201).json(await newAtmKey(numberFrom(req.params.id), staffId));
});

app.post('/staff/atms/:id/close', async (req, res) => {
  const staffId = staffOnly(req);
  await closeAtm(numberFrom(req.params.id), staffId);
  res.json({ message: 'closed' });
});

app.use((req, res) => {
  res.status(404).json({ error: 'this address does not exist' });
});

// Every error above ends up here. Express needs all 4 parameters to see that this is the error handler
app.use((error, req, res, next) => {
  if (error instanceof BankError) return res.status(error.status).json({ error: error.message });
  if (error.status >= 400 && error.status < 500) return res.status(error.status).json({ error: 'the message is not valid' });
  console.error(error);
  if (isDamaged(error)) {
    fileIsDamaged();
    return res.status(500).json({ error: DAMAGED });
  }
  res.status(500).json({ error: 'something went wrong, please try again later' });
});

// 127.0.0.1 = only this computer can reach the server
app.listen(PORT, '127.0.0.1', (error) => {
  if (error) throw error;
  // One round after the other, never two at once
  let toldDay;
  const payAll = async () => {
    // A strange day: nothing that goes by the date, until somebody says that the day is right. Said once in this window
    const strange = strangeDay();
    if (strange !== undefined && strange.day !== toldDay) console.log(strangeText(strange));
    toldDay = strange?.day;
    if (strange === undefined) await payInterest().then(payTerms).then(payLoans).then(payOrders);
    startNight();
  };
  const pay = () => payAll().catch((problem) => console.error(problem)).finally(() => setTimeout(pay, ORDER_SECONDS * 1000).unref());
  pay();
  console.log(`The bank is open: http://127.0.0.1:${PORT}  (open it in the browser to log in)`);
  if (process.env.WIFI === '1') {
    openWifi(app).then(({ bank }) => console.log(`It is also open for phones on this Wi-Fi: ${bank}`), (problem) => {
      console.error(problem.message);
      process.exit(1); // asked for phones and it doesn't work: say so, and don't look open
    });
  }
});
