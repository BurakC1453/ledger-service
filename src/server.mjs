import express from 'express';
import { BankError } from './bank-error.mjs';
import { createUser } from './create-user.mjs';
import { db } from './db.mjs';
import { checkOwner, checkSession, endSession, startSession } from './guard.mjs';
import { login } from './login.mjs';
import { openAccount } from './open-account.mjs';
import { transfer } from './transfer.mjs';

const PORT = Number(process.env.PORT ?? 3000);
const app = express();
app.disable('x-powered-by');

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
app.post('/users', (req, res) => {
  const userId = createUser(req.body.username, req.body.password);
  res.status(201).json({ userId });
});

// Log in
app.post('/sessions', (req, res) => {
  const userId = login(req.body.username, req.body.password);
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

// Send money
app.post('/transfers', (req, res) => {
  const { senderId, receiverId, amount, shownBalance } = req.body;
  const userId = checkSession(tokenFrom(req));
  checkOwner(userId, senderId);
  const balance = transfer(senderId, receiverId, amount, shownBalance);
  res.status(201).json({ balance });
});

// Deposits and withdrawals are not here on purpose: they need real cash, so only an ATM may ask for them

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
