import express from 'express';
import { accountHistory } from './account-history.mjs';
import { approve } from './approval.mjs';
import { checkAtm, findRepeat } from './atm.mjs';
import { BankError } from './bank-error.mjs';
import { createUser } from './create-user.mjs';
import { db } from './db.mjs';
import { deposit } from './deposit.mjs';
import { checkOwner, checkSession, endAllSessions, endSession, findSession, startSession } from './guard.mjs';
import { floodLimit, readLimit } from './limits.mjs';
import { limitTries, login } from './login.mjs';
import { openAccount } from './open-account.mjs';
import { transfer } from './transfer.mjs';
import { withdraw } from './withdraw.mjs';
import { atmResult } from './withdrawal-result.mjs';

const PORT = readLimit('PORT', 3000);
const OUR_NAMES = ['127.0.0.1', 'localhost'];
const app = express();
app.disable('x-powered-by');

// Browsers and programs in between must not keep private answers
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// Only our own programs may talk to the bank, not a website that is open in somebody's browser.
// Browsers add these headers by themselves, and a website can't remove them
app.use((req, res, next) => {
  const site = req.get('Sec-Fetch-Site') ?? 'none';
  if (!OUR_NAMES.includes(req.hostname) || req.get('Origin') !== undefined || site !== 'none') {
    throw new BankError('websites may not talk to the bank', 403);
  }
  next();
});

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

// Log in
app.post('/sessions', async (req, res) => {
  const userId = await login(req.body.username, req.body.password, req.ip);
  res.status(201).json({ token: await startSession(userId) });
});

// Log out
app.delete('/sessions', async (req, res) => {
  const token = tokenFrom(req);
  checkSession(token);
  await endSession(token);
  res.json({ message: 'logged out' });
});

// Log out on every device
app.delete('/sessions/all', async (req, res) => {
  await endAllSessions(checkSession(tokenFrom(req)));
  res.json({ message: 'logged out everywhere' });
});

// Open an account
app.post('/accounts', async (req, res) => {
  const userId = checkSession(tokenFrom(req));
  const accountId = await openAccount(userId, req.body.currency);
  res.status(201).json({ accountId });
});

// See my accounts. onHold = withdrawals where we don't know yet if the cash came out
app.get('/accounts', (req, res) => {
  const userId = checkSession(tokenFrom(req));
  res.json(db.prepare(`
    SELECT id, currency, balance, status, (
      SELECT COALESCE(SUM(amount), 0) FROM withdrawals JOIN entries ON entries.id = entry_id
      WHERE state = 'waiting' AND account_id = accounts.id
    ) AS onHold
    FROM accounts WHERE user_id = ?
  `).all(userId));
});

// See what happened on my account: /accounts/1/history, and older rows with ?before=<next>
app.get('/accounts/:id/history', (req, res) => {
  const userId = checkSession(tokenFrom(req));
  const accountId = Number(req.params.id);
  checkOwner(userId, accountId);
  res.json(accountHistory(accountId, req.query.before));
});

// Send money. Above 1000 in 24 hours the customer has to type the password too
app.post('/transfers', async (req, res) => {
  const { senderId, receiverId, amount, shownBalance, requestId, password } = req.body;
  const token = tokenFrom(req);
  const userId = checkSession(token);
  checkOwner(userId, senderId);
  const checkApproval = password === undefined ? undefined : () => approve(userId, token, password);
  const balance = await transfer(userId, senderId, receiverId, amount, shownBalance, requestId, checkApproval);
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
app.post('/withdrawals', cashRequest('withdrawal', withdraw));

// The ATM tells if the cash came out. No customer login needed: it may have run out by now
app.post('/withdrawals/result', async (req, res) => {
  const atmId = checkAtm(req.get('Atm-Key'));
  res.json({ result: await atmResult(atmId, req.body.requestId, req.body.result) });
});

app.use((req, res) => {
  res.status(404).json({ error: 'this address does not exist' });
});

// Every error above ends up here. Express needs all 4 parameters to see that this is the error handler
app.use((error, req, res, next) => {
  if (error instanceof BankError) return res.status(error.status).json({ error: error.message });
  if (error.status >= 400 && error.status < 500) return res.status(error.status).json({ error: 'the message is not valid' });
  console.error(error);
  res.status(500).json({ error: 'something went wrong, please try again later' });
});

// 127.0.0.1 = only this computer can reach the server
app.listen(PORT, '127.0.0.1', (error) => {
  if (error) throw error;
  console.log(`The bank is open: http://127.0.0.1:${PORT}`);
});
