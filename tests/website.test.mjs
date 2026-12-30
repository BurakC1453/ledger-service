// The pages, the start files, the test bank and the phone

import { X509Certificate, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request as secureRequest } from 'node:https';
import { connect } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkServerIdentity } from 'node:tls';
import { pathToFileURL } from 'node:url';
import { FILLING_MARK } from '../src/test-mark.mjs';
import { PASSWORD, root } from './bank.mjs';
import {
  address, answers, attack, changePassword, contents, count, get, many, NEW_PASSWORD, read, refusal, run, said, STAFF_PAGES, until, writeAsVersion,
} from './helpers.mjs';

// ---------- Case 19: the bank's own pages in the browser ----------

attack("the bank's own pages may talk to it, from exactly its own address", async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const port = bank.url.split(':').at(-1);
  // What the browser sends for our page's fetch: same-origin, and Origin only on POST
  const page = { 'Sec-Fetch-Site': 'same-origin', Authorization: `Bearer ${ali.token}` };
  assert.equal((await bank.rawSend('GET', '/accounts', { headers: page })).status, 200);
  for (const origin of [`http://127.0.0.1:${port}`]) {
    const answer = await bank.rawSend('POST', '/accounts', { headers: { ...page, Origin: origin, 'Content-Type': 'application/json' }, text: '{"currency":"USD"}' });
    assert.equal(answer.status, 201, origin);
  }
  // A page opened as localhost is a different website than 127.0.0.1 for the browser: it must say so honestly
  const asLocalhost = { ...page, Host: `localhost:${port}`, Origin: `http://localhost:${port}`, 'Content-Type': 'application/json' };
  assert.equal((await bank.rawSend('POST', '/accounts', { headers: asLocalhost, text: '{"currency":"EUR"}' })).status, 201);
  assert.equal((await bank.rawSend('POST', '/accounts', { headers: { ...asLocalhost, Origin: `http://127.0.0.1:${port}` }, text: '{"currency":"EUR"}' })).status, 403);
  assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM accounts WHERE user_id = ?').get(ali.userId).n, 3);
});

attack('the pages are there, with strict rules for the browser', async (bank) => {
  for (const [path, kind] of [['/', 'text/html'], ['/index.html', 'text/html'], ['/customer.html', 'text/html'], ['/staff.html', 'text/html'],
    ['/style.css', 'text/css'], ['/api.js', 'text/javascript'], ['/login.js', 'text/javascript'], ['/customer.js', 'text/javascript'], ['/staff.js', 'text/javascript']]) {
    const answer = await bank.rawSend('GET', path, { headers: { 'Sec-Fetch-Site': path.endsWith('html') || path === '/' ? 'none' : 'same-origin' } });
    assert.equal(answer.status, 200, path);
    assert.ok(answer.headers['content-type'].startsWith(kind), `${path}: ${answer.headers['content-type']}`);
    assert.match(answer.headers['content-security-policy'], /default-src 'self'.*frame-ancestors 'none'/);
    assert.equal(answer.headers['x-content-type-options'], 'nosniff');
    assert.equal(answer.headers['referrer-policy'], 'no-referrer');
    assert.equal(answer.headers['x-powered-by'], undefined);
  }
  // Another website can't show our pages, not even inside its own page
  assert.equal((await bank.rawSend('GET', '/', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
});

attack('nothing else on this computer can be read through the pages', async (bank) => {
  await bank.customer('ali', 1000);
  const secrets = ['/../db/bank.db', '/..%2Fdb%2Fschema.sql', '/%2e%2e/src/server.mjs', '/..\\src\\server.mjs', '/src/server.mjs', '/db/schema.sql',
    '/package.json', '/.env', '/.git/config', '/web/index.html', '/%00', '/index.html%00.js', '/C:/Windows/win.ini', '//etc/passwd'];
  for (const path of secrets) {
    const answer = await bank.rawSend('GET', path);
    assert.ok([400, 403, 404].includes(answer.status), `${path}: ${answer.status}`);
    assert.doesNotMatch(answer.text, /CREATE TABLE|import |SQLite format|password_hash|\[core\]/, path);
  }
  // Writing to the pages is not a thing
  for (const method of ['PUT', 'DELETE', 'POST']) assert.equal((await bank.rawSend(method, '/index.html')).status, 404, method);
  assert.equal(bank.errors, '');
});

attack("the pages never put the bank's data in as code, and never use doubles for money", async () => {
  const web = join(root, 'web');
  for (const file of readdirSync(web)) {
    const text = readFileSync(join(web, file), 'utf8');
    assert.doesNotMatch(text, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|parseFloat|toFixed|\bstyle=|\son[a-z]+=/i, file);
    if (file.endsWith('.html')) assert.doesNotMatch(text, /<script(?![^>]*\bsrc=)/, `${file} has code written into it`);
  }
});

attack('money typed on the page becomes whole kuruş, or nothing', async () => {
  const { parseMoney, money, amountText } = await import(pathToFileURL(join(root, 'web', 'api.js')));
  const typed = { '12': 1200, '12.5': 1250, '12,50': 1250, '0.07': 7, ' 3 ': 300, '0.1': 10, '9999999999999.99': 999999999999999,
    '': null, '12.505': null, '-5': null, '1e3': null, '12.': null, '.5': null, '0x10': null, '1 000': null, '12.5.0': null, 'NaN': null, '٣': null };
  for (const [text, kurus] of Object.entries(typed)) assert.equal(parseMoney(text), kurus, JSON.stringify(text));
  assert.deepEqual([money(0), money(7), money(1250), money(-1250), money(100000)], ['0.00', '0.07', '12.50', '-12.50', '1000.00']);
  // On the screen, the Turkish way, still from whole kuruş
  assert.deepEqual([amountText(0, 'TRY'), amountText(7, 'USD'), amountText(123456, 'TRY'), amountText(-30000, 'EUR'), amountText(999999999999999, 'TRY'), amountText(100000)],
    ['0,00 ₺', '0,07 $', '1.234,56 ₺', '−300,00 €', '9.999.999.999.999,99 ₺', '1.000,00']);
});

// ---------- Another computer: start.bat checks everything and sets up what's missing ----------

attack('the setup check says yes on a computer that has everything', async (bank) => {
  const report = await bank.tool('check-setup');
  assert.match(report, /OK {4}Node\.js .* with SQLite/);
  assert.match(report, /OK {4}Express 5/);
  assert.match(report, /OK {4}the bank .* has the right tables/);
  assert.doesNotMatch(report, /NO /);
  assert.match(await bank.tool('check-setup', 'node'), /OK {4}Node\.js/);
});

attack('building the bank on a new computer never touches a bank that is already there', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  assert.match(await bank.tool('build-db', '--if-missing'), /already there, nothing was changed/);
  assert.equal(bank.balance(ali), 1000);
  // An old bank is reported, not deleted
  bank.db.exec('PRAGMA user_version = 7');
  const old = await bank.tool('check-setup').then(() => undefined, (error) => error);
  assert.match(old.stdout, /NO {4}the bank has old tables \(version 7, needs 28\)[\s\S]*reset-db\.bat/);
  assert.equal(bank.balance(ali), 1000);
});

attack('a new bank is built with Node alone, with every table of schema.sql', async (bank) => {
  const fresh = join(bank.dir, 'fresh.db');
  const made = await bank.tool('build-db', '--if-missing', { BANK_DB: fresh });
  assert.match(made, /An empty bank was built \(tables version 28\)/);
  const tables = (file) => {
    const db = new DatabaseSync(file, { readOnly: true });
    const rows = db.prepare("SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => ({ ...row }));
    db.close();
    return rows;
  };
  assert.deepEqual(tables(fresh), tables(bank.file));
});

attack('start.bat never installs anything unless somebody types y', { skip: process.platform !== 'win32' }, async (bank) => {
  // A fake winget that only writes down that it was called. The real one and Node.js are not on this PATH
  const fake = join(bank.dir, 'fake');
  mkdirSync(fake);
  writeFileSync(join(fake, 'winget.cmd'), '@echo %* >> "%~dp0called.txt"\r\n@exit /b 1\r\n');
  const system = process.env.SystemRoot ?? 'C:\\Windows';
  const PATH = [fake, join(system, 'System32'), join(system, 'System32', 'WindowsPowerShell', 'v1.0')].join(';');
  const start = (answer) => new Promise((resolve) => {
    const program = spawn(join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'start.ps1')],
      { env: { SystemRoot: system, PATH, PATHEXT: '.COM;.EXE;.BAT;.CMD', PORT: '1', NO_BROWSER: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    program.stdout.on('data', (part) => { output += part; });
    program.stderr.on('data', (part) => { output += part; });
    if (answer === undefined) program.stdin.end();
    else program.stdin.end(`${answer}\r\n`);
    program.on('close', (code) => resolve({ code, output }));
  });
  const calls = () => (existsSync(join(fake, 'called.txt')) ? readFileSync(join(fake, 'called.txt'), 'utf8').trim().split('\n') : []);

  for (const answer of [undefined, '', 'n', 'no', 'yess', 'ok', ' ']) {
    const { code, output } = await start(answer);
    assert.equal(code, 1, JSON.stringify(answer));
    assert.match(output, /Node\.js is not installed[\s\S]*Nothing was installed/, JSON.stringify(answer));
    assert.deepEqual(calls(), [], `winget was called after the answer ${JSON.stringify(answer)}`);
  }
  // Only a real yes reaches winget (the fake one fails, so nothing is installed here either)
  for (const answer of ['y', 'YES']) {
    const { output } = await start(answer);
    assert.match(output, /The install did not work/);
  }
  assert.equal(calls().length, 4);
  assert.ok(calls().every((line) => line.includes('OpenJS.NodeJS.LTS')));
});

// ---------- Choosing a staff password, and emptying the bank by mistake ----------

attack('a staff member can have a chosen password, with the same rules as a customer', async (bank) => {
  const add = (...typed) => bank.tool('staff', 'add-own', 'felixstaff', 'Felix', { input: typed.map((line) => `${line}\n`).join('') });
  for (const [typed, reason] of [
    [['123456789', '123456789'], 'this password is too easy to guess'],
    [['felixstaff1', 'felixstaff1'], 'this password is too easy to guess'],
    [['kisa', 'kisa'], 'password must be at least 9 characters'],
    [[PASSWORD, 'mavi-kedi-dansi'], 'the two passwords are not the same'],
    [[PASSWORD], 'no password was typed'],
    [[], 'no password was typed'],
  ]) {
    assert.equal((await refusal(add(...typed))).stderr.trim(), `Refused, nothing was changed: ${reason}`, JSON.stringify(typed));
  }
  assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0);

  const output = await add(PASSWORD, PASSWORD);
  assert.match(output, /added with the password you chose/);
  assert.ok(!output.includes(PASSWORD), 'the password was shown on the screen');
  assert.equal((await bank.login('felixstaff')).body.role, 'staff');
});

attack('a bank with people in it is only emptied after a typed yes', async (bank) => {
  await bank.customer('ali', 1000);
  // A copy, because the running bank holds its own file
  const copy = join(bank.dir, 'copy.db');
  bank.db.prepare('VACUUM INTO ?').run(copy);
  const users = () => {
    const db = new DatabaseSync(copy, { readOnly: true });
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM users').get();
    db.close();
    return n;
  };
  for (const input of ['', '\n', 'y\n', 'no\n', 'yes please\n']) {
    const { stdout, stderr } = await refusal(bank.tool('build-db', { BANK_DB: copy, input }));
    assert.match(stdout, /In it now: 1 users, 1 accounts and 1 ATMs/);
    assert.equal(stderr.trim(), 'Nothing was changed.');
    assert.equal(users(), 1, JSON.stringify(input));
  }
  assert.match(await bank.tool('build-db', { BANK_DB: copy, input: 'YES\n' }), /Backup: [\s\S]*An empty bank was built/);
  assert.equal(users(), 0);
  const [saved, ...more] = readdirSync(join(bank.dir, 'backups'));
  assert.deepEqual([/before-reset\.db$/.test(saved), more], [true, []]);
  const kept = new DatabaseSync(join(bank.dir, 'backups', saved), { readOnly: true });
  assert.deepEqual(contents(kept), contents(bank.db));
  kept.close();
  // Nobody in it: nothing to lose, so no question
  assert.doesNotMatch(await bank.tool('build-db', { BANK_DB: copy }), /Type yes/);
  // A file it can't read may still be somebody's bank
  writeFileSync(copy, 'this is not a database, but maybe it was one');
  assert.match((await refusal(bank.tool('build-db', { BANK_DB: copy }))).stdout, /cannot read/);
  assert.match(readFileSync(copy, 'utf8'), /maybe it was one/);
});

attack('a bank that is open is not emptied, even after a yes', { skip: process.platform !== 'win32' }, async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const { stderr } = await refusal(bank.tool('build-db', { input: 'yes\n' }));
  assert.match(stderr, /^The bank is open in another program, nothing was changed\./);
  assert.equal(bank.balance(ali), 1000);
  assert.equal((await bank.login('ali')).status, 201);
});

// ---------- Case 21: my password and my devices ----------

attack('a changed password logs out every other device, and the old one opens nothing', async (bank) => {
  const ali = await bank.customer('ali');
  const phone = (await bank.login('ali')).body.token;
  assert.equal((await changePassword(bank, ali.token, PASSWORD, NEW_PASSWORD)).status, 200);
  assert.equal((await get(bank, '/me', ali.token)).status, 200, 'the device that changed it was logged out');
  assert.equal((await get(bank, '/me', phone)).status, 401);
  assert.equal((await bank.login('ali')).status, 401);
  assert.equal((await bank.login('ali', NEW_PASSWORD)).status, 201);
  // Staff can do it too
  const staff = await bank.staff();
  assert.equal((await changePassword(bank, staff.token, staff.password, NEW_PASSWORD)).status, 200);
});

attack('a thief with the open page can\'t change the password, and easy ones are refused', async (bank) => {
  const ali = await bank.customer('ali');
  for (const [password, reason] of [['123456789', /too easy/], ['kisa', /at least 9/], [undefined, /at least 9/], [['x'], /at least 9/], [PASSWORD, /same as the old/]]) {
    assert.match((await changePassword(bank, ali.token, PASSWORD, password)).body.error, reason);
  }
  const thief = (await bank.login('ali')).body.token;
  assert.equal((await changePassword(bank, thief, undefined, NEW_PASSWORD)).status, 403);
  assert.deepEqual([(await changePassword(bank, thief, 'wrong-1', NEW_PASSWORD)).status, (await changePassword(bank, thief, 'wrong-2', NEW_PASSWORD)).status,
    (await changePassword(bank, thief, 'wrong-3', NEW_PASSWORD)).status], [403, 403, 401]);
  assert.equal((await get(bank, '/me', thief)).status, 401);
  assert.equal((await bank.login('ali')).status, 201, 'the password was changed after all');
  assert.equal(bank.errors, '');
});

attack('logging in with the old password while it is being changed leaves no open door', { servers: 4 }, async (bank) => {
  const ali = await bank.customer('ali');
  const logins = many(12, () => bank.login('ali'));
  const change = changePassword(bank, ali.token, PASSWORD, NEW_PASSWORD);
  const answers = await logins;
  assert.equal((await change).status, 200);
  for (const { body } of answers) if (body.token) assert.equal((await get(bank, '/me', body.token)).status, 401, 'an old-password login is still open');
  assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 1);
});

attack('a login that was checked before the change is refused after it', async (bank) => {
  const ali = await bank.customer('ali');
  const code = `import('${pathToFileURL(join(root, 'src', 'guard.mjs'))}').then(async ({ startSession }) => {
    await startSession({ userId: ${ali.userId}, passwordHash: 'the old fingerprint' }).then(() => console.log('open'), (error) => console.log(error.message)); })`;
  const program = spawn(process.execPath, ['-e', code], { env: { ...process.env, BANK_DB: bank.file } });
  let output = '';
  program.stdout.on('data', (part) => { output += part; });
  await once(program, 'close');
  assert.equal(output.trim(), 'the password was just changed, please log in again');
});

attack('I see my devices and can log out the others, but nobody else\'s', async (bank) => {
  const ali = await bank.customer('ali', 0, 'TRY', 'Ali Yılmaz');
  const ayse = await bank.customer('ayse');
  const phone = (await bank.login('ali')).body.token;
  const { body } = await get(bank, '/me', phone);
  assert.deepEqual([body.username, body.name, body.role, body.devices.map((device) => device.here)], ['ali', 'Ali Yılmaz', 'customer', [true, false]]);
  assert.ok(!JSON.stringify(body).includes('hash'));
  assert.equal((await bank.send('DELETE', '/sessions/others', { token: phone })).status, 200);
  assert.deepEqual([(await get(bank, '/me', phone)).status, (await get(bank, '/me', ali.token)).status, (await get(bank, '/me', ayse.token)).status], [200, 401, 200]);
  for (const [method, path] of [['GET', '/me'], ['POST', '/password'], ['DELETE', '/sessions/others'], ['GET', '/overview'], ['GET', '/recipients'], ['GET', '/notifications'], ['POST', '/notifications/seen'], ['GET', '/orders'], ['POST', '/orders'], ['POST', '/orders/1/stop'], ['POST', '/accounts/1/name'], ['GET', '/accounts/1/statement'], ['POST', '/accounts/1/close']]) {
    assert.equal((await bank.send(method, path)).status, 401, path);
  }
});

// ---------- Case 22: the pages on the phone, and as an app ----------

attack('the app can be installed: every file the pages and the app need is really there', async (bank) => {
  const read = (path) => bank.rawSend('GET', path);
  const app = JSON.parse((await read('/app.webmanifest')).text);
  assert.deepEqual([app.display, app.start_url], ['standalone', '/']);
  const needed = new Set(app.icons.map((icon) => icon.src));
  for (const page of ['/index.html', '/customer.html', '/staff.html']) {
    const { text } = await read(page);
    assert.match(text, /name="viewport"[^>]*width=device-width/, page);
    for (const [, path] of text.matchAll(/(?:href|src)="(\/[^"#]+)/g)) needed.add(path);
    // Every menu button opens a section that exists, with a place for its messages
    for (const [, name] of text.matchAll(/data-(?:section|go)="([a-z]+)"/g)) assert.match(text, new RegExp(`<section id="${name}"[\\s\\S]*?message-place`), `${page} ${name}`);
  }
  assert.ok(needed.size >= 8);
  for (const path of needed) {
    const answer = await read(path);
    assert.equal(answer.status, 200, path);
    assert.match(answer.headers['cache-control'], /no-store/, path);
  }
});

attack('a name can never become a formula in Excel, and the file has the right numbers', async () => {
  const { statementFile } = await import(pathToFileURL(join(root, 'web', 'statement.js')));
  const row = (more) => ({ date: '2026-12-22 09:00:00.000', type: 'sent', name: 'Ayşe', amount: 123456, balance: 7, state: null, ...more });
  const file = statementFile({ currency: 'TRY' }, { rows: [row(), row({ type: 'deposit', name: null }), row({ name: '=HYPERLINK("x")' }), row({ name: '+1' }), row({ name: '@x' }), row({ note: '=1+1' })] });
  const lines = file.split('\r\n');
  assert.ok(file.startsWith('\uFEFF"Date"'));
  assert.match(lines[1], /;"Sent";"Ayşe";"";"";-1234,56;0,07;"TRY"$/);
  assert.match(lines[2], /;"Deposit";"ATM";"";"";1234,56;0,07;"TRY"$/);
  assert.match(lines[3], /;"'=HYPERLINK\(""x""\)";/);
  assert.doesNotMatch(file, /"[=+@]/);
});

attack('after a lost answer the page sends the same receipt number again', async () => {
  const { BankAnswer, needsSameId } = await import(pathToFileURL(join(root, 'web', 'api.js')));
  // 0 = no answer, 500/503 = who knows, 403 = the password comes next. 429 = "too many messages": that's about this try,
  // the one before may have counted. The rest means: nothing happened, start fresh
  assert.deepEqual([0, 500, 503, 403, 400, 409, 429].map((status) => needsSameId(new BankAnswer(status, 'x'))), [true, true, true, true, false, false, true]);
});

// ---------- Case 40: a test bank with made-up people ----------

attack('the test bank is filled once, everything in it is right, and the real bank never gets easy passwords', async (bank) => {
  const file = join(bank.dir, 'test.db');
  const env = { BANK_DB: file, TEST_BANK: '1' };
  await bank.tool('build-db', '--if-missing', env);
  // Without the sign of the test bank, nothing happens
  await assert.rejects(bank.tool('fill-test-bank', { BANK_DB: file, TEST_BANK: '' }), /only for the test bank/);
  await assert.rejects(bank.tool('fill-test-bank', { BANK_DB: '', TEST_BANK: '1' }), /only for the test bank/);
  assert.match(await bank.tool('fill-test-bank', env), /The test bank is ready: 8 accounts/);
  const db = new DatabaseSync(file, { readOnly: true });
  const count = () => ['users', 'accounts', 'transfers', 'entries', 'loans'].map((table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
  const before = count();
  assert.deepEqual(before, [7, 8, 11, 19, 2]);
  assert.match(await bank.tool('fill-test-bank', env), /already has people in it/);
  assert.deepEqual(count(), before);
  db.close();
  assert.match(await bank.tool('check', env), /8 accounts/);
  // A bank with people in it is never filled, whatever it's called
  const ali = await bank.customer('ali', 1000);
  assert.match(await bank.tool('fill-test-bank', { BANK_DB: bank.file, TEST_BANK: '1' }), /already has people in it/);
  assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
  assert.equal(bank.balance(ali), 1000);
  assert.deepEqual((await get(bank, '/bank')).body, { test: false });
});

attack('the people in the test bank can log in with 1234, and see what is prepared for them', { fill: true }, async (bank) => {
  assert.deepEqual((await get(bank, '/bank')).body, { test: true });
  const login = async (username) => (await bank.login(username, '1234')).body;
  for (const username of ['ali', 'ayse', 'mehmet', 'kerem']) assert.equal((await login(username)).role, 'customer');
  const { token, role } = await login('zeynep');
  assert.equal(role, 'staff');
  assert.equal((await get(bank, '/staff/log', token)).status, 200, 'zeynep is a boss');
  assert.equal((await get(bank, '/staff/log', (await login('can')).token)).status, 403);
  assert.deepEqual((await get(bank, '/staff/loans', token)).body.map((loan) => loan.state), ['waiting', 'active']);
  assert.deepEqual((await get(bank, '/staff/check', token)).body, { checked: 8, wrong: [] });
  // Somebody new still needs a good password
  assert.equal((await bank.send('POST', '/users', { body: { username: 'veli', name: 'Veli Kaya', password: '1234' } })).status, 400);
});

// ---------- Case 46: the bank on a phone, over the Wi-Fi ----------

// The second door. It opens a moment after the first one
async function phoneDoor(bank) {
  let answer;
  await until(async () => { answer = await get(bank, '/phone-info'); return answer.status === 200; });
  return answer.body;
}
// Like a phone that installed the certificate: anything that isn't really the bank is refused
const phone = (door, root, method, path, { token, body, headers } = {}) => new Promise((resolve, reject) => {
  const message = secureRequest(new URL(path, door.bank), { method, ca: root, agent: false, checkServerIdentity: (_, cert) => checkServerIdentity(new URL(door.bank).hostname, cert), headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers } }, (answer) => {
    let text = '';
    answer.on('data', (part) => { text += part; });
    answer.on('end', () => { let json; try { json = JSON.parse(text); } catch { json = text; } resolve({ status: answer.statusCode, body: json, headers: answer.headers }); });
  });
  message.on('error', reject);
  message.end(body && JSON.stringify(body));
});
const rootOf = async (door) => (await fetch(`${door.setup}ledger-bank.crt`)).text();

attack('a customer can do everything on the phone, and the staff and the ATM can do nothing there', { wifi: true }, async (bank) => {
  const ali = await bank.customer('ali', 50_000);
  const ayse = await bank.customer('ayse');
  const zeynep = await bank.staff();
  const door = await phoneDoor(bank);
  const root = await rootOf(door);
  const ask = (...message) => phone(door, root, ...message);
  assert.match((await ask('GET', '/')).body, /Ledger Bank/);
  const { status, body } = await ask('POST', '/sessions', { body: { username: 'ali', password: PASSWORD } });
  assert.deepEqual([status, body.role], [201, 'customer']);
  const page = { 'Sec-Fetch-Site': 'same-origin', Origin: door.bank.slice(0, -1) }; // what the phone's browser adds
  const sent = await ask('POST', '/transfers', { token: body.token, headers: page, body: { senderId: ali.accountId, receiverId: ayse.accountId, amount: 1000, shownBalance: 50_000, requestId: randomUUID() } });
  assert.equal(sent.status, 201);
  assert.equal(bank.balance(ayse), 1000);

  // The right staff password is worth nothing here, and leaves no login behind
  const logins = () => bank.db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;
  const before = logins();
  assert.equal((await ask('POST', '/sessions', { body: { username: 'zeynep', password: zeynep.password } })).status, 403);
  assert.equal(logins(), before);
  for (const [method, path] of [...STAFF_PAGES, ['GET', '/STAFF/overview'], ['GET', '/staff/overview/'], ['GET', '/me'], ['DELETE', '/sessions/others']]) {
    assert.equal((await ask(method, path, { token: zeynep.token })).status, 403, `${method} ${path}`);
  }
  for (const [method, path] of [['POST', '/deposits'], ['POST', '/withdrawals'], ['POST', '/withdrawals/result'], ['POST', '/Deposits/'], ['GET', '/this-atm'], ['GET', '/phone-info']]) {
    const answer = await ask(method, path, { token: body.token, headers: { 'Atm-Key': bank.atm.key }, body: method === 'POST' ? { accountId: ali.accountId, amount: 5000, requestId: randomUUID() } : undefined });
    assert.equal(answer.status, 403, path);
  }
  assert.equal(bank.balance(ali), 49_000);
  // At the bank's own computer everything still works
  assert.equal((await get(bank, '/staff/overview', zeynep.token)).status, 200);
  assert.equal((await bank.cash('deposits', ali, 100)).status, 201);
});

attack('other websites can\'t use the Wi-Fi door, and each door only has its own name', { wifi: true }, async (bank) => {
  const ali = await bank.customer('ali', 100);
  const door = await phoneDoor(bank);
  const root = await rootOf(door);
  const [here, port] = [door.bank.slice(0, -1), new URL(door.bank).port];
  const status = async (headers, method = 'GET', path = '/accounts') => (await phone(door, root, method, path, { token: ali.token, headers })).status;
  assert.equal(await status({}), 200);
  assert.equal(await status({ 'Sec-Fetch-Site': 'same-origin', Origin: here }), 200);
  for (const headers of [{ Origin: 'https://evil.example' }, { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }, { 'Sec-Fetch-Site': 'same-origin', Origin: here.replace('https', 'http') },
    { 'Sec-Fetch-Site': 'same-origin', Origin: bank.url }, { 'Sec-Fetch-Site': 'same-origin', Origin: door.setup.slice(0, -1) }, { Host: `evil.example:${port}` }, { Host: `127.0.0.1:${port}` }, { Host: 'localhost' },
    { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' }]) assert.equal(await status(headers), 403, JSON.stringify(headers));
  // The button on the setup page opens the first page, and only that
  const link = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' };
  assert.equal(await status(link, 'GET', '/'), 200);
  assert.equal(await status(link, 'GET', '/customer.html'), 403);
  assert.equal(await status(link, 'POST', '/'), 403);
  assert.equal(await status({ ...link, Host: 'evil.example' }, 'GET', '/'), 403);
  // The first door doesn't answer to the name of the second one, or to such a link
  assert.equal((await bank.rawSend('GET', '/', { headers: { Host: `127.0.0.2:${new URL(bank.url).port}` } })).status, 403);
  assert.equal((await bank.rawSend('GET', '/', { headers: link })).status, 403);
  // The setup page knows three things
  for (const path of ['bank.db', 'accounts', '../package.json', 'ledger-bank.crt?x', 'certificates.json']) assert.equal((await fetch(door.setup + path)).status, 404, path);
  assert.equal((await fetch(door.setup, { method: 'POST' })).status, 404);
  assert.match(await (await fetch(door.setup)).text(), new RegExp(`href="${door.bank}"`));
  assert.ok(!(await rootOf(door)).includes('PRIVATE'));
});

attack('without WIFI=1 no phone can reach the bank', async (bank) => {
  assert.equal((await get(bank, '/phone-info')).status, 404);
  const port = Number(new URL(bank.url).port);
  const reached = await new Promise((resolve) => {
    const socket = connect(port, '127.0.0.2', () => { socket.destroy(); resolve(true); });
    socket.on('error', () => resolve(false));
  });
  assert.equal(reached, false);
});

attack('the certificate only fits this home network, can sign nothing, and stays the same tomorrow', async (bank) => {
  const { loadCertificates } = await import(pathToFileURL(join(root, 'src', 'certificate.mjs')).href);
  const folder = join(bank.dir, 'keys');
  const first = loadCertificates(folder, '192.168.1.121');
  const [cert, rootCert] = [new X509Certificate(first.cert), new X509Certificate(first.root)];
  assert.deepEqual([rootCert.ca, cert.ca, first.fresh], [true, false, true]);
  assert.ok(!cert.raw.includes(Buffer.from('30030101ff', 'hex')), 'it says itself that it may sign'); // .ca above also needs the right key usage
  assert.ok(cert.verify(rootCert.publicKey) && rootCert.verify(rootCert.publicKey) && cert.checkIssued(rootCert));
  for (const address of ['192.168.1.1', '192.168.1.254']) assert.ok(cert.checkIP(address), address);
  for (const address of ['192.168.2.121', '192.168.1.255', '8.8.8.8']) assert.equal(cert.checkIP(address), undefined, address);
  assert.equal(cert.checkHost('google.com'), undefined);
  assert.ok(Date.parse(cert.validTo) - Date.now() < 825 * 86_400_000, 'an iPhone refuses more than 825 days');
  assert.deepEqual(cert.keyUsage, ['1.3.6.1.5.5.7.3.1']);
  // The root's secret key is gone: the file has only one key, and it isn't the root's
  const file = readFileSync(join(folder, 'certificates.json'), 'utf8');
  assert.equal(file.split('BEGIN PRIVATE KEY').length - 1, 1);
  assert.ok(!rootCert.checkPrivateKey((await import('node:crypto')).createPrivateKey(first.key)));
  // Another number in the same network: the phone needs nothing new. Another network, too old, or a broken file: new
  const same = loadCertificates(folder, '192.168.1.7');
  assert.deepEqual([same.root, same.fresh], [first.root, false]);
  const later = Date.now() + 775 * 86_400_000;
  assert.equal(loadCertificates(folder, '192.168.1.7', later - 10 * 86_400_000).fresh, false);
  assert.equal(loadCertificates(folder, '192.168.1.7', later).fresh, true);
  assert.equal(loadCertificates(folder, '10.0.0.5').fresh, true);
  writeFileSync(join(folder, 'certificates.json'), '{"cert":"x"}');
  assert.equal(loadCertificates(folder, '10.0.0.5').fresh, true);
});

attack('the Wi-Fi door only opens on a home network', async (bank) => {
  bank.db.exec(`PRAGMA application_id = ${(await import(pathToFileURL(join(root, 'src', 'test-mark.mjs')).href)).TEST_BANK_MARK}`);
  for (const address of ['8.8.8.8', '172.32.0.1', '100.64.0.1', '169.254.1.1', '0.0.0.0', '::']) {
    const program = spawn(process.execPath, [join(root, 'src', 'server.mjs')], { env: { ...process.env, PORT: String(20_000 + Math.floor(Math.random() * 20_000)), BANK_DB: bank.file, TEST_BANK: '1', WIFI: '1', WIFI_ADDRESS: address, WIFI_FOLDER: join(bank.dir, 'no') } });
    let text = '';
    program.stderr.on('data', (part) => { text += part; });
    const tooLong = setTimeout(() => program.kill(), 10_000); // it stayed open: that's the mistake
    const [code] = await once(program, 'close');
    clearTimeout(tooLong);
    assert.equal(code, 1, address);
    assert.match(text, /not on a home network/);
  }
  assert.ok(!existsSync(join(bank.dir, 'no')));
});

attack('phone-test-bank.bat opens nothing unless somebody says it is their own Wi-Fi', { skip: process.platform !== 'win32' }, async (bank) => {
  for (const answer of ['', '\n', 'n\n', 'maybe\n']) {
    const program = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'start.ps1')], { env: { ...process.env, PORT: String(20_000 + Math.floor(Math.random() * 20_000)), NO_BROWSER: '1', TEST_BANK: '1', WIFI: '1', WIFI_ADDRESS: '127.0.0.2', BANK_DB: join(bank.dir, 'never.db') } });
    let text = '';
    program.stdout.on('data', (part) => { text += part; });
    program.stdin.end(answer);
    const [code] = await once(program, 'close');
    assert.equal(code, 1);
    assert.match(text, /Nothing was opened/);
  }
  assert.ok(!existsSync(join(bank.dir, 'never.db')));
});

attack('the QR code says the right thing', async () => {
  const { qrCode } = await import(pathToFileURL(join(root, 'web', 'qr.js')).href);
  // Compared once with a well-known program (python qrcode) for 9 texts and all 8 masks. This one is written down:
  const rows = qrCode('http://192.168.1.121:3080/', 0).map((row) => parseInt(row.map(Number).join(''), 2).toString(36)).join(' ');
  assert.equal(rows, 'jtxtr a5yyp ek4m5 ejbrx ejcd9 a5uf5 jvfy7 1mv4 iozpg 4plcx fl3sn etl2q a7be3 6zzl5 bu1fb 780dm ev6d4 2j33 jv58z a7xgb ekpv4 ejbmc ek2hl a6ufu jwa1v');
  assert.equal(qrCode('x'.repeat(106)).length, 37);
  assert.throws(() => qrCode('x'.repeat(107)), /too long/);
});

// ---------- Case 52: the ATM page after F5 ----------

attack('the ATM finds the cash that is coming out again, for the right customer, machine and time only', async (bank) => {
  const [ali, ayse] = [await bank.customer('ali', 100_000), await bank.customer('ayse', 100_000)];
  const other = bank.addAtm();
  const coming = async (who, atm = bank.atm.key) => {
    const { status, body } = await bank.send('GET', '/withdrawals/waiting', { token: who?.token, atm });
    return status === 200 ? body : status;
  };
  await bank.cash('withdrawals', ali, 5000, 'W1');
  await bank.cash('withdrawals', ali, 700, 'W2');
  const [first, second] = [{ requestId: 'W1', amount: 5000, currency: 'TRY', accountId: ali.accountId }, { requestId: 'W2', amount: 700, currency: 'TRY', accountId: ali.accountId }];
  assert.deepEqual(await coming(ali), [first, second]);
  const again = { token: (await bank.login('ali')).body.token };
  assert.deepEqual(await coming(again), [first, second], 'after a new login');
  assert.deepEqual([await coming(ayse), await coming(ali, other.key)], [[], []]);
  assert.deepEqual([await coming(ali, 'x'), await coming(undefined), await coming(await bank.staff())], [401, 401, 403]);
  await bank.result('W1', 'paid');
  assert.deepEqual(await coming(ali), [second]);
  // Later only the staff decides: the customer has walked away with the cash
  bank.db.exec("DROP TRIGGER entries_no_update; UPDATE entries SET created_date = strftime('%Y-%m-%d %H:%M:%f', 'now', '-14 minutes')");
  assert.deepEqual(await coming(ali), [second]);
  bank.db.exec("UPDATE entries SET created_date = strftime('%Y-%m-%d %H:%M:%f', 'now', '-16 minutes')");
  assert.deepEqual(await coming(ali), []);
});

// ---------- Case 56: only the test bank may be on the Wi-Fi ----------

attack('a bank with real people refuses to open for the Wi-Fi', async (bank) => {
  for (const TEST_BANK of ['', '0', 'yes']) {
    const port = 20_000 + Math.floor(Math.random() * 20_000);
    const program = spawn(process.execPath, [join(root, 'src', 'server.mjs')], { env: { ...process.env, PORT: String(port), BANK_DB: bank.file, TEST_BANK, WIFI: '1', WIFI_ADDRESS: '127.0.0.2', WIFI_FOLDER: join(bank.dir, 'no'), WIFI_PORT: String(port + 1), SETUP_PORT: String(port + 2) } });
    let [text, said] = ['', ''];
    program.stderr.on('data', (part) => { text += part; });
    program.stdout.on('data', (part) => { said += part; });
    const tooLong = setTimeout(() => program.kill(), 10_000); // it stayed open: that's the mistake
    const [code] = await once(program, 'close');
    clearTimeout(tooLong);
    assert.deepEqual([code, said], [1, ''], `TEST_BANK=${TEST_BANK}`);
    assert.equal(text.trim().split('\n').length, 1);
    assert.match(text, /Only the test bank may be on the Wi-Fi/);
  }
  assert.ok(!existsSync(join(bank.dir, 'no')));
  assert.match(readFileSync(join(root, 'phone-test-bank.bat'), 'utf8'), /set "TEST_BANK=1"/);
});

// ---------- Case 61: the test bank has a mark inside ----------

const markOf = (file) => read(file, 'PRAGMA application_id')[0].application_id;
// The server with the Wi-Fi door: code = undefined means it stayed open
async function openForWifi(bank, file) {
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const program = spawn(process.execPath, [join(root, 'src', 'server.mjs')], { env: { ...process.env, PORT: String(port), BANK_DB: file, TEST_BANK: '1', WIFI: '1', WIFI_ADDRESS: '127.0.0.2', WIFI_FOLDER: join(bank.dir, 'no'), WIFI_PORT: String(port + 1), SETUP_PORT: String(port + 2) } });
  let [text, said] = ['', ''];
  program.stderr.on('data', (part) => { text += part; });
  program.stdout.on('data', (part) => { said += part; });
  const tooLong = setTimeout(() => program.kill(), 10_000);
  const [code] = await once(program, 'close');
  clearTimeout(tooLong);
  return { code, text, said };
}

attack('typing TEST_BANK=1 is not enough for the Wi-Fi, the bank needs the mark inside', async (bank) => {
  const { code, text, said } = await openForWifi(bank, bank.file);
  assert.deepEqual([code, said], [1, '']);
  assert.equal(text.trim().split('\n').length, 1);
  assert.match(text, /no mark of one\. Delete the folder db\\test and start again/);
  assert.ok(!existsSync(join(bank.dir, 'no')), 'a door was opened before');
});

attack('only filling an empty bank marks it, and a backup and an upgrade keep the mark', async (bank) => {
  const file = join(bank.dir, 'test.db');
  const env = { BANK_DB: file, TEST_BANK: '1' };
  await bank.tool('build-db', '--if-missing', env);
  assert.equal(markOf(file), 0);
  await bank.tool('fill-test-bank', env);
  const mark = markOf(file);
  assert.notEqual(mark, 0);
  const [made] = (await bank.tool('backup', env)).match(/bank-[\w-]+\.db/);
  assert.equal(markOf(join(bank.dir, 'backups', made)), mark);
  const old = join(bank.dir, 'old.db');
  writeAsVersion({ file }, old, 20);
  run(old, `PRAGMA application_id = ${mark}`);
  await bank.tool('upgrade-db', { BANK_DB: old });
  assert.equal(markOf(old), mark);
  // The computer went off while it was filled: people, but not all of them
  run(file, `PRAGMA application_id = ${FILLING_MARK}`);
  assert.match((await refusal(bank.tool('fill-test-bank', env))).stderr, /cut off/);
  // A bank with people in it is never marked
  await bank.customer('ali', 1000);
  await bank.tool('fill-test-bank', { BANK_DB: bank.file, TEST_BANK: '1' });
  assert.equal(markOf(bank.file), 0);
});
