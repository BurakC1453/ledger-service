// Starts a temporary bank for the tests. Your real bank.db is never touched.

import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

export const root = process.env.BANK_ROOT ?? join(import.meta.dirname, '..');
export const PASSWORD = 'mavi-kedi-dans';
export const MAX_DEPOSIT = 500_000; // 5000.00, the most one deposit may be

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

// servers: how many copies of the server share the same database
export async function startBank({ servers = 1, loginLimit = 100_000, messageLimit = 1_000_000, freePerDay = 100_000, orderSeconds = 60, fill = false, wifi = false, night = false } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'bank-test-'));
  const file = join(folder, 'bank.db');
  const db = new DatabaseSync(file, { timeout: 5000 });
  db.exec(readFileSync(join(root, 'db', 'schema.sql'), 'utf8'));

  // Only a bank with the mark of a test bank may be on the Wi-Fi
  if (wifi) db.exec(`PRAGMA application_id = ${(await import(pathToFileURL(join(root, 'src', 'test-mark.mjs')))).TEST_BANK_MARK}`);
  if (fill) execFileSync(process.execPath, [join(root, 'tools', 'fill-test-bank.mjs')], { env: { ...process.env, BANK_DB: file, TEST_BANK: '1' } });

  const programs = [];
  const urls = [];
  const bank = { db, urls, errors: '' };
  // wifi: the second door too. 127.0.0.2 is another address of this computer, nothing leaves it
  const doors = wifi ? { WIFI: '1', WIFI_ADDRESS: '127.0.0.2', WIFI_FOLDER: join(folder, 'wifi'), WIFI_PORT: String(await freePort()), SETUP_PORT: String(await freePort()) } : { WIFI: '' };

  bank.stop = async () => {
    db.close();
    await Promise.all(programs.map((program) => {
      const ended = once(program, 'exit');
      program.kill();
      return ended;
    }));
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };

  let taken = 0; // another test can take the free port just before us: then we try the next one
  while (programs.length < servers) {
    const port = await freePort();
    const program = spawn(process.execPath, [join(root, 'src', 'server.mjs')], {
      env: { ...process.env, PORT: String(port), BANK_DB: file, LOGIN_LIMIT: String(loginLimit), MESSAGE_LIMIT: String(messageLimit), FREE_PER_DAY: String(freePerDay), ORDER_SECONDS: String(orderSeconds), TEST_BANK: fill || wifi ? '1' : '', NIGHT: night ? '' : 'off', ...doors },
    });
    program.stderr.on('data', (text) => { bank.errors += text; });
    const started = await Promise.race([once(program.stdout, 'data').then(() => true), once(program, 'close').then(() => false)]);
    if (!started && bank.errors.includes('EADDRINUSE') && taken++ < 5) {
      bank.errors = '';
      continue;
    }
    if (!started) {
      await bank.stop(); // or its folder stays in the temp folder forever
      throw new Error(`the server didn't start: ${bank.errors}`);
    }
    programs.push(program);
    urls.push(`http://127.0.0.1:${port}`);
  }

  // Like another program that has unsaved changes in bank.db. Gives back a function that lets go
  bank.holdTheFile = () => {
    db.exec('BEGIN EXCLUSIVE'); // the strongest lock there is
    return () => db.exec('ROLLBACK');
  };

  // The commands of the bank's staff, like: npm run atm waiting
  // A staff command on this bank. A last word like { BANK_DB: other } changes what the command sees,
  // and { input: 'yes\n' } is what somebody types. Without it nobody is at the keyboard
  bank.tool = async (name, ...words) => {
    const { input = '', ...more } = typeof words.at(-1) === 'object' ? words.pop() : {};
    const command = [join(root, 'tools', `${name}.mjs`), ...words];
    const running = promisify(execFile)(process.execPath, command, { env: { ...process.env, BANK_DB: file, ...more } });
    running.child.stdin.on('error', () => {}); // it may stop before it reads everything
    running.child.stdin.end(input);
    return (await running).stdout;
  };
  bank.file = file;
  bank.dir = folder;

  let next = 0;
  // Sends one message. text: send exactly this instead of JSON
  bank.send = async (method, path, { body, token, atm, text, headers: extra } = {}) => {
    const url = urls[next++ % urls.length];
    const headers = { 'Content-Type': 'application/json', ...extra };
    if (token !== undefined) headers.Authorization = `Bearer ${token}`;
    if (atm !== undefined) headers['Atm-Key'] = atm;
    const response = await fetch(url + path, { method, headers, body: text ?? (body && JSON.stringify(body)) });
    return { status: response.status, headers: response.headers, body: await response.json() };
  };

  // For headers that fetch doesn't let us change. from: another address of this computer, like 127.0.0.2
  // Any message at all, with any headers, even ones fetch refuses to send. Gives the status, headers and text back
  bank.url = urls[0];
  bank.rawSend = (method, path, { headers = {}, text, from } = {}) => new Promise((resolve, reject) => {
    const message = request(urls[0] + path, { method, headers, localAddress: from }, (answer) => {
      let body = '';
      answer.setEncoding('utf8');
      answer.on('data', (part) => { body += part; });
      answer.on('end', () => resolve({ status: answer.statusCode, headers: answer.headers, text: body }));
    });
    message.on('error', reject);
    message.end(text);
  });

  bank.addAtm = (key = randomUUID()) => {
    const hash = createHash('sha256').update(key).digest('hex');
    const { lastInsertRowid } = db.prepare("INSERT INTO atms (place, key_hash) VALUES ('Test', ?)").run(hash);
    return { id: lastInsertRowid, key };
  };
  bank.atm = bank.addAtm();

  bank.login = (username, password = PASSWORD) => bank.send('POST', '/sessions', { body: { username, password } });

  // A staff member, made with the real command (npm run staff add) and logged in
  bank.staff = async (username = 'zeynep', name = 'Zeynep Kaya') => {
    const password = (await bank.tool('staff', 'add', username, ...name.split(' '))).trim().split('\n').at(-1);
    const answer = await bank.send('POST', '/sessions', { body: { username, password } });
    if (answer.status !== 201) throw new Error(`staff can't log in: ${JSON.stringify(answer.body)}`);
    return { username, password, token: answer.body.token };
  };

  // A staff member who is a boss too
  bank.boss = async (...who) => {
    const staff = await bank.staff(...who);
    await bank.tool('staff', 'boss', staff.username);
    return staff;
  };

  // A customer with one account and some money in it. More than 5000 comes in several deposits
  bank.customer = async (username, money = 0, currency = 'TRY', name = 'Test Customer') => {
    const joined = await bank.send('POST', '/users', { body: { username, password: PASSWORD, name } });
    if (joined.status !== 201) throw new Error(`can't join: ${JSON.stringify(joined.body)}`);
    const { token } = (await bank.login(username)).body;
    const { accountId } = (await bank.send('POST', '/accounts', { token, body: { currency } })).body;
    for (let left = money; left > 0; left -= MAX_DEPOSIT) {
      const answer = await bank.cash('deposits', { token, accountId }, Math.min(left, MAX_DEPOSIT));
      if (answer.status !== 201) throw new Error(`can't deposit: ${JSON.stringify(answer.body)}`);
    }
    return { userId: joined.body.userId, username, token, accountId };
  };

  // Puts money in without the server, with a matching log row. For amounts no ATM could ever bring
  bank.give = (customer, amount) => {
    const { balance } = db.prepare('SELECT balance FROM accounts WHERE id = ?').get(customer.accountId);
    const { number } = db.prepare('SELECT 1 + MAX((SELECT COALESCE(MAX(number), 0) FROM entries), (SELECT COALESCE(MAX(number), 0) FROM transfers)) AS number').get();
    db.prepare(`INSERT INTO entries (number, account_id, atm_id, request_id, type, amount, balance_before, balance_after)
      VALUES (?, ?, ?, ?, 'deposit', ?, ?, ?)`).run(number, customer.accountId, bank.atm.id, randomUUID(), amount, balance, balance + amount);
    db.prepare('UPDATE accounts SET balance = ? WHERE id = ?').run(balance + amount, customer.accountId);
  };

  // password: typed at the ATM, for withdrawals above the limit
  bank.cash = (what, customer, amount, requestId = randomUUID(), atm = bank.atm.key, password = undefined) => bank.send('POST', `/${what}`, {
    token: customer.token, atm, body: { accountId: customer.accountId, amount, requestId, password },
  });

  // The ATM says what happened to the cash: 'paid' or 'jammed'
  bank.result = (requestId, result, atm = bank.atm.key) => bank.send('POST', '/withdrawals/result', { atm, body: { requestId, result } });

  bank.transfer = (customer, body) => bank.send('POST', '/transfers', {
    token: customer.token, body: { senderId: customer.accountId, requestId: randomUUID(), ...body },
  });

  bank.balance = (customer) => db.prepare('SELECT balance FROM accounts WHERE id = ?').get(customer.accountId).balance;
  // Adds up the logs of every account: the result must be exactly its balance
  bank.wrongAccounts = () => db.prepare(`
    SELECT id, balance FROM accounts WHERE balance <>
      (SELECT COALESCE(SUM(CASE type WHEN 'withdrawal' THEN -amount ELSE amount END), 0) FROM entries WHERE account_id = accounts.id)
      + (SELECT COALESCE(SUM(amount), 0) FROM transfers WHERE receiver_account_id = accounts.id)
      + (SELECT COALESCE(SUM(amount), 0) FROM interest WHERE account_id = accounts.id)
      + (SELECT COALESCE(SUM(to_amount), 0) FROM exchanges WHERE to_account_id = accounts.id)
      - (SELECT COALESCE(SUM(from_amount), 0) FROM exchanges WHERE from_account_id = accounts.id)
      + (SELECT COALESCE(SUM(CASE step WHEN 0 THEN amount ELSE -amount END), 0) FROM loan_moves WHERE account_id = accounts.id)
      - (SELECT COALESCE(SUM(amount), 0) FROM transfers WHERE sender_account_id = accounts.id)
  `).all();
  bank.total = () => db.prepare('SELECT COALESCE(SUM(balance), 0) AS total FROM accounts').get().total;

  // Like a power cut: the server gets no time to finish anything
  bank.pullThePlug = async (i) => {
    const [program] = programs.splice(i, 1);
    urls.splice(i, 1);
    const ended = once(program, 'exit');
    program.kill('SIGKILL');
    await ended;
  };

  return bank;
}
