import express from 'express';
import { accountHistory } from './account-history.mjs';
import { checkAtm, findRepeat } from './atm.mjs';
import { BankError } from './bank-error.mjs';
import { createUser } from './create-user.mjs';
import { db } from './db.mjs';
import { deposit } from './deposit.mjs';
import { checkOwner, checkSession, endSession, startSession } from './guard.mjs';
import { login } from './login.mjs';
import { openAccount } from './open-account.mjs';
import { rateLimit } from './rate-limit.mjs';
import { transfer } from './transfer.mjs';
import { withdraw } from './withdraw.mjs';

const PORT = Number(process.env.PORT ?? 3000);
const app = express();
app.disable('x-powered-by');

// Joining and logging in are slow on purpose, so nobody may ask for them nonstop
const loginLimit = rateLimit(Number(process.env.LOGIN_LIMIT ?? 20));

// Browsers and programs in between must not keep private answers
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// Turn the message's JSON text into an object in req.body
app.use(express.json());
app.use((req, res, next) => {
  req.body ??= {};
  next();
});

// The phone sends its token in a header: "Authorization: Bearer f81c0e..."
function tokenFrom(req) {
  return req.get('Authorization')?.replace('Bearer ', '');
}

// Join
app.post('/users', loginLimit, async (req, res) => {
  const userId = await createUser(req.body.username, req.body.password, req.body.name);
  res.status(201).json({ userId });
});

// Log in
app.post('/sessions', loginLimit, async (req, res) => {
  const userId = await login(req.body.username, req.body.password);
  res.status(201).json({ token: startSession(userId) });
});

// Log out
app.delete('/sessions', (req, res) => {
  const token = tokenFrom(req);
  checkSession(token);
  endSession(token);
  res.json({ message: 'logged out' });
});

// Open an account
app.post('/accounts', (req, res) => {
  const userId = checkSession(tokenFrom(req));
  const accountId = openAccount(userId, req.body.currency);
  res.status(201).json({ accountId });
});

// See my accounts
app.get('/accounts', (req, res) => {
  const userId = checkSession(tokenFrom(req));
  res.json(db.prepare('SELECT id, currency, balance, status FROM accounts WHERE user_id = ?').all(userId));
});

// See what happened on my account: /accounts/1/history?page=2
app.get('/accounts/:id/history', (req, res) => {
  const userId = checkSession(tokenFrom(req));
  const accountId = Number(req.params.id);
  checkOwner(userId, accountId);
  res.json(accountHistory(accountId, Number(req.query.page ?? 1)));
});

// Send money
app.post('/transfers', (req, res) => {
  const { senderId, receiverId, amount, shownBalance, requestId } = req.body;
  const userId = checkSession(tokenFrom(req));
  checkOwner(userId, senderId);
  const balance = transfer(senderId, receiverId, amount, shownBalance, requestId);
  res.status(201).json({ balance });
});

// Cash only moves through an ATM, so the machine and the customer must both prove who they are
function cashRequest(type, moveMoney) {
  return (req, res) => {
    const { accountId, amount, requestId } = req.body;
    const atmId = checkAtm(req.get('Atm-Key'));

    // Before the login check: an error must mean "nothing happened", even if the login has run out since
    const firstAnswer = findRepeat(atmId, requestId, type, accountId, amount);
    if (firstAnswer !== undefined) return res.status(201).json({ balance: firstAnswer });

    const userId = checkSession(tokenFrom(req));
    checkOwner(userId, accountId);
    res.status(201).json({ balance: moveMoney(accountId, amount, atmId, requestId) });
  };
}

app.post('/deposits', cashRequest('deposit', deposit));
app.post('/withdrawals', cashRequest('withdrawal', withdraw));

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
