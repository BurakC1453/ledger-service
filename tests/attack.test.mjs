// Every attack we could think of. Run them all with: npm test

import { X509Certificate, createHash, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { request as secureRequest } from 'node:https';
import { connect } from 'node:net';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { checkServerIdentity } from 'node:tls';
import { pathToFileURL } from 'node:url';
import { FILLING_MARK } from '../src/test-mark.mjs';
import { MAX_DEPOSIT, PASSWORD, root, startBank } from './bank.mjs';

// Runs one attack against its own fresh bank
// SHARD=2/4: only every 4th attack, starting with the 2nd. Four of these at once are much faster than one long run
const [shard, shards] = (process.env.SHARD ?? '1/1').split('/').map(Number);
let attackNumber = 0;

function attack(name, options, run) {
  if (run === undefined) [options, run] = [{}, options];
  if (attackNumber++ % shards !== shard - 1) return;
  test(name, { timeout: 90_000, skip: options.skip }, async () => {
    // The limits start again every minute, so these attacks must not run while the minute changes
    if (options.loginLimit || options.sameMinute) {
      const second = new Date().getSeconds();
      if (second > 35) await new Promise((resolve) => setTimeout(resolve, (61 - second) * 1000));
    }
    const bank = await startBank(options);
    let problem;
    try {
      await run(bank);
    } catch (error) {
      problem = error;
    }
    // If the attack failed, that's the error to show, not a file that can't be deleted because of it
    await bank.stop().catch((error) => { problem ??= error; });
    if (problem !== undefined) throw problem;
  });
}

const count = (answers, status) => answers.filter((answer) => answer.status === status).length;

attack('a normal day works', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse');
  assert.equal((await bank.transfer(ali, { receiverId: ayse.accountId, amount: 300, shownBalance: 1000 })).body.balance, 700);
  assert.equal((await bank.cash('withdrawals', ayse, 100)).body.balance, 200);
  const history = (await bank.send('GET', `/accounts/${ayse.accountId}/history`, { token: ayse.token })).body;
  assert.equal(history.rows.length, 2);
  assert.equal(bank.errors, '');
});

// ---------- Pretending to be someone else ----------

attack("the thief can't move Ali's money", async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const thief = await bank.customer('thief');
  const body = { senderId: ali.accountId, receiverId: thief.accountId, amount: 1000, shownBalance: 1000, requestId: 'x' };
  const stolenHash = bank.db.prepare('SELECT token_hash FROM sessions WHERE user_id = ?').get(ali.userId).token_hash;
  for (const token of [thief.token, undefined, '', '1', stolenHash, `${ali.token}x`, "' OR 1=1 --"]) {
    const answer = await bank.send('POST', '/transfers', { token, body });
    assert.ok([400, 401].includes(answer.status), `token ${token}: ${answer.status}`);
  }
  assert.equal(bank.balance(ali), 1000);
});

attack("the thief can't look at Ali's account", async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const thief = await bank.customer('thief');
  assert.equal((await bank.send('GET', `/accounts/${ali.accountId}/history`, { token: thief.token })).status, 400);
  const list = (await bank.send('GET', '/accounts', { token: thief.token })).body;
  assert.deepEqual(list.map((account) => account.id), [thief.accountId]);
});

attack('cash needs a real machine and the real customer', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const thief = await bank.customer('thief');
  for (const atm of [undefined, '', '1', "' OR 1=1 --"]) {
    assert.equal((await bank.send('POST', '/deposits', {
      token: thief.token, atm, body: { accountId: thief.accountId, amount: 1_000_000, requestId: 'x' },
    })).status, 401);
  }
  assert.equal((await bank.cash('withdrawals', { token: thief.token, accountId: ali.accountId }, 100)).status, 400);
  assert.equal((await bank.cash('withdrawals', { accountId: ali.accountId }, 100)).status, 401);
  bank.db.prepare("UPDATE atms SET status = 'closed' WHERE id = ?").run(bank.atm.id);
  assert.equal((await bank.cash('deposits', thief, 1_000_000)).status, 401);
  assert.equal(bank.total(), 1000);
});

// ---------- Strange messages ----------

attack('strange values never move money or crash the server', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 1000);
  const strange = [null, undefined, '', '1', '1 OR 1=1', -1, 0, 0.5, 1e300, 9007199254740993, true, [], [1], {}, { accountId: 1 }, { $gt: 0 }];
  const good = { senderId: ali.accountId, receiverId: ayse.accountId, amount: 1, shownBalance: 1000 };

  for (const field of ['senderId', 'receiverId', 'amount', 'shownBalance']) {
    for (const value of strange) {
      const answer = await bank.transfer(ali, { ...good, [field]: value });
      assert.equal(answer.status, 400, `${field} = ${JSON.stringify(value)}: ${answer.status}`);
    }
  }
  for (const what of ['deposits', 'withdrawals']) {
    for (const value of strange) {
      assert.equal((await bank.cash(what, ali, value)).status, 400, `${what} of ${JSON.stringify(value)}`);
      assert.equal((await bank.cash(what, { ...ali, accountId: value }, 1)).status, 400);
    }
  }
  for (const value of strange) {
    assert.equal((await bank.login(value, value)).status, 401);
    assert.equal((await bank.send('POST', '/users', { body: { username: value, password: value, name: value } })).status, 400);
    assert.equal((await bank.send('POST', '/accounts', { token: ali.token, body: { currency: value } })).status, 400);
  }
  assert.equal(bank.balance(ali), 1000);
  assert.equal(bank.balance(ayse), 1000);
  assert.equal(bank.errors, '');
});

attack('broken messages get a short answer without details', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  for (const text of ['{oops', 'null', '"text"', '[]', '[1,2]', '{"__proto__":{"amount":1}}', `{"x":"${'a'.repeat(200_000)}"}`, '['.repeat(50_000)]) {
    const answer = await bank.send('POST', '/transfers', { token: ali.token, text });
    assert.ok(answer.status >= 400 && answer.status < 500, `${text.slice(0, 20)}: ${answer.status}`);
    assert.deepEqual(Object.keys(answer.body), ['error']);
  }
  for (const path of ['/accounts/%ZZ/history', '/accounts/1/history?before=1&before=2', '/accounts/1/history?before=x', '/accounts/1;DROP TABLE users/history', '/../db/bank.db', '/nothing']) {
    const answer = await bank.send('GET', path, { token: ali.token });
    assert.ok(answer.status >= 400 && answer.status < 500, `${path}: ${answer.status}`);
  }
  assert.equal(bank.errors, '');
});

attack('SQL injection does nothing', async (bank) => {
  await bank.customer('ali', 1000);
  for (const evil of ["ali' --", "' OR 1=1 --", "x'); DROP TABLE users; --", 'ali" OR ""="', 'ali\u0000', 'ali\n']) {
    assert.equal((await bank.login(evil)).status, 401);
    assert.equal((await bank.login('ali', evil)).status, 401);
    assert.equal((await bank.send('POST', '/users', { body: { username: evil, password: PASSWORD, name: 'Thief Test' } })).status, 400);
    bank.db.exec('DELETE FROM wrong_logins');
  }
  assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
});

attack('when our own code breaks, the customer learns nothing about it', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  bank.db.exec('DROP TABLE sessions');
  const answer = await bank.send('GET', '/accounts', { token: ali.token });
  assert.equal(answer.status, 500);
  assert.doesNotMatch(JSON.stringify(answer.body), /sessions|sql|table/i);
});

// ---------- Guessing passwords ----------

attack('after 3 wrong passwords even the right one has to wait', async (bank) => {
  await bank.customer('ali');
  for (let i = 0; i < 3; i++) assert.equal((await bank.login('ali', 'wrong-password')).status, 401);
  assert.equal((await bank.login('ali')).status, 401);
  bank.db.exec("UPDATE wrong_logins SET locked_until = datetime('now', '-1 second')");
  assert.equal((await bank.login('ali')).status, 201);
});

attack('guessing at 4 servers at the same moment gives no extra tries', { servers: 4 }, async (bank) => {
  await bank.customer('ali');
  // Write down every try that the bank really checked
  bank.db.exec(`
    CREATE TABLE checked (id INTEGER PRIMARY KEY);
    CREATE TRIGGER count_new AFTER INSERT ON wrong_logins BEGIN INSERT INTO checked VALUES (NULL); END;
    CREATE TRIGGER count_tries AFTER UPDATE OF failed ON wrong_logins BEGIN INSERT INTO checked VALUES (NULL); END;
  `);
  await Promise.all(Array.from({ length: 40 }, (_, i) => bank.login('ali', `wrong-password-${i}`)));
  assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM checked').get().n, 3);
  assert.equal((await bank.login('ali')).status, 401);
});

attack("login doesn't tell which usernames exist", async (bank) => {
  await bank.customer('ali');
  const known = await bank.login('ali', 'wrong-password');
  const unknown = await bank.login('nobody', 'wrong-password');
  assert.equal(known.status, unknown.status);
  assert.deepEqual(known.body, unknown.body);
});

attack('passwords everybody tries first are refused', async (bank) => {
  for (const password of ['123456789', '1234567890', 'password123', 'qwertyuiop', 'aaaaaaaaa', 'mehmet123456', 'MEHMET-mehmet']) {
    const answer = await bank.send('POST', '/users', { body: { username: 'mehmet', password, name: 'Mehmet Test' } });
    assert.equal(answer.status, 400, `"${password}" was accepted`);
  }
});

attack('a thief who tries logins nonstop is slowed down', { loginLimit: 10 }, async (bank) => {
  const answers = await Promise.all(Array.from({ length: 30 }, (_, i) => bank.login(`user${i}`)));
  assert.equal(count(answers, 429), 20);
});

attack('a flood of logins does not freeze the bank for everybody else', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  let flooding = true;
  const flood = Promise.allSettled(Array.from({ length: 60 }, (_, i) => bank.login(`user${i}`))).then(() => { flooding = false; });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const waits = [];
  while (flooding && waits.length < 15) {
    const start = performance.now();
    await bank.send('GET', '/accounts', { token: ali.token });
    waits.push(performance.now() - start);
  }
  await flood;
  waits.sort((a, b) => a - b);
  const typical = waits[Math.floor(waits.length / 2)];
  assert.ok(typical < 60, `Ali usually waited ${Math.round(typical)} ms to see his balance`);
});

// ---------- Stolen logins ----------

attack('a login ends after 5 quiet minutes and after logging out', async (bank) => {
  const ali = await bank.customer('ali');
  const other = (await bank.login('ali')).body.token;
  assert.equal((await bank.send('DELETE', '/sessions', { token: other })).status, 200);
  assert.equal((await bank.send('GET', '/accounts', { token: other })).status, 401);
  assert.equal((await bank.send('GET', '/accounts', { token: ali.token })).status, 200);
  bank.db.exec("UPDATE sessions SET expires_at = datetime('now', '-1 second')");
  assert.equal((await bank.send('GET', '/accounts', { token: ali.token })).status, 401);
});

attack("a stolen login can't be kept alive forever", async (bank) => {
  const ali = await bank.customer('ali');
  // The thief used it every 4 minutes, all day long
  bank.db.exec("UPDATE sessions SET started_at = datetime('now', '-9 hours')");
  assert.equal((await bank.send('GET', '/accounts', { token: ali.token })).status, 401);
});

attack("a closed user's login stops working, and nobody can send them money", async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const veli = await bank.customer('veli');
  bank.db.prepare("UPDATE users SET status = 'closed' WHERE id = ?").run(veli.userId);
  assert.equal((await bank.send('GET', '/accounts', { token: veli.token })).status, 401);
  assert.equal((await bank.transfer(ali, { receiverId: veli.accountId, amount: 100, shownBalance: 1000 })).status, 400);
  assert.equal(bank.balance(ali), 1000);
});

attack('300 lira never becomes 300 euro', async (bank) => {
  const ali = await bank.customer('ali', 1000, 'TRY');
  const ayse = await bank.customer('ayse', 1000, 'EUR');
  assert.equal((await bank.transfer(ali, { receiverId: ayse.accountId, amount: 300, shownBalance: 1000 })).status, 400);
  assert.equal(bank.balance(ali), 1000);
  assert.equal(bank.balance(ayse), 1000);
});

attack('a closed account is frozen: nothing goes in or out', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 1000);
  bank.db.prepare("UPDATE accounts SET status = 'closed' WHERE id = ?").run(ali.accountId);
  assert.equal((await bank.transfer(ali, { receiverId: ayse.accountId, amount: 1, shownBalance: 1000 })).status, 400);
  assert.equal((await bank.transfer(ayse, { receiverId: ali.accountId, amount: 1, shownBalance: 1000 })).status, 400);
  assert.equal((await bank.cash('deposits', ali, 1)).status, 400);
  assert.equal((await bank.cash('withdrawals', ali, 1)).status, 400);
  assert.equal(bank.balance(ali), 1000);
});

// ---------- Being fast, or sending things twice ----------

attack('100 withdrawals at once at 4 servers: only the money that is there', { servers: 4 }, async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const answers = await Promise.all(Array.from({ length: 100 }, () => bank.cash('withdrawals', ali, 100)));
  assert.equal(count(answers, 201), 10);
  assert.equal(count(answers, 400), 90);
  assert.equal(bank.balance(ali), 0);
});

attack('50 taps at once at 4 servers: one transfer', { servers: 4 }, async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse');
  await Promise.all(Array.from({ length: 50 }, () => bank.transfer(ali, { receiverId: ayse.accountId, amount: 10, shownBalance: 1000 })));
  assert.equal(bank.balance(ali), 990);
  assert.equal(bank.balance(ayse), 10);
});

attack('an old transfer message sent again later does not pay twice', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse');
  const message = { receiverId: ayse.accountId, amount: 300, shownBalance: 1000, requestId: 'T-001' };
  await bank.transfer(ali, message);
  // Ayse sends it back, so Ali's balance is 1000 again and matches the old message
  await bank.transfer(ayse, { receiverId: ali.accountId, amount: 300, shownBalance: 300 });
  await bank.transfer(ali, message);
  assert.equal(bank.balance(ali), 1000);
});

attack('a receipt number works once, for one request', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse');
  const message = { receiverId: ayse.accountId, amount: 300, shownBalance: 1000, requestId: 'T-001' };
  assert.equal((await bank.transfer(ali, message)).body.balance, 700);
  assert.deepEqual((await bank.transfer(ali, message)).body, { balance: 700 });
  assert.equal((await bank.transfer(ali, { ...message, amount: 100, shownBalance: 700 })).status, 400);
  for (const requestId of [null, '', 1, {}, 'a b', 'x'.repeat(65), 'x\n']) {
    assert.equal((await bank.transfer(ali, { ...message, shownBalance: 700, requestId })).status, 400);
    assert.equal((await bank.cash('deposits', ali, 100, requestId)).status, 400);
  }
  assert.equal(bank.balance(ali), 700);
});

attack('the same cash message 20 times at 4 servers: moves once, same answer every time', { servers: 4 }, async (bank) => {
  const ali = await bank.customer('ali', 1000);
  for (const [what, id, balance] of [['deposits', 'A-001', 1500], ['withdrawals', 'W-001', 1000]]) {
    const answers = await Promise.all(Array.from({ length: 20 }, () => bank.cash(what, ali, 500, id)));
    assert.equal(count(answers, 201), 20, `${what}: an error would make the ATM do the wrong thing with the cash`);
    for (const answer of answers) assert.equal(answer.body.balance, balance);
    assert.equal(bank.balance(ali), balance);
  }
});

attack('a repeated cash message still works after the login ran out', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  await bank.cash('withdrawals', ali, 1000, 'W-001');
  bank.db.exec("UPDATE sessions SET expires_at = datetime('now', '-1 second')");
  assert.deepEqual((await bank.cash('withdrawals', ali, 1000, 'W-001')).body, { balance: 0 });
  assert.equal((await bank.cash('withdrawals', ali, 1000, 'W-002')).status, 401);
});

attack('hundreds of mixed transfers at 4 servers: no money appears or disappears', { servers: 4 }, async (bank) => {
  const people = [];
  for (const name of ['ali', 'ayse', 'veli', 'zeynep']) people.push(await bank.customer(name, 1000));
  for (let round = 0; round < 10; round++) {
    await Promise.all(Array.from({ length: 40 }, (_, i) => {
      const sender = people[i % 4];
      const receiver = people[(i + 1 + (i % 3)) % 4];
      return bank.transfer(sender, { receiverId: receiver.accountId, amount: 1 + (i % 7), shownBalance: bank.balance(sender) });
    }));
  }
  assert.equal(bank.total(), 4000);
  assert.deepEqual(bank.wrongAccounts(), []);
  assert.ok(bank.db.prepare('SELECT COUNT(*) AS n FROM transfers').get().n > 10);
  assert.equal(bank.errors, '');
});

// ---------- Too much of something ----------

attack("a huge balance can't break an account", async (bank) => {
  const ali = await bank.customer('ali', 1000);
  assert.equal((await bank.cash('deposits', ali, Number.MAX_SAFE_INTEGER)).status, 400);
  assert.equal((await bank.send('GET', '/accounts', { token: ali.token })).status, 200, 'Ali can never open his accounts again');
  // No ATM can bring this much any more, so it's put in directly
  const ayse = await bank.customer('ayse');
  bank.give(ayse, Number.MAX_SAFE_INTEGER);
  // One more kurus would make a number that JavaScript can't read back from the database
  assert.equal((await bank.cash('deposits', ayse, 1)).status, 400);
  assert.equal((await bank.transfer(ali, { receiverId: ayse.accountId, amount: 1, shownBalance: bank.balance(ali) })).status, 400);
  assert.equal((await bank.send('GET', '/accounts', { token: ayse.token })).status, 200);
});

attack("one user can't open endless accounts", async (bank) => {
  const thief = await bank.customer('thief');
  const answers = await Promise.all(Array.from({ length: 50 }, () => bank.send('POST', '/accounts', { token: thief.token, body: { currency: 'TRY' } })));
  assert.equal(count(answers, 201), 9);
});

// ---------- Collecting information ----------

attack("sending 1 kurus to everybody doesn't reveal login names or balances", async (bank) => {
  const thief = await bank.customer('thief', 1000);
  const victim = await bank.customer('gizli99', 45_000);
  await bank.transfer(thief, { receiverId: victim.accountId, amount: 1, shownBalance: 1000 });
  const history = JSON.stringify((await bank.send('GET', `/accounts/${thief.accountId}/history`, { token: thief.token })).body);
  assert.doesNotMatch(history, /gizli99/, 'the login name is in the history');
  assert.doesNotMatch(history, /4500[01]/);
});

attack('browsers and programs in between are told not to keep private answers', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  assert.equal((await bank.send('GET', '/accounts', { token: ali.token })).headers.get('cache-control'), 'no-store');
});

// ---------- Second round: attacking the fixes ----------

attack("lying about your address doesn't give you more tries", { loginLimit: 5 }, async (bank) => {
  const answers = [];
  for (let i = 0; i < 10; i++) {
    const headers = { 'X-Forwarded-For': `10.0.0.${i}`, 'X-Real-IP': `10.0.0.${i}`, Forwarded: `for=10.0.0.${i}` };
    answers.push(await bank.send('POST', '/sessions', { headers, body: { username: 'ali', password: PASSWORD } }));
  }
  assert.equal(count(answers, 429), 5);
});

attack('20 people want the same username at the same moment: one gets it', { servers: 4 }, async (bank) => {
  const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => bank.send('POST', '/users', {
    body: { username: i % 2 ? 'ayse' : 'AYSE', password: PASSWORD, name: 'Ayse Test' },
  })));
  assert.equal(count(answers, 201), 1);
  assert.equal(count(answers, 400), 19);
  assert.equal(bank.errors, '');
});

attack("a receipt number can't be used to look into somebody else's transfers", async (bank) => {
  const ali = await bank.customer('ali', 45_000);
  const thief = await bank.customer('thief', 10);
  const message = { receiverId: thief.accountId, amount: 5, shownBalance: 45_000, requestId: 'T-001' };
  await bank.transfer(ali, message);
  assert.equal((await bank.transfer(thief, { ...message, senderId: ali.accountId })).status, 400);
  // The thief may use the same number for his own account: it's a different transfer
  assert.equal((await bank.transfer(thief, { receiverId: ali.accountId, amount: 5, shownBalance: 15, requestId: 'T-001' })).body.balance, 10);
});

attack('names that try to be code are refused, real names are not', async (bank) => {
  let i = 0;
  const join = (name) => bank.send('POST', '/users', { body: { username: `user${i++}`, password: PASSWORD, name } });
  for (const name of ['<script>alert(1)</script>', 'Ali\nAdmin', 'A', ' Ali', 'Ali\u202eesya', 'x'.repeat(51), "'; DROP TABLE users; --"]) {
    assert.equal((await join(name)).status, 400, name);
  }
  for (const name of ['Ay\u015fe Y\u0131lmaz', '\u0130brahim \u00c7elik', "Sean O'Brien", 'Ali']) assert.equal((await join(name)).status, 201, name);
});

attack('2000 random messages never crash the server or change the total', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 1000);
  let seed = 1905;
  const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const pick = (list) => list[random(list.length)];
  const values = [null, true, '', 'x', '1', 0, 1, 2, 3, -1, 0.1, 1000, 999, 1e21, [], [[]], {}, { a: 1 }, '\u0000', 'x'.repeat(150), "'--", 'TRY', 'deposit'];
  const fields = ['senderId', 'receiverId', 'accountId', 'amount', 'shownBalance', 'requestId', 'currency', 'username', 'password', 'name'];
  const places = [['POST', '/transfers'], ['POST', '/transfers'], ['POST', '/withdrawals'], ['POST', '/accounts'], ['POST', '/users'], ['GET', '/accounts/1/history?before=-5'], ['PUT', '/accounts'], ['DELETE', '/accounts/1']];

  for (let round = 0; round < 40; round++) {
    const answers = await Promise.all(Array.from({ length: 50 }, () => {
      const [method, path] = pick(places);
      const body = method === 'GET' ? undefined : Object.fromEntries(fields.map((field) => [field, pick(values)]));
      return bank.send(method, path, { token: pick([ali.token, ayse.token, undefined]), atm: pick(['x', undefined]), body });
    }));
    assert.equal(count(answers, 500), 0);
  }
  assert.equal(bank.total(), 2000);
  assert.deepEqual(bank.wrongAccounts(), []);
  assert.equal(bank.errors, '');
});

attack('garbage and half messages on the line do not stop the server', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const port = Number(new URL(bank.urls[0]).port);
  const half = `POST /transfers HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${ali.token}\r\nContent-Type: application/json\r\nContent-Length: 500\r\n\r\n{"senderId":1`;
  for (const text of ['\u0000\u0001\u0002 garbage\r\n\r\n', 'GET', half, 'POST / HTTP/9.9\r\n\r\n']) {
    const line = connect(port, '127.0.0.1');
    line.on('error', () => {});
    await once(line, 'connect');
    line.write(text);
    await new Promise((resolve) => setTimeout(resolve, 50));
    line.destroy();
  }
  assert.equal((await bank.send('GET', '/accounts', { token: ali.token })).status, 200);
  assert.equal(bank.balance(ali), 1000);
});

attack('the power goes out in the middle of a rush, three times: every balance still matches its log', { servers: 4 }, async (bank) => {
  const people = [];
  for (const name of ['ali', 'ayse', 'veli', 'zeynep']) people.push(await bank.customer(name, 100_000));
  for (let cut = 0; cut < 3; cut++) {
    const rush = Promise.allSettled(Array.from({ length: 200 }, (_, i) => {
      const person = people[i % 4];
      if (i % 2) return bank.cash(i % 4 === 1 ? 'deposits' : 'withdrawals', person, 10);
      return bank.transfer(person, { receiverId: people[(i + 1) % 4].accountId, amount: 5, shownBalance: bank.balance(person) });
    }));
    await new Promise((resolve) => setTimeout(resolve, 60 + cut * 25));
    await bank.pullThePlug(0);
    await rush;
    assert.deepEqual(bank.wrongAccounts(), []);
  }
  assert.equal(bank.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.equal((await bank.send('GET', '/accounts', { token: people[0].token })).status, 200);
});

// ---------- Third round: attacking the ideas behind the bank ----------

const many = (times, run) => Promise.all(Array.from({ length: times }, (_, i) => run(i)));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function timed(run) {
  const start = performance.now();
  const answer = await run();
  return { ms: performance.now() - start, answer };
}

attack('another program holds the bank file: reading works, writing waits for it', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  bank.db.exec("UPDATE sessions SET expires_at = datetime('now', '+2 minutes')"); // so the login wants to write too
  const letGo = bank.holdTheFile();
  const deposit = bank.cash('deposits', ali, 100, 'A-001');
  for (const { ms, answer } of await many(10, () => timed(() => bank.send('GET', '/accounts', { token: ali.token })))) {
    assert.equal(answer.status, 200);
    assert.ok(ms < 1000, `Ali waited ${Math.round(ms)} ms to see his balance`);
  }
  await wait(1000);
  letGo();
  assert.equal((await deposit).body.balance, 1100);
});

attack('another program never lets go: everybody gets a clear answer after 5 seconds, not one after the other', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const letGo = bank.holdTheFile();
  const { ms, answer } = await timed(() => many(10, () => bank.cash('withdrawals', ali, 100, 'W-001')));
  letGo();
  assert.equal(count(answer, 503), 10);
  assert.ok(ms < 8000, `the last one waited ${Math.round(ms)} ms`);
  assert.equal(bank.balance(ali), 1000);
  assert.equal((await bank.cash('withdrawals', ali, 100, 'W-001')).body.balance, 900);
  assert.equal(bank.errors, '');
});

attack('somebody writes a million into the database file: the account stops moving money', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 1000);
  bank.db.prepare('UPDATE accounts SET balance = 1000000 WHERE id = ?').run(ali.accountId);
  assert.equal((await bank.cash('withdrawals', ali, 900_000, undefined, undefined, PASSWORD)).status, 500);
  assert.equal((await bank.cash('deposits', ali, 1)).status, 500);
  assert.equal((await bank.transfer(ali, { receiverId: ayse.accountId, amount: 900_000, shownBalance: 1_000_000, password: PASSWORD })).status, 500);
  assert.equal((await bank.transfer(ayse, { receiverId: ali.accountId, amount: 1, shownBalance: 1000 })).status, 500);
  assert.equal(bank.balance(ayse), 1000);
  assert.equal((await bank.cash('withdrawals', ayse, 100)).status, 201);
  assert.match(bank.errors, /its log says 1000/);
});

attack("the logs can't be changed or deleted", async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse');
  await bank.transfer(ali, { receiverId: ayse.accountId, amount: 1, shownBalance: 1000 });
  for (const table of ['entries', 'transfers']) {
    assert.throws(() => bank.db.exec(`DELETE FROM ${table}`), /never deleted/);
    assert.throws(() => bank.db.exec(`UPDATE ${table} SET request_id = 'x'`), /never changed/);
  }
});

attack("a flood of wrong logins in the same cafe can't lock out people who were there before", { loginLimit: 10 }, async (bank) => {
  await bank.customer('ali');
  const answers = await many(40, (i) => bank.login(`user${i}`));
  assert.equal(count(answers, 401), 9); // Ali's first login was number 1
  assert.equal((await bank.login('ali')).status, 201);
  // Ali's own counter belongs to this address only. From somewhere else he shares the normal one
  const login = { headers: { 'Content-Type': 'application/json' }, text: JSON.stringify({ username: 'ali', password: PASSWORD }) };
  for (let i = 0; i < 10; i++) await bank.rawSend('POST', '/sessions', { ...login, from: '127.0.0.2', text: '{"username":"user","password":"x"}' });
  assert.equal((await bank.rawSend('POST', '/sessions', { ...login, from: '127.0.0.2' })).status, 429);
});

attack('4 servers count tries together', { servers: 4, loginLimit: 20 }, async (bank) => {
  assert.equal(count(await many(80, (i) => bank.login(`user${i}`)), 401), 20);
  const join = (i) => bank.send('POST', '/users', { body: { username: `user${i}`, password: PASSWORD, name: 'Test' } });
  assert.equal(count(await many(80, join), 201), 20);
});

test("a typing mistake in a limit doesn't switch the limit off, the server refuses to start", async () => {
  for (const loginLimit of ['twenty', '', '0', '-1', '1e9', ' 20']) {
    await assert.rejects(startBank({ loginLimit }), /must be a whole number above 0/, `"${loginLimit}"`);
  }
});

attack("a website in the customer's browser can't talk to the bank", { loginLimit: 5 }, async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const Authorization = `Bearer ${ali.token}`;
  const otherPort = bank.url.replace(/:(\d+)$/, (_, port) => `:${Number(port) + 1}`);
  // same-site = another program on this computer (another port), not our page
  for (const headers of [{ Origin: 'http://evil.example' }, { Origin: 'null' }, { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' },
    { 'Sec-Fetch-Site': 'same-origin', Origin: otherPort }, { 'Sec-Fetch-Site': 'same-origin', Origin: 'http://evil.example' },
    { 'Sec-Fetch-Site': 'none', Origin: bank.url }, { Origin: bank.url }, { 'Sec-Fetch-Site': 'same-origin', Origin: `${bank.url}.evil.example` },
    { Host: 'evil.example' }, { Host: '127.0.0.1.evil.example' }]) {
    assert.equal((await bank.rawSend('GET', '/accounts', { headers: { Authorization, ...headers } })).status, 403, JSON.stringify(headers));
    for (let i = 0; i < 5; i++) await bank.rawSend('POST', '/sessions', { headers: { 'Content-Type': 'text/plain', ...headers }, text: 'x' });
  }
  assert.equal((await bank.login('ali')).status, 201);
  assert.equal((await bank.rawSend('GET', '/accounts', { headers: { Authorization } })).status, 200);
});

attack("a thief can't find out which accounts exist", { servers: 4, sameMinute: true }, async (bank) => {
  const poor = await bank.customer('poor');
  const thief = await bank.customer('thief', 1000);
  const euro = await bank.customer('euro', 0, 'EUR');
  const closed = await bank.customer('closed');
  const real = await bank.customer('real');
  bank.db.prepare("UPDATE accounts SET status = 'closed' WHERE id = ?").run(closed.accountId);
  const everybody = [euro.accountId, closed.accountId, 999_999, real.accountId];

  const probe = async (who, shownBalance) => {
    const answers = [];
    for (const receiverId of everybody) answers.push(JSON.stringify((await bank.transfer(who, { receiverId, amount: 1, shownBalance })).body));
    return answers;
  };
  assert.equal(new Set(await probe(poor, 0)).size, 1);
  assert.equal(new Set(await probe(thief, 5)).size, 1);
  const answers = await probe(thief, 1000);
  assert.equal(new Set(answers.slice(0, 3)).size, 1);

  // 3 wrong ones so far. After 10 in a minute even the right account is refused
  await many(40, (i) => bank.transfer(thief, { receiverId: 5000 + i, amount: 1, shownBalance: 999 }));
  assert.equal((await bank.transfer(thief, { receiverId: real.accountId, amount: 1, shownBalance: 999 })).status, 429);
  assert.equal(bank.balance(real), 1);
});

attack('easy passwords are refused, good ones are not', async (bank) => {
  let i = 0;
  const join = (password) => bank.send('POST', '/users', { body: { username: `yilmaz${i++}x`, password, name: 'Ali Yılmaz' } });
  for (const password of ['1234567899', '123456789q', 'Password1234', 'passw0rd123', 'P@ssw0rd!!', 'qwerty12345', 'q1w2e3r4t5', '1q2w3e4r5t',
    'asdfghjkl', 'abcdefghi', 'ankara2026', 'fenerbahce1', 'Şifre12345', 'ali.yilmaz1990', 'ALİYILMAZ99', 'ababababab', '         ']) {
    assert.equal((await join(password)).status, 400, `"${password}" was accepted`);
  }
  for (const password of ['mor-zurafa-uçuyor', 'kX9#vLq2Tz', 'correct horse battery', 'yedi cüce dans']) {
    assert.equal((await join(password)).status, 201, `"${password}" was refused`);
  }
});

attack('nobody can pretend to be the bank or write Ali with a Russian A', async (bank) => {
  let i = 0;
  const join = (name) => bank.send('POST', '/users', { body: { username: `user${i++}`, password: PASSWORD, name } });
  for (const name of ['Ledger Bank Support', 'BANKA', 'Müşteri Desteği Destek', 'Güvenlik', 'Аli Test', 'Ali  Test', 'Ali ', 'A.......', 'Bank. Your account is closed', 'ﷺﷺ', '--']) {
    assert.equal((await join(name)).status, 400, name);
  }
  for (const name of ['Ayşe Nur Yılmaz', 'Ali M. Çelik', "Sean O'Brien", 'Anne-Marie', 'Bankoğlu', 'Şule']) {
    assert.equal((await join(name)).status, 201, name);
  }
});

attack('the same password works on a device that stores ş differently', async (bank) => {
  const password = 'şu-mor-zürafa';
  await bank.send('POST', '/users', { body: { username: 'ayse', password: password.normalize('NFC'), name: 'Ayşe' } });
  assert.equal((await bank.login('ayse', password.normalize('NFD'))).status, 201);
  assert.equal((await bank.login('ayse', 'su-mor-zurafa')).status, 401);
});

attack('old wrong tries are forgotten after 15 minutes, new ones are not', async (bank) => {
  await bank.customer('ali');
  await bank.login('ali', 'wrong-1');
  await bank.login('ali', 'wrong-2');
  bank.db.exec("UPDATE wrong_logins SET last_wrong_try = datetime('now', '-16 minutes')");
  await bank.login('ali', 'typing-mistake');
  assert.equal((await bank.login('ali')).status, 201);
  for (let i = 0; i < 3; i++) await bank.login('ali', 'wrong');
  assert.equal((await bank.login('ali')).status, 401);
});

attack('log out everywhere throws the thief out too', async (bank) => {
  const ali = await bank.customer('ali');
  const ayse = await bank.customer('ayse');
  const stolen = (await bank.login('ali')).body.token;
  assert.equal((await bank.send('DELETE', '/sessions/all', { token: 'guess' })).status, 401);
  assert.equal((await bank.send('DELETE', '/sessions/all', { token: ali.token })).status, 200);
  for (const token of [stolen, ali.token]) assert.equal((await bank.send('GET', '/accounts', { token })).status, 401);
  assert.equal((await bank.send('GET', '/accounts', { token: ayse.token })).status, 200);
});

attack("a flood from strangers doesn't use up the messages of people who are logged in", { messageLimit: 100 }, async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const answers = await many(300, () => bank.send('GET', '/accounts', { token: 'x' }));
  assert.equal(count(answers, 429), 200);
  assert.equal((await bank.send('GET', '/accounts', { token: ali.token })).status, 200);
  assert.equal((await bank.login('ali')).status, 201);
  // But nobody may flood with a real login either
  assert.ok(count(await many(150, () => bank.send('GET', '/accounts', { token: ali.token })), 429) >= 50);
});

attack('60 requests for an account at 4 servers, 5 times: never more than 10', { servers: 4 }, async (bank) => {
  for (let i = 0; i < 5; i++) {
    const { userId, token } = await bank.customer(`thief${i}`);
    await many(60, () => bank.send('POST', '/accounts', { token, body: { currency: 'TRY' } }));
    assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM accounts WHERE user_id = ?').get(userId).n, 10);
  }
});

attack('8 requests for the last free account wait at the same door: one gets it', { servers: 4 }, async (bank) => {
  const { userId, token } = await bank.customer('thief');
  const open = () => bank.send('POST', '/accounts', { token, body: { currency: 'TRY' } });
  for (let i = 0; i < 8; i++) await open();
  const letGo = bank.holdTheFile();
  const answers = many(8, open);
  await wait(500);
  letGo();
  assert.equal(count(await answers, 201), 1);
  assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM accounts WHERE user_id = ?').get(userId).n, 10);
});

attack('the history shows every row once, in order, even while money arrives', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse');
  for (let i = 1; i <= 30; i++) {
    await bank.transfer(ali, { receiverId: ayse.accountId, amount: 1, shownBalance: bank.balance(ali) });
    await bank.cash('withdrawals', ayse, 1);
  }
  const seen = [];
  let next = '';
  do {
    const page = (await bank.send('GET', `/accounts/${ayse.accountId}/history${next && `?before=${next}`}`, { token: ayse.token })).body;
    assert.ok(page.rows.length <= 20);
    seen.push(...page.rows);
    next = page.next;
    await bank.cash('deposits', ayse, 5000);
  } while (next !== null);
  assert.equal(seen.length, 60);
  // Received 1 (balance 1), took it out (balance 0), and so on, without one step in the wrong place
  seen.forEach((row, i) => assert.deepEqual([row.type, row.balance], i % 2 ? ['received', 1] : ['withdrawal', 0]));
  for (const before of ['', 'x', '-1', '1.5', '1e3', '9'.repeat(30), "' OR 1=1 --"]) {
    assert.equal((await bank.send('GET', `/accounts/${ali.accountId}/history?before=${encodeURIComponent(before)}`, { token: ali.token })).status, 400);
  }
});

attack('an account with 300 000 rows is still fast', async (bank) => {
  const ali = await bank.customer('ali');
  bank.db.exec(`
    WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 300000)
    INSERT INTO entries (number, account_id, atm_id, request_id, type, amount, balance_before, balance_after)
    SELECT i, ${ali.accountId}, ${bank.atm.id}, 'R' || i, 'deposit', 1, i - 1, i FROM c;
    UPDATE accounts SET balance = 300000 WHERE id = ${ali.accountId};
  `);
  for (const run of [
    () => bank.send('GET', `/accounts/${ali.accountId}/history`, { token: ali.token }),
    () => bank.send('GET', `/accounts/${ali.accountId}/history?before=100`, { token: ali.token }),
    () => bank.cash('withdrawals', ali, 1),
    () => get(bank, '/search?text=nothing', ali.token), // the slowest search: nothing fits
  ]) {
    await run();
    const { ms, answer } = await timed(run);
    assert.ok(answer.status < 300);
    assert.ok(ms < 150, `took ${Math.round(ms)} ms`);
  }
});

// ---------- Case 12: the ATM jams ----------

attack('the ATM jams: Ali gets his money back once, and the log keeps everything', { servers: 4 }, async (bank) => {
  const ali = await bank.customer('ali', 1000);
  await bank.cash('withdrawals', ali, 500, 'W-001');
  const account = async () => (await bank.send('GET', '/accounts', { token: ali.token })).body[0];
  assert.deepEqual([(await account()).balance, (await account()).onHold], [500, 500]);

  const answers = await many(30, () => bank.result('W-001', 'jammed'));
  assert.equal(count(answers, 200), 30);
  assert.deepEqual([(await account()).balance, (await account()).onHold], [1000, 0]);
  const { rows } = (await bank.send('GET', `/accounts/${ali.accountId}/history`, { token: ali.token })).body;
  assert.deepEqual(rows.map((row) => [row.type, row.amount, row.balance, row.state]), [
    ['money back', 500, 1000, null], ['withdrawal', 500, 500, 'jammed'], ['deposit', 1000, 1000, null],
  ]);
  assert.deepEqual(bank.wrongAccounts(), []);
});

attack('the ATM loses power: the money stays on hold and nobody can spend it', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse');
  await bank.cash('withdrawals', ali, 500, 'W-001');
  assert.equal((await bank.cash('withdrawals', ali, 600, 'W-002')).status, 400);
  assert.equal((await bank.transfer(ali, { receiverId: ayse.accountId, amount: 600, shownBalance: 500 })).status, 400);
  assert.equal((await bank.transfer(ali, { receiverId: ayse.accountId, amount: 500, shownBalance: 1000 })).status, 400);
  // The answer got lost, so the ATM asks again before it pays: still the first answer
  assert.deepEqual((await bank.cash('withdrawals', ali, 500, 'W-001')).body, { balance: 500 });
  assert.equal((await bank.result('W-001', 'paid')).status, 200);
  assert.equal((await bank.send('GET', '/accounts', { token: ali.token })).body[0].onHold, 0);
  assert.equal(bank.balance(ali), 500);
});

attack('a finished withdrawal never makes the ATM pay again', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  for (const [id, result, other] of [['W-001', 'jammed', 'paid'], ['W-002', 'paid', 'jammed']]) {
    await bank.cash('withdrawals', ali, 500, id);
    await bank.result(id, result);
    assert.equal((await bank.cash('withdrawals', ali, 500, id)).status, 409, `the ATM would pay after "${result}"`);
    assert.equal((await bank.result(id, other)).status, 409);
  }
  assert.equal(bank.balance(ali), 500);
});

attack('"paid" and "jammed" at the same moment at 4 servers: only one counts', { servers: 4 }, async (bank) => {
  const ali = await bank.customer('ali', 10_000);
  for (let i = 0; i < 10; i++) {
    const before = bank.balance(ali);
    await bank.cash('withdrawals', ali, 100, `W-${i}`);
    const answers = await many(12, (n) => bank.result(`W-${i}`, n % 2 ? 'paid' : 'jammed'));
    assert.equal(count(answers, 200), 6);
    assert.equal(count(answers, 409), 6);
    const { state } = bank.db.prepare('SELECT state FROM withdrawals ORDER BY entry_id DESC').get();
    assert.equal(bank.balance(ali), state === 'jammed' ? before : before - 100);
  }
  assert.deepEqual(bank.wrongAccounts(), []);
});

attack("nobody but the same ATM can say that it jammed", async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const otherAtm = bank.addAtm();
  await bank.cash('withdrawals', ali, 500, 'W-001');
  await bank.cash('deposits', ali, 100, 'D-001');
  assert.equal((await bank.send('POST', '/withdrawals/result', { token: ali.token, body: { requestId: 'W-001', result: 'jammed' } })).status, 401);
  assert.equal((await bank.result('W-001', 'jammed', otherAtm.key)).status, 400);
  assert.equal((await bank.result('D-001', 'jammed')).status, 400, 'a deposit was given back');
  for (const result of [undefined, null, '', 'waiting', 'JAMMED', 1, {}, ['jammed']]) {
    assert.equal((await bank.result('W-001', result)).status, 400);
  }
  for (const requestId of [undefined, 1, {}, 'W-999', 'cancels:1', "' OR 1=1 --"]) {
    assert.equal((await bank.result(requestId, 'jammed')).status, 400);
  }
  assert.equal(bank.balance(ali), 600);
});

attack('money on hold comes back even if the login ran out and the account was closed', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  await bank.cash('withdrawals', ali, 500, 'W-001');
  bank.db.exec("DELETE FROM sessions; UPDATE accounts SET status = 'closed'");
  assert.equal((await bank.result('W-001', 'jammed')).status, 200);
  assert.equal(bank.balance(ali), 1000);
});

attack('the staff can decide when the ATM never answers, and the ATM is too late then', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  await bank.cash('withdrawals', ali, 500, 'W-001');
  await bank.cash('withdrawals', ali, 200, 'W-002');
  assert.match(await bank.tool('atm', 'waiting'), /5\.00[\s\S]*2\.00[\s\S]*2 on hold/);
  const { id } = bank.db.prepare("SELECT id FROM entries WHERE request_id = 'W-001'").get();
  await bank.tool('atm', 'jammed', String(id));
  assert.equal(bank.balance(ali), 800);
  await assert.rejects(bank.tool('atm', 'paid', String(id)), /already finished/);
  assert.equal((await bank.result('W-001', 'paid')).status, 409);
  assert.match(await bank.tool('atm', 'waiting'), /2\.00[\s\S]*1 on hold/);
  assert.match(await bank.tool('check'), /1 accounts checked, 0 wrong/);
});

// ---------- Case 13: the thief has Ali's phone, and Ali is still logged in ----------

const LIRA = 100;
const send = (bank, from, to, lira, more) => bank.transfer(from, { receiverId: to.accountId, amount: lira * LIRA, shownBalance: bank.balance(from), ...more });

attack('the thief gets at most 1000, in one piece, in slices or slowly', async (bank) => {
  const ali = await bank.customer('ali', 50_000 * LIRA);
  const thief = await bank.customer('thief');
  assert.equal((await send(bank, ali, thief, 50_000)).status, 403);
  assert.equal((await send(bank, ali, thief, 1001)).status, 403);
  assert.equal(bank.balance(thief), 0);
  let sent = 0;
  for (let i = 0; i < 60; i++) sent += (await send(bank, ali, thief, 99)).status === 201 ? 99 : 0;
  assert.equal(sent, 990);
  assert.equal((await send(bank, ali, thief, 10)).status, 201);
  assert.equal((await bank.transfer(ali, { receiverId: thief.accountId, amount: 1, shownBalance: bank.balance(ali) })).status, 403);
  assert.equal(bank.balance(thief), 1000 * LIRA);
});

attack('slices at the same moment, from many accounts, at 4 servers: still at most 1000', { servers: 4 }, async (bank) => {
  const ali = await bank.customer('ali', 900 * LIRA);
  const thief = await bank.customer('thief');
  const accounts = [ali];
  for (let i = 0; i < 9; i++) {
    const { accountId } = (await bank.send('POST', '/accounts', { token: ali.token, body: { currency: 'TRY' } })).body;
    accounts.push({ ...ali, accountId });
    await bank.cash('deposits', accounts.at(-1), 900 * LIRA);
  }
  const letGo = bank.holdTheFile(); // everybody waits at the door, then all at once
  const answers = many(40, (i) => send(bank, accounts[i % 10], thief, 300));
  await wait(500);
  letGo();
  assert.equal(count(await answers, 201), 3);
  assert.equal(bank.balance(thief), 900 * LIRA);
});

attack('Ali can pay his rent with the password, and his coffee without it', async (bank) => {
  const ali = await bank.customer('ali', 50_000 * LIRA);
  const ayse = await bank.customer('ayse');
  assert.equal((await send(bank, ali, ayse, 15_000, { password: PASSWORD })).status, 201);
  assert.equal((await send(bank, ali, ayse, 999)).status, 201);
  assert.equal((await send(bank, ali, ayse, 2)).status, 403);
  // A day later
  bank.db.exec("DROP TRIGGER transfers_no_update; UPDATE transfers SET created_date = strftime('%Y-%m-%d %H:%M:%f', 'now', '-23 hours', '-59 minutes')");
  assert.equal((await send(bank, ali, ayse, 2)).status, 403);
  bank.db.exec("UPDATE transfers SET created_date = strftime('%Y-%m-%d %H:%M:%f', 'now', '-24 hours', '-1 second')");
  assert.equal((await send(bank, ali, ayse, 2)).status, 201);
});

attack("the thief can't guess the password in the approval screen", { servers: 4 }, async (bank) => {
  const ali = await bank.customer('ali', 50_000 * LIRA);
  const thief = await bank.customer('thief');
  const own = (await bank.login('ali')).body.token;
  // The right password is the last of 30 guesses at the same moment
  const guesses = [...Array.from({ length: 29 }, (_, i) => `wrong-${i}`), PASSWORD];
  bank.db.exec(`
    CREATE TABLE checked (n INTEGER);
    CREATE TRIGGER count_approvals AFTER UPDATE OF wrong_approvals ON sessions WHEN NEW.wrong_approvals > 0 BEGIN INSERT INTO checked VALUES (1); END;
  `);
  await many(29, (i) => send(bank, ali, thief, 5000, { password: guesses[i] }));
  assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM checked').get().n, 3);
  assert.equal((await send(bank, ali, thief, 5000, { password: PASSWORD })).status, 401);
  assert.equal(bank.balance(thief), 0);
  // Only the stolen phone is logged out, and Ali can still log in
  assert.equal((await bank.send('GET', '/accounts', { token: own })).status, 200);
  assert.equal((await bank.login('ali')).status, 201);
});

attack("strange approvals don't work", async (bank) => {
  const ali = await bank.customer('ali', 50_000 * LIRA);
  const thief = await bank.customer('thief', 50_000 * LIRA);
  for (const password of [null, true, 1, {}, [PASSWORD], { password: PASSWORD }]) {
    assert.equal((await send(bank, ali, thief, 5000, { password })).status, 403, JSON.stringify(password));
  }
  assert.equal((await send(bank, ali, thief, 5000, { approved: true, approved_by: 'ali', userId: thief.userId })).status, 403);
  assert.equal((await send(bank, ali, thief, 5000, { password: '' })).status, 403);
  assert.equal(bank.balance(ali), 50_000 * LIRA);
});

attack('asking for the password happens before anything about the receiver is told', async (bank) => {
  const ali = await bank.customer('ali', 50_000 * LIRA);
  const real = await bank.customer('real');
  const answers = [];
  for (const accountId of [real.accountId, 999_999]) answers.push((await send(bank, ali, { accountId }, 5000)).body);
  assert.deepEqual(answers[0], answers[1]);
});

attack('moving money between your own accounts is free, and is no way around the limit', async (bank) => {
  const ali = await bank.customer('ali', 50_000 * LIRA);
  const thief = await bank.customer('thief');
  const { accountId } = (await bank.send('POST', '/accounts', { token: ali.token, body: { currency: 'TRY' } })).body;
  const second = { ...ali, accountId };
  assert.equal((await send(bank, ali, second, 20_000)).status, 201);
  assert.equal((await send(bank, second, thief, 1000)).status, 201);
  assert.equal((await send(bank, ali, thief, 1)).status, 403);
});

attack('an approved transfer sent again gets the first answer, even with a wrong password', async (bank) => {
  const ali = await bank.customer('ali', 50_000 * LIRA);
  const ayse = await bank.customer('ayse');
  const message = { receiverId: ayse.accountId, amount: 5000 * LIRA, shownBalance: 50_000 * LIRA, requestId: 'T-001' };
  const first = await bank.transfer(ali, { ...message, password: PASSWORD });
  assert.equal(first.status, 201);
  for (const password of [PASSWORD, 'wrong', undefined]) {
    assert.deepEqual((await bank.transfer(ali, { ...message, password })).body, first.body);
  }
  assert.equal(bank.balance(ayse), 5000 * LIRA);
});

// ---------- Case 14: the thief walks to an ATM with Ali's phone ----------

const withdraw = (bank, who, lira, password, requestId) => bank.cash('withdrawals', who, lira * LIRA, requestId, undefined, password);

attack('the thief at an ATM gets at most 1000, and Ali gets his cash with the password', async (bank) => {
  const ali = await bank.customer('ali', 50_000 * LIRA);
  assert.equal((await withdraw(bank, ali, 50_000)).status, 403);
  // With the password first: that doesn't use up the free 1000
  assert.equal((await withdraw(bank, ali, 5000, PASSWORD)).status, 201);
  assert.equal((await withdraw(bank, ali, 600)).status, 201);
  assert.equal((await withdraw(bank, ali, 401)).status, 403);
  assert.equal((await withdraw(bank, ali, 400)).status, 201);
  assert.equal(bank.balance(ali), 44_000 * LIRA);
});

attack('transfers and the ATM share the same 1000', async (bank) => {
  const ali = await bank.customer('ali', 50_000 * LIRA);
  const thief = await bank.customer('thief');
  assert.equal((await send(bank, ali, thief, 700)).status, 201);
  assert.equal((await withdraw(bank, ali, 301)).status, 403);
  assert.equal((await withdraw(bank, ali, 300)).status, 201);
  assert.equal((await send(bank, ali, thief, 1)).status, 403);
  // Deposits and approved withdrawals don't use it up
  await bank.cash('deposits', ali, 5000 * LIRA);
  await withdraw(bank, ali, 2000, PASSWORD);
  assert.equal((await withdraw(bank, ali, 1)).status, 403);
});

attack('a jammed withdrawal gives the free money back too', async (bank) => {
  const ali = await bank.customer('ali', 50_000 * LIRA);
  await withdraw(bank, ali, 1000, undefined, 'W-001');
  assert.equal((await withdraw(bank, ali, 1)).status, 403);
  await bank.result('W-001', 'jammed');
  assert.equal((await withdraw(bank, ali, 1000)).status, 201);
});

attack('ATM slices at the same moment from 10 accounts at 4 servers: at most 1000', { servers: 4 }, async (bank) => {
  const ali = await bank.customer('ali', 900 * LIRA);
  const accounts = [ali];
  for (let i = 0; i < 9; i++) {
    const { accountId } = (await bank.send('POST', '/accounts', { token: ali.token, body: { currency: 'TRY' } })).body;
    accounts.push({ ...ali, accountId });
    await bank.cash('deposits', accounts.at(-1), 900 * LIRA);
  }
  const letGo = bank.holdTheFile();
  const answers = many(40, (i) => withdraw(bank, accounts[i % 10], 300));
  await wait(500);
  letGo();
  assert.equal(count(await answers, 201), 3);
});

attack('guessing the password at the ATM logs the phone out after 3 tries', async (bank) => {
  const ali = await bank.customer('ali', 50_000 * LIRA);
  for (let i = 0; i < 2; i++) assert.equal((await withdraw(bank, ali, 5000, `wrong-${i}`)).status, 403);
  assert.equal((await withdraw(bank, ali, 5000, 'wrong-3')).status, 401);
  assert.equal((await withdraw(bank, ali, 5000, PASSWORD)).status, 401);
  assert.equal(bank.balance(ali), 50_000 * LIRA);
});

attack('a repeated ATM message gets the first answer, even if the password is wrong now', async (bank) => {
  const ali = await bank.customer('ali', 50_000 * LIRA);
  const first = await withdraw(bank, ali, 5000, PASSWORD, 'W-001');
  for (const password of [PASSWORD, 'wrong', undefined]) {
    assert.deepEqual((await withdraw(bank, ali, 5000, password, 'W-001')).body, first.body);
  }
  assert.equal(bank.balance(ali), 45_000 * LIRA);
});

// ---------- Case 15: a stolen ATM key ----------

attack('one deposit is at most 5000, and exactly 5000 works', async (bank) => {
  const ali = await bank.customer('ali');
  for (const amount of [MAX_DEPOSIT + 1, 10 * MAX_DEPOSIT, Number.MAX_SAFE_INTEGER]) {
    assert.equal((await bank.cash('deposits', ali, amount)).status, 400, `${amount} was accepted`);
  }
  assert.equal((await bank.cash('deposits', ali, MAX_DEPOSIT)).status, 201);
  // There's no daily limit: they may come back as often as they want
  for (let i = 0; i < 5; i++) assert.equal((await bank.cash('deposits', ali, MAX_DEPOSIT)).status, 201);
  assert.equal(bank.balance(ali), 6 * MAX_DEPOSIT);
});

const deposit = (bank, who, lira = 10) => bank.cash('deposits', who, lira * LIRA);
const investigations = (bank) => bank.db.prepare("SELECT user_id, deposits FROM investigations WHERE state = 'open'").all().map((row) => ({ ...row }));

attack('20 deposits in 30 minutes: the bank looks into it, but the customer is not stopped or told', async (bank) => {
  const ali = await bank.customer('ali');
  const ayse = await bank.customer('ayse');
  const { accountId } = (await bank.send('POST', '/accounts', { token: ali.token, body: { currency: 'USD' } })).body;
  const dollars = { ...ali, accountId };
  for (let i = 0; i < 19; i++) assert.equal((await deposit(bank, i % 2 ? ali : dollars)).status, 201);
  for (let i = 0; i < 25; i++) await deposit(bank, ayse);
  assert.deepEqual(investigations(bank).map((row) => row.user_id), [ayse.userId]);
  assert.match(await bank.tool('investigate'), /1 open/);

  // The 20th, on his second account: all of the customer's accounts count together
  const answer = await deposit(bank, ali);
  assert.equal(answer.status, 201);
  assert.deepEqual(Object.keys(answer.body), ['balance'], 'the customer was told');
  assert.deepEqual(investigations(bank), [{ user_id: ayse.userId, deposits: 20 }, { user_id: ali.userId, deposits: 20 }]);
  assert.match(await bank.tool('investigate'), new RegExp(`user ${ali.userId} \\(ali, Test Customer\\), 20 deposits from 30 minutes before it was opened until now: (TRY 100\\.00, USD 100\\.00|USD 100\\.00, TRY 100\\.00), ATM ${bank.atm.id}`));

  // He keeps going: still no second investigation
  for (let i = 0; i < 10; i++) assert.equal((await deposit(bank, ali)).status, 201);
  assert.equal(investigations(bank).length, 2);
  const [first] = bank.db.prepare('SELECT id FROM investigations WHERE user_id = ?').all(ali.userId);
  await bank.tool('investigate', 'done', String(first.id));
  assert.deepEqual(investigations(bank).map((row) => row.user_id), [ayse.userId]);
  await assert.rejects(bank.tool('investigate', 'done', String(first.id)), /no open investigation/);
  assert.throws(() => bank.db.exec('DELETE FROM investigations'), /never deleted/);
});

attack('deposits older than 30 minutes are not counted', async (bank) => {
  const ali = await bank.customer('ali');
  for (let i = 0; i < 19; i++) await deposit(bank, ali);
  bank.db.exec("DROP TRIGGER entries_no_update; UPDATE entries SET created_date = strftime('%Y-%m-%d %H:%M:%f', 'now', '-30 minutes', '-1 second')");
  assert.equal((await deposit(bank, ali)).status, 201);
  assert.equal(investigations(bank).length, 0);
  assert.equal(bank.errors, '');
});

attack('20 deposits at the same moment at 4 servers: one investigation, every deposit counted', { servers: 4 }, async (bank) => {
  const ali = await bank.customer('ali');
  const answers = await many(40, () => deposit(bank, ali));
  assert.equal(count(answers, 201), 40);
  assert.equal(investigations(bank).length, 1);
  assert.equal(bank.balance(ali), 400 * LIRA);
});

// ---------- Case 16: a stranger types Ali's username with wrong passwords ----------

// Logs in from another address of this computer, like a phone in another city. Gives back the status
const loginFrom = (bank, from, password = PASSWORD, username = 'ali') => bank.rawSend('POST', '/sessions', {
  from, headers: { 'Content-Type': 'application/json' }, text: JSON.stringify({ username, password }),
}).then((answer) => answer.status);

attack("3 wrong passwords lock the stranger's address, not Ali's account", async (bank) => {
  await bank.customer('ali');
  for (let i = 0; i < 3; i++) assert.equal(await loginFrom(bank, '127.0.0.2', `wrong-${i}`), 401);
  // Even the right password has to wait there, so the stranger can't go on guessing
  assert.equal(await loginFrom(bank, '127.0.0.2'), 401);
  // Ali at home doesn't notice anything
  assert.equal((await bank.login('ali')).status, 201);
  // ... and his login doesn't open the stranger's address again
  assert.equal(await loginFrom(bank, '127.0.0.2'), 401);
  // Ali's own wrong passwords at home still lock his home address
  for (let i = 0; i < 3; i++) await bank.login('ali', `typo-${i}`);
  assert.equal((await bank.login('ali')).status, 401);
  assert.equal(await loginFrom(bank, '127.0.0.3'), 201);
});

attack('guessing from 3 addresses at the same moment at 4 servers: 3 checked tries each, Ali still gets in', { servers: 4 }, async (bank) => {
  await bank.customer('ali');
  bank.db.exec(`
    CREATE TABLE checked (address TEXT);
    CREATE TRIGGER count_new AFTER INSERT ON wrong_logins BEGIN INSERT INTO checked VALUES (NEW.address); END;
    CREATE TRIGGER count_tries AFTER UPDATE OF failed ON wrong_logins BEGIN INSERT INTO checked VALUES (NEW.address); END;
  `);
  const addresses = ['127.0.0.2', '127.0.0.3', '127.0.0.4'];
  const answers = await many(30, (i) => loginFrom(bank, addresses[i % 3], `wrong-${i}`));
  assert.equal(answers.filter((status) => status === 401).length, 30);
  const checked = bank.db.prepare('SELECT address, COUNT(*) AS n FROM checked GROUP BY address ORDER BY address').all().map((row) => ({ ...row }));
  assert.deepEqual(checked, addresses.map((address) => ({ address, n: 3 })));
  assert.equal((await bank.login('ali')).status, 201);
});

attack("a stranger's old wrong tries don't count against Ali, and Ali's don't help the stranger", async (bank) => {
  await bank.customer('ali');
  await loginFrom(bank, '127.0.0.2', 'wrong-1');
  await loginFrom(bank, '127.0.0.2', 'wrong-2');
  // 2 wrong ones there. Ali types one wrong password at home: his address has only 1
  await bank.login('ali', 'typo');
  assert.equal((await bank.login('ali')).status, 201);
  // Ali's right password at home didn't reset the stranger: one more wrong there locks it
  await loginFrom(bank, '127.0.0.2', 'wrong-3');
  assert.equal(await loginFrom(bank, '127.0.0.2'), 401);
});

// ---------- Case 17: two customers called Ali Yılmaz ----------

attack('two Ali Yılmaz: Ayşe sees only the name, the staff sees which one it was', async (bank) => {
  const first = await bank.customer('ali1', 1000, 'TRY', 'Ali Yılmaz');
  const second = await bank.customer('ali2', 1000, 'TRY', 'Ali Yılmaz');
  const ayse = await bank.customer('ayse', 0, 'TRY', 'Ayşe Demir');
  await bank.transfer(first, { receiverId: ayse.accountId, amount: 100, shownBalance: 1000 });
  await bank.transfer(second, { receiverId: ayse.accountId, amount: 200, shownBalance: 1000 });
  await bank.transfer(ayse, { receiverId: second.accountId, amount: 50, shownBalance: 300 });

  // The customer: names only, no numbers of other people
  const { rows } = (await bank.send('GET', `/accounts/${ayse.accountId}/history`, { token: ayse.token })).body;
  assert.deepEqual(rows.map((row) => [row.type, row.name, row.amount]), [['sent', 'Ali Yılmaz', 50], ['received', 'Ali Yılmaz', 200], ['received', 'Ali Yılmaz', 100]]);
  for (const row of rows) assert.deepEqual(Object.keys(row), ['type', 'name', 'amount', 'balance', 'date', 'state', 'note', 'ref', 'category', 'back', 'report']);
  assert.doesNotMatch(JSON.stringify(rows), /ali1|ali2/);

  // The staff: who is who
  const lines = (await bank.tool('history', String(ayse.accountId))).split('\n');
  assert.match(lines[0], new RegExp(`account ${ayse.accountId} \\(TRY\\) of user ${ayse.userId} \\(ayse, Ayşe Demir\\)`));
  assert.match(lines[1], new RegExp(`sent 0\\.50, balance 2\\.50 to Ali Yılmaz \\(user ${second.userId}, account ${second.accountId}\\)$`));
  assert.match(lines[2], new RegExp(`received 2\\.00, balance 3\\.00 from Ali Yılmaz \\(user ${second.userId}, account ${second.accountId}\\)$`));
  assert.match(lines[3], new RegExp(`received 1\\.00, balance 1\\.00 from Ali Yılmaz \\(user ${first.userId}, account ${first.accountId}\\)$`));
  const deposit = (await bank.tool('history', String(first.accountId))).split('\n').at(-3);
  assert.match(deposit, new RegExp(`deposit 10\\.00, balance 10\\.00 ATM ${bank.atm.id}$`));
});

attack('the staff history goes back 20 rows at a time and refuses unknown accounts', async (bank) => {
  const ali = await bank.customer('ali');
  for (let i = 0; i < 25; i++) await bank.cash('deposits', ali, 1);
  const page = await bank.tool('history', String(ali.accountId));
  const next = page.match(/Older ones: npm run history \d+ (\d+)/)[1];
  assert.match(await bank.tool('history', String(ali.accountId), next), /\n5 rows, no older ones\./);
  for (const account of ['999', 'x', '']) await assert.rejects(bank.tool('history', account), /Use: npm run history/);
  await assert.rejects(bank.tool('history', String(ali.accountId), 'x'), /bookmark is not valid/);
});

// ---------- Rules no test protected (found by breaking the bank on purpose, 2026-12-18) ----------

attack('a right password in between starts the 3 wrong approvals again', async (bank) => {
  const ali = await bank.customer('ali', 50_000 * LIRA);
  const ayse = await bank.customer('ayse');
  for (let i = 0; i < 2; i++) assert.equal((await send(bank, ali, ayse, 5000, { password: `typo-${i}` })).status, 403);
  assert.equal((await send(bank, ali, ayse, 5000, { password: PASSWORD })).status, 201);
  assert.equal((await send(bank, ali, ayse, 5000, { password: 'typo-3' })).status, 403, 'Ali was logged out after one typo');
  assert.equal((await send(bank, ali, ayse, 5000, { password: PASSWORD })).status, 201);
});

attack('dollars and lira each have their own 1000', async (bank) => {
  const ali = await bank.customer('ali', 50_000 * LIRA);
  const thief = await bank.customer('thief');
  const dollars = { ...ali, accountId: (await bank.send('POST', '/accounts', { token: ali.token, body: { currency: 'USD' } })).body.accountId };
  const thiefDollars = { accountId: (await bank.send('POST', '/accounts', { token: thief.token, body: { currency: 'USD' } })).body.accountId };
  await bank.cash('deposits', dollars, 5000 * LIRA);
  assert.equal((await send(bank, dollars, thiefDollars, 800)).status, 201);
  assert.equal((await send(bank, ali, thief, 1000)).status, 201);
  assert.equal((await send(bank, dollars, thiefDollars, 201)).status, 403);
});

attack("an ATM receipt number can't be reused for another account", async (bank) => {
  const ali = await bank.customer('ali');
  const second = { ...ali, accountId: (await bank.send('POST', '/accounts', { token: ali.token, body: { currency: 'TRY' } })).body.accountId };
  assert.equal((await bank.cash('deposits', ali, 100, 'D-001')).status, 201);
  assert.equal((await bank.cash('deposits', second, 100, 'D-001')).status, 400);
  assert.equal((await bank.cash('withdrawals', second, 100, 'D-001')).status, 400);
  assert.equal(bank.balance(second), 0);
});

attack('a closed user is told so, but only after the right password', async (bank) => {
  const veli = await bank.customer('veli');
  bank.db.prepare("UPDATE users SET status = 'closed' WHERE id = ?").run(veli.userId);
  const right = await bank.login('veli');
  assert.equal(right.status, 400);
  assert.deepEqual(right.body, { error: 'this user is closed' });
  assert.equal((await bank.login('veli', 'wrong-password')).status, 401);
});

attack('a long message is refused before anything happens', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse');
  const answer = await bank.transfer(ali, { receiverId: ayse.accountId, amount: 100, shownBalance: 1000, note: 'x'.repeat(3000) });
  assert.equal(answer.status, 413);
  assert.equal(bank.balance(ali), 1000);
});

attack('the database itself refuses impossible balances and log rows', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  for (const balance of ['-1', '10.5', "'abc'", 'NULL']) {
    assert.throws(() => bank.db.exec(`UPDATE accounts SET balance = ${balance}`), /constraint failed/, balance);
  }
  const row = (amount, after) => `INSERT INTO entries (number, account_id, atm_id, request_id, type, amount, balance_before, balance_after)
    VALUES (999, ${ali.accountId}, ${bank.atm.id}, 'X', 'deposit', ${amount}, 1000, ${after})`;
  for (const [amount, after] of [[0, 1000], [-5, 995], [1.5, 1001.5], [100, 1200]]) {
    assert.throws(() => bank.db.exec(row(amount, after)), /constraint failed/, `${amount} -> ${after}`);
  }
  assert.throws(() => bank.db.exec(`INSERT INTO transfers (number, sender_account_id, receiver_account_id, request_id, amount, approved,
    sender_balance_before, sender_balance_after, receiver_balance_before, receiver_balance_after)
    VALUES (999, ${ali.accountId}, ${ali.accountId}, 'X', 1, 0, 1000, 999, 999, 1000)`), /constraint failed/);
  assert.equal(bank.balance(ali), 1000);
});

attack('a refused staff command says why in one line, without a crash report', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  await bank.cash('withdrawals', ali, 500, 'W-001');
  const { id } = bank.db.prepare("SELECT id FROM entries WHERE request_id = 'W-001'").get();
  await bank.tool('atm', 'jammed', String(id));
  for (const [words, reason] of [
    [['atm', 'paid', String(id)], 'this withdrawal was already finished: jammed'],
    [['atm', 'close', '999'], 'ATM not found'],
    [['investigate', 'done', '999'], 'no open investigation with this number'],
    [['history', String(ali.accountId), 'x'], 'this bookmark is not valid'],
  ]) {
    const error = await bank.tool(...words).then(() => undefined, (failure) => failure);
    assert.ok(error !== undefined, `${words.join(' ')} worked`);
    assert.equal(error.stderr.trim(), `Refused, nothing was changed: ${reason}`);
  }
  assert.equal(bank.balance(ali), 1000);
});

// ---------- Case 18: the staff gets a login ----------

const STAFF_PAGES = [['GET', '/staff/overview'], ['GET', '/staff/accounts'], ['GET', '/staff/accounts/1/history'], ['GET', '/staff/withdrawals'], ['POST', '/staff/withdrawals/1'],
  ['GET', '/staff/investigations'], ['POST', '/staff/investigations/1/done'], ['POST', '/staff/exchange-rates/stop'], ['GET', '/staff/check'], ['GET', '/staff/atms'], ['POST', '/staff/atms'], ['POST', '/staff/atms/1/close'], ['POST', '/staff/atms/1/key'], ['POST', '/staff/atms/1/count'],
  ['GET', '/staff/log'], ['GET', '/staff/customers/1'], ['GET', '/staff/companies'], ['POST', '/staff/companies'], ['POST', '/staff/companies/1/end'], ['GET', '/staff/loans'], ['POST', '/staff/loans/1']];

attack('only the server makes staff: joining on the website always makes a customer', async (bank) => {
  const joined = await bank.send('POST', '/users', { body: { username: 'thief', password: PASSWORD, name: 'Thief Test', role: 'staff', as: 'staff' } });
  assert.equal(joined.status, 201);
  assert.equal(bank.db.prepare('SELECT role FROM users WHERE id = ?').get(joined.body.userId).role, 'customer');
  // Asking for more power while logging in gives none
  const login = await bank.send('POST', '/sessions', { body: { username: 'thief', password: PASSWORD, as: 'staff', role: 'staff' } });
  assert.deepEqual([login.status, login.body.role], [201, 'customer']);
  assert.equal((await get(bank, '/staff/atms', login.body.token)).status, 403);
  const staff = await bank.staff();
  assert.match(staff.password, /^[A-Za-z0-9_-]{16}$/);
  const again = await bank.tool('staff', 'add', 'zeynep', 'Other', 'Person').then(() => undefined, (error) => error);
  assert.equal(again.stderr.trim(), 'Refused, nothing was changed: this username is taken');
});

attack("a staff login can't do a customer's work, and a customer login can't do the staff's", async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse');
  const staff = await bank.staff();
  for (const [method, path] of STAFF_PAGES) {
    assert.equal((await bank.send(method, path, { token: ali.token, body: method === 'POST' ? {} : undefined })).status, 403, `${method} ${path} with a customer login`);
    assert.equal((await bank.send(method, path, { body: method === 'POST' ? {} : undefined })).status, 401, `${method} ${path} without a login`);
  }
  assert.equal((await bank.send('GET', '/accounts', { token: staff.token })).status, 403);
  assert.equal((await bank.send('POST', '/accounts', { token: staff.token, body: { currency: 'TRY' } })).status, 403);
  assert.equal((await bank.transfer({ ...ali, token: staff.token }, { receiverId: ayse.accountId, amount: 1, shownBalance: 1000 })).status, 403);
  assert.equal((await bank.cash('withdrawals', { ...ali, token: staff.token }, 100)).status, 403);
  assert.equal((await bank.send('GET', `/accounts/${ali.accountId}/history`, { token: staff.token })).status, 403);
  assert.equal(bank.balance(ali), 1000);
  // Logging out works for both
  assert.equal((await bank.send('DELETE', '/sessions', { token: staff.token })).status, 200);
  assert.equal((await bank.send('GET', '/staff/atms', { token: staff.token })).status, 401);
});

attack('one login for everybody: the bank says who is staff, and only with the right password', async (bank) => {
  await bank.customer('ali');
  const staff = await bank.staff();
  const right = await bank.login(staff.username, staff.password);
  assert.deepEqual([right.status, right.body.role, Object.keys(right.body).join()], [201, 'staff', 'token,role']);
  assert.equal((await get(bank, '/staff/atms', right.body.token)).status, 200);
  assert.equal((await get(bank, '/accounts', right.body.token)).status, 403);
  assert.equal((await bank.login('ali')).body.role, 'customer');
  // A thief can't find out who is staff: a wrong password looks the same for all, also for a name that doesn't exist
  const wrong = [];
  for (const username of ['ali', staff.username, 'nobody']) wrong.push(await bank.login(username, 'wrong-password'));
  for (const answer of wrong) assert.deepEqual([answer.status, answer.body], [401, wrong[0].body]);
  // and staff logins are locked after 3 wrong tries like everybody's
  for (let i = 0; i < 2; i++) await bank.login(staff.username, 'wrong-password');
  assert.equal((await bank.login(staff.username, staff.password)).status, 401);
});

attack('staff can never own an account, and nobody becomes staff later', async (bank) => {
  const ali = await bank.customer('ali');
  await bank.staff();
  const { id } = bank.db.prepare("SELECT id FROM users WHERE role = 'staff'").get();
  assert.throws(() => bank.db.prepare("INSERT INTO accounts (user_id, currency) VALUES (?, 'TRY')").run(id), /only customers have accounts/);
  assert.throws(() => bank.db.prepare("UPDATE users SET role = 'staff' WHERE id = ?").run(ali.userId), /a role never changes/);
});

attack('the staff does on the website what the commands do on the server', async (bank) => {
  const ali = await bank.customer('ali', 1000, 'TRY', 'Ali Yılmaz');
  const ayse = await bank.customer('ayse', 0, 'TRY', 'Ayşe Demir');
  const staff = await bank.staff();
  const ask = async (method, path, body) => {
    const answer = await bank.send(method, path, { token: staff.token, body });
    assert.ok(answer.status < 300, `${method} ${path}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  await bank.transfer(ali, { receiverId: ayse.accountId, amount: 300, shownBalance: 1000 });
  await bank.cash('withdrawals', ali, 200, 'W-001');
  await bank.cash('withdrawals', ali, 100, 'W-002');

  // Find accounts by name, username or number. % is a normal letter here, not "everything"
  assert.deepEqual((await ask('GET', '/staff/accounts?search=y%C4%B1lmaz')).map((a) => [a.id, a.name, a.balance, a.onHold]), [[ali.accountId, 'Ali Yılmaz', 400, 300]]);
  assert.deepEqual((await ask('GET', `/staff/accounts?search=${ayse.accountId}`)).map((a) => a.username), ['ayse']);
  assert.equal((await ask('GET', '/staff/accounts?search=%25')).length, 0);
  assert.equal((await ask('GET', '/staff/accounts')).length, 2);

  const history = await ask('GET', `/staff/accounts/${ayse.accountId}/history`);
  assert.deepEqual([history.owner.username, history.rows[0].otherUser, history.rows[0].otherAccount], ['ayse', ali.userId, ali.accountId]);

  const waiting = await ask('GET', '/staff/withdrawals');
  assert.deepEqual(waiting.map((w) => w.amount), [200, 100]);
  await ask('POST', `/staff/withdrawals/${waiting[0].id}`, { result: 'jammed', password: staff.password });
  await ask('POST', `/staff/withdrawals/${waiting[1].id}`, { result: 'paid', password: staff.password });
  assert.equal((await bank.send('POST', `/staff/withdrawals/${waiting[0].id}`, { token: staff.token, body: { result: 'paid', password: staff.password } })).status, 409);
  assert.equal(bank.balance(ali), 600);
  assert.deepEqual(await ask('GET', '/staff/withdrawals'), []);

  for (let i = 0; i < 20; i++) await bank.cash('deposits', ayse, 1);
  const [investigation] = await ask('GET', '/staff/investigations');
  assert.equal(investigation.username, 'ayse');
  await ask('POST', `/staff/investigations/${investigation.id}/done`, { seen: investigation.seen });
  assert.deepEqual(await ask('GET', '/staff/investigations'), []);

  assert.deepEqual(await ask('GET', '/staff/check'), { checked: 2, wrong: [] });

  // A new ATM: its key works once it's put in the machine, and stops when the staff closes it
  await bank.tool('staff', 'boss', staff.username);
  const { atmId, key } = await ask('POST', '/staff/atms', { place: 'Kızılay Metro', password: staff.password });
  assert.equal((await bank.cash('deposits', ali, 100, 'D-NEW', key)).status, 201);
  assert.deepEqual((await ask('GET', '/staff/atms')).map((atm) => [atm.place, atm.status]), [['Test', 'active'], ['Kızılay Metro', 'active']]);
  await ask('POST', `/staff/atms/${atmId}/close`);
  assert.equal((await bank.cash('deposits', ali, 100, 'D-NEW2', key)).status, 401);
  assert.equal(bank.errors, '');
});

attack('strange staff messages are refused and never crash the server', async (bank) => {
  await bank.customer('ali', 1000);
  const staff = await bank.staff();
  const strange = ['abc', '-1', '1e3', '1.5', '0x10', '99999999999999999', '%27%20OR%201%3D1', ''];
  for (const id of strange) {
    for (const path of [`/staff/withdrawals/${id}`, `/staff/investigations/${id}/done`, `/staff/atms/${id}/close`]) {
      const answer = await bank.send('POST', path, { token: staff.token, body: { result: 'paid' } });
      assert.ok(answer.status >= 400 && answer.status < 500, `${path}: ${answer.status}`);
    }
    assert.ok((await bank.send('GET', `/staff/accounts/${id}/history`, { token: staff.token })).status >= 400);
  }
  for (const place of [undefined, '', 'x', 'x'.repeat(41), '<script>', 'A\nB', 12, ['Kızılay']]) {
    assert.equal((await bank.send('POST', '/staff/atms', { token: staff.token, body: { place } })).status, 400, JSON.stringify(place));
  }
  assert.equal((await bank.send('GET', `/staff/accounts?search=${'x'.repeat(51)}`, { token: staff.token })).status, 400);
  assert.equal((await bank.send('GET', '/staff/accounts?search=a&search=b', { token: staff.token })).status, 400);
  // Numbers that JavaScript would read as 1 are still not withdrawal 1
  const ali = { ...(await bank.customer('veli', 1000)) };
  await bank.cash('withdrawals', ali, 100, 'W-001');
  const { id } = bank.db.prepare("SELECT id FROM entries WHERE request_id = 'W-001'").get();
  for (const lookalike of [`${id}e0`, `${id}.0`, `0x${id.toString(16)}`, `%20${id}`, `${id}%20`, `+${id}`]) {
    const answer = await bank.send('POST', `/staff/withdrawals/${lookalike}`, { token: staff.token, body: { result: 'jammed' } });
    assert.equal(answer.status, 400, lookalike);
  }
  assert.equal(bank.db.prepare('SELECT state FROM withdrawals WHERE entry_id = ?').get(id).state, 'waiting');
  assert.equal(bank.errors, '');
});

attack('a staff member who leaves is closed and logged out everywhere', async (bank) => {
  const staff = await bank.staff();
  const second = (await bank.send('POST', '/sessions', { body: { username: staff.username, password: staff.password } })).body.token;
  await bank.tool('staff', 'close', staff.username);
  for (const token of [staff.token, second]) assert.equal((await bank.send('GET', '/staff/atms', { token })).status, 401);
  assert.equal(bank.db.prepare("SELECT COUNT(*) AS n FROM sessions JOIN users ON users.id = user_id WHERE role = 'staff'").get().n, 0);
  assert.equal((await bank.send('POST', '/sessions', { body: { username: staff.username, password: staff.password } })).status, 400);
  const again = await bank.tool('staff', 'close', staff.username).then(() => undefined, (error) => error);
  assert.equal(again.stderr.trim(), 'Refused, nothing was changed: no active staff member with this username');
});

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

const refusal = (promise) => promise.then(() => assert.fail('it was not refused'), (error) => error);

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

// ---------- Case 20: overview, statements, recipients, closing an account ----------

const localDay = (move = 0) => {
  const day = new Date();
  day.setDate(day.getDate() + move);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
};
const get = (bank, path, token) => bank.send('GET', path, { token });
const sum = (rows, what) => rows.reduce((total, row) => total + row[what], 0);

attack('the overview counts real money only: no own transfers, no jammed cash, no other people', async (bank) => {
  const ali = await bank.customer('ali', 1000 * LIRA, 'TRY', 'Ali Yılmaz');
  const ayse = await bank.customer('ayse', 700 * LIRA, 'TRY', 'Ayşe Demir');
  const savings = (await bank.send('POST', '/accounts', { token: ali.token, body: { currency: 'TRY' } })).body.accountId;
  await bank.transfer(ali, { receiverId: savings, amount: 400 * LIRA, shownBalance: 1000 * LIRA });
  await bank.transfer(ali, { receiverId: ayse.accountId, amount: 100 * LIRA, shownBalance: 600 * LIRA });
  await bank.transfer(ayse, { receiverId: ali.accountId, amount: 50 * LIRA, shownBalance: 800 * LIRA });
  await bank.cash('withdrawals', ali, 20 * LIRA, 'W-jammed');
  await bank.send('POST', '/withdrawals/result', { atm: bank.atm.key, body: { requestId: 'W-jammed', result: 'jammed' } });
  await bank.cash('withdrawals', ali, 30 * LIRA, 'W-hold');
  await bank.transfer(ali, { receiverId: savings, amount: LIRA, shownBalance: 520 * LIRA });

  const { body } = await get(bank, '/overview', ali.token);
  assert.deepEqual([sum(body.days, 'moneyIn'), sum(body.days, 'moneyOut')], [1050 * LIRA, 130 * LIRA]);
  assert.ok(body.days.every((row) => row.currency === 'TRY' && row.day <= body.today));
  assert.equal(body.latest.length, 8);
  // The newest first, over both accounts: the own transfer is in there twice, once per account
  assert.deepEqual(body.latest.slice(0, 2).map((row) => row.type).sort(), ['received', 'sent']);
  assert.deepEqual([body.latest[2].type, body.latest[2].amount, body.latest[2].state], ['withdrawal', 30 * LIRA, 'waiting']);
  // Only what the customer may know: a name, never a number of somebody else or how busy the bank is
  for (const row of body.latest) assert.deepEqual(Object.keys(row).sort(), ['accountId', 'amount', 'currency', 'date', 'name', 'note', 'state', 'type']);
  assert.ok(body.latest.every((row) => [ali.accountId, savings].includes(row.accountId)));
});

attack('a statement adds up, and shows nobody else\'s account', async (bank) => {
  const ali = await bank.customer('ali', 1000 * LIRA);
  const ayse = await bank.customer('ayse');
  // An old deposit, 40 days ago, before everything else
  const { accountId } = (await bank.send('POST', '/accounts', { token: ali.token, body: { currency: 'TRY' } })).body;
  bank.db.prepare(`INSERT INTO entries (number, account_id, atm_id, request_id, type, amount, balance_before, balance_after, created_date)
    VALUES (1000, ?, ?, 'OLD', 'deposit', 5000, 0, 5000, strftime('%Y-%m-%d %H:%M:%f', 'now', '-40 days'))`).run(accountId, bank.atm.id);
  bank.db.prepare('UPDATE accounts SET balance = 5000 WHERE id = ?').run(accountId);
  const mine = { ...ali, accountId };
  await bank.cash('deposits', mine, 2000);
  await bank.transfer(mine, { receiverId: ayse.accountId, amount: 1500, shownBalance: 7000 });

  const read = async (from, to) => (await get(bank, `/accounts/${accountId}/statement?from=${from}&to=${to}`, ali.token)).body;
  const month = await read(localDay(-7), localDay());
  assert.deepEqual([month.opening, month.moneyIn, month.moneyOut, month.closing, month.rows.length], [5000, 2000, 1500, 5500, 2]);
  assert.deepEqual(Object.keys(month.rows[0]).sort(), ['amount', 'balance', 'date', 'name', 'note', 'state', 'type']);
  const all = await read(localDay(-50), localDay());
  assert.deepEqual([all.opening, all.moneyIn, all.closing, all.rows.length], [0, 7000, 5500, 3]);
  const quiet = await read(localDay(-20), localDay(-10));
  assert.deepEqual([quiet.opening, quiet.closing, quiet.rows.length], [5000, 5000, 0]);

  assert.equal((await get(bank, `/accounts/${accountId}/statement?from=${localDay()}&to=${localDay()}`, ayse.token)).status, 400);
  for (const [from, to] of [['', ''], ['2026-02-30', '2026-03-01'], ['2026-13-01', '2026-12-31'], ["2026-01-01'--", '2026-01-02'],
    [localDay(), localDay(-1)], ['2025-01-01', '2026-12-31'], ['now', 'now']]) {
    assert.equal((await get(bank, `/accounts/${accountId}/statement?from=${encodeURIComponent(from)}&to=${to}`, ali.token)).status, 400, `${from} ${to}`);
  }
  assert.equal(bank.errors, '');
});

attack('a statement that is too long is refused, never cut off quietly', async (bank) => {
  const ali = await bank.customer('ali');
  const add = bank.db.prepare(`INSERT INTO entries (number, account_id, atm_id, request_id, type, amount, balance_before, balance_after) VALUES (?, ?, ?, ?, 'deposit', 1, ?, ?)`);
  bank.db.exec('BEGIN');
  for (let i = 0; i < 1000; i++) add.run(i + 1, ali.accountId, bank.atm.id, `R-${i}`, i, i + 1);
  bank.db.exec('COMMIT');
  const path = `/accounts/${ali.accountId}/statement?from=${localDay(-1)}&to=${localDay()}`;
  assert.equal((await get(bank, path, ali.token)).body.rows.length, 1000);
  add.run(1001, ali.accountId, bank.atm.id, 'R-last', 1000, 1001);
  const answer = await get(bank, path, ali.token);
  assert.deepEqual([answer.status, answer.body.error], [400, 'more than 1000 movements, please choose fewer days']);
});

attack('recipients are only people I sent to myself, and never somebody who only sent to me', async (bank) => {
  const ali = await bank.customer('ali', 1000 * LIRA, 'TRY', 'Ali Yılmaz');
  const ayse = await bank.customer('ayse', 100 * LIRA, 'TRY', 'Ayşe Demir');
  const veli = await bank.customer('veli', 0, 'TRY', 'Veli Kaya');
  const list = async (who) => (await get(bank, '/recipients', who.token)).body;
  await bank.transfer(ali, { receiverId: ayse.accountId, amount: 100, shownBalance: 1000 * LIRA });
  await bank.transfer(ali, { receiverId: veli.accountId, amount: 100, shownBalance: 1000 * LIRA - 100 });
  assert.deepEqual(await list(ali), [{ accountId: veli.accountId, name: 'Veli Kaya', currency: 'TRY' }, { accountId: ayse.accountId, name: 'Ayşe Demir', currency: 'TRY' }]);
  assert.deepEqual(await list(ayse), [], 'Ayşe learned the account number of somebody who sent her money');
  bank.db.prepare("UPDATE accounts SET status = 'closed' WHERE id = ?").run(veli.accountId);
  assert.deepEqual((await list(ali)).map((who) => who.name), ['Ayşe Demir']);
});

attack('only my own, empty account can be closed, and money never gets stuck in it', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 1000);
  const close = (who, id = who.accountId) => bank.send('POST', `/accounts/${id}/close`, { token: who.token });
  assert.match((await close(ali)).body.error, /move the money out first/);
  assert.equal((await close(ayse, ali.accountId)).body.error, 'account not found');
  // Balance 0, but the cash may still be inside the machine
  await bank.cash('withdrawals', ali, 1000, 'W-last');
  assert.match((await close(ali)).body.error, /still on hold/);
  await bank.send('POST', '/withdrawals/result', { atm: bank.atm.key, body: { requestId: 'W-last', result: 'paid' } });
  assert.equal((await close(ali)).status, 200);
  assert.equal((await close(ali)).body.error, 'account is closed');
  assert.equal((await bank.cash('deposits', ali, 100)).status, 400);
  assert.equal((await bank.transfer(ayse, { receiverId: ali.accountId, amount: 100, shownBalance: 1000 })).status, 400);
  assert.equal(bank.balance(ayse), 1000);
});

attack('closing an account while money arrives: never a closed account with money in it', { servers: 4 }, async (bank) => {
  const ayse = await bank.customer('ayse', 5000);
  for (let round = 0; round < 8; round++) {
    const ali = await bank.customer(`ali${round}`);
    await Promise.all([
      bank.send('POST', `/accounts/${ali.accountId}/close`, { token: ali.token }),
      bank.transfer(ayse, { receiverId: ali.accountId, amount: 100, shownBalance: bank.balance(ayse) }),
    ]);
  }
  assert.equal(bank.db.prepare("SELECT COUNT(*) AS n FROM accounts WHERE status = 'closed' AND balance <> 0").get().n, 0);
});

attack('the staff overview and the cash per ATM are right', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  await bank.cash('withdrawals', ali, 300, 'W-1');
  await bank.cash('withdrawals', ali, 200, 'W-2');
  await bank.send('POST', '/withdrawals/result', { atm: bank.atm.key, body: { requestId: 'W-2', result: 'jammed' } });
  const staff = await bank.boss();  const { body } = await get(bank, '/staff/overview', staff.token);
  assert.deepEqual([body.customers, body.accounts, body.atms, body.waiting, body.investigations], [1, 1, 1, 1, 0]);
  assert.deepEqual(body.totals, [{ currency: 'TRY', accounts: 1, balance: 700, interest: 0 }]);
  assert.equal(sum(body.days, 'movements'), 4);
  // No sums of the cash for the staff: whoever counts could work out what should be inside
  assert.equal((await get(bank, '/staff/atms', staff.token)).body[0].cash, undefined);
  // 3.00 what? The staff has to know the currency before they decide
  assert.deepEqual((await get(bank, '/staff/withdrawals', staff.token)).body.map((w) => [w.amount, w.currency]), [[300, 'TRY']]);
  // A closed account doesn't count any more
  const { accountId } = (await bank.send('POST', '/accounts', { token: ali.token, body: { currency: 'TRY' } })).body;
  await bank.send('POST', `/accounts/${accountId}/close`, { token: ali.token });
  const later = (await get(bank, '/staff/overview', staff.token)).body;
  assert.deepEqual([later.accounts, later.totals[0].accounts], [1, 1]);
});

// ---------- Case 21: my password and my devices ----------

const NEW_PASSWORD = 'yesil-ordek-kosar';
const changePassword = (bank, token, oldPassword, newPassword) => bank.send('POST', '/password', { token, body: { oldPassword, newPassword } });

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

// ---------- Case 23: new tables without emptying the bank ----------

const schemaText = () => readFileSync(join(root, 'db', 'schema.sql'), 'utf8').replaceAll('\r\n', '\n');
const upgradeText = (version) => readFileSync(join(root, 'db', 'upgrades', `${version}.sql`), 'utf8').replaceAll('\r\n', '\n').trim();
const NEWEST = Number(/user_version = (\d+)/.exec(schemaText())[1]);
// What a bank looks like: every table, index and trigger
const shape = (db) => db.prepare("SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => ({ ...row }));

// schema.sql as it was at that version
function schemaOf(version) {
  let text = schemaText().replace(`user_version = ${NEWEST}`, `user_version = ${version}`);
  for (let newer = version + 1; newer <= NEWEST; newer++) {
    assert.ok(text.includes(upgradeText(newer)), `schema.sql and upgrades/${newer}.sql are not the same`);
    text = text.replace(upgradeText(newer), '');
  }
  return text;
}
// A bank from before the upgrades, with people and money in it
async function oldBank(bank, version = 8) {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 500);
  await bank.transfer(ali, { receiverId: ayse.accountId, amount: 300, shownBalance: 1000 });
  await bank.cash('withdrawals', ali, 100, 'W-old');
  const file = join(bank.dir, 'old.db');
  const db = new DatabaseSync(file);
  db.exec(schemaOf(version));
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare('ATTACH ? AS live').run(bank.file);
  for (const table of ['users', 'atms', 'accounts', 'transfers', 'entries', 'withdrawals']) db.exec(`INSERT INTO main.${table} SELECT * FROM live.${table}`);
  if (version === 9) for (const table of ['notifications', 'transfer_notes']) db.exec(`INSERT INTO main.${table} SELECT * FROM live.${table}`);
  db.exec('DETACH live');
  return { db, file };
}
const contents = (db) => ['users', 'atms', 'accounts', 'transfers', 'entries', 'withdrawals'].map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map((row) => ({ ...row })));

attack('an old bank gets the new tables: nothing is lost, and there is a backup', async (bank) => {
  const { db, file } = await oldBank(bank);
  const before = contents(db);
  assert.equal(before[0].length, 2);
  db.close();
  const check = await refusal(bank.tool('check-setup', { BANK_DB: file }));
  assert.match(check.stdout, /old tables \(version 8, needs 28\)[\s\S]*nothing is lost/);

  assert.match(await bank.tool('upgrade-db', { BANK_DB: file }), /Upgraded to version 28/);
  const after = new DatabaseSync(file, { readOnly: true });
  assert.deepEqual(contents(after), before);
  assert.deepEqual(shape(after), shape(bank.db), 'an upgraded bank is not the same as a new one');
  after.close();
  const backups = readdirSync(join(bank.dir, 'backups'));
  assert.equal(backups.length, 1);
  const backup = new DatabaseSync(join(bank.dir, 'backups', backups[0]), { readOnly: true });
  assert.deepEqual(contents(backup), before);
  assert.equal(backup.prepare('PRAGMA user_version').get().user_version, 8);
  backup.close();
  // Again: nothing to do, no second backup
  assert.match(await bank.tool('upgrade-db', { BANK_DB: file }), /has the newest tables/);
  assert.equal(readdirSync(join(bank.dir, 'backups')).length, 1);
  assert.match(await bank.tool('check-setup', { BANK_DB: file }), /has the right tables/);
});

attack('a version 9 bank keeps its notifications, although that table is made again', async (bank) => {
  const { db, file } = await oldBank(bank, 9);
  const all = (from) => from.prepare('SELECT * FROM notifications ORDER BY id').all().map((row) => ({ ...row }));
  const before = all(db);
  assert.equal(before.length, 1);
  db.close();
  await bank.tool('upgrade-db', { BANK_DB: file });
  const after = new DatabaseSync(file, { readOnly: true });
  assert.deepEqual([all(after), shape(after)], [before, shape(bank.db)]);
  after.close();
});

attack('an upgrade that changes old data is undone', async (bank) => {
  const { db, file } = await oldBank(bank);
  // A copy of the upgrade program, with a mistake in it: everybody gets 1 kuruş
  for (const folder of ['tools', 'src', 'db', 'db/upgrades']) mkdirSync(join(bank.dir, 'copy', folder), { recursive: true });
  for (const name of ['tools/upgrade-db.mjs', 'src/backup.mjs', 'src/damaged.mjs', ...readdirSync(join(root, 'db', 'upgrades')).map((name) => `db/upgrades/${name}`)]) copyFileSync(join(root, name), join(bank.dir, 'copy', name));
  writeFileSync(join(bank.dir, 'copy', 'db', 'upgrades', '10.sql'), `${upgradeText(10)}\nUPDATE accounts SET balance = balance + 1;`);
  const [before, shapeBefore] = [contents(db), shape(db)];
  const program = spawn(process.execPath, [join(bank.dir, 'copy', 'tools', 'upgrade-db.mjs')], { env: { ...process.env, BANK_DB: file } });
  let output = '';
  program.stderr.on('data', (part) => { output += part; });
  const [code] = await once(program, 'close');
  assert.equal(code, 1);
  assert.match(output, /the bank is as it was: the upgrade changed old data/);
  assert.deepEqual([contents(db), shape(db), db.prepare('PRAGMA user_version').get().user_version], [before, shapeBefore, 8]);
  db.close();
});

attack('an upgrade that fails in the middle leaves the bank exactly as it was', async (bank) => {
  const { db, file } = await oldBank(bank);
  db.exec('CREATE TABLE exchange_stops (something TEXT)'); // the last new table can't be made any more
  const [before, shapeBefore] = [contents(db), shape(db)];
  assert.match((await refusal(bank.tool('upgrade-db', { BANK_DB: file }))).stderr, /did not work, the bank is as it was/);
  assert.deepEqual([contents(db), shape(db), db.prepare('PRAGMA user_version').get().user_version], [before, shapeBefore, 8]);
  // Tables it doesn't know: hands off
  for (const version of [7, NEWEST + 1]) {
    db.exec(`PRAGMA user_version = ${version}`);
    assert.match((await refusal(bank.tool('upgrade-db', { BANK_DB: file }))).stderr, /Nothing was changed/);
    assert.deepEqual(shape(db), shapeBefore);
  }
  db.close();
});

attack('a backup of the open bank is complete and never replaces an older one', async (bank) => {
  await bank.customer('ali', 1000);
  await Promise.all([bank.tool('backup'), bank.tool('backup')].map((run) => run.catch((error) => error)));
  await bank.tool('backup');
  const files = readdirSync(join(bank.dir, 'backups'));
  assert.ok(files.length >= 2, 'a backup was overwritten');
  for (const file of files) {
    const db = new DatabaseSync(join(bank.dir, 'backups', file), { readOnly: true });
    assert.deepEqual(contents(db), contents(bank.db));
    db.close();
  }
});

// ---------- Case 24: notes, account names, notifications ----------

const news = async (bank, who) => (await get(bank, '/notifications', who.token)).body;

attack('a note goes with the money to both people, and strange ones are refused', async (bank) => {
  const ali = await bank.customer('ali', 1000, 'TRY', 'Ali Yılmaz');
  const ayse = await bank.customer('ayse');
  const send = (note, requestId = randomUUID()) => bank.transfer(ali, { receiverId: ayse.accountId, amount: 10, shownBalance: bank.balance(ali), requestId, note });
  assert.equal((await send('  Aralık   kirası 🏠 (2/3)  ')).status, 201);
  for (const who of [ali, ayse]) {
    assert.equal((await get(bank, `/accounts/${who.accountId}/history`, who.token)).body.rows[0].note, 'Aralık kirası 🏠 (2/3)');
    assert.equal((await get(bank, '/overview', who.token)).body.latest[0].note, 'Aralık kirası 🏠 (2/3)');
  }
  // \u202e turns the text around, \u200b can't be seen
  for (const note of ['x'.repeat(61), 'a\nb', 'a\u202eb', 'a\u200bb', 'a\u0000b', 5, {}, ['x']]) assert.equal((await send(note)).status, 400, JSON.stringify(note));
  assert.equal(bank.balance(ali), 990);
  for (const note of ['', '   ', null, undefined]) assert.equal((await send(note)).status, 201);
  assert.equal((await get(bank, `/accounts/${ali.accountId}/history`, ali.token)).body.rows[0].note, null);
  assert.throws(() => bank.db.exec("UPDATE transfer_notes SET note = 'x'"), /never changed/);
  assert.throws(() => bank.db.exec('DELETE FROM transfer_notes'), /never deleted/);
  assert.equal(bank.errors, '');
});

attack('an account name is only for its owner', async (bank) => {
  const ali = await bank.customer('ali');
  const ayse = await bank.customer('ayse');
  const name = (who, text) => bank.send('POST', `/accounts/${ali.accountId}/name`, { token: who.token, body: { name: text } });
  assert.equal((await name(ali, 'Tatil parası')).status, 200);
  assert.equal((await get(bank, '/accounts', ali.token)).body[0].name, 'Tatil parası');
  assert.equal((await name(ayse, 'mine')).body.error, 'account not found');
  assert.equal((await name(ali, 'x'.repeat(31))).status, 400);
  assert.equal((await name(ali, 'Ev')).status, 200);
  assert.equal((await get(bank, '/accounts', ali.token)).body[0].name, 'Ev');
  assert.equal((await name(ali, '')).status, 200);
  assert.equal((await get(bank, '/accounts', ali.token)).body[0].name, null);
});

attack('the bank tells me what happened, me and nobody else', async (bank) => {
  const ali = await bank.customer('ali', 1000, 'TRY', 'Ali Yılmaz');
  const ayse = await bank.customer('ayse', 0, 'TRY', 'Ayşe Demir');
  await bank.transfer(ali, { receiverId: ayse.accountId, amount: 200, shownBalance: 1000, note: 'kahve' });
  assert.deepEqual((await news(bank, ali)).rows, [], 'the sender was told about their own transfer');
  const { unseen, rows } = await news(bank, ayse);
  assert.deepEqual([unseen, rows[0].type, rows[0].name, rows[0].amount, rows[0].currency, rows[0].note], [1, 'received', 'Ali Yılmaz', 200, 'TRY', 'kahve']);

  // A jammed ATM, decided by the machine
  await bank.cash('withdrawals', ali, 100, 'W-1');
  await bank.send('POST', '/withdrawals/result', { atm: bank.atm.key, body: { requestId: 'W-1', result: 'jammed' } });
  // 3 wrong passwords, and then a changed one
  for (let i = 0; i < 4; i++) await bank.login('ali', 'wrong-password');
  await changePassword(bank, ali.token, PASSWORD, NEW_PASSWORD);
  assert.deepEqual((await news(bank, ali)).rows.map((row) => row.type), ['password changed', 'locked', 'money back']);

  // Seen up to what the screen showed. What came later stays new, and Ayşe's stay hers
  const [newest] = (await news(bank, ali)).rows;
  await bank.transfer(ayse, { receiverId: ali.accountId, amount: 1, shownBalance: 200 });
  assert.equal((await bank.send('POST', '/notifications/seen', { token: ali.token, body: { upTo: newest.id } })).status, 200);
  assert.deepEqual([(await news(bank, ali)).unseen, (await news(bank, ayse)).unseen], [1, 1]);
  assert.equal((await bank.send('POST', '/notifications/seen', { token: ali.token, body: { upTo: 'x' } })).status, 400);
});

attack('a right password on the 3rd try is no false alarm', async (bank) => {
  const ali = await bank.customer('ali');
  await bank.login('ali', 'wrong-password');
  await bank.login('ali', 'wrong-password');
  const { status, body } = await bank.login('ali');
  assert.equal(status, 201);
  assert.deepEqual((await get(bank, '/notifications', body.token)).body.rows, []);
});

attack('a transfer that fails tells nobody anything', async (bank) => {
  const ali = await bank.customer('ali', 100);
  const ayse = await bank.customer('ayse');
  await bank.transfer(ali, { receiverId: ayse.accountId, amount: 500, shownBalance: 100, note: 'x' });
  await many(5, () => bank.transfer(ali, { receiverId: ayse.accountId, amount: 50, shownBalance: 100, requestId: 'same' }));
  assert.equal((await news(bank, ayse)).rows.length, 1);
});

// ---------- Case 25: standing orders ----------

const order = (bank, who, body) => bank.send('POST', '/orders', { token: who.token, body: { senderId: who.accountId, amount: 100, day: 1, requestId: randomUUID(), password: PASSWORD, ...body } });
const orderRow = (bank, id) => bank.db.prepare('SELECT * FROM standing_orders WHERE id = ?').get(id);
// The calendar moves: this order is due since "days" days
const makeDue = (bank, id, days = 0) => bank.db.prepare("UPDATE standing_orders SET next_date = date('now', 'localtime', ?) WHERE id = ?").run(`-${days} days`, id);
async function until(what, seconds = 15) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(50)) if (await what()) return;
  assert.fail(`it never happened: ${what}`);
}

attack('the next date of a standing order is right, also in short months', async (bank) => {
  // In its own program: this file opens a bank when it's loaded
  const cases = [[15, '2026-12-22', '2027-01-15'], [22, '2026-12-22', '2027-01-22'], [23, '2026-12-22', '2026-12-23'], [31, '2027-01-31', '2027-02-28'],
    [31, '2027-02-28', '2027-03-31'], [30, '2028-02-01', '2028-02-29'], [31, '2027-04-29', '2027-04-30'], [1, '2026-12-31', '2027-01-01']];
  const code = `import('${pathToFileURL(join(root, 'src', 'standing-orders.mjs'))}').then(({ nextDate }) => console.log(JSON.stringify(${JSON.stringify(cases)}.map(([day, after]) => nextDate(day, after)))))`;
  const program = spawn(process.execPath, ['-e', code], { env: { ...process.env, BANK_DB: bank.file } });
  let output = '';
  program.stdout.on('data', (part) => { output += part; });
  await once(program, 'close');
  assert.deepEqual(JSON.parse(output), cases.map(([, , next]) => next));
});

attack('a standing order needs the password, a real receiver, and is made only once', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse');
  const dollars = await bank.customer('john', 0, 'USD');
  const to = { receiverId: ayse.accountId };
  assert.deepEqual([(await order(bank, ali, { ...to, password: undefined })).status, (await order(bank, ali, { ...to, password: 'wrong' })).status], [403, 403]);
  assert.equal((await order(bank, ayse, { senderId: ali.accountId, receiverId: ayse.accountId })).body.error, 'account not found');
  for (const more of [{ day: 0 }, { day: 32 }, { day: 1.5 }, { day: '1' }, { amount: 0 }, { amount: -5 }, { amount: 1.5 }, { receiverId: ali.accountId }, { receiverId: 999 },
    { receiverId: dollars.accountId }, { requestId: undefined }, { requestId: 'order:1' }, { note: 'x'.repeat(61) }]) {
    assert.equal((await order(bank, ali, { ...to, ...more })).status, 400, JSON.stringify(more));
  }
  assert.deepEqual((await get(bank, '/orders', ali.token)).body, []);
  const answers = await many(5, () => order(bank, ali, { ...to, requestId: 'one', note: 'kira' }));
  // At most 3 passwords are checked at the same moment, so some may be refused. But there is only one order
  const made = answers.filter((answer) => answer.status === 201);
  assert.ok(made.length > 0 && made.every((answer) => answer.body.orderId === made[0].body.orderId));
  assert.ok(answers.every((answer) => [201, 403].includes(answer.status)));
  const { body } = await get(bank, '/orders', ali.token);
  assert.deepEqual([body.length, body[0].receiverId, body[0].amount, body[0].note, body[0].day], [1, ayse.accountId, 100, 'kira', 1]);
  assert.ok(body[0].nextDate > localDay());
  assert.equal(bank.balance(ali), 1000, 'it paid at once');
  // Not even seen by others, and only the owner can stop it
  assert.deepEqual((await get(bank, '/orders', ayse.token)).body, []);
  assert.equal((await bank.send('POST', `/orders/${body[0].id}/stop`, { token: ayse.token })).status, 400);
  assert.equal((await bank.send('POST', `/orders/${body[0].id}/stop`, { token: ali.token })).status, 200);
  assert.deepEqual((await get(bank, '/orders', ali.token)).body, []);
});

attack('a due order pays exactly once, with 4 servers looking, also after months', { servers: 4, orderSeconds: 1 }, async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse');
  const { orderId } = (await order(bank, ali, { receiverId: ayse.accountId, amount: 300, note: 'kira' })).body;
  const stopped = (await order(bank, ali, { receiverId: ayse.accountId, amount: 77 })).body.orderId;
  await bank.send('POST', `/orders/${stopped}/stop`, { token: ali.token });
  makeDue(bank, stopped);
  makeDue(bank, orderId, 100); // three months late: still only one payment
  // Nobody can write for a moment, so all 4 servers see it as due and wait. Then all of them want to pay at once
  const letGo = bank.holdTheFile();
  await wait(1800);
  letGo();
  await until(() => bank.balance(ayse) > 0);
  await wait(2500);
  assert.deepEqual([bank.balance(ali), bank.balance(ayse)], [700, 300]);
  assert.ok(orderRow(bank, orderId).next_date > localDay());
  assert.equal((await get(bank, `/accounts/${ayse.accountId}/history`, ayse.token)).body.rows[0].note, 'kira');
  assert.deepEqual((await news(bank, ali)).rows.map((row) => row.type), ['order paid']);
  assert.deepEqual((await news(bank, ayse)).rows.map((row) => row.type), ['received']);
  assert.deepEqual(bank.wrongAccounts(), []);
  // The customer approved it when they made it: it doesn't use up their free 1000
  assert.equal(bank.db.prepare('SELECT approved FROM transfers').get().approved, 1);
  assert.equal(bank.errors, '');
});

attack('without enough money an order is tried on 3 days, then this month is skipped', { orderSeconds: 1 }, async (bank) => {
  const ali = await bank.customer('ali', 50);
  const ayse = await bank.customer('ayse');
  const { orderId } = (await order(bank, ali, { receiverId: ayse.accountId, day: 1 })).body;
  for (const [round, failed] of [[1, 1], [2, 2], [3, 0]]) {
    makeDue(bank, orderId);
    await until(() => orderRow(bank, orderId).next_date > localDay());
    assert.equal(orderRow(bank, orderId).failed, failed, `day ${round}`);
    if (round < 3) assert.equal(orderRow(bank, orderId).next_date, localDay(1));
    else assert.match(orderRow(bank, orderId).next_date, /-01$/);
  }
  assert.deepEqual((await news(bank, ali)).rows.map((row) => row.type), ['order failed', 'order failed', 'order failed']);
  assert.deepEqual([bank.balance(ali), bank.balance(ayse)], [50, 0]);
  assert.equal(orderRow(bank, orderId).status, 'active');
});

attack('an order stops when an account of it is closed', { orderSeconds: 1 }, async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse');
  const { orderId } = (await order(bank, ali, { receiverId: ayse.accountId })).body;
  await bank.send('POST', `/accounts/${ayse.accountId}/close`, { token: ayse.token });
  makeDue(bank, orderId);
  await until(() => orderRow(bank, orderId).status === 'closed');
  assert.deepEqual((await news(bank, ali)).rows.map((row) => row.type), ['order stopped']);
  assert.equal(bank.balance(ali), 1000);
  // The other way: Mehmet closes the account the money would come from
  const mehmet = await bank.customer('mehmet');
  const second = (await order(bank, mehmet, { receiverId: ali.accountId })).body.orderId;
  await bank.send('POST', `/accounts/${mehmet.accountId}/close`, { token: mehmet.token });
  assert.equal(orderRow(bank, second).status, 'closed');
});

attack('a customer has at most 20 standing orders', async (bank) => {
  const ali = await bank.customer('ali');
  const ayse = await bank.customer('ayse');
  for (let i = 0; i < 19; i++) bank.db.prepare(`INSERT INTO standing_orders (user_id, request_id, sender_account_id, receiver_account_id, amount, day, next_date) VALUES (?, ?, ?, ?, 1, 1, '2099-01-01')`)
    .run(ali.userId, `x${i}`, ali.accountId, ayse.accountId);
  assert.deepEqual([(await order(bank, ali, { receiverId: ayse.accountId })).status, (await order(bank, ali, { receiverId: ayse.accountId })).status], [201, 400]);
});

// ---------- Case 26: freeze an account ----------

const act = (bank, who, path, body = {}) => bank.send('POST', path, { token: who.token, body });

attack('nothing leaves a frozen account, but money comes in', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 500);
  const second = (await act(bank, ali, '/accounts', { currency: 'TRY' })).body.accountId;
  await bank.cash('withdrawals', ali, 100, 'W-1');
  assert.equal((await act(bank, ayse, `/accounts/${ali.accountId}/freeze`)).body.error, 'account not found');
  for (let i = 0; i < 2; i++) assert.equal((await act(bank, ali, `/accounts/${ali.accountId}/freeze`)).status, 200);
  assert.deepEqual((await get(bank, '/accounts', ali.token)).body.map((account) => account.frozen), [true, false]);

  for (const answer of [
    await bank.transfer(ali, { receiverId: ayse.accountId, amount: 10, shownBalance: 900 }),
    await bank.transfer(ali, { receiverId: ayse.accountId, amount: 10, shownBalance: 900, password: PASSWORD }),
    await bank.transfer(ali, { receiverId: second, amount: 10, shownBalance: 900 }),
    await bank.cash('withdrawals', ali, 10),
    await bank.cash('withdrawals', ali, 10, randomUUID(), bank.atm.key, PASSWORD),
    await act(bank, ali, `/accounts/${ali.accountId}/close`),
  ]) assert.match(answer.body.error, /frozen/);
  // In is fine: from others, cash, and the money of a jammed ATM
  assert.equal((await bank.transfer(ayse, { receiverId: ali.accountId, amount: 50, shownBalance: 500 })).status, 201);
  assert.equal((await bank.cash('deposits', ali, 20)).status, 201);
  assert.equal((await bank.result('W-1', 'jammed')).status, 200);
  assert.equal(bank.balance(ali), 1070);

  // Only the password opens it
  for (const password of [undefined, 'wrong']) assert.equal((await act(bank, ali, `/accounts/${ali.accountId}/unfreeze`, { password })).status, 403);
  assert.equal((await act(bank, ayse, `/accounts/${ali.accountId}/unfreeze`, { password: PASSWORD })).body.error, 'account not found');
  assert.match((await bank.transfer(ali, { receiverId: second, amount: 10, shownBalance: 1070 })).body.error, /frozen/);
  assert.equal((await act(bank, ali, `/accounts/${ali.accountId}/unfreeze`, { password: PASSWORD })).status, 200);
  assert.equal((await news(bank, ali)).rows[0].type, 'unfrozen');
  assert.equal((await bank.transfer(ali, { receiverId: second, amount: 10, shownBalance: 1070 })).status, 201);
  assert.equal((await act(bank, ali, `/accounts/${second}/goal`, { amount: 5 })).status, 200);
  assert.deepEqual(bank.wrongAccounts(), []);
});

attack('a standing order does not leave a frozen account', { orderSeconds: 1 }, async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse');
  const { orderId } = (await order(bank, ali, { receiverId: ayse.accountId })).body;
  await act(bank, ali, `/accounts/${ali.accountId}/freeze`);
  makeDue(bank, orderId);
  await until(() => orderRow(bank, orderId).failed === 1);
  assert.deepEqual([bank.balance(ali), bank.balance(ayse)], [1000, 0]);
});

attack('a closed account can not be frozen, and the staff sees a frozen one', async (bank) => {
  const ali = await bank.customer('ali');
  const second = (await act(bank, ali, '/accounts', { currency: 'TRY' })).body.accountId;
  await act(bank, ali, `/accounts/${second}/close`);
  assert.equal((await act(bank, ali, `/accounts/${second}/freeze`)).body.error, 'account is closed');
  await act(bank, ali, `/accounts/${ali.accountId}/freeze`);
  const { token } = await bank.staff();
  assert.deepEqual((await get(bank, '/staff/accounts', token)).body.map((account) => account.status), ['frozen', 'closed']);
});

// ---------- Case 27: money requests ----------

const askFor = (bank, who, payerId, more = {}) => act(bank, who, '/requests', { receiverId: who.accountId, payerId, amount: 150, requestId: randomUUID(), ...more });
const requestsOf = async (bank, who) => (await get(bank, '/requests', who.token)).body;

attack('a request is paid exactly once, by the right person only', { servers: 4 }, async (bank) => {
  const ali = await bank.customer('ali', 0, 'TRY', 'Ali Yılmaz');
  const ayse = await bank.customer('ayse', 1000);
  const mehmet = await bank.customer('mehmet', 1000);
  const asked = await many(5, () => askFor(bank, ali, ayse.accountId, { requestId: 'one', note: 'yemek' }));
  assert.ok(asked.every((answer) => answer.status === 201 && answer.body.id === asked[0].body.id));
  const { id } = asked[0].body;
  assert.equal((await askFor(bank, ali, ayse.accountId, { requestId: 'one', amount: 151 })).status, 400);
  const { forMe } = await requestsOf(bank, ayse);
  assert.deepEqual([forMe.length, forMe[0].name, forMe[0].amount, forMe[0].note, forMe[0].receiverId], [1, 'Ali Yılmaz', 150, 'yemek', ali.accountId]);
  assert.deepEqual((await news(bank, ayse)).rows.map((row) => row.type), ['asked']);

  // Not by others, not by the one who asked, and not with an old balance on the screen
  for (const who of [mehmet, ali]) {
    assert.equal((await act(bank, who, `/requests/${id}/pay`, { shownBalance: 1000 })).status, 400);
    assert.equal((await act(bank, who, `/requests/${id}/refuse`)).status, 400);
  }
  assert.equal((await act(bank, mehmet, `/requests/${id}/cancel`)).status, 400);
  assert.match((await act(bank, ayse, `/requests/${id}/pay`, { shownBalance: 999 })).body.error, /balance has changed/);
  const paid = await many(20, () => act(bank, ayse, `/requests/${id}/pay`, { shownBalance: 1000 }));
  assert.ok(paid.every((answer) => answer.status === 201 && answer.body.balance === 850));
  assert.deepEqual([bank.balance(ali), bank.balance(ayse), bank.balance(mehmet)], [150, 850, 1000]);
  assert.equal((await requestsOf(bank, ali)).mine[0].status, 'paid');
  assert.deepEqual((await requestsOf(bank, ayse)).forMe, []);
  assert.equal((await get(bank, `/accounts/${ali.accountId}/history`, ali.token)).body.rows[0].note, 'yemek');
  // Too late to change anything
  assert.equal((await act(bank, ayse, `/requests/${id}/refuse`)).status, 400);
  assert.equal((await act(bank, ali, `/requests/${id}/cancel`)).status, 400);
  assert.deepEqual(bank.wrongAccounts(), []);
  assert.equal(bank.errors, '');
});

attack('nobody can find out with requests which accounts exist', async (bank) => {
  const thief = await bank.customer('thief');
  const ayse = await bank.customer('ayse');
  const dollars = await bank.customer('john', 0, 'USD');
  const closed = await bank.customer('mehmet');
  await act(bank, closed, `/accounts/${closed.accountId}/close`);
  const numbers = [ayse.accountId, dollars.accountId, closed.accountId, 99999];
  const answers = [];
  for (const number of numbers) answers.push(await askFor(bank, thief, number));
  assert.ok(answers.every(({ status, body }) => status === 201 && Object.keys(body).join() === 'id'));
  const { mine } = await requestsOf(bank, thief);
  assert.equal(mine.length, 4);
  const look = ({ id, payerId, date, ...rest }) => rest;
  for (const row of mine) assert.deepEqual(look(row), look(mine[0]));
  // Asking twice is refused for a wrong number too
  for (const number of numbers) assert.match((await askFor(bank, thief, number)).body.error, /already asked/);
  assert.deepEqual([(await requestsOf(bank, dollars)).forMe, (await news(bank, dollars)).rows], [[], []]);
});

attack('requests can be refused, cancelled and run out, and not flood anybody', async (bank) => {
  const ali = await bank.customer('ali');
  const ayse = await bank.customer('ayse', 1000);
  const again = async (what, who) => {
    const { id } = (await askFor(bank, ali, ayse.accountId)).body;
    assert.equal((await act(bank, who, `/requests/${id}/${what}`)).status, 200);
    return id;
  };
  const dead = [await again('refuse', ayse), await again('cancel', ali)];
  assert.equal((await news(bank, ali)).rows[0].type, 'refused');
  const late = (await askFor(bank, ali, ayse.accountId)).body.id;
  bank.db.prepare("UPDATE money_requests SET created_date = datetime('now', '-15 days') WHERE id = ?").run(late);
  dead.push(late);
  for (const id of dead) assert.equal((await act(bank, ayse, `/requests/${id}/pay`, { shownBalance: 1000 })).status, 400);
  assert.equal((await act(bank, ayse, `/requests/${late}/refuse`)).status, 400);
  assert.deepEqual((await requestsOf(bank, ayse)).forMe, []);
  assert.deepEqual((await requestsOf(bank, ali)).mine.map((row) => row.status), ['no answer', 'cancelled', 'refused']);
  assert.equal(bank.balance(ayse), 1000);

  // 2 today already (the late one is old). At most 10
  const rest = [];
  for (let number = 500; number < 509; number++) rest.push((await askFor(bank, ali, number)).status);
  assert.deepEqual(rest, [...Array(8).fill(201), 400]);
  for (const more of [{ amount: 0 }, { amount: 1.5 }, { payerId: 'x' }, { payerId: -1 }, { requestId: 'request:1' }, { note: 'x'.repeat(61) }, { payerId: ayse.accountId, receiverId: ali.accountId, amount: '5' }]) {
    assert.equal((await askFor(bank, ayse, ali.accountId, { ...more, ...(more.receiverId ? { receiverId: ayse.accountId } : {}) })).status, 400, JSON.stringify(more));
  }
  assert.equal((await askFor(bank, ayse, ayse.accountId)).body.error, 'this is your own account');
  assert.equal((await askFor(bank, ayse, 5, { receiverId: ali.accountId })).body.error, 'account not found');
});

attack('paying a request follows the rules of a transfer', async (bank) => {
  const ali = await bank.customer('ali');
  const ayse = await bank.customer('ayse', 300_000);
  const { id } = (await askFor(bank, ali, ayse.accountId, { amount: 150_000 })).body;
  const pay = (password) => act(bank, ayse, `/requests/${id}/pay`, { shownBalance: 300_000, password });
  assert.deepEqual([(await pay()).status, (await pay('wrong')).status], [403, 403]);
  await act(bank, ayse, `/accounts/${ayse.accountId}/freeze`);
  assert.match((await pay(PASSWORD)).body.error, /frozen/);
  await act(bank, ayse, `/accounts/${ayse.accountId}/unfreeze`, { password: PASSWORD });
  assert.equal((await requestsOf(bank, ayse)).forMe.length, 1, 'a payment that failed used up the request');
  assert.equal((await pay(PASSWORD)).body.balance, 150_000);
  // The account the money should go to is closed: the request ends with it
  const mehmet = await bank.customer('mehmet');
  const second = (await askFor(bank, mehmet, ayse.accountId)).body.id;
  await act(bank, mehmet, `/accounts/${mehmet.accountId}/close`);
  assert.deepEqual([(await requestsOf(bank, ayse)).forMe, (await requestsOf(bank, mehmet)).mine[0].status], [[], 'cancelled']);
  assert.equal((await act(bank, ayse, `/requests/${second}/pay`, { shownBalance: 150_000 })).status, 400);
  assert.equal(bank.balance(ayse), 150_000);
});

// ---------- Case 28: savings goals ----------

attack('a savings goal is only for its owner and never moves money', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse');
  const goal = (who, amount) => act(bank, who, `/accounts/${ali.accountId}/goal`, { amount });
  const shown = async () => (await get(bank, '/accounts', ali.token)).body[0].goal;
  assert.equal(await shown(), null);
  assert.equal((await goal(ali, 5000)).status, 200);
  assert.equal((await goal(ali, 7000)).status, 200);
  assert.equal((await goal(ayse, 1)).body.error, 'account not found');
  for (const amount of [0, -1, 1.5, '5', {}, 2 ** 60]) assert.equal((await goal(ali, amount)).status, 400, JSON.stringify(amount));
  assert.deepEqual([await shown(), bank.balance(ali)], [7000, 1000]);
  assert.equal((await goal(ali, null)).status, 200);
  assert.equal(await shown(), null);
  await act(bank, ayse, `/accounts/${ayse.accountId}/close`);
  assert.equal((await act(bank, ayse, `/accounts/${ayse.accountId}/goal`, { amount: 5 })).body.error, 'account is closed');
});

// ---------- Case 29: my own daily limit ----------

attack('nothing gets over the daily limit, not even with the password', { orderSeconds: 1 }, async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 1000);
  const second = (await act(bank, ali, '/accounts', { currency: 'TRY' })).body.accountId;
  const limit = (amount, password, currency = 'TRY') => act(bank, ali, '/limits', { currency, amount, password });
  assert.equal((await limit(300)).status, 200);
  assert.deepEqual((await get(bank, '/limits', ali.token)).body, [{ currency: 'TRY', limit: 300, gone: 0 }]);

  // All ways together: a transfer, cash, a request and a standing order. What the password approved counts too
  assert.equal((await bank.transfer(ali, { receiverId: ayse.accountId, amount: 200, shownBalance: 1000, password: PASSWORD })).status, 201);
  assert.match((await bank.transfer(ali, { receiverId: ayse.accountId, amount: 101, shownBalance: 800, password: PASSWORD })).body.error, /daily limit/);
  assert.match((await bank.cash('withdrawals', ali, 101, randomUUID(), bank.atm.key, PASSWORD)).body.error, /daily limit/);
  const { id } = (await askFor(bank, ayse, ali.accountId)).body;
  assert.match((await act(bank, ali, `/requests/${id}/pay`, { shownBalance: 800, password: PASSWORD })).body.error, /daily limit/);
  const { orderId } = (await order(bank, ali, { receiverId: ayse.accountId, amount: 150 })).body;
  makeDue(bank, orderId);
  await until(() => orderRow(bank, orderId).failed === 1);
  // Between my own accounts is no spending, and a jammed ATM gives the room back
  assert.equal((await bank.transfer(ali, { receiverId: second, amount: 500, shownBalance: 800 })).status, 201);
  assert.equal((await bank.cash('withdrawals', ali, 100, 'W-1')).status, 201);
  assert.match((await bank.cash('withdrawals', ali, 1)).body.error, /daily limit/);
  await bank.result('W-1', 'jammed');
  assert.deepEqual((await get(bank, '/limits', ali.token)).body[0].gone, 200);
  assert.equal((await bank.transfer(ali, { senderId: second, receiverId: ayse.accountId, amount: 100, shownBalance: 500 })).status, 201);
  assert.match((await bank.transfer(ali, { senderId: second, receiverId: ayse.accountId, amount: 1, shownBalance: 400 })).body.error, /daily limit/);

  // Lower at once, higher or none only with the password
  assert.equal((await limit(200)).status, 200);
  for (const [amount, password] of [[201], [null], [201, 'wrong'], [null, 'wrong']]) assert.equal((await limit(amount, password)).status, 403);
  assert.deepEqual((await get(bank, '/limits', ali.token)).body[0].limit, 200);
  for (const amount of [0, -1, 1.5, '5', {}]) assert.equal((await limit(amount)).status, 400);
  assert.equal((await limit(5, undefined, 'XXX')).status, 400);
  assert.deepEqual((await get(bank, '/limits', ayse.token)).body[0].limit, null);
  assert.equal((await limit(null, PASSWORD)).status, 200);
  assert.equal((await bank.transfer(ali, { senderId: second, receiverId: ayse.accountId, amount: 1, shownBalance: 400 })).status, 201);
  assert.deepEqual(bank.wrongAccounts(), []);
});

attack('many transfers at the same moment don\'t get over the daily limit', { servers: 4 }, async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse');
  await act(bank, ali, '/limits', { currency: 'TRY', amount: 250 });
  // Cash has no before-check, so only the limit can stop these
  const answers = await many(20, () => bank.cash('withdrawals', ali, 100));
  assert.equal(count(answers, 201), 2);
  assert.equal(bank.balance(ali), 800);
  assert.equal(bank.balance(ayse), 0);
});

// ---------- Case 30: where the money went ----------

const spent = async (bank, who, month) => (await get(bank, `/spending${month ? `?month=${month}` : ''}`, who.token));

attack('every lira is in exactly one category, and only I see it', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse');
  const mehmet = await bank.customer('mehmet');
  const second = (await act(bank, ali, '/accounts', { currency: 'TRY' })).body.accountId;
  const send = (receiverId, amount, more) => bank.transfer(ali, { receiverId, amount, shownBalance: bank.balance(ali), ...more });
  assert.equal((await send(ayse.accountId, 100, { category: 'home', requestId: 'rent' })).status, 201);
  assert.equal((await send(ayse.accountId, 50)).status, 201); // like last time
  assert.equal((await send(mehmet.accountId, 30)).status, 201); // never chosen
  assert.equal((await send(second, 200, { category: 'fun', requestId: 'own' })).status, 201); // my own money
  await bank.cash('withdrawals', ali, 20, 'W-1');
  await bank.cash('withdrawals', ali, 40, 'W-2');
  await bank.result('W-2', 'jammed');
  assert.equal((await send(ayse.accountId, 1, { category: 'gold' })).status, 400);
  const rows = (await spent(bank, ali)).body.rows.map(({ category, amount }) => [category, amount]);
  assert.deepEqual(rows, [['home', 150], ['other', 30], ['cash', 20]]);
  assert.deepEqual((await spent(bank, ayse)).body.rows, []);

  // Changed later, by the sender only, and never for my own money or somebody else's transfer
  const change = (who, account, ref, category) => act(bank, who, `/accounts/${account}/category`, { ref, category });
  assert.equal((await change(ali, ali.accountId, 'rent', 'food')).status, 200);
  assert.deepEqual((await spent(bank, ali)).body.rows.map(({ category, amount }) => [category, amount]), [['food', 100], ['home', 50], ['other', 30], ['cash', 20]]);
  for (const [who, account, ref, category] of [[ayse, ali.accountId, 'rent', 'fun'], [mehmet, ali.accountId, 'rent', 'fun'], [ayse, ayse.accountId, 'rent', 'fun'], [ali, ali.accountId, 'own', 'fun'],
    [ali, ali.accountId, 'nothing', 'fun'], [ali, ali.accountId, 'rent', 'cash'], [ali, ali.accountId, 'rent', ''], [ali, ali.accountId, 5, 'fun']]) {
    assert.equal((await change(who, account, ref, category)).status, 400);
  }
  // The receiver gets no category and no receipt number to see
  const [theirs] = (await get(bank, `/accounts/${ayse.accountId}/history`, ayse.token)).body.rows.slice(-1);
  assert.deepEqual([theirs.type, theirs.category, theirs.ref], ['received', null, null]);
  const mine = (await get(bank, `/accounts/${ali.accountId}/history`, ali.token)).body.rows;
  assert.deepEqual([mine.find((row) => row.amount === 100).category, mine.find((row) => row.amount === 200).ref], ['food', null]);
});

attack('a month starts and ends at midnight here, and strange months are refused', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse');
  // 23:59:59.999 on January 31 and 00:00 on February 1, on this computer's clock
  let number = 1000;
  for (const [local, amount] of [['2026-01-31 23:59:59.999', 10], ['2026-02-01 00:00:00.000', 20], ['2026-02-28 23:59:59.999', 40], ['2026-03-01 00:00:00.000', 80]]) {
    bank.db.prepare(`
      INSERT INTO transfers (number, sender_account_id, receiver_account_id, request_id, amount, approved, sender_balance_before, sender_balance_after, receiver_balance_before, receiver_balance_after, created_date)
      VALUES (?, ?, ?, ?, ?, 0, 1000, ?, 0, ?, strftime('%Y-%m-%d %H:%M:%f', ?, 'utc'))
    `).run(number++, ali.accountId, ayse.accountId, `x${amount}`, amount, 1000 - amount, amount, local);
  }
  const months = [];
  for (const month of ['2026-01', '2026-02', '2026-03', '2026-04']) months.push((await spent(bank, ali, month)).body.rows[0]?.amount);
  assert.deepEqual(months, [10, 60, 80, undefined]);
  for (const month of ['2026-13', '2026-00', '2026', 'x', '2026-02-01', '1999-01']) assert.equal((await spent(bank, ali, month)).status, 400, month);
  assert.equal((await get(bank, '/spending?month=2026-01&month=2026-02', ali.token)).status, 400);
});

// ---------- Case 31: a forgotten password ----------

const giveNew = (bank, staff, userId, password = staff.password) => bank.send('POST', `/staff/users/${userId}/password`, { token: staff.token, body: { password } });

attack('a password from the staff only opens the page for an own one, and no money leaves for 24 hours', { orderSeconds: 1 }, async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse');
  const second = (await act(bank, ali, '/accounts', { currency: 'TRY' })).body.accountId;
  const { orderId } = (await order(bank, ali, { receiverId: ayse.accountId, amount: 70 })).body;
  const zeynep = await bank.staff();
  for (let i = 0; i < 3; i++) await bank.login('ali', 'forgotten-it'); // this address has to wait now
  assert.deepEqual([(await giveNew(bank, zeynep, ali.userId, 'wrong')).status, (await giveNew(bank, zeynep, ali.userId, null)).status], [403, 403]);
  const { password } = (await giveNew(bank, zeynep, ali.userId)).body;
  assert.ok(password.length >= 12);

  // The old login and the old password are dead
  assert.equal((await get(bank, '/accounts', ali.token)).status, 401);
  assert.equal((await bank.login('ali')).status, 401);
  const answer = await bank.login('ali', password);
  assert.equal(answer.status, 201);
  ali.token = answer.body.token;
  assert.equal((await get(bank, '/me', ali.token)).body.mustChange, true);
  for (const path of ['/accounts', '/overview', '/notifications', '/orders', '/requests', '/limits', '/spending']) assert.equal((await get(bank, path, ali.token)).status, 409, path);
  assert.equal((await bank.transfer(ali, { receiverId: second, amount: 10, shownBalance: 1000 })).status, 409);
  assert.equal((await bank.cash('withdrawals', ali, 10)).status, 409);
  assert.equal((await changePassword(bank, ali.token, password, password)).status, 400);
  assert.equal((await changePassword(bank, ali.token, password, NEW_PASSWORD)).status, 200);
  assert.equal((await get(bank, '/me', ali.token)).body.mustChange, false);
  assert.ok((await news(bank, ali)).rows.some((row) => row.type === 'password reset'));

  // Everything opens, but nothing leaves: not even with the password, and not with a new order for tomorrow
  const { id } = (await askFor(bank, ayse, ali.accountId)).body;
  for (const refused of [
    await bank.transfer(ali, { receiverId: ayse.accountId, amount: 10, shownBalance: 1000, password: NEW_PASSWORD }),
    await bank.cash('withdrawals', ali, 10, randomUUID(), bank.atm.key, NEW_PASSWORD),
    await order(bank, ali, { receiverId: ayse.accountId, password: NEW_PASSWORD }),
    await act(bank, ali, `/requests/${id}/pay`, { shownBalance: 1000, password: NEW_PASSWORD }),
  ]) assert.match(refused.body.error, /24 hours/);
  assert.equal((await bank.transfer(ali, { receiverId: second, amount: 10, shownBalance: 1000 })).status, 201);
  // The rent from before still goes
  makeDue(bank, orderId);
  await until(() => bank.balance(ayse) === 70);
  bank.db.exec("UPDATE password_resets SET created_date = datetime('now', '-25 hours')");
  assert.equal((await bank.transfer(ali, { receiverId: ayse.accountId, amount: 10, shownBalance: 920 })).status, 201);
  assert.equal(bank.errors, '');
});

attack('only the staff can give a new password, only to customers, and everybody can see who did', async (bank) => {
  const ali = await bank.customer('ali');
  const ayse = await bank.customer('ayse');
  const zeynep = await bank.staff();
  const felix = await bank.staff('felix', 'Felix Demir');
  const staffId = bank.db.prepare("SELECT id FROM users WHERE username = 'felix'").get().id;
  assert.equal((await giveNew(bank, { token: ayse.token, password: PASSWORD }, ali.userId)).status, 403);
  assert.equal((await giveNew(bank, { token: undefined, password: PASSWORD }, ali.userId)).status, 401);
  for (const id of [staffId, 999, 'x']) assert.equal((await giveNew(bank, zeynep, id)).status, 400);
  assert.equal((await get(bank, '/me', felix.token)).status, 200);
  assert.equal((await get(bank, '/accounts', ali.token)).status, 200);

  const { password } = (await giveNew(bank, zeynep, ali.userId)).body;
  const { body } = await get(bank, '/staff/resets', zeynep.token);
  assert.deepEqual([body.length, body[0].name, body[0].staff, body[0].changed], [1, 'Test Customer', 'Zeynep Kaya', 0]);
  assert.ok(!JSON.stringify(body).includes(password));
  assert.equal((await get(bank, '/staff/resets', ayse.token)).status, 403);
  assert.throws(() => bank.db.exec('DELETE FROM password_resets'), /never deleted/);
  // Not used for 24 hours: it opens nothing any more, and a new one does
  bank.db.exec("UPDATE password_resets SET created_date = datetime('now', '-25 hours')");
  assert.match((await bank.login('ali', password)).body.error, /run out/);
  assert.equal((await bank.login('ali', (await giveNew(bank, zeynep, ali.userId)).body.password)).status, 201);
});

// ---------- Case 32: savings accounts with interest ----------

const openSavings = async (bank, who, currency = 'TRY') => (await act(bank, who, '/accounts', { currency, savings: true })).body.accountId;
// Movements from an earlier day, on this computer's clock: [['2026-10-01 12:00', 500], ['2026-10-02 12:00', -500]]
function fromThePast(bank, accountId, moves) {
  for (const [local, change] of moves) {
    const { balance } = bank.db.prepare('SELECT balance FROM accounts WHERE id = ?').get(accountId);
    const { number } = bank.db.prepare('SELECT 1 + MAX((SELECT COALESCE(MAX(number), 0) FROM entries), (SELECT COALESCE(MAX(number), 0) FROM transfers), (SELECT COALESCE(MAX(number), 0) FROM interest)) AS number').get();
    const { lastInsertRowid: id } = bank.db.prepare(`INSERT INTO entries (number, account_id, atm_id, request_id, type, amount, balance_before, balance_after, created_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%d %H:%M:%f', ?, 'utc'))`)
      .run(number, accountId, bank.atm.id, randomUUID(), change > 0 ? 'deposit' : 'withdrawal', Math.abs(change), balance, balance + change, local);
    // The cash came out, or the bank's own books don't fit
    if (change < 0) bank.db.prepare("INSERT INTO withdrawals (entry_id, state, decided_by, decided_date) VALUES (?, 'paid', 'atm', CURRENT_TIMESTAMP)").run(id);
    bank.db.prepare('UPDATE accounts SET balance = ? WHERE id = ?').run(balance + change, accountId);
  }
}
const startIn = (bank, accountId, month) => bank.db.prepare('UPDATE savings_accounts SET next_month = ? WHERE account_id = ?').run(month, accountId);
const interestRows = (bank, accountId) => bank.db.prepare('SELECT month, amount, rate FROM interest WHERE account_id = ? ORDER BY number').all(accountId).map((row) => ({ ...row }));
const paidUntilNow = (bank, accountId) => bank.db.prepare('SELECT next_month FROM savings_accounts WHERE account_id = ?').get(accountId).next_month === localDay().slice(0, 7);

attack('interest: the lowest balance of every day, every month once, with 4 servers', { servers: 4, orderSeconds: 1 }, async (bank) => {
  const ali = await bank.customer('ali', 0);
  const savings = await openSavings(bank, ali);
  fromThePast(bank, savings, [['2026-09-30 12:00', 1_000_000],
    ['2026-10-10 12:00', -400_000], ['2026-10-12 12:00', 400_000], // 3 days with only 600 000
    ['2026-10-15 01:00', -400_000], ['2026-10-15 22:00', 400_000], // one day here, but two days on the UTC clock
    ['2026-10-20 10:00', 5_000_000], ['2026-10-20 10:01', -5_000_000], // parked for a minute: earns nothing
    ['2026-10-31 23:59:59.999', 1], ['2026-11-01 00:00', -1]]);
  // All 4 servers see it at the same moment and want to pay
  startIn(bank, savings, '2026-10');
  const letGo = bank.holdTheFile();
  await wait(1800);
  letGo();
  await until(() => paidUntilNow(bank, savings));
  await wait(1500);
  const rows = interestRows(bank, savings);
  // October: (27 x 1 000 000 + 4 x 600 000) x 20% / 365 = 16 109.58. November: 30 x 1 000 000 x 20% / 365 = 16 438.35
  assert.deepEqual(rows.slice(0, 2), [{ month: '2026-10', amount: 16_109, rate: 2000 }, { month: '2026-11', amount: 16_438, rate: 2000 }]);
  assert.equal(new Set(rows.map((row) => row.month)).size, rows.length);
  assert.equal(bank.balance({ accountId: savings }), 1_000_000 + rows.reduce((sum, row) => sum + row.amount, 0));
  assert.deepEqual(bank.wrongAccounts(), []);

  // The customer sees it everywhere, and the bank's own check agrees
  const { body } = await get(bank, `/accounts/${savings}/history`, ali.token);
  assert.deepEqual([body.rows[0].type, body.rows[0].name], ['interest', 'Ledger Bank']);
  assert.equal((await news(bank, ali)).rows.filter((row) => row.type === 'interest').length, rows.length);
  assert.equal((await get(bank, `/accounts/${savings}/statement?from=${localDay(-1)}&to=${localDay()}`, ali.token)).body.moneyIn, rows.reduce((sum, row) => sum + row.amount, 0));
  const overview = (await get(bank, '/overview', ali.token)).body;
  assert.equal(overview.latest[0].type, 'interest');
  assert.equal(overview.days.at(-1).moneyIn, rows.reduce((sum, row) => sum + row.amount, 0));
  assert.match(await bank.tool('check'), /0 wrong|OK|correct/i);
  assert.match(await bank.tool('history', String(savings)), /interest .* from the bank/);
  const { token } = await bank.boss();
  assert.equal((await get(bank, '/staff/overview', token)).body.totals[0].interest, rows.reduce((sum, row) => sum + row.amount, 0));
  // Money moves normally after it, and the log can't be changed
  assert.equal((await bank.transfer(ali, { senderId: savings, receiverId: ali.accountId, amount: 500, shownBalance: bank.balance({ accountId: savings }) })).status, 201);
  assert.throws(() => bank.db.exec('UPDATE interest SET amount = 1'), /never changed/);
  assert.throws(() => bank.db.exec('DELETE FROM interest'), /never deleted/);
  assert.equal(bank.errors, '');
});

attack('interest is right for huge and tiny balances, and normal or closed accounts get none', { orderSeconds: 1 }, async (bank) => {
  const ali = await bank.customer('ali');
  const huge = await openSavings(bank, ali);
  const tiny = await openSavings(bank, ali, 'USD');
  const closed = await openSavings(bank, ali, 'EUR');
  fromThePast(bank, huge, [['2026-09-30 12:00', 8_000_000_000_000_111]]); // x 2000 is far too big for a normal number: with one, this is 1 kuruş wrong
  fromThePast(bank, tiny, [['2026-09-30 12:00', 1]]);
  fromThePast(bank, ali.accountId, [['2026-09-30 12:00', 1_000_000]]);
  await act(bank, ali, `/accounts/${closed}/close`);
  for (const id of [closed, tiny, huge]) startIn(bank, id, '2026-10');
  await until(() => paidUntilNow(bank, huge) && paidUntilNow(bank, tiny));
  assert.equal(interestRows(bank, huge)[0].amount, Number(8_000_000_000_000_111n * 31n * 2000n / 3_650_000n));
  assert.deepEqual([interestRows(bank, tiny), interestRows(bank, closed)], [[], []]);
  assert.equal(bank.balance(ali), 1_000_000);
  assert.deepEqual(bank.wrongAccounts(), []);
});

attack('money leaves a savings account only to my own accounts', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 1000);
  const savings = await openSavings(bank, ali);
  assert.equal((await bank.transfer(ayse, { receiverId: savings, amount: 100, shownBalance: 1000 })).status, 201);
  assert.equal((await bank.transfer(ali, { receiverId: savings, amount: 900, shownBalance: 1000 })).status, 201);
  const { id } = (await askFor(bank, ayse, savings)).body;
  for (const refused of [
    await bank.transfer(ali, { senderId: savings, receiverId: ayse.accountId, amount: 10, shownBalance: 1000, password: PASSWORD }),
    await bank.cash('withdrawals', { ...ali, accountId: savings }, 10, randomUUID(), bank.atm.key, PASSWORD),
    await order(bank, ali, { senderId: savings, receiverId: ayse.accountId }),
    await act(bank, ali, `/requests/${id}/pay`, { shownBalance: 1000, password: PASSWORD }),
  ]) assert.match(refused.body.error, /savings account/);
  assert.equal((await order(bank, ali, { senderId: savings, receiverId: ali.accountId })).status, 201);
  assert.equal((await order(bank, ali, { receiverId: savings })).status, 201);
  assert.equal((await bank.transfer(ali, { senderId: savings, receiverId: ali.accountId, amount: 10, shownBalance: 1000 })).status, 201);
});

attack('one savings account per currency, and it shows what it earned so far', { servers: 4 }, async (bank) => {
  const ali = await bank.customer('ali');
  const answers = await many(10, () => act(bank, ali, '/accounts', { currency: 'TRY', savings: true }));
  assert.equal(count(answers, 201), 1);
  const savings = answers.find((answer) => answer.status === 201).body.accountId;
  for (const value of ['true', 1, {}]) assert.equal((await act(bank, ali, '/accounts', { currency: 'USD', savings: value })).status, 400);
  assert.deepEqual((await get(bank, '/rates', ali.token)).body, { TRY: 2000, USD: 200, EUR: 100 });
  assert.equal((await get(bank, '/rates')).status, 401);
  fromThePast(bank, savings, [['2026-09-30 12:00', 1_000_000]]);
  const day = Number(localDay().slice(8));
  const accounts = (await get(bank, '/accounts', ali.token)).body;
  assert.deepEqual(accounts.map((account) => account.savings), [null, { rate: 2000, soFar: Math.floor(day * 1_000_000 * 2000 / 3_650_000) }]);
  assert.deepEqual(interestRows(bank, savings), []); // this month isn't over
  // A closed one makes room for a new one
  await bank.transfer(ali, { senderId: savings, receiverId: ali.accountId, amount: 1_000_000, shownBalance: 1_000_000 });
  assert.equal((await act(bank, ali, `/accounts/${savings}/close`)).status, 200);
  assert.equal((await act(bank, ali, '/accounts', { currency: 'TRY', savings: true })).status, 201);
});

// ---------- Case 33: exchange lira, dollars and euros ----------

const newRate = (bank, staff, currency, buy, sell, password = staff.password) => bank.send('POST', '/staff/exchange-rates', { token: staff.token, body: { currency, buy, sell, password } });
const rateIdOf = (bank, currency) => bank.db.prepare('SELECT MAX(id) AS id FROM exchange_rates WHERE currency = ?').get(currency).id;
const swap = (bank, who, fromId, toId, amount, more = {}) => act(bank, who, '/exchanges', {
  fromId, toId, amount, shownBalance: bank.balance({ accountId: fromId }), rateId: rateIdOf(bank, 'USD'), requestId: randomUUID(), password: PASSWORD, ...more,
});

attack('an exchange moves both amounts exactly once, at the rate on the screen', { servers: 4 }, async (bank) => {
  const ali = await bank.customer('ali', 500_000);
  const dollars = (await act(bank, ali, '/accounts', { currency: 'USD' })).body.accountId;
  const zeynep = await bank.boss();
  assert.match((await swap(bank, ali, ali.accountId, dollars, 1000)).body.error, /no rate/);
  assert.equal((await newRate(bank, zeynep, 'USD', 420_000, 430_000)).status, 201);
  // 1000.00 lira / 43 = 23.2558 dollars, and 20.00 dollars x 42 = 840.00 lira
  const answers = await many(3, () => swap(bank, ali, ali.accountId, dollars, 100_000, { requestId: 'one', shownBalance: 500_000 }));
  assert.ok(answers.every(({ status, body }) => status === 201 && body.received === 2325 && body.balance === 400_000), JSON.stringify(answers.map((a) => a.body)));
  assert.equal((await swap(bank, ali, ali.accountId, dollars, 100_001, { requestId: 'one' })).status, 400);
  assert.deepEqual((await swap(bank, ali, dollars, ali.accountId, 2000)).body, { received: 84_000, balance: 325 });
  assert.deepEqual([bank.balance(ali), bank.balance({ accountId: dollars })], [484_000, 325]);

  // The rate changed after the screen showed it
  const old = rateIdOf(bank, 'USD');
  assert.equal((await newRate(bank, zeynep, 'USD', 425_000, 435_000)).status, 201);
  assert.match((await swap(bank, ali, ali.accountId, dollars, 1000, { rateId: old })).body.error, /rate has changed/);
  assert.match((await swap(bank, ali, ali.accountId, dollars, 1000, { shownBalance: 1 })).body.error, /balance has changed/);

  // It's in the history, the statement and the check, but it's not income or spending
  const { rows } = (await get(bank, `/accounts/${dollars}/history`, ali.token)).body;
  assert.deepEqual(rows.map((row) => [row.type, row.amount, row.balance]), [['exchanged out', 2000, 325], ['exchanged in', 2325, 2325]]);
  const paper = (await get(bank, `/accounts/${dollars}/statement?from=${localDay(-1)}&to=${localDay()}`, ali.token)).body;
  assert.deepEqual([paper.moneyIn, paper.moneyOut, paper.closing], [2325, 2000, 325]);
  assert.deepEqual((await get(bank, '/overview', ali.token)).body.days.map((day) => [day.currency, day.moneyIn, day.moneyOut]), [['TRY', 500_000, 0]]);
  assert.match(await bank.tool('history', String(dollars)), /exchanged out .* with account/);
  assert.deepEqual(bank.wrongAccounts(), []);
  assert.throws(() => bank.db.exec('UPDATE exchanges SET to_amount = 1'), /never changed/);
  assert.throws(() => bank.db.exec('DELETE FROM exchanges'), /never deleted/);
  // Other movements still get their own number after it
  assert.equal((await bank.cash('deposits', ali, 100)).status, 201);
  assert.equal(bank.errors, '');
});

attack('nobody wins money by exchanging, not with circles and not with tiny amounts', async (bank) => {
  const ali = await bank.customer('ali', 10_000);
  const dollars = (await act(bank, ali, '/accounts', { currency: 'USD' })).body.accountId;
  const zeynep = await bank.boss();
  await newRate(bank, zeynep, 'USD', 425_742, 430_000); // the smallest difference there is: 1%
  for (let i = 0; i < 5; i++) {
    const before = bank.balance(ali);
    const { received } = (await swap(bank, ali, ali.accountId, dollars, 44 + i)).body; // about 1 cent
    await swap(bank, ali, dollars, ali.accountId, received);
    assert.ok(bank.balance(ali) < before, `round ${i} won money`);
  }
  assert.match((await swap(bank, ali, ali.accountId, dollars, 42)).body.error, /too little/);
  // 1 cent = 42.9999 kuruş: the customer gets 42, never 43
  await swap(bank, ali, ali.accountId, dollars, 100);
  assert.equal((await swap(bank, ali, dollars, ali.accountId, 1)).body.received, 42);
  // A sum that is too big for a normal number: with one, this is 1 cent wrong
  bank.give(ali, 9_000_000_000_000_000 - bank.balance(ali));
  const { received } = (await swap(bank, ali, ali.accountId, dollars, 8_999_999_999_999_898)).body;
  assert.equal(received, Number(8_999_999_999_999_898n * 10_000n / 430_000n));
  assert.deepEqual(bank.wrongAccounts(), []);
});

attack('exchanging needs the password, my own two accounts and two currencies', async (bank) => {
  const ali = await bank.customer('ali', 10_000);
  const ayse = await bank.customer('ayse', 10_000, 'USD');
  const open = async (currency) => (await act(bank, ali, '/accounts', { currency })).body.accountId;
  const [dollars, euros, lira] = [await open('USD'), await open('EUR'), await open('TRY')];
  const zeynep = await bank.boss();
  await newRate(bank, zeynep, 'USD', 420_000, 430_000);
  const from = ali.accountId;
  assert.deepEqual([(await swap(bank, ali, from, dollars, 1000, { password: undefined })).status, (await swap(bank, ali, from, dollars, 1000, { password: 'wrong' })).status], [403, 403]);
  assert.equal((await swap(bank, ali, from, ayse.accountId, 1000)).body.error, 'account not found');
  assert.equal((await swap(bank, ali, ayse.accountId, from, 1000)).body.error, 'account not found');
  for (const [a, b] of [[from, lira], [dollars, euros], [from, from]]) assert.match((await swap(bank, ali, a, b, 1000)).body.error, /one of the two accounts must be in lira/);
  assert.match((await swap(bank, ali, from, euros, 1000)).body.error, /no rate/);
  for (const amount of [0, -5, 1.5, '5', 10_001]) assert.equal((await swap(bank, ali, from, dollars, amount)).status, 400);
  await act(bank, ali, `/accounts/${from}/freeze`);
  assert.match((await swap(bank, ali, from, dollars, 1000)).body.error, /frozen/);
  await act(bank, ali, `/accounts/${from}/unfreeze`, { password: PASSWORD });
  await act(bank, ali, `/accounts/${dollars}/close`);
  assert.equal((await swap(bank, ali, from, dollars, 1000)).body.error, 'account is closed');
  assert.deepEqual([bank.balance(ali), bank.balance(ayse)], [10_000, 10_000]);
});

attack('only the staff sets rates, and not across the rates of the last 24 hours', async (bank) => {
  const ali = await bank.customer('ali', 10_000);
  const dollars = (await act(bank, ali, '/accounts', { currency: 'USD' })).body.accountId;
  const zeynep = await bank.boss();
  assert.equal((await newRate(bank, { token: ali.token, password: PASSWORD }, 'USD', 1, 2)).status, 403);
  assert.equal((await newRate(bank, zeynep, 'USD', 420_000, 430_000, 'wrong')).status, 403);
  for (const [currency, buy, sell] of [['TRY', 1, 2], ['USD', 0, 2], ['USD', 2, 2], ['USD', 3, 2], ['USD', 1.5, 2], ['USD', '1', 2], ['USD', 1, 100_000_001]]) assert.equal((await newRate(bank, zeynep, currency, buy, sell)).status, 400);
  // A typing mistake that nobody used yet
  assert.equal((await newRate(bank, zeynep, 'USD', 42_000, 43_000)).status, 201);
  assert.equal((await newRate(bank, zeynep, 'USD', 420_000, 430_000)).status, 201);
  await swap(bank, ali, ali.accountId, dollars, 1000);
  await bank.tool('staff', 'no-boss', zeynep.username);
  bank.db.exec("DROP TRIGGER exchange_rates_no_update; UPDATE exchange_rates SET created_date = datetime('now', '-3 days')");
  // From now on: never across a rate of the last 24 hours, also in small steps, and also when the last rate is old
  const across = /must not buy for more than it sold/;
  assert.match((await newRate(bank, zeynep, 'USD', 430_001, 440_000)).body.error, across);
  assert.equal((await newRate(bank, zeynep, 'USD', 430_000, 440_000)).status, 201);
  // A second change on the same day: only a boss, and the rule is the same for a boss
  assert.match((await newRate(bank, zeynep, 'USD', 430_000, 440_000)).body.error, /only a boss/);
  await bank.tool('staff', 'boss', zeynep.username);
  assert.match((await newRate(bank, zeynep, 'USD', 431_000, 441_000)).body.error, across);
  assert.equal((await newRate(bank, zeynep, 'USD', 425_000, 435_000)).status, 201);
  assert.deepEqual((await get(bank, '/exchange-rates', ali.token)).body.map(({ currency, buy, sell }) => [currency, buy, sell]), [['USD', 425_000, 435_000]]);
  assert.equal(bank.db.prepare('SELECT COUNT(DISTINCT staff_id) AS n FROM exchange_rates').get().n, 1);
});

attack('exchanged money counts for the interest', async (bank) => {
  const ali = await bank.customer('ali', 100_000);
  const savings = await openSavings(bank, ali, 'USD');
  await newRate(bank, await bank.boss(), 'USD', 420_000, 430_000);
  fromThePast(bank, savings, [['2026-09-30 12:00', 1_000_000]]);
  await swap(bank, ali, savings, ali.accountId, 1_000_000); // all of it leaves today: today earns nothing
  const [{ savings: { soFar } }] = (await get(bank, '/accounts', ali.token)).body.filter((account) => account.id === savings);
  assert.equal(soFar, Math.floor((Number(localDay().slice(8)) - 1) * 1_000_000 * 200 / 3_650_000));
});

// ---------- Case 34: messages between customers and the bank ----------

attack('a customer and the bank write to each other, and nobody else reads it', async (bank) => {
  const ali = await bank.customer('ali', 0, 'TRY', 'Ali Yılmaz');
  const ayse = await bank.customer('ayse');
  const zeynep = await bank.staff();
  const write = (who, text) => act(bank, who, '/messages', { text });
  const reply = (text, lastSeen, token = zeynep.token, id = ali.userId) => bank.send('POST', `/staff/messages/${id}`, { token, body: { text, lastSeen } });
  assert.equal((await write(ali, '  Kartım nerede? <b>x</b>  ')).status, 201);
  for (const text of ['', '  ', undefined, 5, 'x'.repeat(301), 'a\u202eb']) assert.equal((await write(ali, text)).status, 400);
  assert.equal((await write(ali, '🏠'.repeat(300))).status, 201);
  assert.deepEqual((await get(bank, '/messages', ayse.token)).body, []);
  assert.equal((await get(bank, '/staff/overview', zeynep.token)).body.messages, 1);
  for (const path of ['/staff/messages', `/staff/messages/${ali.userId}`]) assert.equal((await get(bank, path, ayse.token)).status, 403);
  assert.equal((await reply('x', 1, ayse.token)).status, 403);

  // The answer must fit the newest message, and two colleagues don't both answer
  const seen = (await get(bank, `/staff/messages/${ali.userId}`, zeynep.token)).body;
  assert.deepEqual([seen.length, seen[0].text], [2, 'Kartım nerede? <b>x</b>']);
  assert.match((await reply('Hangi kart?', seen[0].id)).body.error, /newer message/);
  assert.equal(count(await many(5, () => reply('Hangi kart?', seen[1].id)), 201), 1);
  assert.equal((await reply('Hello?', 1, zeynep.token, ayse.userId)).status, 400);
  const mine = (await get(bank, '/messages', ali.token)).body;
  assert.deepEqual([mine.length, mine[2].fromBank, mine[2].text, Object.keys(mine[2]).join()], [3, true, 'Hangi kart?', 'fromBank,text,date']);
  assert.equal((await news(bank, ali)).rows[0].type, 'answer');
  assert.equal((await get(bank, '/staff/overview', zeynep.token)).body.messages, 0);
  assert.throws(() => bank.db.exec("UPDATE messages SET text = 'x'"), /never changed/);
  assert.throws(() => bank.db.exec('DELETE FROM messages'), /never deleted/);
});

attack('nobody can bury the staff in messages, and who waits longest is first', async (bank) => {
  const [ali, ayse, mehmet] = [await bank.customer('ali'), await bank.customer('ayse'), await bank.customer('mehmet')];
  const zeynep = await bank.staff();
  assert.equal(count(await many(25, () => act(bank, ali, '/messages', { text: 'hey' })), 201), 20);
  for (const who of [ayse, mehmet]) await act(bank, who, '/messages', { text: 'hi' });
  const list = async () => (await get(bank, '/staff/messages', zeynep.token)).body.map((row) => [row.username, row.waiting]);
  assert.deepEqual(await list(), [['ali', true], ['ayse', true], ['mehmet', true]]);
  const last = (await get(bank, `/staff/messages/${ali.userId}`, zeynep.token)).body.at(-1).id;
  await bank.send('POST', `/staff/messages/${ali.userId}`, { token: zeynep.token, body: { text: 'yes?', lastSeen: last } });
  assert.deepEqual(await list(), [['ayse', true], ['mehmet', true], ['ali', false]]);
  bank.db.exec("DROP TRIGGER messages_no_update; UPDATE messages SET created_date = datetime('now', '-25 hours')");
  assert.equal((await act(bank, ali, '/messages', { text: 'hey' })).status, 201);
});

// ---------- Case 35: loans ----------

const askLoan = (bank, who, more = {}) => act(bank, who, '/loans', { accountId: who.accountId, amount: 1_000_000, months: 3, password: PASSWORD, ...more });
const decide = (bank, staff, id, yes = true, password = staff.password) => bank.send('POST', `/staff/loans/${id}`, { token: staff.token, body: { yes, password } });
const loanRow = (bank, id) => ({ ...bank.db.prepare('SELECT * FROM loans WHERE id = ?').get(id) });
const myLoans = async (bank, who) => (await get(bank, '/loans', who.token)).body.loans;
// The calendar moves: the next instalment is due since "months" months
const loanDue = (bank, id, months = 0) => bank.db.prepare("UPDATE loans SET day = 1, next_date = date('now', 'localtime', 'start of month', ?) WHERE id = ?").run(`-${months} months`, id);
async function newLoan(bank, who, staff, more) {
  const { loanId } = (await askLoan(bank, who, more)).body;
  assert.equal((await decide(bank, staff, loanId)).status, 200);
  return loanId;
}

attack('a loan comes once, and is paid back exactly, with 4 servers looking', { servers: 4, orderSeconds: 1 }, async (bank) => {
  const ali = await bank.customer('ali', 100_000);
  const zeynep = await bank.staff();
  // By hand: 30 000 of 1 000 000 is the interest of month 1, 353 531 the instalment. Then 20 294 of 676 469, and 10 297 of 343 232
  assert.deepEqual((await get(bank, '/loans/plan?amount=1000000&months=3', ali.token)).body, { amount: 1_000_000, months: 3, rate: 300, instalment: 353_531, total: 1_060_590 });
  const asked = await many(3, () => askLoan(bank, ali));
  assert.equal(count(asked, 201), 1);
  assert.equal(bank.balance(ali), 100_000, 'the money came before the bank said yes');
  const id = asked.find((answer) => answer.status === 201).body.loanId;
  assert.equal(count(await many(3, () => decide(bank, zeynep, id)), 200), 1);
  assert.equal(bank.balance(ali), 1_100_000);
  const loan = loanRow(bank, id);
  assert.deepEqual([loan.state, loan.remaining, loan.day], ['active', 1_000_000, Number(localDay().slice(8))]);
  assert.ok(loan.next_date > localDay(27) && loan.next_date <= localDay(31));

  // The bank was off for two months: 3 instalments are due at once, and 4 servers want to take them
  const letGo = bank.holdTheFile();
  await wait(1200);
  letGo();
  loanDue(bank, id, 2);
  await until(() => loanRow(bank, id).state === 'paid');
  await wait(1500);
  assert.deepEqual(bank.db.prepare('SELECT step, amount, interest FROM loan_moves ORDER BY number').all().map((row) => Object.values(row)),
    [[0, 1_000_000, 0], [1, 353_531, 30_000], [2, 353_531, 20_294], [3, 353_528, 10_296]]);
  assert.equal(bank.balance(ali), 1_100_000 - 1_060_590);
  assert.deepEqual(bank.wrongAccounts(), []);
  assert.deepEqual((await news(bank, ali)).rows.map((row) => row.type), ['loan paid', 'instalment', 'instalment', 'loan']);

  // It's everywhere the log is shown
  const { rows } = (await get(bank, `/accounts/${ali.accountId}/history`, ali.token)).body;
  assert.deepEqual(rows.map((row) => row.type), ['loan payment', 'loan payment', 'loan payment', 'loan', 'deposit']);
  const paper = (await get(bank, `/accounts/${ali.accountId}/statement?from=${localDay(-1)}&to=${localDay()}`, ali.token)).body;
  assert.deepEqual([paper.moneyIn, paper.moneyOut], [1_100_000, 1_060_590]);
  const { days } = (await get(bank, '/overview', ali.token)).body;
  assert.deepEqual([sum(days, 'moneyIn'), sum(days, 'moneyOut')], [1_100_000, 1_060_590]);
  assert.match(await bank.tool('history', String(ali.accountId)), /loan payment .* to the bank/);
  assert.equal(sum((await get(bank, '/staff/overview', zeynep.token)).body.days, 'movements'), 5);
  // Other movements still get their own number, and the log stays
  assert.equal((await bank.cash('deposits', ali, 100)).status, 201);
  assert.throws(() => bank.db.exec('UPDATE loan_moves SET amount = 1'), /never changed/);
  assert.throws(() => bank.db.exec('DELETE FROM loan_moves'), /never deleted/);
  assert.equal(bank.errors, '');
});

attack('the plan is exact for every size: the smallest instalment that is enough', async (bank) => {
  const ali = await bank.customer('ali');
  for (const months of [3, 6, 12, 24]) {
    for (const amount of [100_000, 100_001, 333_333, 9_999_999, 10_000_000]) {
      const { instalment, total } = (await get(bank, `/loans/plan?amount=${amount}&months=${months}`, ali.token)).body;
      const left = (each) => {
        let owed = BigInt(amount);
        let paid = 0n;
        for (let i = 0; i < months; i++) {
          const all = owed + owed * 300n / 10_000n;
          const now = all < BigInt(each) ? all : BigInt(each);
          owed = all - now;
          paid += now;
        }
        return [owed, paid];
      };
      assert.deepEqual(left(instalment), [0n, BigInt(total)]);
      assert.ok(left(instalment - 1)[0] > 0n, `${amount} in ${months} months could be cheaper`);
    }
  }
  for (const query of ['amount=99999&months=3', 'amount=10000001&months=3', 'amount=1000.5&months=3', 'amount=x&months=3', 'amount=100000&months=5', 'amount=100000', '']) {
    assert.equal((await get(bank, `/loans/plan?${query}`, ali.token)).status, 400, query);
  }
  assert.equal((await get(bank, '/loans/plan?amount=100000&months=3')).status, 401);
});

attack('a loan needs the password, my own normal lira account, and one at a time', async (bank) => {
  const ali = await bank.customer('ali');
  const ayse = await bank.customer('ayse');
  const zeynep = await bank.staff();
  const dollars = (await act(bank, ali, '/accounts', { currency: 'USD' })).body.accountId;
  const savings = await openSavings(bank, ali);
  assert.deepEqual([(await askLoan(bank, ali, { password: undefined })).status, (await askLoan(bank, ali, { password: 'wrong' })).status], [403, 403]);
  assert.equal((await askLoan(bank, ali, { accountId: ayse.accountId })).body.error, 'account not found');
  assert.match((await askLoan(bank, ali, { accountId: dollars })).body.error, /in lira/);
  assert.match((await askLoan(bank, ali, { accountId: savings })).body.error, /not savings/);
  for (const more of [{ amount: 99_999 }, { amount: 10_000_001 }, { amount: '1000000' }, { months: 4 }, { months: '3' }]) assert.equal((await askLoan(bank, ali, more)).status, 400);
  const { loanId } = (await askLoan(bank, ali)).body;
  assert.match((await askLoan(bank, ali)).body.error, /already have a loan/);
  assert.deepEqual(await myLoans(bank, ayse), []);
  assert.equal((await act(bank, ayse, `/loans/${loanId}/cancel`)).status, 400);
  assert.equal((await act(bank, ali, `/loans/${loanId}/cancel`)).status, 200);
  assert.equal((await decide(bank, zeynep, loanId)).status, 409, 'it was taken back');

  // Only the staff decides, with their own password. After a no: 24 hours
  const second = (await askLoan(bank, ali)).body.loanId;
  assert.equal((await decide(bank, { token: ali.token, password: PASSWORD }, second)).status, 403);
  assert.equal((await decide(bank, zeynep, second, true, 'wrong')).status, 403);
  assert.equal((await decide(bank, zeynep, second, 'yes')).status, 400);
  assert.equal((await get(bank, '/staff/overview', zeynep.token)).body.loans, 1);
  assert.equal((await decide(bank, zeynep, second, false)).status, 200);
  assert.equal((await decide(bank, zeynep, second, true)).status, 409);
  assert.equal(bank.balance(ali), 0);
  assert.equal((await news(bank, ali)).rows[0].type, 'loan refused');
  assert.match((await askLoan(bank, ali)).body.error, /24 hours/);
  bank.db.exec("UPDATE loans SET decided_date = datetime('now', '-25 hours') WHERE state = 'refused'");
  assert.equal((await askLoan(bank, ali)).status, 201);
  // The forgotten-password hold: a thief with a fresh password gets no loan either
  await giveNew(bank, zeynep, ayse.userId);
  bank.db.prepare('UPDATE password_resets SET changed = 1 WHERE user_id = ?').run(ayse.userId);
  bank.db.prepare('UPDATE users SET password_hash = (SELECT password_hash FROM users WHERE id = ?) WHERE id = ?').run(ali.userId, ayse.userId);
  ayse.token = (await bank.login('ayse')).body.token;
  assert.match((await askLoan(bank, ayse)).body.error, /new password/);
});

attack('a late instalment waits for the money, is told once, and never goes below zero', { orderSeconds: 1 }, async (bank) => {
  const ali = await bank.customer('ali');
  const ayse = await bank.customer('ayse');
  const zeynep = await bank.staff();
  const id = await newLoan(bank, ali, zeynep);
  await bank.transfer(ali, { receiverId: ayse.accountId, amount: 700_000, shownBalance: 1_000_000, password: PASSWORD });
  loanDue(bank, id);
  await until(() => loanRow(bank, id).late === 1);
  await wait(2500);
  assert.equal(bank.balance(ali), 300_000);
  assert.deepEqual((await news(bank, ali)).rows.map((row) => row.type), ['loan late', 'loan']);
  assert.deepEqual([(await myLoans(bank, ali))[0].late, (await get(bank, '/staff/loans', zeynep.token)).body[0].late, (await get(bank, '/staff/overview', zeynep.token)).body.lent.late], [true, true, 1]);
  assert.match((await act(bank, ali, `/loans/${id}/pay-off`, { amount: 1_030_000 })).body.error, /due/);

  // Frozen: nothing leaves, like the page promises. As soon as it isn't, the bank takes it
  await act(bank, ali, `/accounts/${ali.accountId}/freeze`);
  await bank.cash('deposits', ali, 100_000);
  await wait(2000);
  assert.equal(bank.balance(ali), 400_000);
  await act(bank, ali, `/accounts/${ali.accountId}/unfreeze`, { password: PASSWORD });
  await until(() => loanRow(bank, id).paid === 1);
  const loan = loanRow(bank, id);
  assert.deepEqual([bank.balance(ali), loan.late, loan.remaining], [400_000 - 353_531, 0, 676_469]);
  assert.ok(loan.next_date > localDay());
  assert.deepEqual(bank.wrongAccounts(), []);
});

attack('paying back early costs only the interest of this month, and only once', { servers: 4 }, async (bank) => {
  const ali = await bank.customer('ali', 100_000);
  const ayse = await bank.customer('ayse');
  const zeynep = await bank.staff();
  const id = await newLoan(bank, ali, zeynep, { months: 24 });
  const payOff = (who = ali, amount = 1_030_000) => act(bank, who, `/loans/${id}/pay-off`, { amount });
  assert.equal((await myLoans(bank, ali))[0].payOff, 1_030_000);
  assert.equal((await payOff(ayse)).status, 400);
  assert.equal((await payOff(ali, 1_000_000)).status, 409);
  // The account can't close while it pays a loan
  await bank.transfer(ali, { receiverId: ayse.accountId, amount: 1_100_000, shownBalance: 1_100_000, password: PASSWORD });
  assert.match((await act(bank, ali, `/accounts/${ali.accountId}/close`)).body.error, /pays a loan/);
  assert.equal((await payOff()).body.error, 'not enough balance');
  await bank.transfer(ayse, { receiverId: ali.accountId, amount: 1_100_000, shownBalance: 1_100_000, password: PASSWORD });
  await act(bank, ali, `/accounts/${ali.accountId}/freeze`);
  assert.match((await payOff()).body.error, /frozen/);
  await act(bank, ali, `/accounts/${ali.accountId}/unfreeze`, { password: PASSWORD });
  assert.equal(count(await many(6, () => payOff()), 200), 1);
  assert.deepEqual([bank.balance(ali), loanRow(bank, id).state, loanRow(bank, id).remaining], [70_000, 'paid', 0]);
  assert.deepEqual(bank.wrongAccounts(), []);
  assert.equal((await askLoan(bank, ali)).status, 201); // and now a new one
  assert.equal((await get(bank, '/staff/loans', zeynep.token)).body[0].paidBefore, 1);
});

attack('closing the account takes a waiting loan back, and a changed debt stops the bank', { orderSeconds: 1 }, async (bank) => {
  const ali = await bank.customer('ali');
  const ayse = await bank.customer('ayse');
  const zeynep = await bank.staff();
  const waiting = (await askLoan(bank, ali)).body.loanId;
  assert.equal((await act(bank, ali, `/accounts/${ali.accountId}/close`)).status, 200);
  assert.equal(loanRow(bank, waiting).state, 'cancelled');
  assert.equal((await decide(bank, zeynep, waiting)).status, 409);
  const id = await newLoan(bank, ayse, zeynep);
  bank.db.prepare('UPDATE loans SET remaining = 1 WHERE id = ?').run(id); // somebody helps Ayşe inside the database
  loanDue(bank, id);
  await until(() => /still owed, but its log says/.test(bank.errors));
  assert.deepEqual([bank.balance(ayse), loanRow(bank, id).paid], [1_000_000, 0]);
});

// ---------- Case 36: a payment on a later day ----------

attack('a payment on a later day leaves once, on that day, and never again', { servers: 4, orderSeconds: 1 }, async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse');
  const later = (more) => order(bank, ali, { receiverId: ayse.accountId, day: undefined, date: localDay(5), amount: 300, ...more });
  for (const date of [localDay(), localDay(-1), localDay(370), '2027-02-30', '2027-2-3', 'tomorrow', 5, null]) assert.equal((await later({ date })).status, 400, String(date));
  assert.equal((await later({ password: undefined })).status, 403);
  const made = await later({ requestId: 'one' });
  assert.deepEqual([made.status, made.body.nextDate], [201, localDay(5)]);
  const { orderId } = made.body;
  // More than a month away: really that day, not the same day next month
  const far = (await later({ date: localDay(70) })).body;
  assert.equal(far.nextDate, localDay(70));
  assert.equal((await act(bank, ali, `/orders/${far.orderId}/stop`)).status, 200);
  assert.equal((await later({ requestId: 'one' })).body.orderId, orderId);
  assert.equal((await later({ requestId: 'one', date: undefined, day: Number(localDay(5).slice(8)) })).status, 400, 'every month is something else');
  const monthly = (await order(bank, ali, { receiverId: ayse.accountId })).body.orderId;
  assert.deepEqual((await get(bank, '/orders', ali.token)).body.map((row) => [row.id, row.once]).sort(), [[orderId, true], [monthly, false]].sort());
  await wait(1500);
  assert.equal(bank.balance(ayse), 0, 'it paid too early');
  makeDue(bank, orderId);
  await until(() => orderRow(bank, orderId).status === 'closed');
  await wait(1500);
  assert.deepEqual([bank.balance(ali), bank.balance(ayse)], [700, 300]);
  assert.deepEqual((await get(bank, '/orders', ali.token)).body.map((row) => row.id), [monthly]);
  assert.deepEqual((await news(bank, ali)).rows.map((row) => row.type), ['order paid']);
});

attack('a payment on a later day without the money is tried on 3 days, then it is over', { orderSeconds: 1 }, async (bank) => {
  const ali = await bank.customer('ali', 50);
  const ayse = await bank.customer('ayse');
  const { orderId } = (await order(bank, ali, { receiverId: ayse.accountId, day: undefined, date: localDay(1) })).body;
  for (let round = 1; round <= 3; round++) {
    makeDue(bank, orderId);
    await until(() => (round < 3 ? orderRow(bank, orderId).next_date > localDay() : orderRow(bank, orderId).status === 'closed'));
  }
  assert.deepEqual((await news(bank, ali)).rows.map((row) => row.type), ['order failed', 'order failed', 'order failed']);
  assert.equal(bank.balance(ali), 50);
});

// ---------- Case 37: what the staff did ----------

const staffLog = async (bank, staff) => (await get(bank, '/staff/log', staff.token)).body.rows.map((row) => [row.staffUsername, row.what, row.username, row.detail]);

attack('everything the staff does is saved with their name, once', { servers: 4 }, async (bank) => {
  const ali = await bank.customer('ali', 50_000);
  const zeynep = await bank.boss();
  const can = await bank.staff('can', 'Can Demir');
  const ask = (staff, method, path, body) => bank.send(method, path, { token: staff.token, body });
  const { atmId } = (await ask(zeynep, 'POST', '/staff/atms', { place: 'Kızılay', password: zeynep.password })).body;
  await many(3, () => ask(can, 'POST', `/staff/atms/${atmId}/close`)); // closing it twice more changes nothing
  await bank.cash('withdrawals', ali, 5000, 'W1');
  await bank.cash('withdrawals', ali, 5005, 'W2');
  const [first, second] = (await ask(can, 'GET', '/staff/withdrawals')).body;
  await many(3, () => ask(can, 'POST', `/staff/withdrawals/${first.id}`, { result: 'jammed', password: can.password }));
  await ask(can, 'POST', `/staff/withdrawals/${first.id}`, { result: 'paid', password: can.password }); // refused: already decided
  await bank.result('W2', 'paid'); // the machine itself: not the staff
  for (let i = 0; i < 19; i++) await bank.cash('deposits', ali, 100);
  const [{ seen }] = (await ask(zeynep, 'GET', '/staff/investigations')).body;
  await ask(zeynep, 'POST', '/staff/investigations/1/done', { seen });
  await ask(zeynep, 'POST', '/staff/investigations/1/done', { seen });
  await newRate(bank, zeynep, 'USD', 420_000, 430_050);
  await newRate(bank, zeynep, 'USD', 5, 4); // refused
  await act(bank, ali, '/messages', { text: 'secret question' });
  const { id } = (await get(bank, `/staff/messages/${ali.userId}`, zeynep.token)).body[0];
  await ask(zeynep, 'POST', `/staff/messages/${ali.userId}`, { text: 'secret answer', lastSeen: id });
  const { loanId } = (await askLoan(bank, ali)).body;
  await decide(bank, can, loanId, false);
  await giveNew(bank, can, ali.userId);
  assert.deepEqual((await staffLog(bank, zeynep)).reverse(), [
    [null, 'staff added', null, 'Zeynep Kaya (zeynep)'],
    [null, 'boss made', null, 'Zeynep Kaya (zeynep)'],
    [null, 'staff added', null, 'Can Demir (can)'],
    ['zeynep', 'ATM added', null, `ATM ${atmId}, Kızılay`],
    ['can', 'ATM closed', null, `ATM ${atmId}, Kızılay`],
    ['can', 'money on hold', 'ali', `withdrawal ${first.id}, 50.00 TRY: jammed, the money went back`],
    ['zeynep', 'investigation closed', 'ali', 'investigation 1: 20 deposits, 519.00 TRY'],
    ['zeynep', 'exchange rate', null, 'USD: buy 42.0000, sell 43.0050'],
    ['zeynep', 'message', 'ali', 'answered the customer'],
    ['can', 'loan', 'ali', `loan ${loanId}, 10000.00 TRY for 3 months: no`],
    ['can', 'password given', 'ali', 'the customer forgot it'],
  ]);
  assert.ok(second.id > first.id);
  assert.throws(() => bank.db.exec("UPDATE staff_log SET what = 'x'"), /never changed/);
  assert.throws(() => bank.db.exec('DELETE FROM staff_log'), /never deleted/);
});

attack("nobody at the bank reads a customer's history in secret", { servers: 4 }, async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 1000);
  const zeynep = await bank.staff();
  const can = await bank.staff('can', 'Can Demir');
  const look = (staff, who) => get(bank, `/staff/accounts/${who.accountId}/history`, staff.token);
  const looks = async () => (await staffLog(bank, zeynep)).filter(([, what]) => what === 'looked').map(([staff, , customer]) => `${staff} ${customer}`);
  await many(8, () => look(zeynep, ali)); // turning pages is one look
  await look(can, ali);
  await look(zeynep, ayse);
  await bank.tool('history', String(ali.accountId));
  assert.equal((await get(bank, '/staff/accounts/999/history', zeynep.token)).status, 400);
  assert.deepEqual(await looks(), ['null ali', 'zeynep ayse', 'can ali', 'zeynep ali']);
  bank.db.exec("DROP TRIGGER staff_log_no_update; UPDATE staff_log SET created_date = datetime('now', '-61 minutes')");
  await look(zeynep, ali);
  assert.equal((await looks()).length, 5);
  // If it can't be saved, nothing is shown
  bank.db.exec("DROP TRIGGER staff_log_no_delete; DELETE FROM staff_log; CREATE TRIGGER full BEFORE INSERT ON staff_log BEGIN SELECT RAISE(ABORT, 'full'); END");
  const refused = await look(zeynep, ali);
  assert.deepEqual([refused.status, refused.body.rows], [500, undefined]);
});

attack('the staff log comes in pages, and a decision that is undone is not in it', async (bank) => {
  const zeynep = await bank.staff();
  for (let i = 0; i < 44; i++) bank.db.prepare("INSERT INTO staff_log (staff_id, what, detail) VALUES (NULL, 'ATM added', ?)").run(`${i}`);
  const seen = [];
  for (let next = ''; next !== null;) {
    const { body } = await get(bank, `/staff/log${next && `?before=${next}`}`, zeynep.token);
    assert.ok(body.rows.length <= 20);
    seen.push(...body.rows.map((row) => row.id));
    next = body.next;
  }
  assert.deepEqual(seen, Array.from({ length: 45 }, (_, i) => 45 - i));
  assert.equal((await get(bank, '/staff/log?before=x', zeynep.token)).status, 400);
  // The username is taken: no second line
  await assert.rejects(bank.tool('staff', 'add', 'zeynep', 'Zeynep', 'Kaya'));
  assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM staff_log').get().n, 45);
  await bank.tool('staff', 'close', 'zeynep');
  assert.deepEqual({ ...bank.db.prepare('SELECT what, detail FROM staff_log ORDER BY id DESC').get() }, { what: 'staff closed', detail: 'Zeynep Kaya (zeynep)' });
});

// ---------- Case 38: find a movement ----------

attack('a search finds by name, note, day, amount and direction, only in my own accounts', async (bank) => {
  const ali = await bank.customer('ali', 0, 'TRY', 'Ali Yılmaz');
  const isil = await bank.customer('isil', 100_000, 'TRY', 'Işıl Çelik');
  const other = (await act(bank, ali, '/accounts', { currency: 'TRY' })).body.accountId;
  fromThePast(bank, ali.accountId, [['2026-10-01 00:00', 50_000], ['2026-10-01 23:59', -700], ['2026-10-02 00:00', -800]]);
  await bank.transfer(ali, { receiverId: isil.accountId, amount: 1500, shownBalance: 48_500, note: 'KİRA ekim' });
  await bank.transfer(isil, { receiverId: ali.accountId, amount: 250, shownBalance: 101_500, note: '%50 indirim' });
  await bank.transfer(ali, { receiverId: other, amount: 90, shownBalance: 47_250 });
  const find = async (words, who = ali) => (await get(bank, `/search?${new URLSearchParams(words)}`, who.token)).body;
  const amounts = async (words, who) => (await find(words, who)).rows.map((row) => row.amount);
  assert.deepEqual(await amounts({}), [90, 90, 250, 1500, 800, 700, 50_000]);
  for (const text of ['ışıl', 'ISIL', 'Çelik', 'celik', ' isil ']) assert.deepEqual(await amounts({ text }), [250, 1500], text);
  for (const text of ['kira', 'KIRA', 'kİra']) assert.deepEqual(await amounts({ text }), [1500], text);
  assert.deepEqual(await amounts({ text: '%' }), [250]);
  assert.deepEqual(await amounts({ text: 'atm' }), [800, 700, 50_000]);
  assert.deepEqual(await amounts({ from: '2026-10-01', to: '2026-10-01' }), [700, 50_000]);
  assert.deepEqual(await amounts({ from: '2026-10-02', to: '2026-10-02' }), [800]);
  assert.deepEqual(await amounts({ min: '700', max: '1500' }), [1500, 800, 700]);
  assert.deepEqual(await amounts({ way: 'out' }), [90, 1500, 800, 700]);
  assert.deepEqual(await amounts({ way: 'in', max: '250' }), [90, 250]);
  assert.deepEqual(await amounts({ text: 'yilmaz' }, isil), [250, 1500]);
  const answer = await find({ text: 'kira' });
  assert.deepEqual([Object.keys(answer.rows[0]).join(), answer.more, answer.complete], ['accountId,currency,type,name,amount,date,state,note', false, true]);
  for (const words of [{ from: 'x' }, { to: '2026-02-30' }, { min: '-1' }, { max: '1.5' }, { way: 'up' }, { text: 'x'.repeat(61) }]) assert.equal((await get(bank, `/search?${new URLSearchParams(words)}`, ali.token)).status, 400);
  assert.equal((await get(bank, '/search?text=a&text=b', ali.token)).status, 400);
  assert.equal((await get(bank, '/search')).status, 401);
});

attack('a search says when there is more, and never stops half way in silence', async (bank) => {
  const ali = await bank.customer('ali');
  const fill = (from, to, date) => bank.db.exec(`
    WITH RECURSIVE c(i) AS (SELECT ${from} UNION ALL SELECT i + 1 FROM c WHERE i < ${to})
    INSERT INTO entries (number, account_id, atm_id, request_id, type, amount, balance_before, balance_after, created_date)
    SELECT i, ${ali.accountId}, ${bank.atm.id}, 'R' || i, 'deposit', i, i - 1, i - 1 + i, ${date} FROM c`);
  fill(1, 50, "'2026-10-01 12:00:00.000'");
  const find = async (words) => (await get(bank, `/search?${words}`, ali.token)).body;
  assert.deepEqual([(await find('')).rows.length, (await find('')).more], [50, false]);
  fill(51, 1200, "'2026-11-01 12:00:00.000'");
  const page = await find('');
  assert.deepEqual([page.rows.length, page.rows[0].amount, page.rows[49].amount, page.more], [50, 1200, 1151, true]);
  // The ones that fit are behind 1150 others
  const old = await find('to=2026-10-15');
  assert.deepEqual([old.rows.length, old.rows[0].amount, old.more, old.complete], [50, 50, false, true]);
  fill(1201, 5100, "'2026-11-01 12:00:00.000'");
  assert.deepEqual([(await find('max=10')).rows.length, (await find('max=10')).complete], [0, false]);
  assert.equal((await find('max=10&from=2026-11-15')).complete, true, 'nothing older could fit');
});

// ---------- Mistakes found while rereading cases 32-38 ----------

attack('an old savings account with 300 000 movements is still fast', async (bank) => {
  const ali = await bank.customer('ali');
  const savings = await openSavings(bank, ali);
  bank.db.exec(`
    WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 300000)
    INSERT INTO entries (number, account_id, atm_id, request_id, type, amount, balance_before, balance_after, created_date)
    SELECT i, ${savings}, ${bank.atm.id}, 'R' || i, 'deposit', 10, 10 * i - 10, 10 * i, '2026-10-01 12:00:00.000' FROM c;
    UPDATE accounts SET balance = 3000000 WHERE id = ${savings}`);
  await get(bank, '/accounts', ali.token);
  const { ms, answer } = await timed(() => get(bank, '/accounts', ali.token));
  assert.equal(answer.body[1].savings.soFar, Math.floor(Number(localDay().slice(8)) * 3_000_000 * 2000 / 3_650_000));
  assert.ok(ms < 150, `took ${Math.round(ms)} ms`);
});

attack('the interest is right when a month has more than one page of movements', { orderSeconds: 1 }, async (bank) => {
  const ali = await bank.customer('ali');
  const savings = await openSavings(bank, ali);
  // Before October: 1 000 000. Then 1100 movements on October 10, down by 1 each and all back at the end
  fromThePast(bank, savings, [['2026-09-30 12:00', 1_000_000], ...Array.from({ length: 1100 }, () => ['2026-10-10 12:00', -1]), ['2026-10-10 13:00', 1100]]);
  startIn(bank, savings, '2026-10');
  await until(() => paidUntilNow(bank, savings));
  assert.equal(interestRows(bank, savings)[0].amount, Math.floor((31 * 1_000_000 - 1100) * 2000 / 3_650_000));
});

attack('a savings account can not close before the last month is paid', async (bank) => {
  const ali = await bank.customer('ali');
  const savings = await openSavings(bank, ali);
  startIn(bank, savings, '2026-11'); // a new month began, and the bank didn't pay yet
  assert.match((await act(bank, ali, `/accounts/${savings}/close`)).body.error, /not paid yet/);
  startIn(bank, savings, localDay().slice(0, 7));
  assert.equal((await act(bank, ali, `/accounts/${savings}/close`)).status, 200);
});

attack('loan payments are in the spending, the loan itself is not', { orderSeconds: 1 }, async (bank) => {
  const ali = await bank.customer('ali');
  const id = await newLoan(bank, ali, await bank.staff());
  assert.deepEqual((await spent(bank, ali)).body.rows, []);
  loanDue(bank, id);
  await until(() => loanRow(bank, id).paid === 1);
  assert.deepEqual((await spent(bank, ali)).body.rows, [{ currency: 'TRY', category: 'loan', amount: 353_531 }]);
});

// ---------- Case 39: a boss ----------

attack('only a boss lends a lot and reads the staff log, and it ends at once', async (bank) => {
  const ali = await bank.customer('ali');
  const ayse = await bank.customer('ayse');
  const zeynep = await bank.staff();
  const can = await bank.staff('can', 'Can Demir');
  const readsLog = async (staff) => (await get(bank, '/staff/log', staff.token)).status;
  const boss = async (staff) => (await get(bank, '/me', staff.token)).body.boss;
  // Never a boss in this bank: everybody may, like before the upgrade
  assert.deepEqual([await readsLog(can), await boss(can), (await get(bank, '/me', ali.token)).body.boss], [200, true, false]);

  assert.match(await bank.tool('staff', 'boss', 'zeynep'), /a boss now/);
  assert.deepEqual([await readsLog(zeynep), await readsLog(can), await boss(zeynep), await boss(can)], [200, 403, true, false]);
  const big = (await askLoan(bank, ali, { amount: 2_500_001 })).body.loanId;
  const small = (await askLoan(bank, ayse, { amount: 2_500_000 })).body.loanId;
  const mayLend = async (staff) => (await get(bank, '/staff/loans', staff.token)).body.map((loan) => loan.mayLend);
  assert.deepEqual([await mayLend(can), await mayLend(zeynep)], [[false, true], [true, true]]);
  assert.equal((await decide(bank, can, big)).status, 403);
  assert.equal(bank.balance(ali), 0);
  assert.equal((await decide(bank, can, small)).status, 200);
  assert.equal((await decide(bank, zeynep, big)).status, 200);
  assert.equal(bank.balance(ali), 2_500_001);

  // No boss any more: that doesn't open everything for everybody
  assert.match(await bank.tool('staff', 'no-boss', 'zeynep'), /not a boss/);
  assert.deepEqual([await readsLog(zeynep), await readsLog(can)], [403, 403]);
  await bank.tool('staff', 'boss', 'can');
  await bank.tool('staff', 'boss', 'zeynep'); // and a second time
  assert.deepEqual([await readsLog(zeynep), await readsLog(can)], [200, 200]);
  await bank.tool('staff', 'close', 'can');
  assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM bosses WHERE until IS NULL').get().n, 1);
  assert.deepEqual((await staffLog(bank, zeynep)).filter(([, what]) => what.startsWith('boss')).map(([, what, , who]) => `${what} ${who}`),
    ['boss made Zeynep Kaya (zeynep)', 'boss made Can Demir (can)', 'boss ended Zeynep Kaya (zeynep)', 'boss made Zeynep Kaya (zeynep)']);
  assert.throws(() => bank.db.exec('DELETE FROM bosses'), /never deleted/);
});

attack('a boss is only made on the server, only from the staff, and anybody may say no', async (bank) => {
  const ali = await bank.customer('ali');
  const can = await bank.staff('can', 'Can Demir');
  await bank.staff();
  for (const words of [['boss', 'ali'], ['boss', 'nobody'], ['no-boss', 'can']]) await assert.rejects(bank.tool('staff', ...words), /Refused/);
  assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM bosses').get().n, 0);
  await bank.tool('staff', 'boss', 'zeynep');
  await assert.rejects(bank.tool('staff', 'boss', 'zeynep'), /already a boss/);
  const { loanId } = (await askLoan(bank, ali, { amount: 10_000_000 })).body;
  assert.equal((await decide(bank, can, loanId, false)).status, 200);
});

// ---------- A new key for an ATM ----------

attack('an ATM gets a new key: the old one stops at once, and no money is lost or doubled', async (bank) => {
  const ali = await bank.customer('ali', 100_000);
  const zeynep = await bank.boss();
  const { atmId, key: old } = (await bank.send('POST', '/staff/atms', { token: zeynep.token, body: { place: 'Kızılay', password: zeynep.password } })).body;
  const use = (key, path, body) => bank.send('POST', path, { token: ali.token, atm: key, body });
  const works = async (key) => (await bank.send('GET', '/this-atm', { atm: key })).status;
  const newKey = (id) => bank.send('POST', `/staff/atms/${id}/key`, { token: zeynep.token, body: { password: zeynep.password } });
  await use(old, '/deposits', { accountId: ali.accountId, amount: 500, requestId: 'D1' });
  await use(old, '/withdrawals', { accountId: ali.accountId, amount: 5000, requestId: 'W1' });
  const answer = await newKey(atmId);
  assert.deepEqual([answer.status, answer.body.atmId, answer.body.place], [201, atmId, 'Kızılay']);
  const { key } = answer.body;
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.deepEqual([await works(old), await works(key), await works('x'), await works(undefined)], [401, 200, 401, 401]);
  assert.equal((await use(old, '/deposits', { accountId: ali.accountId, amount: 500, requestId: 'D2' })).status, 401);
  // It's still the same machine: a message sent again counts once, and it can finish its withdrawal
  assert.equal((await use(key, '/deposits', { accountId: ali.accountId, amount: 500, requestId: 'D1' })).status, 201);
  assert.equal((await use(key, '/withdrawals/result', { requestId: 'W1', result: 'jammed' })).status, 200);
  assert.equal(bank.balance(ali), 100_500);
  assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM atms WHERE key_hash = ?').get(key).n, 0, 'the key itself was saved');
  assert.deepEqual((await staffLog(bank, zeynep))[0], ['zeynep', 'ATM new key', null, `ATM ${atmId}, Kızılay`]);
  // The other machines don't notice
  const other = (await bank.send('POST', '/staff/atms', { token: zeynep.token, body: { place: 'Ulus', password: zeynep.password } })).body;
  // Many at once: exactly one key works in the end. A closed ATM never opens again
  const keys = (await many(5, () => newKey(atmId))).map((one) => one.body.key);
  assert.equal((await Promise.all(keys.map(works))).filter((status) => status === 200).length, 1);
  assert.equal(await works(other.key), 200);
  await bank.send('POST', `/staff/atms/${atmId}/close`, { token: zeynep.token, body: {} });
  for (const id of [atmId, 999]) assert.equal((await newKey(id)).status, 400);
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

// ---------- Case 41: budgets ----------

// Everything that happened so far moves to an earlier month
function fromLastMonth(bank) {
  const triggers = bank.db.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND tbl_name IN ('transfers', 'entries') AND sql LIKE '%BEFORE UPDATE%'").all();
  for (const { name } of triggers) bank.db.exec(`DROP TRIGGER ${name}`);
  for (const table of ['transfers', 'entries']) bank.db.exec(`UPDATE ${table} SET created_date = strftime('%Y-%m-%d %H:%M:%f', created_date, '-40 days')`);
  for (const { sql } of triggers) bank.db.exec(sql);
}

const budget = (bank, who, category, amount) => act(bank, who, '/budgets', { category, amount });

attack('a budget tells the customer once when it is passed, and never stops a payment', async (bank) => {
  const ali = await bank.customer('ali', 100_000);
  const ayse = await bank.customer('ayse');
  const news = async (who = ali) => (await get(bank, '/notifications', who.token)).body.rows.filter((row) => row.type === 'budget').map(({ amount, note }) => [note, amount]);
  const pay = async (amount, category) => assert.equal((await bank.transfer(ali, { receiverId: ayse.accountId, amount, shownBalance: bank.balance(ali), category })).status, 201);
  assert.equal((await budget(bank, ali, 'food', 1000)).status, 200);
  await budget(bank, ali, 'cash', 5000);
  await pay(1000, 'food'); // exactly the budget: not over it
  await pay(9000, 'home'); // something else
  assert.deepEqual(await news(), []);
  await pay(1, 'food');
  assert.deepEqual(await news(), [['food', 1000]]);
  await pay(5000, 'food'); // over it already
  assert.deepEqual(await news(), [['food', 1000]]);
  await bank.cash('withdrawals', ali, 5000);
  await bank.cash('withdrawals', ali, 5);
  assert.deepEqual(await news(), [['cash', 5000], ['food', 1000]]);
  assert.deepEqual(await news(ayse), []);
  // Not chosen = the same category as the last time, and that one counts
  await budget(bank, ali, 'food', 6500);
  await pay(500);
  assert.deepEqual((await news())[0], ['food', 6500]);
  // Somebody else's budget has nothing to do with my payments
  await budget(bank, ayse, 'fun', 1);
  await pay(100, 'fun');
  assert.equal((await news()).length, 3);
  // Dollars are not lira: over the food budget already, and a payment in dollars doesn't say it again
  const [mine, theirs] = [(await act(bank, ali, '/accounts', { currency: 'USD' })).body.accountId, (await act(bank, ayse, '/accounts', { currency: 'USD' })).body.accountId];
  await bank.cash('deposits', { ...ali, accountId: mine }, 9000);
  assert.equal((await bank.transfer({ ...ali, accountId: mine }, { receiverId: theirs, amount: 9000, shownBalance: 9000, category: 'food' })).status, 201);
  assert.equal((await news()).length, 3);
  // Last month doesn't count. A new budget can be passed again
  await budget(bank, ali, 'home', 9500);
  fromLastMonth(bank);
  await pay(9000, 'home');
  assert.equal((await news()).length, 3);
  await pay(501, 'home');
  assert.deepEqual((await news())[0], ['home', 9500]);
});

attack('a budget is only mine, only in lira, and only for a real category and amount', async (bank) => {
  const ali = await bank.customer('ali', 10_000, 'USD');
  const ayse = await bank.customer('ayse', 0, 'USD');
  await budget(bank, ali, 'food', 100);
  await budget(bank, ali, 'food', 200); // changes it
  await bank.transfer(ali, { receiverId: ayse.accountId, amount: 5000, shownBalance: 10_000, category: 'food' });
  assert.equal((await get(bank, '/notifications', ali.token)).body.rows.filter((row) => row.type === 'budget').length, 0, 'dollars counted as lira');
  const budgets = async (who) => (await get(bank, '/spending', who.token)).body.budgets;
  assert.deepEqual([await budgets(ali), await budgets(ayse)], [[{ category: 'food', amount: 200 }], []]);
  await budget(bank, ayse, 'fun', 7);
  assert.deepEqual([await budgets(ali), await budgets(ayse)], [[{ category: 'food', amount: 200 }], [{ category: 'fun', amount: 7 }]]);
  for (const [category, amount] of [['x', 1], ['loan', 1], ['', 1], [null, 1], ['food', 0], ['food', -5], ['food', 1.5], ['food', '100'], ['food', 1e300]]) {
    assert.equal((await budget(bank, ali, category, amount)).status, 400, JSON.stringify([category, amount]));
  }
  assert.equal((await bank.send('POST', '/budgets', { body: { category: 'food', amount: 5 } })).status, 401);
  assert.equal((await budget(bank, ali, 'food', null)).status, 200);
  assert.deepEqual(await budgets(ali), []);
});

// ---------- Case 42: a receipt for a transfer ----------

attack('only the sender gets a receipt, and it says what really happened', async (bank) => {
  const ali = await bank.customer('ali', 10_000, 'TRY', 'Ali Yılmaz');
  const ayse = await bank.customer('ayse', 0, 'TRY', 'Ayşe Demir');
  const own = (await act(bank, ali, '/accounts', { currency: 'TRY' })).body.accountId;
  await bank.transfer(ali, { receiverId: ayse.accountId, amount: 1500, shownBalance: 10_000, requestId: 'R-1', note: 'Kira' });
  await bank.transfer(ali, { receiverId: own, amount: 100, shownBalance: 8500, requestId: 'R-2' });
  const receipt = (who, ref, accountId = who.accountId) => get(bank, `/accounts/${accountId}/receipt?ref=${ref}`, who.token);
  const { date, ...rest } = (await receipt(ali, 'R-1')).body;
  assert.match(date, /^\d{4}-/);
  assert.deepEqual(rest, { ref: 'R-1', amount: 1500, currency: 'TRY', note: 'Kira', fromAccount: ali.accountId, fromName: 'Ali Yılmaz', toAccount: ayse.accountId, toName: 'Ayşe Demir' });
  for (const answer of [await receipt(ayse, 'R-1'), await receipt(ayse, 'R-1', ali.accountId), await receipt(ali, 'R-2'), await receipt(ali, 'R-3'), await receipt(ali, 'R-1', own),
    await get(bank, `/accounts/${ali.accountId}/receipt`, ali.token), await get(bank, `/accounts/${ali.accountId}/receipt?ref=R-1&ref=R-1`, ali.token)]) {
    assert.deepEqual([answer.status, answer.body.error], [400, 'transfer not found']);
  }
  assert.equal((await get(bank, `/accounts/${ali.accountId}/receipt?ref=R-1`)).status, 401);
});

// ---------- Case 43: everything about one customer ----------

attack('the staff sees one customer on one page, and that look is saved', async (bank) => {
  const ali = await bank.customer('ali', 5000, 'TRY', 'Ali Yılmaz');
  const ayse = await bank.customer('ayse', 700);
  const zeynep = await bank.staff();
  const page = async (id) => get(bank, `/staff/customers/${id}`, zeynep.token);
  const quiet = (await page(ali.userId)).body;
  assert.deepEqual([quiet.name, quiet.username, quiet.locked, quiet.newPassword, quiet.waitsSince, quiet.investigations, quiet.orders, quiet.loans], ['Ali Yılmaz', 'ali', false, false, null, 0, 0, []]);
  assert.deepEqual(quiet.accounts.map(({ id, balance, status, savings }) => [id, balance, status, savings]), [[ali.accountId, 5000, 'active', false]]);
  assert.ok(!JSON.stringify(quiet).includes('hash'));

  const savings = await openSavings(bank, ali);
  await act(bank, ali, `/accounts/${ali.accountId}/freeze`);
  await askLoan(bank, ali);
  await act(bank, ali, '/messages', { text: 'hello' });
  bank.db.prepare('INSERT INTO investigations (user_id, deposits) VALUES (?, 20)').run(ali.userId);
  await giveNew(bank, zeynep, ali.userId); // this also unlocks the login
  for (let i = 0; i < 3; i++) await bank.login('ali', 'wrong-password');
  const busy = (await page(ali.userId)).body;
  assert.deepEqual([busy.locked, busy.newPassword, busy.investigations, busy.loans.map((loan) => loan.state)], [true, true, 1, ['waiting']]);
  assert.match(busy.waitsSince, /^\d{4}-/);
  assert.deepEqual(busy.accounts.map(({ id, status, savings: isSavings }) => [id, status, isSavings]), [[ali.accountId, 'frozen', false], [savings, 'active', true]]);
  // Later: answered, the 15 minutes are over, the investigation is closed
  const { id: lastSeen } = (await get(bank, `/staff/messages/${ali.userId}`, zeynep.token)).body.at(-1);
  await bank.send('POST', `/staff/messages/${ali.userId}`, { token: zeynep.token, body: { text: 'hi', lastSeen } });
  bank.db.prepare("UPDATE wrong_logins SET locked_until = datetime('now', '-1 minutes') WHERE user_id = ?").run(ali.userId);
  await finishCase(bank, zeynep, 1);
  const later = (await page(ali.userId)).body;
  assert.deepEqual([later.locked, later.waitsSince, later.investigations], [false, null, 0]);
  const other = (await page(ayse.userId)).body;
  assert.deepEqual([other.locked, other.newPassword, other.waitsSince, other.investigations, other.loans, other.accounts.length], [false, false, null, 0, [], 1]);

  const staffId = bank.db.prepare("SELECT id FROM users WHERE role = 'staff'").get().id;
  for (const id of [999, staffId, 'x']) assert.equal((await page(id)).status, 400, `${id}`);
  assert.deepEqual((await staffLog(bank, zeynep)).filter(([, what]) => what === 'looked'), [['zeynep', 'looked', 'ayse', 'the customer page'], ['zeynep', 'looked', 'ali', 'the customer page']]);
});

// ---------- Case 44: time deposits ----------

const lock = (bank, who, more = {}) => act(bank, who, '/terms', { fromId: who.accountId, amount: 100_000, months: 3, shownBalance: bank.balance(who), requestId: randomUUID(), ...more });
const termOf = (bank, id) => ({ ...bank.db.prepare('SELECT * FROM term_deposits WHERE account_id = ?').get(id) });
const terms = async (bank, who) => (await get(bank, '/terms', who.token)).body.terms;
const accountRow = (bank, id) => ({ ...bank.db.prepare('SELECT balance, status FROM accounts WHERE id = ?').get(id) });
// Moves the deposit into the past, together with the money that filled it, so that it ends about so many days from today.
// 30 November + 3 months is not 30 February, so not every day can be the last one: days above 0 = then or a bit later, others = then or a bit earlier
function endsIn(bank, id, days) {
  const { months } = termOf(bank, id);
  const plus = (day, n) => {
    const [year, month, date] = day.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1 + n, Math.min(date, new Date(Date.UTC(year, month + n, 0)).getUTCDate()))).toISOString().slice(0, 10);
  };
  for (let away = days; ; away += days > 0 ? 1 : -1) {
    const end = localDay(away);
    for (let back = 0; back < 4; back++) {
      const start = new Date(Date.parse(plus(end, -months)) + back * 86_400_000).toISOString().slice(0, 10);
      if (plus(start, months) !== end) continue;
      const { sql } = bank.db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'transfers_no_update'").get();
      bank.db.exec(`BEGIN IMMEDIATE; DROP TRIGGER transfers_no_update;
        UPDATE transfers SET created_date = strftime('%Y-%m-%d %H:%M:%f', '${start} 12:00', 'utc') WHERE receiver_account_id = ${id};
        UPDATE term_deposits SET start_day = '${start}', end_day = '${end}' WHERE account_id = ${id}; ${sql}; COMMIT`);
      return;
    }
  }
}
const earns = ({ amount, rate, start_day: start, end_day: end }) => Math.floor(amount * rate * Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) / 3_650_000);

attack('a time deposit pays its interest once, on the last day and not before, with 3 servers', { servers: 3, orderSeconds: 1 }, async (bank) => {
  const ali = await bank.customer('ali', 500_000);
  const ids = [];
  for (const [months, rate] of [[3, 2400], [6, 2700], [12, 3000]]) {
    const { status, body } = await lock(bank, ali, { months });
    assert.equal(status, 201);
    const term = termOf(bank, body.accountId);
    assert.deepEqual([term.months, term.rate, term.end_day, term.start_day], [months, rate, body.endDay, localDay()]);
    ids.push(body.accountId);
  }
  assert.equal(bank.balance(ali), 200_000);
  endsIn(bank, ids[0], 1); // tomorrow
  endsIn(bank, ids[1], 0); // today
  endsIn(bank, ids[2], -9); // the bank was off for 9 days: they don't earn anything more
  await until(() => bank.balance(ali) > 400_000);
  await wait(2500); // every server looks again
  // 1000 lira x 27% x 182 days / 365 = 134.63 and 1000 x 30% = 300, a day more or less in other months
  const [six, year] = [earns(termOf(bank, ids[1])), earns(termOf(bank, ids[2]))];
  assert.ok(six > 13_300 && six < 13_700 && [30_000, 30_082].includes(year), `${six} ${year}`);
  assert.equal(bank.balance(ali), 200_000 + 100_000 + six + 100_000 + year);
  assert.deepEqual(ids.map((id) => [termOf(bank, id).state, accountRow(bank, id)]), [['active', { balance: 100_000, status: 'active' }], ['paid', { balance: 0, status: 'closed' }], ['paid', { balance: 0, status: 'closed' }]]);
  assert.deepEqual(interestRows(bank, ids[1]).map(({ amount, rate }) => [amount, rate]), [[six, 2700]]);
  assert.deepEqual((await news(bank, ali)).rows.filter((row) => row.type === 'term paid').map((row) => [row.accountId, row.amount]).sort((a, b) => a[1] - b[1]), [[ali.accountId, 100_000 + six], [ali.accountId, 100_000 + year]]);
  assert.deepEqual(bank.wrongAccounts(), []);
});

attack('the last day of a time deposit is a real day, also when the month is shorter', async (bank) => {
  const code = `
    const { nextDate } = await import(${JSON.stringify(pathToFileURL(join(root, 'src', 'standing-orders.mjs')).href)});
    const { planTerm } = await import(${JSON.stringify(pathToFileURL(join(root, 'src', 'term-deposits.mjs')).href)});
    let day = '2026-11-30';
    for (let i = 0; i < 3; i++) day = nextDate(30, day);
    console.log(JSON.stringify([day, planTerm(100_000, 3)]));`;
  const program = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, BANK_DB: bank.file } });
  let text = '';
  program.stdout.on('data', (part) => { text += part; });
  await once(program, 'close');
  const [day, plan] = JSON.parse(text);
  assert.equal(day, '2027-02-28');
  const days = Math.round((Date.parse(plan.endDay) - Date.parse(localDay())) / 86_400_000);
  assert.ok(days >= 89 && days <= 92, plan.endDay);
  assert.equal(plan.interest, Math.floor(100_000 * 2400 * days / 3_650_000));
  // The page asks the same sum, and the real deposit gets the same day
  const ali = await bank.customer('ali', 100_000);
  assert.deepEqual((await get(bank, '/terms/plan?amount=100000&months=3', ali.token)).body, plan);
  await lock(bank, ali);
  const [mine] = await terms(bank, ali);
  assert.deepEqual([mine.endDay, mine.interest, mine.rate], [plan.endDay, plan.interest, plan.rate]);
});

attack('nothing gets into or out of a time deposit before the last day', async (bank) => {
  const ali = await bank.customer('ali', 400_000);
  const ayse = await bank.customer('ayse', 50_000);
  const zeynep = await bank.staff();
  const { accountId } = (await lock(bank, ali)).body;
  const dollars = (await act(bank, ali, '/accounts', { currency: 'USD' })).body.accountId;
  await newRate(bank, zeynep, 'USD', 400_000, 420_000);
  const locked = { ...ali, accountId };
  const before = bank.total();
  const tries = {
    send: await bank.transfer(locked, { receiverId: ayse.accountId, amount: 100, shownBalance: 100_000, password: PASSWORD }),
    home: await bank.transfer(locked, { receiverId: ali.accountId, amount: 100, shownBalance: 100_000 }),
    more: await bank.transfer(ali, { receiverId: accountId, amount: 100, shownBalance: bank.balance(ali) }),
    stranger: await bank.transfer(ayse, { receiverId: accountId, amount: 100, shownBalance: 50_000 }),
    cashIn: await bank.cash('deposits', locked, 100),
    cashOut: await bank.cash('withdrawals', locked, 100),
    exchangeOut: await swap(bank, ali, accountId, dollars, 10_000, { shownBalance: 100_000 }),
    order: await order(bank, locked, { receiverId: ayse.accountId }),
    orderInto: await order(bank, ali, { receiverId: accountId }),
    request: await askFor(bank, locked, ayse.accountId),
    loan: await askLoan(bank, locked),
    freeze: await act(bank, ali, `/accounts/${accountId}/freeze`),
    close: await act(bank, ali, `/accounts/${accountId}/close`),
    again: await lock(bank, ali, { fromId: accountId, shownBalance: 100_000 }),
    source: await act(bank, ali, `/accounts/${ali.accountId}/close`),
  };
  for (const [name, answer] of Object.entries(tries)) assert.equal(answer.status, 400, `${name}: ${JSON.stringify(answer.body)}`);
  for (const name of ['home', 'cashIn', 'cashOut', 'exchangeOut', 'order', 'request', 'loan', 'freeze', 'again']) assert.match(tries[name].body.error, /time deposit/, name);
  // Into it from dollars
  await bank.cash('deposits', { ...ali, accountId: dollars }, 1000);
  assert.match((await swap(bank, ali, dollars, accountId, 1000, { shownBalance: 1000 })).body.error, /time deposit/);
  // A stranger learns nothing: the answer is the same as for a number that doesn't exist, and a request reaches nobody
  assert.deepEqual(tries.stranger.body, (await bank.transfer(ayse, { receiverId: 999_999, amount: 100, shownBalance: 50_000 })).body);
  assert.equal((await askFor(bank, ayse, accountId)).status, 201);
  assert.deepEqual((await requestsOf(bank, ali)).forMe, []);
  assert.equal(bank.total(), before + 1000);
  assert.deepEqual(accountRow(bank, accountId), { balance: 100_000, status: 'active' });
  // Empty, the account it came from still can't close: the money needs a way back
  await bank.transfer(ali, { receiverId: ayse.accountId, amount: 300_000, shownBalance: 300_000, password: PASSWORD });
  assert.match((await act(bank, ali, `/accounts/${ali.accountId}/close`)).body.error, /time deposit comes back/);
});

attack('ending a time deposit early gives the money back once, without interest, and only with the password', { servers: 2 }, async (bank) => {
  const ali = await bank.customer('ali', 200_000);
  const ayse = await bank.customer('ayse');
  const { accountId } = (await lock(bank, ali)).body;
  endsIn(bank, accountId, 1); // it would have earned a lot
  const end = (who, body) => act(bank, who, `/terms/${accountId}/end`, body);
  assert.equal((await end(ali, {})).status, 403);
  assert.equal((await end(ali, { password: 'wrong' })).status, 403);
  assert.notEqual((await end(ayse, { password: PASSWORD })).status, 200);
  assert.equal(termOf(bank, accountId).state, 'active');
  const answers = await many(4, () => end(ali, { password: PASSWORD }));
  assert.equal(count(answers, 200), 1);
  assert.equal(bank.balance(ali), 200_000);
  assert.deepEqual([termOf(bank, accountId).state, accountRow(bank, accountId), interestRows(bank, accountId)], ['broken', { balance: 0, status: 'closed' }, []]);
  // On the last day it's too late to lose the interest by a click
  const second = (await lock(bank, ali)).body.accountId;
  endsIn(bank, second, 0);
  assert.match((await act(bank, ali, `/terms/${second}/end`, { password: PASSWORD })).body.error, /finished/);
  assert.deepEqual(bank.wrongAccounts(), []);
});

attack('a time deposit is opened once per receipt number, only with real money, and not without end', { servers: 3 }, async (bank) => {
  const ali = await bank.customer('ali', 1_000_000);
  const ayse = await bank.customer('ayse', 200_000);
  const dollars = await bank.customer('john', 200_000, 'USD');
  const requestId = randomUUID();
  const answers = await many(6, () => lock(bank, ali, { requestId, shownBalance: 1_000_000 }));
  assert.equal(count(answers, 201), 6);
  assert.equal(new Set(answers.map((answer) => answer.body.accountId)).size, 1);
  assert.equal(bank.balance(ali), 900_000);
  for (const [name, answer] of Object.entries({
    otherAmount: await lock(bank, ali, { requestId, amount: 200_000 }), otherMonths: await lock(bank, ali, { requestId, months: 6 }), noNumber: await lock(bank, ali, { requestId: undefined }),
    little: await lock(bank, ali, { amount: 99_999 }), half: await lock(bank, ali, { amount: 100_000.5 }), text: await lock(bank, ali, { amount: '100000' }),
    months: await lock(bank, ali, { months: 4 }), monthsText: await lock(bank, ali, { months: '3' }), monthsName: await lock(bank, ali, { months: 'toString' }),
    tooMuch: await lock(bank, ali, { amount: 900_001 }), oldScreen: await lock(bank, ali, { shownBalance: 5 }), dollars: await lock(bank, dollars),
  })) assert.equal(answer.status, 400, name);
  assert.match((await lock(bank, dollars)).body.error, /in lira/);
  assert.notEqual((await lock(bank, ali, { fromId: ayse.accountId, shownBalance: 200_000 })).status, 201, 'from somebody else');
  await act(bank, ayse, `/accounts/${ayse.accountId}/freeze`);
  assert.match((await lock(bank, ayse)).body.error, /frozen/);
  // A refused one leaves no empty account behind
  assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n, 4);
  // At most 5 open, and at most 5 new ones a day
  for (let i = 0; i < 4; i++) assert.equal((await lock(bank, ali)).status, 201);
  assert.match((await lock(bank, ali)).body.error, /at most 5 time deposits$/);
  const [{ accountId }] = await terms(bank, ali);
  await act(bank, ali, `/terms/${accountId}/end`, { password: PASSWORD });
  assert.match((await lock(bank, ali)).body.error, /in 24 hours/);
  // They don't use up the 10 normal accounts
  for (let i = 0; i < 9; i++) assert.equal((await act(bank, ali, '/accounts', { currency: 'TRY' })).status, 201);
  assert.equal((await act(bank, ali, '/accounts', { currency: 'TRY' })).status, 400);
  assert.deepEqual(await terms(bank, ayse), []);
  assert.deepEqual((await get(bank, '/accounts', ali.token)).body.filter((account) => account.term).length, 5);
  assert.deepEqual(bank.wrongAccounts(), []);
});

// ---------- Case 45: bills ----------

const addCompany = (bank, staff, accountId, digits = 8, password = staff.password) => bank.send('POST', '/staff/companies', { token: staff.token, body: { accountId, digits, password } });
const payBill = (bank, who, companyId, more = {}) => act(bank, who, '/bills', { senderId: who.accountId, companyId, number: '12345678', amount: 5000, shownBalance: bank.balance(who), requestId: randomUUID(), ...more });
const companiesOf = async (bank, who) => (await get(bank, '/companies', who.token)).body;

attack('a bill is a normal transfer: once, with the password above 1000, with my own limit, and with my number', { servers: 2 }, async (bank) => {
  const ali = await bank.customer('ali', 500_000);
  const power = await bank.customer('elektrik', 0, 'TRY', 'Ankara Elektrik');
  const zeynep = await bank.staff();
  assert.equal((await addCompany(bank, zeynep, power.accountId)).status, 201);
  assert.deepEqual(await companiesOf(bank, ali), [{ id: power.accountId, name: 'Ankara Elektrik', digits: 8, lastNumber: null }]);
  const requestId = randomUUID();
  const answers = await many(4, () => payBill(bank, ali, power.accountId, { requestId, shownBalance: 500_000 }));
  assert.equal(count(answers, 201), 4);
  assert.equal(bank.balance(power), 5000);
  // The company sees whose bill it is, and it's in my spending
  const [row] = (await get(bank, `/accounts/${power.accountId}/history`, power.token)).body.rows;
  assert.deepEqual([row.name, row.note, row.amount], ['Test Customer', 'No. 12345678', 5000]);
  assert.deepEqual((await spent(bank, ali)).body.rows, [{ currency: 'TRY', category: 'bills', amount: 5000 }]);
  assert.equal((await companiesOf(bank, ali))[0].lastNumber, '12345678');
  assert.equal((await companiesOf(bank, power))[0].lastNumber, null, "somebody else's number");
  // The password and the limit
  assert.equal((await payBill(bank, ali, power.accountId, { amount: 100_000 })).status, 403);
  assert.equal((await payBill(bank, ali, power.accountId, { amount: 100_000, password: 'wrong' })).status, 403);
  assert.equal((await payBill(bank, ali, power.accountId, { amount: 100_000, password: PASSWORD, number: '87654321' })).status, 201);
  assert.equal((await companiesOf(bank, ali))[0].lastNumber, '87654321');
  await act(bank, ali, '/limits', { currency: 'TRY', amount: 110_000 });
  assert.match((await payBill(bank, ali, power.accountId, { amount: 5001, password: PASSWORD })).body.error, /daily limit/);
  // Numbers and receivers that don't fit
  const friend = await bank.customer('veli');
  for (const number of ['1234567', '123456789', '1234567a', ' 1234567', '', undefined, null, 12345678, ['12345678'], '１２３４５６７８']) {
    assert.equal((await payBill(bank, ali, power.accountId, { number, password: PASSWORD })).status, 400, JSON.stringify(number));
  }
  for (const id of [friend.accountId, 999_999, null, '1']) assert.match((await payBill(bank, ali, id)).body.error, /not on the list/);
  // From somebody else's account, with enough money in it and the right balance: only the owner check is in the way
  await bank.cash('deposits', friend, 20_000);
  const foreign = await payBill(bank, ali, power.accountId, { senderId: friend.accountId, shownBalance: 20_000, amount: 100 });
  assert.notEqual(foreign.status, 201, JSON.stringify(foreign.body));
  assert.equal(bank.balance(friend), 20_000);
  // Off the list: nobody can pay, but a repeated message still hears that it was paid
  assert.equal((await bank.send('POST', `/staff/companies/${power.accountId}/end`, { token: zeynep.token })).status, 200);
  assert.deepEqual(await companiesOf(bank, ali), []);
  assert.match((await payBill(bank, ali, power.accountId)).body.error, /not on the list/);
  assert.equal((await payBill(bank, ali, power.accountId, { requestId })).status, 201);
  assert.equal(bank.balance(power), 105_000);
  assert.deepEqual(bank.wrongAccounts(), []);
});

attack('only a boss puts a company on the list, with the password, and only an account that fits', async (bank) => {
  const power = await bank.customer('elektrik', 200_000, 'TRY', 'Ankara Elektrik');
  const dollars = await bank.customer('john', 0, 'USD');
  const zeynep = await bank.staff();
  const can = await bank.staff('can', 'Can Demir');
  await bank.tool('staff', 'boss', 'zeynep');
  assert.equal((await addCompany(bank, can, power.accountId)).status, 403);
  assert.equal((await addCompany(bank, zeynep, power.accountId, 8, 'wrong')).status, 403);
  const savings = await openSavings(bank, power);
  const { accountId: term } = (await lock(bank, power)).body;
  const closed = (await act(bank, power, '/accounts', { currency: 'TRY' })).body.accountId;
  await act(bank, power, `/accounts/${closed}/close`);
  for (const id of [dollars.accountId, savings, term, closed, 999_999]) assert.equal((await addCompany(bank, zeynep, id)).status, 400, String(id));
  for (const digits of [3, 13, 8.5, '8', null]) assert.equal((await addCompany(bank, zeynep, power.accountId, digits)).status, 400, String(digits));
  assert.deepEqual(await companiesOf(bank, power), []);

  assert.equal((await addCompany(bank, zeynep, power.accountId, 8)).status, 201);
  assert.equal((await addCompany(bank, zeynep, power.accountId, 6)).status, 201); // a correction
  assert.deepEqual((await get(bank, '/staff/companies', can.token)).body, [{ id: power.accountId, name: 'Ankara Elektrik', digits: 6 }]);
  const { accounts } = (await get(bank, `/staff/customers/${power.userId}`, zeynep.token)).body;
  assert.deepEqual(accounts.filter((account) => account.company).map((account) => account.id), [power.accountId]);
  assert.deepEqual(accounts.filter((account) => account.term).map((account) => account.id), [term]);
  // Anybody of the staff may take it off, once. Both are in the log
  const end = (staff) => bank.send('POST', `/staff/companies/${power.accountId}/end`, { token: staff.token });
  assert.deepEqual([(await end(can)).status, (await end(can)).status], [200, 400]);
  const log = (await staffLog(bank, zeynep)).filter(([, what]) => what.startsWith('company'));
  assert.deepEqual(log.map(([who, what, username]) => [who, what, username]), [['can', 'company ended', 'elektrik'], ['zeynep', 'company added', 'elektrik'], ['zeynep', 'company added', 'elektrik']]);
  assert.equal((await addCompany(bank, zeynep, power.accountId, 8)).status, 201, 'back on the list');
  assert.equal((await companiesOf(bank, dollars)).length, 1);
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

// ---------- Case 47: the same bill every month ----------

const billOrder = (bank, who, companyId, more = {}) => payBill(bank, who, companyId, { day: 15, password: PASSWORD, ...more });

attack('a monthly bill needs the password and a number that fits, and pays once a month as a bill', { servers: 2, orderSeconds: 1 }, async (bank) => {
  const ali = await bank.customer('ali', 50_000);
  const power = await bank.customer('elektrik', 0, 'TRY', 'Ankara Elektrik');
  const zeynep = await bank.staff();
  await addCompany(bank, zeynep, power.accountId);
  for (const password of [undefined, 'wrong']) assert.equal((await billOrder(bank, ali, power.accountId, { password })).status, 403);
  for (const more of [{ number: '1234567' }, { number: undefined }, { number: ['12345678'] }, { day: 0 }, { day: 32 }, { day: '15' }, { day: null }, { amount: 0 }, { amount: 1.5 }]) {
    assert.equal((await billOrder(bank, ali, power.accountId, more)).status, 400, JSON.stringify(more));
  }
  const friend = await bank.customer('veli', 50_000);
  assert.match((await billOrder(bank, ali, friend.accountId)).body.error, /not on the list/);
  assert.equal((await billOrder(bank, ali, power.accountId, { senderId: friend.accountId })).body.error, 'account not found');
  assert.deepEqual((await get(bank, '/orders', ali.token)).body, []);

  const requestId = randomUUID();
  const { status, body: { orderId } } = await billOrder(bank, ali, power.accountId, { requestId });
  assert.equal(status, 201);
  assert.equal((await billOrder(bank, ali, power.accountId, { requestId })).body.orderId, orderId);
  // The same receipt number for something else: another number, or a normal order
  assert.match((await billOrder(bank, ali, power.accountId, { requestId, number: '87654321' })).body.error, /belongs to something else/);
  assert.match((await order(bank, ali, { receiverId: power.accountId, amount: 5000, day: 15, requestId, note: 'No. 12345678' })).body.error, /belongs to something else/);
  const [row] = (await get(bank, '/orders', ali.token)).body;
  assert.deepEqual([row.company, row.note, row.day, row.amount, row.once], ['Ankara Elektrik', 'No. 12345678', 15, 5000, false]);
  assert.equal(bank.balance(power), 0, 'it paid at once');

  makeDue(bank, orderId, 70);
  await until(() => bank.balance(power) > 0);
  await wait(2500); // both servers look again
  assert.equal(bank.balance(power), 5000);
  assert.ok(orderRow(bank, orderId).next_date > localDay());
  assert.deepEqual((await spent(bank, ali)).body.rows, [{ currency: 'TRY', category: 'bills', amount: 5000 }]);
  assert.equal((await companiesOf(bank, ali))[0].lastNumber, '12345678');
  assert.deepEqual(bank.wrongAccounts(), []);
});

attack('a monthly bill stops when the company leaves the list or its numbers change', { orderSeconds: 1 }, async (bank) => {
  const ali = await bank.customer('ali', 50_000);
  const power = await bank.customer('elektrik', 0, 'TRY', 'Ankara Elektrik');
  const water = await bank.customer('water', 0, 'TRY', 'Ankara Su');
  const zeynep = await bank.staff();
  for (const company of [power, water]) await addCompany(bank, zeynep, company.accountId);
  const requestId = randomUUID();
  const first = (await billOrder(bank, ali, power.accountId, { requestId })).body.orderId;
  const second = (await billOrder(bank, ali, water.accountId)).body.orderId;
  // A normal standing order to the same account isn't a bill, whatever the message says
  const normal = (await order(bank, ali, { receiverId: power.accountId, amount: 100, bill: true, isForBill: true, company: 'x' })).body.orderId;
  assert.equal((await get(bank, '/orders', ali.token)).body.find((row) => row.id === normal).company, null);
  await bank.send('POST', `/staff/companies/${power.accountId}/end`, { token: zeynep.token });
  await addCompany(bank, zeynep, water.accountId, 10);
  // Repeated after it left the list: the order exists, so this is not an error
  assert.equal((await billOrder(bank, ali, power.accountId, { requestId })).body.orderId, first);
  assert.match((await billOrder(bank, ali, power.accountId)).body.error, /not on the list/);
  for (const id of [first, second, normal]) makeDue(bank, id);
  await until(() => [first, second].every((id) => orderRow(bank, id).status === 'closed') && bank.balance(power) === 100);
  assert.deepEqual([bank.balance(power), bank.balance(water), bank.balance(ali)], [100, 0, 49_900]);
  assert.equal(orderRow(bank, normal).status, 'active');
  assert.deepEqual((await news(bank, ali)).rows.map((row) => row.type).sort(), ['order paid', 'order stopped', 'order stopped']);
});

// ---------- Case 48: guessing one password from many addresses ----------

const address = (i) => `127.0.1.${i + 1}`;
const guessesOf = (bank) => bank.db.prepare('SELECT count FROM guesses').get()?.count;

attack('30 wrong passwords from many places: no new place gets in, but Ali at home does', { servers: 4 }, async (bank) => {
  const ali = await bank.customer('ali');
  const ayse = await bank.customer('ayse');
  bank.db.exec("DELETE FROM guesses; CREATE TABLE checked (address TEXT); CREATE TRIGGER count_new AFTER INSERT ON wrong_logins BEGIN INSERT INTO checked VALUES (NEW.address); END; CREATE TRIGGER count_tries AFTER UPDATE OF failed ON wrong_logins BEGIN INSERT INTO checked VALUES (NEW.address); END;");
  // 15 places with 3 tries each would be 45. All at the same moment
  const answers = await many(45, (i) => loginFrom(bank, address(i % 15), `wrong-${i}`));
  assert.equal(answers.filter((status) => status === 401).length, 45);
  assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM checked').get().n, 30);
  assert.equal(guessesOf(bank), 30);
  // The right password from a new place gets exactly the same answer as a wrong one, or a user who doesn't exist
  const say = (from, username, password) => bank.rawSend('POST', '/sessions', { from, headers: { 'Content-Type': 'application/json' }, text: JSON.stringify({ username, password }) }).then(({ status, text }) => [status, text]);
  const right = await say(address(50), 'ali', PASSWORD);
  assert.equal(right[0], 401);
  assert.deepEqual(right, await say(address(51), 'nobody', PASSWORD));
  assert.equal((await bank.login('ali')).status, 201);
  assert.equal(await loginFrom(bank, address(52), PASSWORD, 'ayse'), 201, 'somebody else was locked too');
  assert.equal(guessesOf(bank), 30, "Ali's login at home doesn't help the thief");
  // Ali is told once, and the staff sees it
  assert.equal((await news(bank, ali)).rows.filter((row) => row.type === 'guessed').length, 1);
  const zeynep = await bank.staff();
  const seen = async (who) => (await get(bank, `/staff/customers/${bank.db.prepare('SELECT user_id FROM accounts WHERE id = ?').get(who.accountId).user_id}`, zeynep.token)).body.guessed;
  assert.deepEqual([await seen(ali), await seen(ayse)], [true, false]);
  // A day later it's over, and counting starts again
  bank.db.exec("UPDATE guesses SET since = datetime('now', '-23 hours') WHERE count = 30");
  assert.equal(await loginFrom(bank, address(53)), 401);
  bank.db.exec("UPDATE guesses SET since = datetime('now', '-25 hours') WHERE count = 30");
  assert.equal(await seen(ali), false);
  assert.equal(await loginFrom(bank, address(54), 'wrong'), 401);
  assert.equal(bank.db.prepare('SELECT MAX(count) AS n FROM guesses').get().n, 1);
  assert.equal(await loginFrom(bank, address(55)), 201);
});

attack("Ali's own logins on new devices and typing mistakes at home never count as guesses", async (bank) => {
  const ali = await bank.customer('ali');
  const { user_id: userId } = bank.db.prepare('SELECT user_id FROM accounts WHERE id = ?').get(ali.accountId);
  bank.db.prepare("INSERT INTO guesses (user_id, count, since) VALUES (?, 29, datetime('now')) ON CONFLICT DO UPDATE SET count = 29, since = datetime('now')").run(userId);
  // The 30th try is right: no alarm, and the next new device works too
  for (const i of [1, 2, 3]) assert.equal(await loginFrom(bank, address(i)), 201);
  assert.equal(guessesOf(bank), 29);
  assert.deepEqual((await news(bank, ali)).rows, []);
  for (const i of [1, 2]) await loginFrom(bank, address(1), `typo-${i}`);
  assert.equal(guessesOf(bank), 29);
  // The 30th is wrong. The new password from the staff opens the door again
  await loginFrom(bank, address(9), 'wrong');
  assert.equal(await loginFrom(bank, address(10)), 401);
  const zeynep = await bank.staff();
  const reset = await bank.send('POST', `/staff/users/${userId}/password`, { token: zeynep.token, body: { password: zeynep.password } });
  assert.ok(reset.body.password, JSON.stringify(reset.body));
  assert.equal(await loginFrom(bank, address(11), reset.body.password), 201);
});

// ---------- Case 49: nobody at the bank makes money alone ----------

const newAtm = (bank, staff, body = {}) => bank.send('POST', '/staff/atms', { token: staff.token, body: { place: 'My room', password: staff.password, ...body } });
const newAtmKey = (bank, staff, id, body = {}) => bank.send('POST', `/staff/atms/${id}/key`, { token: staff.token, body: { password: staff.password, ...body } });
// seen: what the staff page shows at this moment
const finishCase = async (bank, staff, id, seen) => bank.send('POST', `/staff/investigations/${id}/done`, {
  token: staff.token, body: { seen: seen ?? (await get(bank, '/staff/investigations', staff.token)).body.find((row) => row.id === id)?.seen },
});

attack('only a boss with the password gets the key of an ATM, also in a bank without a boss', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const keys = () => bank.db.prepare('SELECT group_concat(key_hash) AS all_keys FROM atms').get().all_keys;
  const before = keys();
  for (const run of [newAtm(bank, can), newAtmKey(bank, can, bank.atm.id)]) {
    const { status, body } = await run;
    assert.deepEqual([status, /this bank has none/.test(body.error)], [403, true]);
  }
  const zeynep = await bank.boss();
  for (const run of [() => newAtm(bank, can), () => newAtmKey(bank, can, bank.atm.id)]) {
    const { status, body } = await run();
    assert.deepEqual([status, body.error], [403, 'only a boss can do this']);
  }
  // A page that nobody watches is not enough either
  for (const password of [undefined, 'wrong']) {
    assert.equal((await newAtm(bank, zeynep, { password })).status, 403);
    const second = (await bank.login('zeynep', zeynep.password)).body.token; // every login has its own 3 tries
    assert.equal((await newAtmKey(bank, { ...zeynep, token: second }, bank.atm.id, { password })).status, 403);
  }
  assert.equal(keys(), before);
  assert.equal((await newAtm(bank, zeynep)).status, 201);
  assert.equal((await newAtmKey(bank, zeynep, bank.atm.id)).status, 201);
  // The last boss leaves: the others don't get it
  await bank.tool('staff', 'no-boss', 'zeynep');
  for (const staff of [zeynep, can]) assert.equal((await newAtm(bank, staff)).status, 403);
  assert.match(await bank.tool('atm', 'add', 'Kizilay'), /added/);
});

attack('whoever set up an ATM cannot close an investigation about it', async (bank) => {
  const zeynep = await bank.boss();
  const can = await bank.staff('can', 'Can Demir');
  const cases = async (staff) => (await get(bank, '/staff/investigations', staff.token)).body.map((row) => [row.id, row.mayClose]);
  for (let i = 0; i < 9; i++) bank.addAtm(); // so the new one is ATM 11, not mixed up with ATM 1
  const { atmId, key } = (await newAtm(bank, zeynep)).body;
  assert.equal(atmId, 11);

  // The trick: her own machine, a friend's account
  const friend = await bank.customer('friend');
  for (let i = 0; i < 20; i++) assert.equal((await bank.cash('deposits', friend, 200_000, undefined, key)).status, 201);
  assert.deepEqual([await cases(zeynep), await cases(can)], [[[1, false]], [[1, true]]]);
  assert.equal((await finishCase(bank, zeynep, 1)).status, 403);
  assert.equal(bank.db.prepare('SELECT state FROM investigations WHERE id = 1').get().state, 'open');
  assert.equal((await finishCase(bank, can, 1)).status, 200);

  // ATM 1 isn't hers, but one deposit from hers right after the alarm is enough
  const ayse = await bank.customer('ayse');
  for (let i = 0; i < 20; i++) await bank.cash('deposits', ayse, 100);
  assert.deepEqual(await cases(zeynep), [[2, true]]);
  await bank.cash('deposits', ayse, 100, undefined, key);
  assert.deepEqual(await cases(zeynep), [[2, false]]);
  // A command on the server always works, or a bank with one staff member could never finish
  await bank.tool('investigate', 'done', '2');

  // A new key counts like a new machine. Deposits long before or after the alarm don't count
  const ali = await bank.customer('ali', 100);
  const open = (minutes) => bank.db.prepare("INSERT INTO investigations (user_id, deposits, created_date) VALUES (?, 20, strftime('%Y-%m-%d %H:%M:%f', 'now', ?))").run(ali.userId, `${minutes} minutes`).lastInsertRowid;
  const [soon, before, after] = [open(1), open(-31), open(31)];
  assert.deepEqual((await cases(zeynep)).map(([, may]) => may), [true, true, true]);
  await newAtmKey(bank, zeynep, bank.atm.id);
  // An open one shows everything up to now, so also the deposit long after "before" was opened
  assert.deepEqual(await cases(zeynep), [[soon, false], [before, false], [after, true]]);
  assert.equal((await finishCase(bank, zeynep, soon)).status, 403);
  assert.equal((await finishCase(bank, zeynep, after)).status, 200);
});

// ---------- Case 50: a loan that was changed in the file ----------

attack('the check finds every loan that does not fit its log', { orderSeconds: 1 }, async (bank) => {
  const zeynep = await bank.staff();
  const [ali, ayse] = [await bank.customer('ali', 200_000), await bank.customer('ayse', 1000)];
  const { loanId } = (await askLoan(bank, ali)).body;
  await decide(bank, zeynep, loanId, true);
  const { loanId: waiting } = (await askLoan(bank, ayse)).body;
  bank.db.prepare("UPDATE loans SET next_date = date('now', 'localtime') WHERE id = ?").run(loanId);
  const row = () => bank.db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId);
  await until(() => row().paid === 1);
  const check = async () => (await get(bank, '/staff/check', zeynep.token)).body;
  assert.deepEqual(await check(), { checked: 2, wrong: [] });

  const unfit = 'the TRY book: it does not fit by 0.00 TRY, a balance, a loan or the safe was changed by hand';
  const good = row();
  // What changes the money that is lent breaks the bank's own books too (#77)
  for (const [change, reason, books] of [
    ["state = 'paid', remaining = 0", /still owed, but its log/, 1], ['remaining = remaining - 1', /still owed, but its log/, 1],
    ['amount = amount + 1, remaining = remaining + 1', /is a loan of/, 1], ['paid = 0', /0 instalments/, 0], ["state = 'cancelled'", /it is cancelled/, 1],
  ]) {
    bank.db.exec(`UPDATE loans SET ${change} WHERE id = ${loanId}`);
    const wrong = (await check()).wrong.map((text) => text.replace(/fit by [\d.]+ TRY/, 'fit by 0.00 TRY'));
    assert.equal(wrong.length, 1 + books, `${change}: ${wrong}`);
    assert.match(wrong[0], reason, change);
    if (books === 1) assert.equal(wrong[1], unfit);
    assert.match((await refusal(bank.tool('check'))).stdout, new RegExp(`${1 + books} wrong`));
    bank.db.prepare('UPDATE loans SET amount = ?, remaining = ?, paid = ?, state = ? WHERE id = ?').run(good.amount, good.remaining, good.paid, good.state, loanId);
  }
  assert.deepEqual((await check()).wrong, []);
  // A loan the bank never gave, and one that is gone
  bank.db.exec(`UPDATE loans SET state = 'active', day = 1, next_date = '2099-01-01', staff_id = 1 WHERE id = ${waiting}`);
  assert.match((await check()).wrong.join(), /is a loan of/);
  bank.db.exec(`UPDATE loans SET state = 'waiting' WHERE id = ${waiting}`);
  bank.db.exec(`PRAGMA foreign_keys = OFF; DELETE FROM loans WHERE id = ${loanId}`);
  assert.match((await check()).wrong.join(), /the loan is gone/);
});

// ---------- Case 51: going back to a backup ----------

// What a bank looks like whose window was just closed: the newest changes are still in bank.db-wal
function closedBank(bank, name) {
  const folder = join(bank.dir, name);
  mkdirSync(join(folder, 'backups'), { recursive: true });
  const file = join(folder, 'bank.db');
  for (const end of ['', '-wal']) copyFileSync(bank.file + end, file + end);
  return { file, folder: join(folder, 'backups'), list: () => readdirSync(join(folder, 'backups')).sort() };
}
const inside = (file) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return contents(db);
  } finally {
    db.close();
  }
};

attack('going back to a backup works, and the bank of today is kept', async (bank) => {
  await bank.customer('ali', 1000);
  const then = contents(bank.db);
  await bank.tool('backup');
  for (const name of ['ayse', 'veli', 'mehmet']) await bank.customer(name, 500);
  const now = contents(bank.db);
  const old = closedBank(bank, 'closed');
  assert.ok(statSync(`${old.file}-wal`).size > 0, 'this test needs changes that are only in the wal file');
  const [backup] = readdirSync(join(bank.dir, 'backups'));
  copyFileSync(join(bank.dir, 'backups', backup), join(old.folder, backup));
  const go = (number, input) => bank.tool('restore', ...(number === undefined ? [] : [number]), { BANK_DB: old.file, input });

  // Anything but a real number and a yes changes nothing
  const files = () => readdirSync(join(bank.dir, 'closed')).sort();
  const before = files();
  for (const [number, input] of [['1', ''], ['1', 'y\n'], ['2', 'yes\n'], ['0', 'yes\n'], ['-1', 'yes\n'], ['x', 'yes\n'], [undefined, '1\n'], [undefined, '\nyes\n']]) {
    assert.match((await refusal(go(number, input))).stderr, /Nothing was changed/, `${number} ${JSON.stringify(input)}`);
    assert.deepEqual([files(), old.list()], [before, [backup]]);
  }

  assert.match(await go(undefined, '1\nyes\n'), /The bank is back to[\s\S]*1 accounts checked, 0 wrong/);
  assert.deepEqual(inside(old.file), then);
  const kept = old.list().find((name) => name.includes('before-restore'));
  assert.deepEqual(inside(join(old.folder, kept)), now, 'the newest changes are lost');
  // And back again to today
  await go(String(old.list().reverse().indexOf(kept) + 1), 'YES\n');
  assert.deepEqual(inside(old.file), now);
});

attack('a broken bank can be replaced, a broken backup cannot be used, and an open bank stays', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  await bank.tool('backup');
  const [backup] = readdirSync(join(bank.dir, 'backups'));
  // Open: refused, and the bank goes on
  assert.match((await refusal(bank.tool('restore', '1', { input: 'yes\n' }))).stderr, /^The bank is open, nothing was changed/);
  assert.equal((await bank.cash('deposits', ali, 100)).status, 201);
  assert.deepEqual(readdirSync(join(bank.dir, 'backups')), [backup]);

  const old = closedBank(bank, 'broken');
  const good = readFileSync(join(bank.dir, 'backups', backup));
  const half = Buffer.from(good);
  half.fill(7, half.length - 8192, half.length - 4096); // one page near the end: it still opens, and only a full look finds it
  writeFileSync(join(old.folder, backup), half);
  const safe = readFileSync(old.file);
  assert.match((await refusal(bank.tool('restore', '1', { BANK_DB: old.file, input: 'yes\n' }))).stderr, /can't be used[\s\S]*Nothing was changed/);
  assert.deepEqual(readFileSync(old.file), safe);

  writeFileSync(join(old.folder, backup), good);
  writeFileSync(old.file, 'this was a bank once');
  const oldChanges = readFileSync(`${old.file}-wal`);
  await bank.tool('restore', '1', { BANK_DB: old.file, input: 'yes\n' });
  assert.equal(inside(old.file)[0].length, 1);
  const kept = old.list().find((name) => name.endsWith('before-restore.db'));
  assert.equal(readFileSync(join(old.folder, kept), 'utf8'), 'this was a bank once');
  // Its helper file went with it. Next to the backup it would destroy it
  assert.deepEqual(readFileSync(join(old.folder, `${kept}-wal`)), oldChanges);
  // And the list doesn't offer the broken one
  const { stdout } = await refusal(bank.tool('restore', { BANK_DB: old.file }));
  assert.ok(stdout.includes(backup) && !stdout.includes('before-restore'), stdout);
});

attack('one backup a day, the last 14 stay, and nobody deletes the others', async (bank) => {
  const daily = () => bank.tool('night');
  const list = () => (existsSync(join(bank.dir, 'backups')) ? readdirSync(join(bank.dir, 'backups')) : []).sort();
  await daily();
  assert.deepEqual(list(), [], 'an empty bank needs no backup');
  await bank.customer('ali', 1000);
  mkdirSync(join(bank.dir, 'backups'));
  const others = ['bank-2020-01-01_10-00-00-before-v9.db', 'bank-2020-01-02_10-00-00-backup.db', 'my-daily.db'];
  const old = Array.from({ length: 20 }, (_, i) => `bank-2020-02-${String(i + 1).padStart(2, '0')}_10-00-00-daily.db`);
  for (const name of [...others, ...old]) writeFileSync(join(bank.dir, 'backups', name), 'x');
  await daily();
  const after = list();
  await daily();
  assert.deepEqual(list(), after, 'the second one today');
  const [fresh, ...more] = after.filter((name) => !others.includes(name) && !old.includes(name));
  assert.deepEqual(more, []);
  assert.deepEqual(inside(join(bank.dir, 'backups', fresh)), contents(bank.db));
  assert.deepEqual(after, [...others, ...old.slice(-13), fresh].sort());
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

// ---------- Case 53: limits for invented deposits ----------

const DAY_AT_ATM = 10_000_000; // 100 000.00
const DAY_OF_CUSTOMER = 5_000_000; // 50 000.00
const FULL = 'this machine is full, please use another one';
// All deposits so far are moved into the past
const age = (bank, time) => {
  bank.db.exec('DROP TRIGGER IF EXISTS entries_no_update');
  bank.db.prepare("UPDATE entries SET created_date = strftime('%Y-%m-%d %H:%M:%f', 'now', ?)").run(time);
};
const long = (bank) => bank.db.prepare('SELECT user_id, deposits, state FROM investigations JOIN long_investigations ON investigation_id = id ORDER BY id').all().map((row) => ({ ...row }));
const short = (bank) => bank.db.prepare('SELECT user_id, deposits FROM investigations WHERE id NOT IN (SELECT investigation_id FROM long_investigations) ORDER BY id').all().map((row) => ({ ...row }));
const person = async (bank, i, currency) => bank.customer(`person${i}`, 0, currency);
// Fills the machine with 100 000.00 from 20 different customers, like a stolen key would
async function fillMachine(bank, atm = bank.atm.key) {
  for (let i = 0; i < 20; i++) {
    const who = await person(bank, i);
    assert.equal((await bank.cash('deposits', who, MAX_DEPOSIT, `F-${i}`, atm)).status, 201, `deposit ${i}`);
    if (i === 0) fillMachine.first = who;
  }
  return fillMachine.first;
}

attack('one machine takes at most 100 000 in 24 hours, also from many customers and with a stolen key', async (bank) => {
  const first = await fillMachine(bank); // exactly at the limit is allowed
  const late = await bank.customer('late');
  const answer = await bank.cash('deposits', late, 1);
  assert.deepEqual([answer.status, answer.body.error], [400, FULL]);
  assert.equal(bank.total(), DAY_AT_ATM);
  // The first answer of a repeated message still comes, but a new message doesn't
  const again = await bank.cash('deposits', first, MAX_DEPOSIT, 'F-0');
  assert.deepEqual([again.status, again.body.balance, bank.total()], [201, MAX_DEPOSIT, DAY_AT_ATM]);
  // Another currency and another machine are not touched
  const dollars = await bank.customer('dollars', 0, 'USD');
  assert.equal((await bank.cash('deposits', dollars, MAX_DEPOSIT)).status, 201);
  const other = bank.addAtm();
  assert.equal((await bank.cash('deposits', late, 1, 'other-1', other.key)).status, 201);
  // Cash that came out doesn't make room
  await bank.cash('withdrawals', first, 1000, 'W-1');
  await bank.result('W-1', 'paid');
  assert.equal((await bank.cash('deposits', late, 1)).status, 400);
  age(bank, '-23 hours');
  assert.equal((await bank.cash('deposits', late, 1)).status, 400);
  age(bank, '-24 hours');
  assert.equal((await bank.cash('deposits', late, 1)).status, 201);
  assert.equal(bank.errors, '');
});

attack('4 servers at once cannot get one machine above its limit', { servers: 4 }, async (bank) => {
  const people = [];
  for (let i = 0; i < 30; i++) people.push(await person(bank, i));
  const answers = await many(30, (i) => bank.cash('deposits', people[i], MAX_DEPOSIT));
  assert.deepEqual([count(answers, 201), count(answers, 400)], [20, 10]);
  assert.ok(answers.filter((a) => a.status === 400).every((a) => a.body.error === FULL));
  assert.equal(bank.total(), DAY_AT_ATM);
});

attack('at the last free place in a machine, messages that wait at the door get the right answer', async (bank) => {
  const people = [];
  for (let i = 0; i < 21; i++) people.push(await person(bank, i));
  for (let i = 0; i < 19; i++) await bank.cash('deposits', people[i], MAX_DEPOSIT);
  // Another program is writing, so both messages pass the first checks before anything is saved
  const atTheSameTime = async (...messages) => {
    const letGo = bank.holdTheFile();
    const answers = Promise.all(messages.map((message) => message()));
    await new Promise((resolve) => setTimeout(resolve, 500));
    letGo();
    return answers;
  };
  // The same message twice: it was saved once, and the second one is not told that the machine is full
  const same = () => bank.cash('deposits', people[19], MAX_DEPOSIT, 'SAME-1');
  assert.deepEqual((await atTheSameTime(same, same)).map((a) => [a.status, a.body.balance]), [[201, MAX_DEPOSIT], [201, MAX_DEPOSIT]]);
  // Another machine, one place left, two customers: only one of them gets it
  const other = bank.addAtm();
  for (let i = 0; i < 19; i++) await bank.cash('deposits', people[i], MAX_DEPOSIT, undefined, other.key);
  const last = await atTheSameTime(() => bank.cash('deposits', people[19], MAX_DEPOSIT, undefined, other.key), () => bank.cash('deposits', people[20], MAX_DEPOSIT, undefined, other.key));
  assert.deepEqual(last.map((a) => a.status).sort(), [201, 400]);
  assert.equal(bank.total(), 2 * DAY_AT_ATM);
});

attack('50 000 in 24 hours is looked into, also when it comes slowly and in several accounts', async (bank) => {
  const ali = await bank.customer('ali');
  const { accountId } = (await bank.send('POST', '/accounts', { token: ali.token, body: { currency: 'TRY' } })).body;
  const second = { ...ali, accountId };
  for (let i = 0; i < 9; i++) await bank.cash('deposits', i % 2 ? ali : second, MAX_DEPOSIT);
  await bank.cash('deposits', ali, MAX_DEPOSIT - 1);
  assert.deepEqual(long(bank), [], 'one kurus below');
  age(bank, '-23 hours');
  const answer = await bank.cash('deposits', second, 1);
  assert.deepEqual([answer.status, Object.keys(answer.body)], [201, ['balance']], 'the customer was told or stopped');
  assert.deepEqual(long(bank), [{ user_id: ali.userId, deposits: 11, state: 'open' }]);
  assert.match(await bank.tool('investigate'), /11 deposits from 24 hours before it was opened until now: TRY 50000\.00, ATM 1,/);
  const zeynep = await bank.staff();
  const [row] = (await get(bank, '/staff/investigations', zeynep.token)).body;
  assert.deepEqual([row.minutes, row.totals, row.atms, row.deposits], [1440, 'TRY 50000.00', String(bank.atm.id), 11]);
  // What this one added up does not count again, also after it was closed
  await bank.tool('investigate', 'done', String(row.id));
  assert.equal((await bank.cash('deposits', ali, 1)).status, 201);
  assert.equal(long(bank).length, 1);
});

attack('money older than 24 hours and money in another currency do not add up to 50 000', async (bank) => {
  const ali = await bank.customer('ali', DAY_OF_CUSTOMER - 100);
  age(bank, '-24 hours');
  await bank.cash('deposits', ali, 200);
  const { accountId } = (await bank.send('POST', '/accounts', { token: ali.token, body: { currency: 'USD' } })).body;
  for (let i = 0; i < 9; i++) await bank.cash('deposits', { ...ali, accountId }, MAX_DEPOSIT);
  await bank.cash('deposits', ali, MAX_DEPOSIT);
  assert.deepEqual(long(bank), []);
  await bank.cash('deposits', { ...ali, accountId }, MAX_DEPOSIT);
  assert.deepEqual(long(bank).map((row) => row.user_id), [ali.userId], 'dollars have their own 50 000');
});

attack('one deposit can open both kinds of investigation, and they do not hide each other', async (bank) => {
  const ali = await bank.customer('ali');
  // The 20th deposit is also the one that reaches 50 000
  for (let i = 0; i < 19; i++) await bank.cash('deposits', ali, 250_000);
  await bank.cash('deposits', ali, 250_000);
  assert.deepEqual(short(bank), [{ user_id: ali.userId, deposits: 20 }]);
  assert.deepEqual(long(bank).map((row) => row.deposits), [20]);
  await bank.cash('deposits', ali, 1);
  assert.deepEqual([short(bank).length, long(bank).length], [1, 1], 'the next one opens nothing new');

  // The other way round: the slow kind first must not stop the fast one
  const ayse = await bank.customer('ayse');
  const other = bank.addAtm(); // the first machine is half full already
  for (let i = 0; i < 10; i++) await bank.cash('deposits', ayse, MAX_DEPOSIT, undefined, other.key);
  assert.deepEqual(long(bank).map((row) => row.user_id), [ali.userId, ayse.userId]);
  for (let i = 0; i < 10; i++) await bank.cash('deposits', ayse, 1, undefined, other.key);
  assert.deepEqual(short(bank).map((row) => row.user_id), [ali.userId, ayse.userId]);
});

attack('a slow investigation shows the machines of the last 24 hours, and their owner cannot close it', async (bank) => {
  const zeynep = await bank.boss();
  const { atmId, key } = (await newAtm(bank, zeynep)).body;
  const ali = await bank.customer('ali');
  for (let i = 0; i < 5; i++) await bank.cash('deposits', ali, MAX_DEPOSIT, undefined, key);
  age(bank, '-20 hours');
  for (let i = 0; i < 5; i++) await bank.cash('deposits', ali, MAX_DEPOSIT);
  const [row] = (await get(bank, '/staff/investigations', zeynep.token)).body;
  assert.deepEqual([row.minutes, row.mayClose, row.totals], [1440, false, 'TRY 50000.00']);
  assert.deepEqual(row.atms.split(',').map(Number).sort((a, b) => a - b), [bank.atm.id, atmId]);
  assert.equal((await finishCase(bank, zeynep, row.id)).status, 403);
});

// ---------- Case 54: counting the cash in a machine ----------

const countIt = (bank, staff, id, body = {}) => bank.send('POST', `/staff/atms/${id}/count`, { token: staff.token, body: { currency: 'TRY', counted: 0, leftInside: 0, seen: seenOf(bank, id), password: staff.password, ...body } });
const seenOf = (bank, id) => {
  const waiting = bank.db.prepare("SELECT entry_id FROM withdrawals JOIN entries ON entries.id = entry_id WHERE state = 'waiting' AND atm_id = ? ORDER BY entry_id").all(id).map((row) => row.entry_id);
  const lastCount = bank.db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM atm_counts WHERE atm_id = ?').get(id).id;
  return `${lastOf(bank, id)}-${lastCount}${waiting.length === 0 ? '' : `:${waiting}`}`;
};
const lastOf = (bank, id) => bank.db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM entries WHERE atm_id = ?').get(id).id;
// The owner of the bank brings cash: an ATM is only filled from the safe
const intoSafe = (bank, amount, currency = 'TRY') => bank.db.prepare("INSERT INTO safe_moves (currency, kind, amount) VALUES (?, 'own money', ?)").run(currency, amount);
// Every bag is counted into the safe, with nothing missing
const bagsIn = (bank) => bank.db.exec(`INSERT INTO safe_moves (currency, kind, count_id, expected, amount) SELECT currency, 'from ATM', id, counted - left_inside, counted - left_inside
  FROM atm_counts WHERE counted > left_inside AND id NOT IN (SELECT count_id FROM safe_moves WHERE count_id IS NOT NULL)`);
const MEANWHILE = 'somebody used or counted this ATM meanwhile, please look at the last count and count again';
const counts = (bank) => bank.db.prepare('SELECT COUNT(*) AS n FROM atm_counts').get().n;
const atmRow = async (bank, staff, id) => (await get(bank, '/staff/atms', staff.token)).body.find((atm) => atm.id === id);
const found = async (answer) => { const { status, body } = await answer; return status === 201 ? [body.expected, body.counted, body.difference] : [status, body.error]; };

attack('money invented with a key is found as missing, and a jammed lie is found too', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const id = bank.atm.id;
  const thief = await bank.customer('thief');
  const ali = await bank.customer('ali', 100_000); // real cash
  await bank.cash('deposits', thief, 300_000); // only a message, no cash
  // The machine gives the cash out and then says it jammed
  await bank.cash('withdrawals', ali, 20_000, 'W-lie');
  await bank.result('W-lie', 'jammed');
  await bank.cash('withdrawals', ali, 10_000, 'W-ok');
  await bank.result('W-ok', 'paid');
  // In the machine: 1000 real, minus 200 and 100 that came out
  assert.deepEqual(await found(countIt(bank, can, id, { counted: 70_000, leftInside: 50_000 })), [390_000, 70_000, -320_000]);
  const log = bank.db.prepare("SELECT detail FROM staff_log WHERE what = 'ATM counted'").get();
  assert.equal(log.detail, `ATM ${id}, TRY: 700.00 inside, 3200.00 missing, cash taken out for the safe`);
  // The next count starts from what stayed inside
  await bank.cash('deposits', ali, 5000);
  intoSafe(bank, 25_000);
  bagsIn(bank);
  assert.deepEqual(await found(countIt(bank, can, id, { counted: 55_000, leftInside: 80_000 })), [55_000, 55_000, 0]);
  // Somebody filled the machine, and then more was counted than the bank knows of
  assert.deepEqual(await found(countIt(bank, can, id, { counted: 80_100, leftInside: 0 })), [80_000, 80_100, 100]);
  assert.match(bank.db.prepare("SELECT detail FROM staff_log ORDER BY id DESC LIMIT 1").get().detail, /801\.00 inside, 1\.00 too much/);
  const row = await atmRow(bank, can, id);
  assert.deepEqual(row.counts.map((c) => [c.currency, c.staff, c.counted, c.expected, c.difference]), [['TRY', 'Can Demir', 80_100, 80_000, 100]]);
  assert.equal(row.seen, seenOf(bank, id));
  assert.throws(() => bank.db.exec('UPDATE atm_counts SET counted = 1'), /never changed/);
  assert.throws(() => bank.db.exec('DELETE FROM atm_counts'), /never deleted/);
});

attack('every currency and machine is counted for itself, and a closed machine can be counted', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const other = bank.addAtm();
  await bank.customer('ali', 1000);
  const dollars = await bank.customer('dollars', 500, 'USD');
  await bank.cash('deposits', dollars, 70, undefined, other.key);
  assert.deepEqual(await found(countIt(bank, can, bank.atm.id, { currency: 'USD', counted: 500, leftInside: 500 })), [500, 500, 0]);
  assert.deepEqual(await found(countIt(bank, can, bank.atm.id, { counted: 1000, leftInside: 0 })), [1000, 1000, 0]);
  await bank.send('POST', `/staff/atms/${other.id}/close`, { token: can.token });
  assert.deepEqual(await found(countIt(bank, can, other.id, { currency: 'USD', counted: 0, leftInside: 0 })), [70, 0, -70]);
  assert.deepEqual((await atmRow(bank, can, bank.atm.id)).counts.map((c) => c.currency), ['USD', 'TRY']);
});

attack('an ATM asks to be counted: never counted, or not for 7 days', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const id = bank.atm.id;
  const please = async () => (await atmRow(bank, can, id)).pleaseCount;
  assert.equal(await please(), false, 'nothing happened here yet');
  await bank.customer('ali', 1000);
  const dollars = await bank.customer('dollars', 500, 'USD');
  assert.equal(await please(), true);
  await countIt(bank, can, id, { counted: 1000, leftInside: 1000 });
  assert.equal(await please(), true, 'the dollars were not counted');
  await countIt(bank, can, id, { currency: 'USD', counted: 500, leftInside: 0 });
  assert.equal(await please(), false);
  bank.db.exec('DROP TRIGGER atm_counts_no_update');
  const ago = (time) => bank.db.prepare("UPDATE atm_counts SET created_date = strftime('%Y-%m-%d %H:%M:%f', 'now', ?)").run(time);
  ago('-6 days');
  assert.equal(await please(), false);
  ago('-8 days');
  assert.equal(await please(), true);
  // Closed and emptied: nothing left to count
  await bank.send('POST', `/staff/atms/${id}/close`, { token: can.token });
  assert.equal(await please(), true, 'the lira are still inside');
  await countIt(bank, can, id, { counted: 1000, leftInside: 0 });
  ago('-8 days');
  assert.equal(await please(), false);
});

attack('whoever set up an ATM cannot count it, somebody else can', async (bank) => {
  const zeynep = await bank.boss();
  const can = await bank.staff('can', 'Can Demir');
  for (let i = 0; i < 9; i++) bank.addAtm(); // ATM 11 must not be mixed up with ATM 1
  const { atmId } = (await newAtm(bank, zeynep)).body;
  // A boss counts nothing (case 80), but whoever set it up doesn't either after being a boss
  await bank.tool('staff', 'no-boss', 'zeynep');
  const refused = (id) => [403, `you set up this ATM, so somebody else has to count it. On the server: npm run atm count ${id} TRY <counted> <left inside>`];
  assert.deepEqual(await found(countIt(bank, zeynep, atmId)), refused(atmId));
  assert.deepEqual([(await atmRow(bank, zeynep, atmId)).mayCount, (await atmRow(bank, zeynep, 1)).mayCount, (await atmRow(bank, can, atmId)).mayCount], [false, true, true]);
  assert.equal((await countIt(bank, can, atmId)).status, 201);
  // A new key counts like a new machine
  assert.equal((await countIt(bank, zeynep, bank.atm.id)).status, 201);
  await bank.tool('staff', 'boss', 'zeynep');
  assert.equal((await newAtmKey(bank, zeynep, bank.atm.id)).status, 201);
  await bank.tool('staff', 'no-boss', 'zeynep');
  assert.deepEqual(await found(countIt(bank, zeynep, bank.atm.id)), refused(bank.atm.id));
  assert.equal(counts(bank), 2);
  // The command on the server always works, or a bank with one staff member could never count
  assert.match(await bank.tool('atm', 'count', String(atmId), 'TRY', '0', '0'), /nothing missing/);
});

attack('a count needs the own password, a login and good numbers', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const id = bank.atm.id;
  for (const password of [undefined, 'wrong']) assert.equal((await countIt(bank, can, id, { password })).status, 403);
  const again = { ...can, token: (await bank.login('can', can.password)).body.token };
  for (const body of [{ currency: 'GBP' }, { currency: undefined }, { counted: -1 }, { counted: 1.5 }, { counted: '100' }, { counted: undefined },
    { leftInside: -1 }, { leftInside: null }, { leftInside: 9007199254740992 }]) {
    assert.equal((await countIt(bank, again, id, body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await countIt(bank, again, 999)).status, 400);
  assert.equal((await countIt(bank, again, 'abc')).status, 400);
  assert.equal(counts(bank), 0);
  assert.equal(bank.errors, '');
});

attack('cash that moved while somebody was counting is noticed', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const id = bank.atm.id;
  const ali = await bank.customer('ali', 1000);
  const { seen } = await atmRow(bank, can, id);
  await bank.cash('deposits', ali, 500); // while the form is open
  const meanwhile = [409, MEANWHILE];
  assert.deepEqual(await found(countIt(bank, can, id, { seen, counted: 1500 })), meanwhile);
  assert.deepEqual(await found(countIt(bank, can, id, { seen: undefined, counted: 1500 })), meanwhile);
  assert.equal(counts(bank), 0);
  assert.equal((await countIt(bank, can, id, { counted: 1500 })).status, 201);
});

attack('a machine with money on hold cannot be counted until somebody says what happened', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const id = bank.atm.id;
  const ali = await bank.customer('ali', 1000);
  await bank.customer('dollars', 500, 'USD');
  await bank.cash('withdrawals', ali, 400, 'W-1');
  assert.deepEqual(await found(countIt(bank, can, id, { counted: 1000 })), [409, 'first say what happened to the money on hold in this ATM']);
  await assert.rejects(bank.tool('atm', 'count', String(id), 'TRY', '6', '6'), /money on hold/);
  // Dollars and other machines are not waiting
  assert.equal((await countIt(bank, can, id, { currency: 'USD', counted: 500, leftInside: 500 })).status, 201);
  assert.equal((await countIt(bank, can, bank.addAtm().id)).status, 201);
  await bank.result('W-1', 'paid');
  assert.deepEqual(await found(countIt(bank, can, id, { counted: 600 })), [600, 600, 0]);
});

attack('the server command counts exact amounts and says what is missing', async (bank) => {
  const id = bank.atm.id;
  await bank.customer('ali', 190_029);
  assert.match(await bank.tool('atm', 'count', String(id), 'TRY', '1800,29', '0.5'), /expected 1900\.29 TRY, you counted 1800\.29: 100\.00 MISSING/);
  assert.deepEqual({ ...bank.db.prepare('SELECT staff_id, counted, left_inside FROM atm_counts').get() }, { staff_id: null, counted: 180_029, left_inside: 50 });
  assert.match(await bank.tool('atm', 'count', String(id), 'TRY', '0.50', '0'), /nothing missing/);
  for (const words of [['1e3', '0'], ['1.005', '0'], ['-1', '0'], ['1', 'x']]) {
    await assert.rejects(bank.tool('atm', 'count', String(id), 'TRY', ...words), /write the amounts/, words.join(' '));
  }
  assert.equal(counts(bank), 2);
});

// ---------- Case 55: money on hold needs a password ----------

attack('nobody decides about money on hold without the own password', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const can = await bank.staff('can', 'Can Demir');
  await bank.cash('withdrawals', ali, 400, 'W-1');
  const [{ id }] = (await get(bank, '/staff/withdrawals', can.token)).body;
  const decideIt = (result, password) => bank.send('POST', `/staff/withdrawals/${id}`, { token: can.token, body: { result, password } });
  for (const password of [undefined, 'wrong']) assert.equal((await decideIt('jammed', password)).status, 403);
  assert.deepEqual([bank.balance(ali), bank.db.prepare('SELECT state FROM withdrawals').get().state], [600, 'waiting']);
  assert.equal((await decideIt('jammed', can.password)).status, 200);
  assert.equal(bank.balance(ali), 1000);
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

// ---------- Case 57: nobody wins by going around in circles with the exchange rate ----------

const ACROSS = 'the bank must not buy for more than it sold in the last 24 hours, or sell for less than it bought. If the old rate was a typing mistake, stop it and correct it on the server: npm run rate set <USD|EUR> <buy> <sell> <username>';
const oldRates = (bank, time) => {
  bank.db.exec('DROP TRIGGER IF EXISTS exchange_rates_no_update');
  bank.db.prepare("UPDATE exchange_rates SET created_date = datetime('now', ?)").run(time);
};
// Only a boss or the server sets the first rate of a currency
const firstRate = (bank, staff, currency, buy, sell) => bank.tool('rate', 'set', currency, String(buy / 10_000), String(sell / 10_000), staff.username);
// A friend with 10 000 lira and a dollar account, and a rate that was used once
async function circle(bank, buy = 421_000, sell = 429_000) {
  const friend = await bank.customer('friend', 1_000_000);
  const dollars = (await act(bank, friend, '/accounts', { currency: 'USD' })).body.accountId;
  const can = await bank.staff('can', 'Can Demir');
  await firstRate(bank, can, 'USD', buy, sell);
  return { friend, dollars, can };
}
const said = async (answer) => { const { status, body } = await answer; return [status, body.error]; };

attack('the bank sells for at least 1% and at most 5% more than it buys', async (bank) => {
  const can = await bank.boss('can', 'Can Demir');
  const spread = [400, 'the bank must sell for at least 1% and at most 5% more than it buys'];
  for (const [buy, sell] of [[421_000, 421_001], [400_000, 403_999], [400_000, 420_001], [400_000, 400_000]]) assert.deepEqual(await said(newRate(bank, can, 'USD', buy, sell)), spread, `${buy}/${sell}`);
  assert.equal((await newRate(bank, can, 'USD', 400_000, 404_000)).status, 201);
  assert.equal((await newRate(bank, can, 'USD', 400_000, 420_000)).status, 201);
});

attack('a friend of the staff cannot win by waiting for the next rate, not even with a boss', async (bank) => {
  const { friend, dollars, can } = await circle(bank);
  await swap(bank, friend, friend.accountId, dollars, 1_000_000);
  oldRates(bank, '-2 days');
  // Up to what the bank sold for, never above
  assert.deepEqual(await said(newRate(bank, can, 'USD', 505_200, 515_000)), [400, ACROSS]);
  await bank.tool('staff', 'boss', 'can');
  assert.deepEqual(await said(newRate(bank, can, 'USD', 429_001, 437_000)), [400, ACROSS]);
  assert.equal((await newRate(bank, can, 'USD', 429_000, 437_000)).status, 201);
  // Back down the same day: the first rate is still remembered
  assert.deepEqual(await said(newRate(bank, can, 'USD', 415_000, 420_999)), [400, ACROSS]);
  assert.equal((await newRate(bank, can, 'USD', 415_000, 421_000 + 8000)).status, 201);
});

attack('a rate that was set 25 hours ago and replaced a minute ago still counts', async (bank) => {
  const { friend, dollars, can } = await circle(bank);
  await swap(bank, friend, friend.accountId, dollars, 1000);
  await bank.tool('staff', 'boss', 'can');
  oldRates(bank, '-25 hours');
  assert.equal((await newRate(bank, can, 'USD', 429_000, 437_000)).status, 201);
  // 429 000 sell of the old one, which was the rate until a moment ago
  assert.deepEqual(await said(newRate(bank, can, 'USD', 430_000, 438_000)), [400, ACROSS]);
  // A rate that stopped being the rate more than 24 hours ago does not count
  oldRates(bank, '-25 hours');
  assert.equal((await newRate(bank, can, 'USD', 437_000, 445_000)).status, 201);
});

attack('the staff changes a used rate once a day, a second change is for a boss', async (bank) => {
  const { friend, dollars, can } = await circle(bank);
  await swap(bank, friend, friend.accountId, dollars, 1000);
  assert.deepEqual(await said(newRate(bank, can, 'USD', 423_000, 431_000)), [403, 'only a boss can do this, and this bank has none. On the server: npm run staff boss <username>']);
  // The other currency has its own day
  const euros = (await act(bank, friend, '/accounts', { currency: 'EUR' })).body.accountId;
  await firstRate(bank, can, 'EUR', 490_000, 500_000);
  await swap(bank, friend, friend.accountId, euros, 1000, { rateId: rateIdOf(bank, 'EUR') });
  bank.db.exec("DROP TRIGGER exchange_rates_no_update; UPDATE exchange_rates SET created_date = datetime('now', '-25 hours') WHERE currency = 'EUR'");
  assert.equal((await newRate(bank, can, 'EUR', 495_000, 504_000)).status, 201);
  oldRates(bank, '-25 hours');
  assert.equal((await newRate(bank, can, 'USD', 423_000, 431_000)).status, 201);
  assert.match((await newRate(bank, can, 'USD', 424_000, 432_000)).body.error, /only a boss/);
  const zeynep = await bank.boss();
  assert.equal((await newRate(bank, zeynep, 'USD', 424_000, 432_000)).status, 201);
});

attack('thirty random rate changes and exchanges never give the friend more than they started with', async (bank) => {
  const { friend, dollars, can } = await circle(bank);
  await bank.tool('staff', 'boss', 'can');
  await swap(bank, friend, friend.accountId, dollars, 500_000);
  // Always the same "random" numbers, so a failure can be repeated
  let seed = 57;
  const random = (limit) => { seed = (seed * 48_271) % 2_147_483_647; return seed % limit; };
  let changed = 0;
  for (let step = 0; step < 30; step++) {
    const buy = 412_000 + random(18_000);
    changed += (await newRate(bank, can, 'USD', buy, Math.ceil(buy * (1.01 + random(40) / 1000)))).status === 201;
    const [from, to] = bank.balance(friend) > 0 && random(2) ? [friend.accountId, dollars] : [dollars, friend.accountId];
    const amount = bank.balance({ accountId: from });
    if (amount > 100) await swap(bank, friend, from, to, amount);
  }
  const left = bank.balance({ accountId: dollars });
  if (left > 0) await swap(bank, friend, dollars, friend.accountId, left);
  assert.ok(changed > 3, 'this test needs rates that were really changed');
  assert.ok(bank.balance(friend) <= 1_000_000, `the friend ends with ${bank.balance(friend)}`);
  assert.deepEqual(bank.wrongAccounts(), []);
});

// ---------- Case 58: money after an investigation is seen too ----------

const fifty = async (bank, who, atm) => { for (let i = 0; i < 10; i++) assert.equal((await bank.cash('deposits', who, MAX_DEPOSIT, undefined, atm)).status, 201); };
const openOnes = async (bank, staff) => (await get(bank, '/staff/investigations', staff.token)).body;

attack('another 50 000 opens the next investigation, also on the same day', async (bank) => {
  const ali = await bank.customer('ali');
  await fifty(bank, ali);
  assert.equal(long(bank).length, 1);
  await bank.tool('investigate', 'done', '1');
  // 49 999.99 more is not enough, one kurus more is
  for (let i = 0; i < 9; i++) await bank.cash('deposits', ali, MAX_DEPOSIT);
  await bank.cash('deposits', ali, MAX_DEPOSIT - 1);
  assert.equal(long(bank).length, 1);
  await bank.cash('deposits', ali, 1);
  assert.equal(long(bank).length, 2);
  // Also while the earlier one is still open
  const ayse = await bank.customer('ayse');
  const other = bank.addAtm();
  await fifty(bank, ayse, other.key);
  await bank.cash('deposits', ayse, 1, undefined, other.key);
  assert.equal(long(bank).length, 3);
  await fifty(bank, ayse, bank.addAtm().key);
  assert.equal(long(bank).length, 4);
});

attack('an investigation about dollars does not silence the lira, and only the own one counts', async (bank) => {
  const ali = await bank.customer('ali');
  const { accountId } = (await bank.send('POST', '/accounts', { token: ali.token, body: { currency: 'USD' } })).body;
  const ayse = await bank.customer('ayse');
  const other = bank.addAtm();
  for (let i = 0; i < 9; i++) await bank.cash('deposits', ali, MAX_DEPOSIT);
  await fifty(bank, { ...ali, accountId }, other.key);
  assert.equal(long(bank).length, 1);
  // Somebody else's investigation and the one about dollars are not about these lira
  await fifty(bank, ayse, bank.addAtm().key);
  // His 20th deposit opens one of the fast kind, the next one looks at the money again
  await bank.cash('deposits', ali, MAX_DEPOSIT);
  await bank.cash('deposits', ali, 1);
  assert.deepEqual(long(bank).map((row) => row.user_id), [ali.userId, ayse.userId, ali.userId]);
  assert.deepEqual(bank.db.prepare('SELECT currency FROM investigation_sums ORDER BY investigation_id').all().map((row) => row.currency), ['USD', 'TRY', 'TRY']);
});

attack('money invented after the opening is shown, and the one who invented it cannot close the investigation', async (bank) => {
  const zeynep = await bank.boss();
  const ali = await bank.customer('ali');
  await fifty(bank, ali);
  age(bank, '-31 minutes');
  bank.db.exec("UPDATE investigations SET created_date = strftime('%Y-%m-%d %H:%M:%f', 'now', '-31 minutes')");
  const { atmId, key } = (await newAtm(bank, zeynep)).body;
  assert.equal((await openOnes(bank, zeynep))[0].mayClose, true);
  for (let i = 0; i < 9; i++) await bank.cash('deposits', ali, MAX_DEPOSIT, undefined, key);
  const [row] = await openOnes(bank, zeynep);
  assert.deepEqual([row.deposits, row.totals, row.mayClose], [19, 'TRY 95000.00', false]);
  assert.deepEqual(row.atms.split(',').map(Number).sort((a, b) => a - b), [bank.atm.id, atmId]);
  assert.equal((await finishCase(bank, zeynep, row.id)).status, 403);
  // The slow kind looks 24 hours back from its opening, not further
  age(bank, '-25 hours');
  assert.equal((await openOnes(bank, zeynep))[0].totals, null);
});

attack('the fast investigation shows what came later too', async (bank) => {
  const zeynep = await bank.staff();
  const ali = await bank.customer('ali');
  for (let i = 0; i < 20; i++) await bank.cash('deposits', ali, 100);
  age(bank, '-40 minutes');
  bank.db.exec("UPDATE investigations SET created_date = strftime('%Y-%m-%d %H:%M:%f', 'now', '-40 minutes')");
  await bank.cash('deposits', ali, 500);
  const [row] = await openOnes(bank, zeynep);
  assert.deepEqual([row.deposits, row.totals], [21, 'TRY 25.00']);
  // Its rule for opening did not change: 20 in 30 minutes
  assert.equal(short(bank).length, 1);
});

attack('what happened to a withdrawal is never deleted', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  await bank.cash('withdrawals', ali, 400, 'W-1');
  assert.throws(() => bank.db.exec('DELETE FROM withdrawals'), /never deleted/);
});

// ---------- Case 59: counting without holes ----------

const onHold = async (bank, staff) => (await get(bank, '/staff/withdrawals', staff.token)).body;
const decideOn = (bank, staff, id, result) => bank.send('POST', `/staff/withdrawals/${id}`, { token: staff.token, body: { result, password: staff.password } });

attack('whoever set up an ATM cannot decide about its money on hold', async (bank) => {
  const zeynep = await bank.boss();
  const can = await bank.staff('can', 'Can Demir');
  const { atmId, key } = (await newAtm(bank, zeynep)).body;
  const ali = await bank.customer('ali', 1000);
  await bank.cash('withdrawals', ali, 400, 'W-1', key);
  await bank.cash('withdrawals', ali, 100, 'W-2');
  const mine = await onHold(bank, zeynep);
  assert.deepEqual(mine.map((row) => [row.atm_id, row.mayDecide]), [[atmId, false], [bank.atm.id, true]]);
  assert.deepEqual((await onHold(bank, can)).map((row) => row.mayDecide), [true, true]);
  for (const result of ['jammed', 'paid']) assert.deepEqual(await said(decideOn(bank, zeynep, mine[0].id, result)), [403, `you set up this ATM, so somebody else has to decide. On the server: npm run atm paid ${mine[0].id}   or   npm run atm jammed ${mine[0].id}`]);
  assert.equal(bank.balance(ali), 500);
  assert.equal((await decideOn(bank, zeynep, mine[1].id, 'paid')).status, 200);
  // The command on the server always works
  assert.match(await bank.tool('atm', 'jammed', String(mine[0].id)), /money back/);
  assert.equal(bank.balance(ali), 900);
});

attack('whoever said what happened to money on hold cannot count that money', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const eve = await bank.staff('eve', 'Eve Ak');
  const id = bank.atm.id;
  const other = bank.addAtm();
  const friend = await bank.customer('friend', 100_000);
  await bank.customer('dollars', 500, 'USD');
  await bank.cash('withdrawals', friend, 50_000, 'W-1'); // the cash really came out
  const [{ id: withdrawal }] = await onHold(bank, can);
  assert.equal((await decideOn(bank, can, withdrawal, 'jammed')).status, 200);
  const refused = [403, `you decided about money on hold in this ATM, so somebody else has to count it. On the server: npm run atm count ${id} TRY <counted> <left inside>`];
  assert.deepEqual(await found(countIt(bank, can, id, { counted: 100_000, leftInside: 50_000 })), refused);
  assert.deepEqual((await atmRow(bank, can, id)).cantCount, ['TRY']);
  assert.deepEqual([(await atmRow(bank, eve, id)).cantCount, (await atmRow(bank, can, other.id)).cantCount], [[], []]);
  // Other currencies and other machines are free
  assert.equal((await countIt(bank, can, id, { currency: 'USD', counted: 500, leftInside: 500 })).status, 201);
  assert.equal((await countIt(bank, can, other.id)).status, 201);
  assert.deepEqual(await found(countIt(bank, eve, id, { counted: 50_000, leftInside: 50_000 })), [100_000, 50_000, -50_000]);
  // After somebody else counted, the decision is behind that count
  assert.equal((await countIt(bank, can, id, { counted: 50_000, leftInside: 50_000 })).status, 201);
  assert.deepEqual((await atmRow(bank, can, id)).cantCount, []);
});

attack('a withdrawal that was waiting and is finished while somebody counts is noticed', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const id = bank.atm.id;
  const ali = await bank.customer('ali', 100_000);
  await bank.cash('withdrawals', ali, 10_000, 'W-1');
  await bank.cash('withdrawals', ali, 5, 'W-2');
  const { seen } = await atmRow(bank, can, id);
  assert.match(seen, /^\d+-0:\d+,\d+$/);
  await bank.result('W-1', 'paid');
  await bank.result('W-2', 'paid');
  assert.deepEqual(await found(countIt(bank, can, id, { seen, counted: 100_000, leftInside: 100_000 })), [409, MEANWHILE]);
  assert.equal(counts(bank), 0);
});

attack('the first count of a machine says that it was the first, and too much is remembered', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const id = bank.atm.id;
  await bank.customer('ali', 2_000_000); // invented, the machine was filled with 50 000
  const first = (await countIt(bank, can, id, { counted: 5_000_000, leftInside: 5_000_000 })).body;
  assert.deepEqual([first.first, first.difference], [true, 3_000_000]);
  assert.deepEqual((await atmRow(bank, can, id)).counts.map((c) => c.first), [true]);
  assert.equal((await countIt(bank, can, id, { counted: 5_000_000, leftInside: 5_000_000 })).body.first, false);
  assert.deepEqual((await atmRow(bank, can, id)).counts.map((c) => c.first), [false]);
  // Every currency has its own first count
  assert.equal((await countIt(bank, can, id, { currency: 'USD' })).body.first, true);
  assert.match(await bank.tool('atm', 'count', String(bank.addAtm().id), 'TRY', '5', '5'), /5\.00 too much\.\r?\nThis was the first count\. If somebody filled the machine before it, money can still be missing\./);
  assert.doesNotMatch(await bank.tool('atm', 'count', String(bank.addAtm().id), 'TRY', '0', '0'), /first count/);
  assert.doesNotMatch(await bank.tool('atm', 'count', String(id), 'TRY', '50001', '50001'), /first count/);
});

attack('what is taken out or put in at a count is written down', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const id = bank.atm.id;
  const last = () => bank.db.prepare('SELECT detail FROM staff_log ORDER BY id DESC LIMIT 1').get().detail;
  intoSafe(bank, 5_000_000);
  await countIt(bank, can, id, { counted: 0, leftInside: 5_000_000 });
  assert.equal(last(), `ATM ${id}, TRY: 0.00 inside, nothing missing, 50000.00 put in`);
  await countIt(bank, can, id, { counted: 5_000_000, leftInside: 4_950_000 });
  assert.equal(last(), `ATM ${id}, TRY: 50000.00 inside, nothing missing, cash taken out for the safe`);
  bagsIn(bank);
  await countIt(bank, can, id, { counted: 4_950_000, leftInside: 4_950_000 });
  assert.equal(last(), `ATM ${id}, TRY: 49500.00 inside, nothing missing`);
});

// ---------- Case 60: a restore does not wake up what was locked out ----------

const read = (file, sql) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare(sql).all().map((row) => ({ ...row }));
  } finally {
    db.close();
  }
};
const run = (file, sql) => {
  const db = new DatabaseSync(file);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
};
// A folder with a backup of now, and later a "bank of today". What happens in between happens in the real test bank
function restoring(bank, name = 'x') {
  const dir = join(bank.dir, name);
  mkdirSync(join(dir, 'backups'), { recursive: true });
  const file = join(dir, 'bank.db');
  const backup = join(dir, 'backups', 'bank-2026-12-22_10-00-00-daily.db');
  const copyTo = (to) => bank.db.prepare('VACUUM INTO ?').run(to);
  return {
    dir, file, backup,
    then: () => copyTo(backup),
    today: () => {
      for (const end of ['', '-wal', '-shm']) rmSync(file + end, { force: true });
      copyTo(file);
    },
    // Always this backup: after a restore the bank of before is in the list too
    go: (more = {}) => {
      const list = readdirSync(join(dir, 'backups')).filter((name) => name.endsWith('.db')).sort().reverse();
      return bank.tool('restore', String(list.indexOf('bank-2026-12-22_10-00-00-daily.db') + 1), { BANK_DB: file, input: 'yes\n', ...more });
    },
    logged: () => read(file, "SELECT staff_id, detail FROM staff_log WHERE what = 'bank restored'"),
  };
}
const idOf = (bank, username) => bank.db.prepare('SELECT id FROM users WHERE username = ?').get(username).id;

attack('going back to a backup keeps everything that was locked out since then', async (bank) => {
  const zeynep = await bank.boss();
  const can = await bank.boss('can', 'Can Demir');
  await bank.staff('eve', 'Eve Ak');
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 1000);
  await bank.customer('veli');
  const { atmId: stolen } = (await newAtm(bank, zeynep, { place: 'Kizilay' })).body;
  const { atmId: rekeyed, key: oldKey } = (await newAtm(bank, zeynep, { place: 'Ulus' })).body;
  const places = restoring(bank);
  places.then();

  await bank.tool('atm', 'close', String(stolen));
  await newAtmKey(bank, zeynep, rekeyed);
  await bank.tool('staff', 'close', 'can');
  await bank.tool('staff', 'no-boss', 'zeynep');
  await act(bank, ali, `/accounts/${ali.accountId}/freeze`);
  await bank.send('POST', `/staff/users/${ayse.userId}/password`, { token: zeynep.token, body: { password: zeynep.password } });
  await changePassword(bank, ali.token, PASSWORD, NEW_PASSWORD);
  await bank.cash('deposits', ali, 100);
  await bank.cash('deposits', ali, 200);
  places.today();
  const passwordsToday = read(places.file, "SELECT username, password_hash FROM users WHERE username IN ('ali', 'ayse', 'veli') ORDER BY id");

  const said = await places.go();
  assert.match(said, /Closed again: ATM \d \(Kizilay\), staff member can\r?\n/);
  assert.match(said, /No boss any more: zeynep, can\r?\n/);
  assert.match(said, new RegExp(`Frozen again: account ${ali.accountId}\\r?\\n`));
  assert.match(said, /New passwords stay: 2 people\r?\n/);
  assert.match(said, new RegExp(`ATM ${rekeyed} needs a new key`));
  assert.match(said, /2 movements are only in the bank of before\./);
  assert.doesNotMatch(said, /Nothing could be compared/);

  const atms = read(places.file, 'SELECT id, status, key_hash FROM atms');
  assert.deepEqual(atms.map((atm) => atm.status), ['active', 'closed', 'active']);
  // The new key of today did not come along either: nobody has a key for it
  const keys = [createHash('sha256').update(oldKey).digest('hex'), bank.db.prepare('SELECT key_hash FROM atms WHERE id = ?').get(rekeyed).key_hash];
  assert.ok(!keys.includes(atms[2].key_hash), 'an old key still works');
  assert.equal(atms[0].key_hash, createHash('sha256').update(bank.atm.key).digest('hex'), 'an ATM that nothing happened to keeps its key');
  assert.deepEqual(read(places.file, "SELECT username, status FROM users WHERE role = 'staff' ORDER BY id"), [{ username: 'zeynep', status: 'active' }, { username: 'can', status: 'closed' }, { username: 'eve', status: 'active' }]);
  assert.deepEqual(read(places.file, "SELECT username, password_hash FROM users WHERE username IN ('ali', 'ayse', 'veli') ORDER BY id"), passwordsToday);
  // The password from the staff still has to be changed
  assert.deepEqual(read(places.file, 'SELECT user_id, changed FROM password_resets'), [{ user_id: ayse.userId, changed: 0 }]);
  assert.deepEqual(read(places.file, 'SELECT user_id FROM bosses WHERE until IS NULL'), []);
  assert.deepEqual(read(places.file, 'SELECT account_id FROM frozen_accounts'), [{ account_id: ali.accountId }]);
  assert.deepEqual(read(places.file, 'SELECT * FROM sessions'), []);
  assert.deepEqual(places.logged(), [{ staff_id: null, detail: 'bank-2026-12-22_10-00-00-daily.db: 2 movements lost, 5 staff actions lost, 2 closed, 2 new passwords, 1 ATM keys, 2 no boss, 1 frozen' }]);
  assert.match(await bank.tool('check', { BANK_DB: places.file }), /0 wrong/);
});

attack('going back keeps removed companies, stopped orders and lower limits', { orderSeconds: 1 }, async (bank) => {
  const zeynep = await bank.staff('zeynep', 'Zeynep Boss');
  const ali = await bank.customer('ali', 100_000);
  const power = await bank.customer('power');
  const water = await bank.customer('water');
  for (const who of [power, water]) assert.equal((await addCompany(bank, zeynep, who.accountId)).status, 201);
  const monthly = (await order(bank, ali, { receiverId: power.accountId })).body.orderId;
  const stays = (await order(bank, ali, { receiverId: power.accountId })).body.orderId;
  const [stopped, paid] = [(await order(bank, ali, { receiverId: power.accountId, day: undefined, date: localDay(3) })).body.orderId, (await order(bank, ali, { receiverId: power.accountId, day: undefined, date: localDay(3) })).body.orderId];
  const limit = (amount, currency = 'TRY') => act(bank, ali, '/limits', { currency, amount, password: PASSWORD });
  await limit(500);
  await limit(100, 'USD');
  const places = restoring(bank);
  places.then();

  await act(bank, zeynep, `/staff/companies/${power.accountId}/end`);
  for (const id of [monthly, stopped]) assert.equal((await act(bank, ali, `/orders/${id}/stop`)).status, 200);
  // Its day came. Paid is closed too, but there is a payment, and the backup doesn't have it. The other one was stopped, also when its day is over now
  bank.db.prepare("UPDATE standing_orders SET next_date = date('now', 'localtime') WHERE id IN (?, ?)").run(paid, stopped);
  await until(() => bank.db.prepare('SELECT status FROM standing_orders WHERE id = ?').get(paid).status === 'closed');
  assert.equal(bank.db.prepare("SELECT COUNT(*) AS n FROM transfers WHERE request_id LIKE 'order:%'").get().n, 1);
  await limit(300);
  await limit(900, 'USD');
  await limit(50, 'EUR');
  await bank.tool('staff', 'boss', 'zeynep');
  places.today();

  const said = await places.go();
  assert.match(said, new RegExp(`Off the list of companies again: account ${power.accountId}\\r?\\n`));
  assert.match(said, /Stopped payment orders stay stopped: 2\r?\n/);
  assert.match(said, /Lower daily limits stay: 2\r?\n/);
  assert.match(said, /from before the bank had a boss/);
  assert.deepEqual(read(places.file, 'SELECT account_id FROM companies WHERE status = \'active\''), [{ account_id: water.accountId }]);
  assert.deepEqual(read(places.file, "SELECT id FROM standing_orders WHERE status = 'active' ORDER BY id").map((row) => row.id), [stays, paid]);
  assert.deepEqual(read(places.file, 'SELECT currency, amount FROM daily_limits ORDER BY currency'), [{ currency: 'EUR', amount: 50 }, { currency: 'TRY', amount: 300 }, { currency: 'USD', amount: 100 }]);
});

attack('the 20th deposit opens the slow investigation too, not only the short one', async (bank) => {
  const ali = await bank.customer('ali');
  for (let i = 0; i < 9; i++) await bank.cash('deposits', ali, MAX_DEPOSIT);
  age(bank, '-1 hour');
  for (let i = 0; i < 19; i++) await bank.cash('deposits', ali, 100);
  assert.deepEqual([long(bank).length, short(bank).length], [0, 0]);
  await bank.cash('deposits', ali, MAX_DEPOSIT);
  assert.deepEqual([long(bank).length, short(bank).length], [1, 1]);
});

attack('going back only locks, it never opens, unfreezes or gives rights', async (bank) => {
  const zeynep = await bank.boss();
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 1000);
  await bank.tool('atm', 'close', String(bank.atm.id));
  await bank.tool('staff', 'close', 'can');
  await bank.tool('staff', 'no-boss', 'zeynep');
  await act(bank, ali, `/accounts/${ali.accountId}/freeze`);
  const places = restoring(bank);
  places.then();
  // All of it is different today: open, a boss, not frozen
  places.today();
  run(places.file, `UPDATE atms SET status = 'active'; UPDATE users SET status = 'active'; UPDATE bosses SET until = NULL; DELETE FROM frozen_accounts;
    INSERT INTO bosses (user_id) VALUES (${idOf(bank, 'can')})`);
  const said = await places.go();
  assert.doesNotMatch(said, /Closed again|boss|Frozen|New passwords|new key/);
  assert.deepEqual(read(places.file, 'SELECT status FROM atms'), [{ status: 'closed' }]);
  assert.deepEqual(read(places.file, "SELECT status FROM users WHERE username = 'can'"), [{ status: 'closed' }]);
  assert.deepEqual(read(places.file, 'SELECT user_id FROM bosses WHERE until IS NULL'), []);
  assert.equal(read(places.file, 'SELECT * FROM frozen_accounts').length, 1);
});

attack('another bank or an empty one of today says nothing about these people', async (bank) => {
  await bank.staff('can', 'Can Demir');
  const places = restoring(bank);
  places.then();
  await bank.tool('atm', 'close', String(bank.atm.id));
  const warned = /Nothing could be compared with the bank of today\.\r?\nBefore you open the bank, look at the ATMs and the staff/;
  const line = [{ staff_id: null, detail: 'bank-2026-12-22_10-00-00-daily.db: nothing could be compared with the bank of today, look at the ATMs and the staff' }];
  // An empty new bank
  await bank.tool('build-db', { BANK_DB: places.file });
  assert.match(await places.go(), warned);
  assert.deepEqual([places.logged(), read(places.file, 'SELECT * FROM sessions'), read(places.file, 'SELECT status FROM atms')], [line, [], [{ status: 'active' }]]);
  // The same numbers and names, but made at another time: not the same people and machines
  run(places.file, "UPDATE users SET created_date = '2000-01-01', status = 'closed'; UPDATE atms SET status = 'closed'");
  assert.match(await places.go(), warned);
  assert.deepEqual(read(places.file, 'SELECT status FROM users'), [{ status: 'active' }]);
  // No bank at all
  rmSync(places.file);
  assert.match(await places.go(), warned);
  assert.deepEqual(read(places.file, 'SELECT status FROM users'), [{ status: 'active' }]);
});

attack('an ATM with the same number but another place or date is another machine', async (bank) => {
  await bank.staff('can', 'Can Demir');
  bank.addAtm();
  const places = restoring(bank);
  places.then();
  places.today();
  run(places.file, "UPDATE atms SET status = 'closed'; UPDATE atms SET place = 'Elsewhere' WHERE id = 1; UPDATE atms SET created_date = '2000-01-01' WHERE id = 2");
  assert.doesNotMatch(await places.go(), /Closed again|Nothing could be compared/);
  assert.deepEqual(read(places.file, 'SELECT status FROM atms'), [{ status: 'active' }, { status: 'active' }]);
});

attack('a broken bank of today gives a warning, and the restore still works', async (bank) => {
  await bank.staff('can', 'Can Demir');
  const places = restoring(bank);
  places.then();
  writeFileSync(places.file, 'this was a bank once');
  const said = await places.go();
  assert.match(said, /The bank is back to[\s\S]*Nothing could be compared/);
  assert.equal(places.logged().length, 1);
  assert.equal(read(places.file, 'SELECT * FROM users').length, 1);
});

attack('if comparing fails, the backup stays as it was, with the same warning', async (bank) => {
  await bank.staff('can', 'Can Demir');
  const places = restoring(bank);
  places.then();
  // The ATM is closed first, and then the change of the person fails
  run(places.backup, "CREATE TRIGGER no_change BEFORE UPDATE ON users BEGIN SELECT RAISE(ABORT, 'no'); END");
  await bank.tool('atm', 'close', String(bank.atm.id));
  await bank.tool('staff', 'close', 'can');
  places.today();
  const said = await places.go();
  assert.match(said, /The bank is back to[\s\S]*Nothing could be compared[\s\S]*\(no\)/);
  assert.doesNotMatch(said, /Closed again/);
  assert.deepEqual(read(places.file, 'SELECT status FROM atms'), [{ status: 'active' }]);
  assert.match(places.logged()[0].detail, /nothing could be compared/);
});

// The test bank as it is now, but with the tables of an older version
function writeAsVersion(bank, file, version) {
  const db = new DatabaseSync(file);
  db.exec(schemaOf(version));
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare('ATTACH ? AS live').run(bank.file);
  const tables = db.prepare("SELECT name FROM main.sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all();
  for (const { name } of tables) db.exec(`INSERT OR REPLACE INTO main.${name} SELECT * FROM live.${name}`);
  db.exec('DETACH live');
  db.close();
}

for (const [version, older] of [[8, 'backup'], [20, 'backup'], [8, 'today'], [20, 'today']]) {
  attack(`what was locked out stays locked out, also when the ${older} has the tables of version ${version}`, async (bank) => {
    const zeynep = await bank.boss();
    await bank.staff('can', 'Can Demir');
    const ali = await bank.customer('ali', 1000);
    const places = restoring(bank);
    if (older === 'backup') writeAsVersion(bank, places.backup, version);
    else places.then();
    await bank.tool('atm', 'close', String(bank.atm.id));
    await bank.tool('staff', 'close', 'can');
    await bank.tool('staff', 'no-boss', zeynep.username);
    await changePassword(bank, ali.token, PASSWORD, NEW_PASSWORD);
    await act(bank, { token: (await bank.login('ali', NEW_PASSWORD)).body.token }, `/accounts/${ali.accountId}/freeze`);
    if (older === 'today') writeAsVersion(bank, places.file, version);
    else places.today();

    const said = await places.go();
    assert.doesNotMatch(said, /Nothing could be compared/);
    assert.match(said, /Closed again: ATM 1 \(Test\), staff member can/);
    assert.match(said, /New passwords stay: 1 person/);
    assert.deepEqual(read(places.file, 'SELECT status FROM atms'), [{ status: 'closed' }]);
    assert.deepEqual(read(places.file, "SELECT status FROM users WHERE username = 'can'"), [{ status: 'closed' }]);
    assert.equal(read(places.file, "SELECT password_hash FROM users WHERE username = 'ali'")[0].password_hash, bank.db.prepare("SELECT password_hash FROM users WHERE username = 'ali'").get().password_hash);
    // Bosses came with version 16, freezing with version 10
    const newBackup = older === 'today';
    if (newBackup && version >= 16) assert.deepEqual(read(places.file, 'SELECT user_id FROM bosses WHERE until IS NULL'), []);
    if (newBackup) assert.equal(read(places.file, 'SELECT * FROM frozen_accounts').length, version >= 10 ? 1 : 0);
    if (!newBackup && version < 10) assert.match(said, /too old to remember frozen accounts[^\n]*: 1/);
    if (!newBackup && version >= 10) assert.equal(read(places.file, 'SELECT * FROM frozen_accounts').length, 1);
    await bank.tool('upgrade-db', { BANK_DB: places.file });
    assert.match(await bank.tool('check', { BANK_DB: places.file }), /0 wrong/);
  });
}

attack('what was locked out just before the window closed is not forgotten', async (bank) => {
  await bank.staff('can', 'Can Demir');
  const places = restoring(bank);
  places.then();
  await bank.tool('atm', 'close', String(bank.atm.id));
  // Like a window that was closed: the newest changes are only in the -wal file
  for (const end of ['', '-wal']) copyFileSync(bank.file + end, places.file + end);
  assert.ok(statSync(`${places.file}-wal`).size > 0);
  // And what a restore that was cut off left behind is not mixed into the copy
  writeFileSync(`${places.file}-restoring.db-journal`, 'left over');
  assert.match(await places.go(), /Closed again: ATM 1/);
  assert.deepEqual(read(places.file, 'SELECT status FROM atms'), [{ status: 'closed' }]);
  assert.ok(!existsSync(`${places.file}-restoring.db-journal`));
});

// Makes one function of node:fs fail for the files that match, inside a tool we start
function failing(bank, name, pattern) {
  const file = join(bank.dir, `fail-${name}.mjs`);
  writeFileSync(file, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const real = fs.${name};
fs.${name} = (...args) => {
  if (${pattern}.test(String(args[0]))) throw new Error('the disk said no');
  return real(...args);
};
syncBuiltinESMExports();
`);
  return { NODE_OPTIONS: `--import=${pathToFileURL(file).href}` };
}

attack('if the backup cannot take its place, the bank of before goes back to its place', async (bank) => {
  await bank.staff('can', 'Can Demir');
  const places = restoring(bank);
  places.then();
  await bank.customer('ali', 1000);
  places.today();
  const before = readFileSync(places.file);
  const { stderr } = await refusal(places.go(failing(bank, 'renameSync', /-restoring\.db$/)));
  assert.match(stderr, /could not take its place[\s\S]*nothing was changed/);
  assert.deepEqual(readFileSync(places.file), before);
  assert.deepEqual(readdirSync(join(places.dir, 'backups')), ['bank-2026-12-22_10-00-00-daily.db']);
  assert.ok(!existsSync(`${places.file}-restoring.db`));
});

attack('a new bank is never built over the place of a lost one', async (bank) => {
  await bank.customer('ali', 1000);
  const places = restoring(bank);
  places.then();
  const { stderr } = await refusal(bank.tool('build-db', '--if-missing', { BANK_DB: places.file }));
  assert.match(stderr, /there are backups next to it[\s\S]*restore-backup\.bat[\s\S]*reset-db\.bat/);
  assert.ok(!existsSync(places.file));
  assert.match((await refusal(bank.tool('build-db', '--if-missing', { BANK_DB: places.file, TEST_BANK: '1' }))).stderr, /delete the folder db\\test/);
  // reset-db.bat still builds, and so does start.bat where there is no backup
  assert.match(await bank.tool('build-db', { BANK_DB: places.file }), /An empty bank was built/);
  const empty = restoring(bank, 'empty');
  writeFileSync(`${empty.backup}.part`, 'half');
  assert.match(await bank.tool('build-db', '--if-missing', { BANK_DB: empty.file }), /An empty bank was built/);
});

attack('a backup gets its name only when it is complete', async (bank) => {
  await bank.customer('ali', 1000);
  const folder = join(bank.dir, 'backups');
  const list = () => readdirSync(folder).sort();
  // It breaks at the last step: nothing stays
  for (const fail of [failing(bank, 'fsyncSync', /./), failing(bank, 'renameSync', /\.part$/)]) {
    assert.match((await refusal(bank.tool('backup', fail))).stderr, /the disk said no/);
    assert.deepEqual(list(), []);
  }
  // Half a backup from a power cut is not today's backup, and not in the list
  const today = new Date().toLocaleDateString('sv-SE');
  const [old, young] = [`bank-2020-01-01_10-00-00-daily.db.part`, `bank-${today}_00-00-00-daily.db.part`];
  for (const name of [old, young]) writeFileSync(join(folder, name), 'half');
  utimesSync(join(folder, old), new Date(Date.now() - 25 * 3_600_000), new Date(Date.now() - 25 * 3_600_000));
  utimesSync(join(folder, young), new Date(Date.now() - 23 * 3_600_000), new Date(Date.now() - 23 * 3_600_000));
  const { stdout } = await refusal(bank.tool('restore'));
  assert.match(stdout, /^$/);
  assert.match(await bank.tool('night'), /Today's backup/);
  const after = list();
  assert.ok(!after.includes(old), 'an old half backup stays forever');
  assert.ok(after.includes(young));
  assert.deepEqual(after.filter((name) => name.endsWith('.db')).length, 1);
});

attack('the backup is written under another name first', async (bank) => {
  await bank.customer('ali', 1000);
  // If the program dies at the rename, like at a power cut, no file looks like a backup
  const file = join(bank.dir, 'die.mjs');
  writeFileSync(file, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
fs.fsyncSync = () => process.exit(7);
syncBuiltinESMExports();
`);
  await assert.rejects(bank.tool('backup', { NODE_OPTIONS: `--import=${pathToFileURL(file).href}` }));
  const names = readdirSync(join(bank.dir, 'backups'));
  assert.deepEqual(names.map((name) => name.endsWith('.db.part')), [true]);
});

const resetBy = (bank, staff, userId) => bank.send('POST', `/staff/users/${userId}/password`, { token: staff.token, body: { password: staff.password } });

attack('a password from somebody the backup does not know is not kept, and the old one stays locked out', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const places = restoring(bank);
  places.then();
  const newcomer = await bank.staff('yeni', 'Yeni Kisi');
  assert.equal((await resetBy(bank, newcomer, ali.userId)).status, 201);
  await bank.tool('atm', 'close', String(bank.atm.id));
  places.today();
  const said = await places.go();
  assert.match(said, /Closed again: ATM 1/);
  assert.match(said, /Needs a new password from the staff[^\n]*: ali/);
  const hash = read(places.file, "SELECT password_hash FROM users WHERE username = 'ali'")[0].password_hash;
  const [before, now] = [read(places.backup, "SELECT password_hash FROM users WHERE username = 'ali'")[0].password_hash, bank.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(ali.userId).password_hash];
  assert.match(hash, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
  assert.ok(hash !== before && hash !== now, 'a password of before still fits');
  assert.match(await bank.tool('check', { BANK_DB: places.file }), /0 wrong/);
});

attack('an own password chosen after the backup does not run out because of an old row', async (bank) => {
  const zeynep = await bank.staff();
  const ali = await bank.customer('ali', 1000);
  const given = (await resetBy(bank, zeynep, ali.userId)).body.password;
  const places = restoring(bank);
  places.then();
  const { token } = (await bank.login('ali', given)).body;
  assert.equal((await changePassword(bank, token, given, NEW_PASSWORD)).status, 200);
  places.today();
  await places.go();
  assert.deepEqual(read(places.file, 'SELECT changed FROM password_resets'), [{ changed: 1 }]);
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

// ---------- Case 62: the ATM page can ask about a lost deposit ----------

const wasCounted = (bank, who, requestId, atm = bank.atm.id) => bank.send('GET', `/deposits/${requestId}?atm=${atm}`, { token: who?.token });

attack('the customer can ask if a deposit was counted, also when the ATM got another key or was closed', async (bank) => {
  const ali = await bank.customer('ali', 0);
  await bank.cash('deposits', ali, 500, 'D-1');
  run(bank.file, `UPDATE atms SET status = 'closed' WHERE id = ${bank.atm.id}`);
  assert.deepEqual((await wasCounted(bank, ali, 'D-1')).body, { counted: true });
  assert.deepEqual((await wasCounted(bank, ali, 'D-2')).body, { counted: false });
  assert.deepEqual((await wasCounted(bank, ali, 'D-1', bank.addAtm().id)).body, { counted: false });
});

attack('nobody learns about the deposits of others', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 0);
  await bank.cash('deposits', ali, 500, 'D-1');
  await bank.cash('withdrawals', ali, 500, 'W-1');
  assert.deepEqual((await wasCounted(bank, ayse, 'D-1')).body, { counted: false });
  assert.deepEqual((await wasCounted(bank, ali, 'W-1')).body, { counted: false }, 'a withdrawal is not a deposit');
  assert.equal((await wasCounted(bank, undefined, 'D-1')).status, 401);
  assert.equal((await wasCounted(bank, await bank.staff(), 'D-1')).status, 403);
  assert.equal((await wasCounted(bank, ali, 'x'.repeat(65))).status, 400);
  assert.equal((await wasCounted(bank, ali, 'D-1', 'abc')).status, 400);
  assert.equal(bank.errors, '');
});

attack('the ATM page never forgets an unfinished deposit when the computer stops being an ATM', async () => {
  const stored = new Map();
  globalThis.localStorage = { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, String(value)), removeItem: (key) => stored.delete(key) };
  try {
    const { openDeposits, thisAtm } = await import(pathToFileURL(join(root, 'web', 'api.js')).href);
    thisAtm.save({ key: 'k', id: '1', place: 'here' });
    openDeposits.add({ atmId: '1', accountId: 1, amount: 5, requestId: 'D-1' });
    thisAtm.forget();
    assert.equal(thisAtm.get(), null);
    assert.equal(openDeposits.all().length, 1);
  } finally {
    delete globalThis.localStorage;
  }
});

attack('a typing mistake made before anybody used a rate does not count afterwards', async (bank) => {
  const { friend, dollars, can } = await circle(bank, 42_000, 43_000); // 4.20 instead of 42.00
  await bank.tool('staff', 'boss', 'can');
  assert.equal((await newRate(bank, can, 'USD', 421_000, 429_000)).status, 201);
  await swap(bank, friend, friend.accountId, dollars, 1000);
  assert.equal((await newRate(bank, can, 'USD', 425_000, 433_000)).status, 201);
});

// ---------- Case 63: the first rate, stopping a wrong one, correcting it ----------

const stopRate = (bank, staff, currency = 'USD') => bank.send('POST', '/staff/exchange-rates/stop', { token: staff.token, body: { currency } });

attack('the first rate of a currency needs a real boss, also in a bank without one', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const friend = await bank.customer('friend', 100_000);
  const euros = (await act(bank, friend, '/accounts', { currency: 'EUR' })).body.accountId;
  // 1 kurus for a euro: 1000 lira would become 99 009 euros
  assert.deepEqual(await said(newRate(bank, can, 'EUR', 100, 101)), [403, 'only a boss can do this, and this bank has none. On the server: npm run staff boss <username>']);
  const zeynep = await bank.boss();
  assert.deepEqual(await said(newRate(bank, can, 'EUR', 495_000, 504_000)), [403, 'only a boss can do this']);
  assert.equal((await newRate(bank, zeynep, 'EUR', 495_000, 504_000)).status, 201);
  // Nobody used it: still nothing to compare with, so still not for everybody
  assert.equal((await newRate(bank, can, 'EUR', 100, 101)).status, 403);
  await swap(bank, friend, friend.accountId, euros, 1000, { rateId: rateIdOf(bank, 'EUR') });
  oldRates(bank, '-25 hours');
  assert.equal((await newRate(bank, can, 'EUR', 496_000, 505_000)).status, 201);
  // The other currency is still a first one
  assert.equal((await newRate(bank, can, 'USD', 421_000, 429_000)).status, 403);
});

attack('the whole staff can stop a wrong rate at once, and only a boss opens it again', { servers: 4 }, async (bank) => {
  const { friend, dollars, can } = await circle(bank, 42_100, 44_200); // 4.21 instead of 42.10
  assert.equal((await swap(bank, friend, friend.accountId, dollars, 1000)).status, 201);
  assert.equal(count(await many(4, () => stopRate(bank, can)), 200), 4);
  const stopped = [409, 'the bank has stopped exchanging this currency for now, please try again later'];
  assert.deepEqual(await said(swap(bank, friend, friend.accountId, dollars, 1000)), stopped);
  assert.deepEqual(await said(swap(bank, friend, dollars, friend.accountId, 10)), stopped);
  assert.deepEqual((await get(bank, '/exchange-rates', friend.token)).body.map((rate) => rate.stopped), [true]);
  assert.equal(bank.db.prepare("SELECT COUNT(*) AS n FROM staff_log WHERE what = 'exchange stopped' AND detail = 'USD: buy 4.2100, sell 4.4200'").get().n, 1);

  oldRates(bank, '-25 hours');
  assert.match((await newRate(bank, can, 'USD', 42_100, 44_200)).body.error, /only a boss/);
  assert.throws(() => bank.db.exec('DELETE FROM exchange_stops'), /never deleted/);
  assert.throws(() => bank.db.exec("UPDATE exchange_stops SET created_date = ''"), /never changed/);
  for (const currency of ['TRY', null, 5, {}]) assert.equal((await stopRate(bank, can, currency)).status, 400);
  assert.deepEqual(await said(stopRate(bank, can, 'EUR')), [400, 'the bank has no rate for this currency yet']);
  assert.equal((await stopRate(bank, friend)).status, 403);
  const zeynep = await bank.boss();
  assert.equal((await newRate(bank, zeynep, 'USD', 42_100, 44_200)).status, 201);
  assert.equal((await swap(bank, friend, friend.accountId, dollars, 1000)).status, 201);
  assert.equal(bank.errors, '');
});

attack('a typing mistake that was used is corrected on the server in one step', async (bank) => {
  const { friend, dollars, can } = await circle(bank, 42_100, 44_200);
  await swap(bank, friend, friend.accountId, dollars, 1000);
  const rate = (...words) => bank.tool('rate', ...words);
  assert.match(await rate(), /USD: buy 4\.2100, sell 4\.4200, since/);
  assert.match(await rate('stop', 'USD'), /Nobody can exchange USD/);
  assert.match(await rate(), /STOPPED/);
  for (const words of [['set', 'USD', '42.10', '42,90', 'nobody'], ['set', 'USD', '42.10', '42.90', 'friend'], ['set', 'USD', '42.10', '50', 'can'], ['set', 'USD', 'x', '42.90', 'can'], ['set', 'TRY', '42.10', '42.90', 'can'], ['stop', 'EUR'], ['set', 'USD', '42.10', '42.90']]) {
    assert.match((await refusal(rate(...words))).stderr, /Refused, nothing was changed|Use: npm run rate/, words.join(' '));
  }
  const answer = await rate('set', 'USD', '42.10', '42,9', 'can');
  assert.match(answer, /buy 42\.1000, sell 42\.9000[\s\S]*friend, 10\.00 TRY became 2\.26 USD[\s\S]*1 exchange at the rate of before/);
  assert.equal((await swap(bank, friend, friend.accountId, dollars, 100_000)).body.received, 2331);
  assert.equal(bank.db.prepare('SELECT staff_id, detail FROM staff_log ORDER BY id DESC LIMIT 1').get().detail, 'USD: buy 42.1000, sell 42.9000, decided by can');
  assert.deepEqual(bank.wrongAccounts(), []);
});

// ---------- Case 64: one staff member can't lend to themselves ----------

// Asked by a customer who joined just for this
const wantsLoan = async (bank, name, amount) => (await askLoan(bank, await bank.customer(name), { amount, months: 12 })).body.loanId;
const TOO_MUCH = 'only a boss can do this, and this bank has none. On the server: npm run staff boss <username>';

attack('many small loans to invented customers count together, for 30 days', { servers: 4 }, async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const [first, second, third, fourth] = [await wantsLoan(bank, 'fake1', 1_500_000), await wantsLoan(bank, 'fake2', 1_000_000), await wantsLoan(bank, 'fake3', 100_000), await wantsLoan(bank, 'fake4', 100_000)];
  // Exactly 25 000 together is fine, one more loan is not
  assert.equal((await decide(bank, can, first)).status, 200);
  assert.equal((await decide(bank, can, second)).status, 200);
  const shown = async (staff) => (await get(bank, '/staff/loans', staff.token)).body.filter((loan) => loan.state === 'waiting').map((loan) => loan.mayLend);
  assert.deepEqual(await shown(can), [false, false]);
  assert.deepEqual(await said(decide(bank, can, third)), [403, TOO_MUCH]);
  assert.equal((await decide(bank, can, third, false)).status, 200, 'saying no is always allowed');
  // Somebody else has their own 25 000
  const eve = await bank.staff('eve', 'Eve Ak');
  assert.deepEqual(await shown(eve), [true]);
  // Paid back early doesn't make room for the next one
  bank.db.prepare("UPDATE loans SET state = 'paid', remaining = 0 WHERE id = ?").run(first);
  assert.equal((await decide(bank, can, fourth)).status, 403);
  bank.db.exec("UPDATE loans SET decided_date = datetime('now', '-29 days') WHERE state IN ('active', 'paid')");
  assert.equal((await decide(bank, can, fourth)).status, 403);
  bank.db.exec("UPDATE loans SET decided_date = datetime('now', '-31 days') WHERE state IN ('active', 'paid')");
  assert.equal((await decide(bank, can, fourth)).status, 200);
});

attack('six yeses at the same moment are not more than one after the other', { servers: 4 }, async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const ids = [];
  for (let i = 0; i < 6; i++) ids.push(await wantsLoan(bank, `fake${i}`, 1_000_000));
  assert.equal(count(await Promise.all(ids.map((id) => decide(bank, can, id))), 200), 2);
  assert.equal(bank.total(), 2_000_000);
});

attack('above 25 000 needs a real boss, also in a bank that never had one', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const big = await wantsLoan(bank, 'ali', 2_500_001);
  assert.deepEqual(await said(decide(bank, can, big)), [403, TOO_MUCH]);
  await bank.tool('staff', 'boss', 'can');
  assert.equal((await decide(bank, can, big)).status, 200);
  assert.equal((await decide(bank, can, await wantsLoan(bank, 'veli', 10_000_000))).status, 200, 'a boss has no sum');
});

attack('whoever gave a customer a new password cannot lend them money for 30 days', async (bank) => {
  const can = await bank.boss('can', 'Can Demir');
  const ali = await bank.customer('ali');
  const { password } = (await giveNew(bank, can, ali.userId)).body;
  ali.token = (await bank.login('ali', password)).body.token;
  await changePassword(bank, ali.token, password, NEW_PASSWORD);
  bank.db.exec("UPDATE password_resets SET created_date = datetime('now', '-29 days')");
  const { loanId } = (await askLoan(bank, ali, { password: NEW_PASSWORD })).body;
  const row = async (staff) => (await get(bank, '/staff/loans', staff.token)).body[0].gavePassword;
  // Nobody else works here: they may, or this bank could never lend him anything
  assert.equal(await row(can), false);
  const eve = await bank.staff('eve', 'Eve Ak');
  assert.deepEqual([await row(can), await row(eve)], [true, false]);
  // Eve may say yes, so she has to see it
  const [shown] = (await get(bank, '/staff/loans', eve.token)).body;
  assert.deepEqual([shown.passwordFrom, shown.passwordDate], ['Can Demir', bank.db.prepare('SELECT created_date FROM password_resets').get().created_date]);
  assert.deepEqual(await said(decide(bank, can, loanId)), [403, 'you gave this customer a new password in the last 30 days, so somebody else has to say yes']);
  assert.equal(bank.balance(ali), 0);
  // Somebody who left doesn't count as somebody else
  await bank.tool('staff', 'close', 'eve');
  assert.equal(await row(can), false);
  await bank.staff('eda', 'Eda Ak');
  assert.equal((await decide(bank, can, loanId)).status, 403);
  bank.db.exec("UPDATE password_resets SET created_date = datetime('now', '-31 days')");
  assert.equal('passwordFrom' in (await get(bank, '/staff/loans', can.token)).body[0], false);
  assert.equal((await decide(bank, can, loanId)).status, 200);
});

// ---------- Case 65: the same work twice, and money that came in while somebody looked ----------

attack('two people who count the same cash save it once, also at the same moment', { servers: 4 }, async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const eve = await bank.staff('eve', 'Eve Ak');
  await bank.customer('ali', 190_000);
  const id = bank.atm.id;
  const { seen } = await atmRow(bank, can, id);
  const counting = [can, eve, can, eve].map((who) => found(countIt(bank, who, id, { seen, counted: 190_000, leftInside: 50_000 })));
  const answers = (await Promise.all(counting)).sort((a, b) => a.length - b.length);
  assert.deepEqual(answers, [[409, MEANWHILE], [409, MEANWHILE], [409, MEANWHILE], [190_000, 190_000, 0]]);
  assert.equal(counts(bank), 1);
  // Another machine's count changes nothing here, and a new look is fine
  const other = bank.addAtm();
  const now = (await atmRow(bank, eve, id)).seen;
  assert.equal((await countIt(bank, can, other.id)).status, 201);
  bagsIn(bank);
  assert.deepEqual(await found(countIt(bank, eve, id, { seen: now, counted: 50_000, leftInside: 50_000 })), [50_000, 50_000, 0]);
});

attack('an investigation is not closed over money that came in after the look', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali');
  const ayse = await bank.customer('ayse');
  for (let i = 0; i < 20; i++) await bank.cash('deposits', ali, 100);
  const [{ id, seen }] = await openOnes(bank, can);
  await bank.cash('deposits', ali, 400_000);
  const again = [409, 'more money came in meanwhile, please look at it again'];
  assert.deepEqual(await said(finishCase(bank, can, id, seen)), again);
  assert.deepEqual(await said(finishCase(bank, can, id, 'x')), again);
  assert.deepEqual(await said(bank.send('POST', `/staff/investigations/${id}/done`, { token: can.token, body: {} })), again);
  assert.equal((await openOnes(bank, can)).length, 1);
  assert.equal(bank.db.prepare("SELECT COUNT(*) AS n FROM staff_log WHERE what = 'investigation closed'").get().n, 0);
  // Somebody else's deposit and his own withdrawal are not new money of his
  const [{ seen: fresh }] = await openOnes(bank, can);
  await bank.cash('deposits', ayse, 100);
  await bank.cash('withdrawals', ali, 100);
  assert.equal((await finishCase(bank, can, id, fresh)).status, 200);
});

// ---------- Case 66: going back after a power cut ----------

const PASSWORD_ROWS = 'SELECT user_id, staff_id, changed FROM password_resets ORDER BY id';
// Another bank file in the same folder of backups
const backupNamed = (bank, places, name) => bank.db.prepare('VACUUM INTO ?').run(join(places.dir, 'backups', name));

attack('a restore that was cut off by a power cut is finished with everything that was locked out', async (bank) => {
  await bank.staff('can', 'Can Demir');
  const places = restoring(bank);
  backupNamed(bank, places, 'bank-2026-12-21_10-00-00-before-restore.db'); // older than the chosen one: it says nothing about today
  places.then();
  await bank.customer('ali', 1000);
  await bank.tool('atm', 'close', String(bank.atm.id));
  await bank.tool('staff', 'close', 'can');
  // The bank of today was moved away, and then the power was gone: no bank.db
  const moved = 'bank-2026-12-23_10-00-00-before-restore.db';
  backupNamed(bank, places, moved);
  writeFileSync(join(places.dir, 'backups', 'bank-2026-12-23_11-00-00-before-restore.db'), 'broken'); // a broken one is passed over
  const said = await places.go();
  assert.match(said, new RegExp(`There was no good bank of today\\. The newest backup was used to see who is locked out: ${moved}`));
  assert.match(said, /Closed again: ATM 1 \(Test\), staff member can/);
  assert.match(said, new RegExp(`1 movement is only in ${moved}`));
  assert.match(said, /may be back: look at the ATMs and the staff before you open the bank/);
  assert.doesNotMatch(said, /Nothing could be compared|bank of before/);
  assert.deepEqual(read(places.file, 'SELECT status FROM atms'), [{ status: 'closed' }]);
  assert.deepEqual(places.logged().map((row) => row.detail)[0], `bank-2026-12-22_10-00-00-daily.db: compared with ${moved}, not with the bank of today`);
});

attack('a broken bank of today is replaced with what a newer backup knows, and an older one is never asked', async (bank) => {
  await bank.staff('can', 'Can Demir');
  const places = restoring(bank);
  places.then();
  await bank.tool('staff', 'close', 'can');
  backupNamed(bank, places, 'bank-2026-12-21_23-59-59-daily.db');
  writeFileSync(places.file, 'this was a bank once');
  // Only an older one: nothing is taken from it
  assert.match(await places.go(), /Nothing could be compared/);
  assert.deepEqual(read(places.file, 'SELECT status FROM users'), [{ status: 'active' }]);
  backupNamed(bank, places, 'bank-2026-12-22_10-00-01-backup.db');
  writeFileSync(places.file, 'this was a bank once');
  assert.match(await places.go(), /used to see who is locked out: bank-2026-12-22_10-00-01-backup\.db[\s\S]*Closed again: staff member can/);
  // A good bank of today is always asked first
  bank.db.prepare("UPDATE users SET status = 'active'").run();
  places.today();
  assert.doesNotMatch(await places.go(), /Closed again|newest backup was used/);
});

attack('who gave a customer a new password is not forgotten when the bank goes back', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const eve = await bank.staff('eve', 'Eve Ak');
  const people = [];
  for (const name of ['ali', 'ayse', 'veli']) people.push(await bank.customer(name));
  const [ali, ayse, veli] = people;
  const places = restoring(bank);
  places.then();
  for (const who of people) {
    const { password } = (await resetBy(bank, can, who.userId)).body;
    const { token } = (await bank.login(who.username, password)).body;
    assert.equal((await changePassword(bank, token, password, NEW_PASSWORD)).status, 200);
  }
  bank.db.prepare("UPDATE password_resets SET created_date = datetime('now', '-29 days') WHERE user_id = ?").run(ayse.userId);
  bank.db.prepare("UPDATE password_resets SET created_date = datetime('now', '-31 days') WHERE user_id = ?").run(veli.userId);
  places.today();
  const said = await places.go();
  assert.match(said, /New passwords stay: 3 people/);
  assert.doesNotMatch(said, /Needs a new password/);
  const row = (who) => ({ user_id: who.userId, staff_id: idOf(bank, 'can'), changed: 1 });
  assert.deepEqual(read(places.file, PASSWORD_ROWS), [row(ali), row(ayse)]);
  // Twice is not two rows
  await places.go();
  assert.deepEqual(read(places.file, PASSWORD_ROWS), [row(ali), row(ayse)]);
  assert.ok(eve.token);
});

attack('a new password from somebody the backup does not know: careful for 24 hours, then it stays', async (bank) => {
  const ali = await bank.customer('ali');
  const ayse = await bank.customer('ayse');
  const places = restoring(bank);
  places.then();
  const yeni = await bank.staff('yeni', 'Yeni Kisi');
  for (const who of [ali, ayse]) {
    const { password } = (await resetBy(bank, yeni, who.userId)).body;
    await changePassword(bank, (await bank.login(who.username, password)).body.token, password, NEW_PASSWORD);
  }
  bank.db.prepare("UPDATE password_resets SET created_date = datetime('now', '-25 hours') WHERE user_id = ?").run(ayse.userId);
  places.today();
  assert.match(await places.go(), /Needs a new password from the staff[^\n]*: ali\r?\n/);
  assert.deepEqual(read(places.file, PASSWORD_ROWS), []);
  const hash = (file, name) => read(file, `SELECT password_hash FROM users WHERE username = '${name}'`)[0].password_hash;
  assert.deepEqual([hash(places.file, 'ali') === hash(bank.file, 'ali'), hash(places.file, 'ayse') === hash(bank.file, 'ayse')], [false, true]);
});

attack('nobody exchanges with the old rate of a backup', async (bank) => {
  const zeynep = await bank.boss();
  await bank.tool('rate', 'set', 'USD', '42', '43', 'zeynep');
  await bank.tool('rate', 'set', 'EUR', '49', '50', 'zeynep');
  const places = restoring(bank);
  places.then();
  const stops = () => read(places.file, 'SELECT currency, exchange_stops.staff_id FROM exchange_stops JOIN exchange_rates ON exchange_rates.id = rate_id');
  // The same rates today: nothing to do
  places.today();
  assert.doesNotMatch(await places.go(), /Exchanging|old rate/);
  assert.deepEqual(stops(), []);
  // A new dollar rate, and the euro was stopped
  await bank.tool('rate', 'set', 'USD', '43', '44', 'zeynep');
  assert.equal((await bank.send('POST', '/staff/exchange-rates/stop', { token: zeynep.token, body: { currency: 'EUR' } })).status, 200);
  places.today();
  const said = await places.go();
  for (const currency of ['USD', 'EUR']) assert.match(said, new RegExp(`Exchanging ${currency} is stopped[^\\n]*npm run rate set ${currency}`));
  assert.deepEqual(stops(), [{ currency: 'USD', staff_id: null }, { currency: 'EUR', staff_id: null }]);
  // The bank of today is now the restored one, with the same rates, but they are stopped there: they stay stopped
  await places.go();
  assert.equal(stops().length, 2);
  assert.match(await bank.tool('check', { BANK_DB: places.file }), /0 wrong/);
});

attack('a backup without the table for stopped rates gets a warning', async (bank) => {
  await bank.boss();
  await bank.tool('rate', 'set', 'USD', '42', '43', 'zeynep');
  const places = restoring(bank);
  writeAsVersion(bank, places.backup, 21);
  await bank.tool('rate', 'stop', 'USD');
  places.today();
  const said = await places.go();
  assert.match(said, /The backup has an old rate for USD\. Set the new one before somebody uses it/);
  assert.doesNotMatch(said, /Nothing could be compared/);
});

attack('a damaged bank says what to do, in every program that opens it first', async (bank) => {
  const file = join(bank.dir, 'damaged.db');
  const words = /^The bank is damaged\. Nothing was changed\. Go back to a backup: double-click db\\restore-backup\.bat/m;
  const half = Buffer.from(readFileSync(bank.file));
  half.fill(7, 4096); // the first page is good: the version can be read, the tables can't
  for (const [content, setupKnows] of [['this was a bank once '.repeat(500), true], ['', true], [half, false]]) {
    writeFileSync(file, content);
    if (content !== '') {
      const backup = await refusal(bank.tool('night', { BANK_DB: file, TEST_BANK: '' }));
      assert.match(backup.stderr, words);
      assert.equal(backup.code, 2); // start.ps1 stops at 2
    }
    if (content !== half) assert.match((await refusal(bank.tool('upgrade-db', { BANK_DB: file, TEST_BANK: '' }))).stderr, words);
    if (setupKnows) assert.match((await refusal(bank.tool('check-setup', { BANK_DB: file, TEST_BANK: '' }))).stdout, /can not be read\r?\n\s+-> The bank is damaged/);
    assert.deepEqual(readFileSync(file), Buffer.from(content), 'the damaged bank was changed');
  }
  writeFileSync(file, 'this was a bank once '.repeat(500));
  const server = await refusal(bank.tool('check', { BANK_DB: file, TEST_BANK: '1' }));
  assert.match(server.stderr, /The test bank is damaged[\s\S]*db\\test/);
});

// ---------- Case 67: one staff member alone is told what to type ----------

attack('a bank with one staff member can finish everything with the commands the messages name', async (bank) => {
  const zeynep = await bank.boss();
  const { atmId, key } = (await newAtm(bank, zeynep)).body;
  const ali = await bank.customer('ali');
  for (let i = 0; i < 20; i++) await bank.cash('deposits', ali, 1000, undefined, key);
  await bank.cash('withdrawals', ali, 5000, 'W-1', key);
  // What the message says, with numbers in the places of <...>
  const type = async (answer, ...amounts) => {
    const { status, body } = await answer;
    assert.equal(status, 403);
    const words = body.error.match(/On the server: npm run (.*?)(?: {3}or {3}|$)/)[1].replace(/<[^>]+>/g, () => amounts.shift()).split(' ');
    return bank.tool(...words);
  };
  const [{ id: withdrawal }] = await onHold(bank, zeynep);
  assert.match(await type(decideOn(bank, zeynep, withdrawal, 'paid')), /the cash came out/);
  const [{ id: open }] = await openOnes(bank, zeynep);
  assert.match(await type(finishCase(bank, zeynep, open)), /is closed/);
  assert.match(await type(countIt(bank, zeynep, atmId), '150', '100'), /nothing missing/);
  assert.deepEqual([await onHold(bank, zeynep), await openOnes(bank, zeynep), counts(bank)], [[], [], 1]);
});

// ---------- Case 68: the check also looks at exchanges and withdrawals, at one moment ----------

attack('the check finds an exchange that does not fit its rate', async (bank) => {
  const { friend, dollars, can } = await circle(bank);
  assert.equal((await swap(bank, friend, friend.accountId, dollars, 100_000)).status, 201);
  assert.equal((await swap(bank, friend, dollars, friend.accountId, 777)).status, 201);
  const check = async () => (await get(bank, '/staff/check', can.token)).body.wrong;
  assert.deepEqual(await check(), []);
  // Behind the bank's back: one cent more, in the log and the balance, so every sum still adds up
  bank.db.exec('DROP TRIGGER exchanges_no_update');
  const first = bank.db.prepare('SELECT * FROM exchanges ORDER BY id LIMIT 1').get();
  const right = Math.floor(100_000 * 10_000 / 429_000);
  assert.equal(first.to_amount, right);
  bank.db.exec(`UPDATE exchanges SET to_amount = to_amount + 1, to_balance_after = to_balance_after + 1 WHERE id = ${first.id}`);
  bank.db.exec(`UPDATE accounts SET balance = balance + 1 WHERE id = ${dollars}`);
  assert.deepEqual(await check(), [`exchange ${first.id}: the customer got ${right + 1}, but its rate gives ${right}`]);
  assert.match((await refusal(bank.tool('check'))).stdout, /its rate gives[\s\S]*1 wrong/);
  bank.db.exec(`UPDATE exchanges SET to_amount = to_amount - 1, to_balance_after = to_balance_after - 1 WHERE id = ${first.id}`);
  bank.db.exec(`UPDATE accounts SET balance = balance - 1 WHERE id = ${dollars}`);
  // The rate of another currency
  await firstRate(bank, can, 'EUR', 421_000, 429_000);
  bank.db.exec(`UPDATE exchanges SET rate_id = (SELECT MAX(id) FROM exchange_rates) WHERE id = ${first.id}`);
  assert.deepEqual(await check(), [`exchange ${first.id}: TRY to USD, but its rate is for EUR`]);
});

attack('the check finds a jammed withdrawal whose money never came back, and one that came back too often', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 1000);
  for (const [receipt, result] of [['W-paid', 'paid'], ['W-jam', 'jammed'], ['W-wait', undefined]]) {
    await bank.cash('withdrawals', ali, 100, receipt);
    if (result !== undefined) await bank.result(receipt, result);
  }
  const check = async () => (await get(bank, '/staff/check', can.token)).body.wrong;
  assert.deepEqual(await check(), []);
  const idOfReceipt = (receipt) => bank.db.prepare('SELECT id FROM entries WHERE request_id = ?').get(receipt).id;
  const [paid, jammed] = [idOfReceipt('W-paid'), idOfReceipt('W-jam')];
  bank.db.exec('DROP TRIGGER withdrawals_once');
  bank.db.exec(`UPDATE withdrawals SET state = 'jammed' WHERE entry_id = ${paid}`);
  // The money left the account and, says this line, not the machine: then the book does not fit either (#77)
  assert.deepEqual(await check(), [`withdrawal ${paid}: it jammed, but the money never came back`, 'the TRY book: it does not fit by 1.00 TRY, a balance, a loan or the safe was changed by hand']);
  bank.db.exec(`UPDATE withdrawals SET state = 'paid' WHERE entry_id IN (${paid}, ${jammed})`);
  assert.deepEqual(await check(), [`withdrawal ${jammed}: it is paid with 100 from account ${ali.accountId}, but 100 came back to account ${ali.accountId}`, 'the TRY book: it does not fit by 1.00 TRY, a balance, a loan or the safe was changed by hand']);
  bank.db.exec(`UPDATE withdrawals SET state = 'jammed' WHERE entry_id = ${jammed}`);
  assert.deepEqual(await check(), []);
  // The money came back to somebody else, and both logs still add up
  bank.db.exec('DROP TRIGGER entries_no_update');
  bank.db.exec(`UPDATE entries SET account_id = ${ayse.accountId} WHERE cancels = ${jammed}; UPDATE accounts SET balance = balance - 100 WHERE id = ${ali.accountId}; UPDATE accounts SET balance = balance + 100 WHERE id = ${ayse.accountId}`);
  assert.deepEqual(await check(), [`withdrawal ${jammed}: it is jammed with 100 from account ${ali.accountId}, but 100 came back to account ${ayse.accountId}`]);
});

attack('payments during a check never look like a mistake', { servers: 4 }, async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const people = [];
  for (let i = 0; i < 6; i++) people.push(await bank.customer(`payer${i}`, 100_000));
  let done = false;
  const paying = people.map(async (who, i) => {
    while (!done) await bank.cash(i % 2 === 0 ? 'deposits' : 'withdrawals', who, 1);
  });
  const answers = [];
  try {
    for (let i = 0; i < 60; i++) answers.push((await get(bank, '/staff/check', can.token)).body);
  } finally {
    done = true;
    await Promise.all(paying);
  }
  assert.deepEqual(answers.flatMap((answer) => answer.wrong), []);
  assert.equal(answers.length, 60);
});

// ---------- Case 70: the crime in the test bank ----------

attack('the cheating boss of the test bank can be caught in the steps of the README', { fill: true }, async (bank) => {
  const login = async (username) => ({ username, password: '1234', token: (await bank.login(username, '1234')).body.token });
  const [can, zeynep] = [await login('can'), await login('zeynep')];
  assert.deepEqual((await get(bank, '/staff/check', can.token)).body.wrong, []);
  const [found1, ...others] = await openOnes(bank, can);
  assert.deepEqual([found1.username, others.length], ['kerem', 0]);
  assert.match(found1.totals, /^TRY 55000\.00$/);
  const atms = (await get(bank, '/staff/atms', can.token)).body;
  const second = atms.find((atm) => atm.place === 'Ulus Çarşı').id;
  assert.equal(String(found1.atms), String(second));
  const body = { counted: 500_000, leftInside: 500_000 };
  assert.equal((await countIt(bank, zeynep, second, body)).status, 403);
  assert.equal((await finishCase(bank, zeynep, found1.id)).status, 403);
  assert.deepEqual(await found(countIt(bank, can, second, body)), [5_500_000, 500_000, -5_000_000]);
  const log = (await staffLog(bank, zeynep)).map(([who, what]) => `${who}: ${what}`);
  for (const line of ['zeynep: ATM added', 'can: ATM counted']) assert.ok(log.includes(line), `${line} is missing in ${log}`);
  // The other work that waits: money on hold, only for Can, and the bad count of the first machine
  assert.deepEqual([(await onHold(bank, can)).map((row) => row.mayDecide), (await onHold(bank, zeynep)).map((row) => row.mayDecide)], [[true], [false]]);
  assert.deepEqual(atms.find((atm) => atm.id !== second).counts.map((c) => c.difference), [-20_000]);
});

// ---------- Case 71: going back wakes up nothing the customer ended ----------

attack('a cancelled or refused loan does not wait for a yes again after going back', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const [ali, ayse, veli, john] = [await bank.customer('ali'), await bank.customer('ayse'), await bank.customer('veli'), await bank.customer('john')];
  const ids = {};
  for (const [name, who] of Object.entries({ cancelled: ali, refused: ayse, given: veli, waits: john })) ids[name] = (await askLoan(bank, who)).body.loanId;
  const places = restoring(bank);
  places.then();
  assert.equal((await act(bank, ali, `/loans/${ids.cancelled}/cancel`)).status, 200);
  assert.equal((await decide(bank, can, ids.refused, false)).status, 200);
  assert.equal((await decide(bank, can, ids.given, true)).status, 200);
  places.today();
  assert.match(await places.go(), /Loans that were cancelled or refused stay that way: 2\r?\n/);
  const states = Object.fromEntries(read(places.file, 'SELECT id, state, decided_date FROM loans').map((row) => [row.id, row]));
  // The loan that was given is lost with its money, so that customer waits again
  assert.deepEqual(['cancelled', 'refused', 'given', 'waits'].map((name) => states[ids[name]].state), ['cancelled', 'refused', 'waiting', 'waiting']);
  assert.notEqual(states[ids.refused].decided_date, null, 'the day of waiting after a no is forgotten');
  assert.match(places.logged()[0].detail, /, 2 loans$/);
});

// ---------- Case 72: the check looks at time deposits, and never stops halfway ----------

attack('a time deposit whose own row was changed is found, and pays nothing', { orderSeconds: 1 }, async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 500_000);
  const { accountId: id } = (await lock(bank, ali)).body;
  const broken = (await lock(bank, ali)).body.accountId;
  await act(bank, ali, `/terms/${broken}/end`, { password: PASSWORD });
  const check = async () => (await get(bank, '/staff/check', can.token)).body.wrong;
  assert.deepEqual(await check(), []);
  const good = termOf(bank, id);
  for (const [change, reason] of [
    ['rate = 9000', /never gave a rate of 9000 for 3 months/], ['rate = 3000', /never gave a rate of 3000/], ['months = 12', /12 months end on/], ["end_day = date(end_day, '+1 day')", /3 months end on/],
    ["start_day = date(start_day, '-12 months'), end_day = date(end_day, '-12 months')", /but the money came on/], ['amount = amount + 1', /but 100000 came from/], ["state = 'paid'", /got 0 interest/],
  ]) {
    bank.db.exec(`UPDATE term_deposits SET ${change} WHERE account_id = ${id}`);
    const wrong = await check();
    assert.equal(wrong.length, 1, `${change}: ${wrong}`);
    assert.match(wrong[0], reason);
    assert.ok(wrong[0].startsWith(`time deposit ${id}: `));
    bank.db.prepare('UPDATE term_deposits SET amount = ?, months = ?, rate = ?, start_day = ?, end_day = ?, state = ? WHERE account_id = ?').run(good.amount, good.months, good.rate, good.start_day, good.end_day, good.state, id);
  }
  // The last day comes, with a rate the bank never gave: no money moves until somebody has looked
  bank.db.exec(`UPDATE term_deposits SET rate = 900000 WHERE account_id = ${id}`);
  endsIn(bank, id, 0);
  await until(() => bank.errors.includes('never gave a rate'));
  assert.deepEqual([termOf(bank, id).state, bank.balance(ali), interestRows(bank, id)], ['active', 400_000, []]);
  bank.db.exec(`UPDATE term_deposits SET rate = 2400 WHERE account_id = ${id}`);
  await until(() => termOf(bank, id).state === 'paid');
  assert.deepEqual(await check(), []);
});

attack('a number that is too big does not stop the check, and the other mistakes are found too', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const [ali, ayse] = [await bank.customer('ali', 1000), await bank.customer('ayse', 1000)];
  bank.db.exec(`UPDATE accounts SET balance = 9007199254740993 WHERE id = ${ali.accountId}; UPDATE accounts SET balance = 5 WHERE id = ${ayse.accountId}`);
  const { status, body } = await get(bank, '/staff/check', can.token);
  assert.deepEqual([status, body.wrong], [200, [`account ${ali.accountId}: a number in it is too big to be real`, `account ${ayse.accountId}: the balance is 5, but its log says 1000`, 'the books: a number in them is too big to be real']]);
  assert.match((await refusal(bank.tool('check'))).stdout, /too big to be real[\s\S]*3 wrong/);
});

attack('a file that is damaged in the middle says so in the check, and not in SQLite\'s words', async (bank) => {
  for (let i = 0; i < 30; i++) await bank.customer(`many${i}`, 1000);
  const file = join(bank.dir, 'damaged.db');
  bank.db.prepare('VACUUM INTO ?').run(file);
  const content = readFileSync(file);
  const [{ rootpage }] = read(file, "SELECT rootpage FROM sqlite_schema WHERE name = 'accounts'");
  content.fill(7, (rootpage - 1) * 4096, rootpage * 4096);
  writeFileSync(file, content);
  const { stderr, code } = await refusal(bank.tool('check', { BANK_DB: file, TEST_BANK: '' }));
  assert.match(stderr, /^The bank is damaged\. Nothing was changed\. Go back to a backup/);
  assert.equal(code, 2);
});

// ---------- Case 73: the bank's own books ----------

const booksNow = async (bank, staff) => Object.fromEntries((await get(bank, '/staff/books', staff.token)).body.books.map((book) => [book.currency, book]));

attack('the books of the bank fit after everything that can happen to money', { orderSeconds: 1 }, async (bank) => {
  const can = await bank.boss('can', 'Can Demir');
  const eve = await bank.staff('eve', 'Eve Ak');
  const ali = await bank.customer('ali', 1_000_000);
  const ayse = await bank.customer('ayse', 50_000);
  assert.equal((await get(bank, '/staff/books', ali.token)).status, 403);
  // Only cash: everything belongs to the customers
  let { TRY } = await booksNow(bank, can);
  assert.deepEqual([TRY.cash, TRY.has, TRY.owes, TRY.own, TRY.fits], [1_050_000, 1_050_000, 1_050_000, 0, true]);
  // A transfer changes nothing. Cash that came out changes both sides, a jammed withdrawal none, a waiting one is still owed
  await bank.transfer(ali, { receiverId: ayse.accountId, amount: 5000, shownBalance: 1_000_000 });
  assert.deepEqual((await booksNow(bank, can)).TRY, TRY);
  await bank.cash('withdrawals', ayse, 10_000);
  ({ TRY } = await booksNow(bank, can));
  assert.deepEqual([TRY.balances, TRY.balances + TRY.hold, TRY.own, TRY.fits], [1_040_000, TRY.owes, 0, true]);
  assert.equal(TRY.cash, TRY.owes);
  // A loan: the money is lent, so the bank has as much as before. The interest of the first month is won
  const { loanId } = (await askLoan(bank, ali)).body;
  await decide(bank, can, loanId);
  ({ TRY } = await booksNow(bank, can));
  const { amount: lent } = bank.db.prepare('SELECT amount FROM loans').get();
  assert.deepEqual([TRY.lent, TRY.own, TRY.fits], [lent, 0, true]);
  bank.db.exec("UPDATE loans SET next_date = date('now', 'localtime')");
  await until(() => bank.db.prepare('SELECT paid FROM loans').get().paid === 1);
  ({ TRY } = await booksNow(bank, can));
  const won = bank.db.prepare('SELECT SUM(interest) AS n FROM loan_moves').get().n;
  assert.ok(won > 0);
  assert.deepEqual([TRY.loanInterest, TRY.own, TRY.fits], [won, won, true]);
  // A time deposit costs the bank its interest
  const term = (await lock(bank, ali)).body.accountId;
  endsIn(bank, term, 0);
  await until(() => termOf(bank, term).state === 'paid');
  const cost = interestRows(bank, term)[0].amount;
  ({ TRY } = await booksNow(bank, can));
  assert.deepEqual([TRY.interestPaid, TRY.own, TRY.fits], [cost, won - cost, true]);
  // An exchange: lira in, dollars out. Two books, and both still fit
  await newRate(bank, can, 'USD', 400_000, 420_000);
  const dollars = (await act(bank, ali, '/accounts', { currency: 'USD' })).body.accountId;
  assert.equal((await swap(bank, ali, ali.accountId, dollars, 42_000)).status, 201);
  const both = await booksNow(bank, can);
  assert.deepEqual([both.TRY.exchanged, both.TRY.own, both.TRY.fits], [42_000, won - cost + 42_000, true]);
  assert.deepEqual([both.USD.exchanged, both.USD.own, both.USD.balances, both.USD.fits], [-1000, -1000, 1000, true]);
  // The dollars it owes cost 42.00 each to buy back: this exchange won nothing yet
  assert.equal((await get(bank, '/staff/books', can.token)).body.together, won - cost);
});

attack('missing cash is a loss in the books, and the cash of a new machine is not a win', async (bank) => {
  const can = await bank.boss('can', 'Can Demir');
  const eve = await bank.staff('eve', 'Eve Ak');
  await bank.customer('ali', 100_000);
  const count = async (counted, leftInside) => {
    bagsIn(bank);
    const { seen } = await atmRow(bank, eve, bank.atm.id);
    assert.equal((await countIt(bank, eve, bank.atm.id, { seen, counted, leftInside })).status, 201);
    const { TRY } = await booksNow(bank, can);
    return [TRY.start, TRY.counted, TRY.own, TRY.cash, TRY.fits];
  };
  assert.deepEqual(await count(130_000, 130_000), [30_000, 0, 30_000, 130_000, true]);
  // Taking cash out for the safe is no loss: it still belongs to the bank
  assert.deepEqual(await count(130_000, 50_000), [30_000, 0, 30_000, 130_000, true]);
  assert.deepEqual(await count(40_000, 40_000), [30_000, -10_000, 20_000, 120_000, true]);
  // Too much at a later count is not money from the start
  assert.deepEqual(await count(45_000, 45_000), [30_000, -5000, 25_000, 125_000, true]);
  // A balance changed by hand: the check of the account finds it, and the books don't fit any more
  bank.db.exec('UPDATE accounts SET balance = balance + 7');
  assert.equal((await booksNow(bank, can)).TRY.fits, false);
});

// ---------- Case 74: the night ----------

const nightsOf = (bank) => bank.db.prepare('SELECT * FROM nights ORDER BY day').all().map((row) => ({ ...row }));
// The last night was so many days ago
const moveNights = (bank, days) => bank.db.exec(`DROP TRIGGER IF EXISTS nights_no_update; DROP TRIGGER IF EXISTS night_books_no_update;
  DROP TRIGGER IF EXISTS night_logs_no_update; DROP TRIGGER IF EXISTS alarms_no_update; PRAGMA foreign_keys = OFF;
  ${['night_books', 'night_logs', 'alarms', 'nights'].map((table) => `UPDATE ${table} SET day = date(day, '${-days} days');`).join(' ')} PRAGMA foreign_keys = ON`);

// New seals for all nights, calculated like the bank does it
async function sealAgain(bank, onlyFirst = false) {
  const code = `
    const { db } = await import(${JSON.stringify(pathToFileURL(join(root, 'src', 'db.mjs')).href)});
    const { booksOf, logSeal, sealOf } = await import(${JSON.stringify(pathToFileURL(join(root, 'src', 'seal.mjs')).href)});
    db.exec('DROP TRIGGER IF EXISTS night_logs_no_update');
    // The seals of the other logs too
    for (const log of ['staff_log', 'atm_counts', 'exchange_rates', 'safe_moves']) {
      let [logBefore, logFrom] = ['', 0];
      for (const night of db.prepare('SELECT night_logs.day, night_logs.up_to FROM night_logs JOIN nights USING (day) WHERE log = ? ORDER BY nights.id').all(log)) {
        logBefore = logSeal(log, night.day, night.up_to, logBefore, logFrom);
        db.prepare('UPDATE night_logs SET seal = ? WHERE day = ? AND log = ?').run(logBefore, night.day, log);
        logFrom = night.up_to;
      }
    }
    let [before, from] = ['', 0];
    for (const night of db.prepare('SELECT * FROM nights ORDER BY id').all()) {
      before = sealOf(night, booksOf(night.day), before, from);
      db.prepare('UPDATE nights SET seal = ? WHERE day = ?').run(before, night.day);
      from = night.up_to;
      if (${onlyFirst}) break;
    }`;
  await once(spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, BANK_DB: bank.file }, stdio: 'ignore' }), 'close');
}

attack('three servers close the day once, with one backup, and nobody has to do anything', { servers: 3, orderSeconds: 1, night: true }, async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  await bank.customer('ali', 1000);
  const daily = () => (existsSync(join(bank.dir, 'backups')) ? readdirSync(join(bank.dir, 'backups')) : []);
  await until(() => nightsOf(bank).length === 1 && daily().some((name) => /-daily\.db$/.test(name)) && !daily().includes('daily.lock'));
  await wait(2500); // every server looks again
  assert.equal(nightsOf(bank).length, 1);
  assert.equal(daily().length, 1, `${daily()}`);
  const { night } = (await get(bank, '/staff/overview', can.token)).body;
  assert.deepEqual([night.day, night.isToday, night.wrong, night.backup], [localDay(), true, 0, true]);
  assert.equal(bank.errors, '');
});

attack('a night says what is wrong, and an old or missing one is never "all right"', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const night = async () => (await get(bank, '/staff/overview', can.token)).body.night;
  assert.deepEqual([(await night()).day, (await night()).isToday, (await night()).backup], [null, false, false]);
  const ali = await bank.customer('ali', 1000);
  assert.match(await bank.tool('night'), new RegExp(`Closed the day before ${localDay()}: 1 accounts checked, 0 wrong`));
  assert.match(await bank.tool('night'), /Nothing to close/);
  assert.deepEqual([(await night()).isToday, (await night()).backup], [true, true]);
  moveNights(bank, 1);
  assert.deepEqual([(await night()).isToday, (await night()).day], [false, localDay(-1)]);
  bank.db.exec(`UPDATE accounts SET balance = 5 WHERE id = ${ali.accountId}`);
  await bank.tool('night');
  const today = await night();
  assert.ok(today.isToday && today.wrong >= 1);
  assert.match(today.firstWrong, /^account 1: the balance is 5, but its log says 1000$/);
});

attack('an empty bank has no night, and a power cut while the backup is made does not block the next one', async (bank) => {
  assert.match(await bank.tool('night'), /nobody is in the bank yet/);
  assert.deepEqual([nightsOf(bank), existsSync(join(bank.dir, 'backups'))], [[], false]);
  await bank.customer('ali', 1000);
  const lockFile = join(bank.dir, 'backups', 'daily.lock');
  mkdirSync(join(bank.dir, 'backups'));
  writeFileSync(lockFile, '');
  const daily = () => readdirSync(join(bank.dir, 'backups')).filter((name) => name.endsWith('-daily.db'));
  await bank.tool('night'); // somebody else is making its backup right now
  assert.deepEqual(daily(), []);
  const old = new Date(Date.now() - 11 * 60_000);
  utimesSync(lockFile, old, old);
  await many(3, () => bank.tool('night'));
  assert.equal(daily().length, 1);
  assert.equal(existsSync(lockFile), false);
});

attack('a changed old line breaks the seal, also when the balance fits again', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 1000);
  const check = async () => (await get(bank, '/staff/check', can.token)).body.wrong;
  await bank.tool('night');
  const [first] = nightsOf(bank);
  moveNights(bank, 1);
  // The day is part of the seal, so the test makes this one again. That is what a clever thief would do too
  assert.match((await check()).join(), /night .*: the seal is broken/);
  const again = () => sealAgain(bank);
  rmSync(join(bank.dir, 'backups'), { recursive: true });
  await again();
  assert.deepEqual(await check(), []);
  await bank.transfer(ali, { receiverId: ayse.accountId, amount: 300, shownBalance: 1000 });
  await bank.tool('night');
  const [, second] = nightsOf(bank);
  assert.deepEqual([second.up_to, second.wrong, await check()], [3, 0, []]);
  assert.notEqual(second.seal, first.seal);
  // Every seal holds the one before: a new seal for the first night alone breaks the second one, although nothing in that night changed
  bank.db.exec(`UPDATE nights SET checked = checked + 1 WHERE id = ${first.id}`);
  await sealAgain(bank, true);
  assert.match((await check()).join(), new RegExp(`night ${localDay()}: the seal is broken`));
  bank.db.exec(`UPDATE nights SET checked = checked - 1 WHERE id = ${first.id}`);
  await sealAgain(bank, true);
  assert.deepEqual(await check(), []);
  // Movements after the last night belong to no seal yet
  await bank.transfer(ali, { receiverId: ayse.accountId, amount: 100, shownBalance: 700 });
  assert.deepEqual(await check(), []);

  // 1000 from the ATM becomes 9000, and the balance too: every sum in the bank fits
  bank.db.exec(`DROP TRIGGER entries_no_update; DROP TRIGGER transfers_no_update;
    UPDATE entries SET amount = 9000, balance_after = 9000 WHERE account_id = ${ali.accountId};
    UPDATE transfers SET sender_balance_before = sender_balance_before + 8000, sender_balance_after = sender_balance_after + 8000;
    UPDATE accounts SET balance = balance + 8000 WHERE id = ${ali.accountId}`);
  const found = await check();
  assert.equal(found.length, 2, found.join());
  assert.match(found[0], /the seal is broken\. Somebody changed the movements 1 to 2,/);
  assert.match(found[1], /the seal is broken\. Somebody changed the movements 3 to 3,/);
  // New seals: only the backup still knows the old ones
  await again();
  assert.match((await check()).join(), new RegExp(`night ${localDay(-1)} to ${localDay()}: the seals are not the ones in the backups`));
});

attack('a clock that was wrong for a day breaks no seal', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 1000);
  const env = { TEST_BANK: '1' }; // no backup: the old seals would be in it
  await bank.tool('night', env);
  moveNights(bank, -400); // it was closed "next year"
  await sealAgain(bank);
  await bank.cash('deposits', ali, 500);
  assert.match(await bank.tool('night', env), /NOT SURE WHICH DAY IT IS/);
  assert.match(await bank.tool('night', 'today-is-right', env), /Closed the day before/);
  assert.deepEqual((await get(bank, '/staff/check', can.token)).body.wrong, []);
  const { night } = (await get(bank, '/staff/overview', can.token)).body;
  assert.deepEqual([night.isToday, night.day], [true, localDay()]);
  // A third night goes on where the second one ended, not the first
  moveNights(bank, 1);
  await sealAgain(bank);
  await bank.cash('deposits', ali, 700);
  await bank.tool('night', env);
  assert.deepEqual([nightsOf(bank).length, (await get(bank, '/staff/check', can.token)).body.wrong], [3, []]);
});

// ---------- Case 75: four eyes ----------

const checksOf = async (bank, staff) => (await get(bank, '/staff/checks', staff.token)).body;
const answerCheck = (bank, staff, id, fine = true) => bank.send('POST', `/staff/checks/${id}`, { token: staff.token, body: { fine } });

attack('whatever a boss does is shown to the others, and nobody signs their own work', { servers: 2 }, async (bank) => {
  const zeynep = await bank.boss();
  const ali = await bank.customer('ali');
  assert.equal((await newAtm(bank, zeynep)).status, 201);
  await giveNew(bank, zeynep, ali.userId);
  const alone = await checksOf(bank, zeynep);
  assert.deepEqual([alone.alone, alone.mine.n, alone.toLook.filter((row) => row.staff !== null)], [true, 4, []]);
  const can = await bank.staff('can', 'Can Demir');
  const { toLook, waiting, alone: canAlone } = await checksOf(bank, can);
  const hers = toLook.filter((row) => row.staff === 'Zeynep Kaya');
  assert.deepEqual([hers.map((row) => row.what), canAlone, waiting], [['ATM added', 'password given'], false, toLook.length]);
  // What she did, but not for whom
  assert.equal(JSON.stringify(toLook).includes('ali'), false);
  assert.equal(JSON.stringify(toLook).includes('Test Customer'), false);
  assert.equal((await get(bank, '/staff/overview', can.token)).body.toLook, waiting);
  // Her own work, a customer, nonsense, and what nobody has to look at
  const [atm, password] = hers;
  assert.deepEqual(await said(answerCheck(bank, zeynep, atm.id)), [403, 'this is your own work or about you, so somebody else has to look at it']);
  assert.equal((await answerCheck(bank, await bank.customer('ayse'), atm.id)).status, 403);
  for (const id of ['x', '0', '999999', '1.5']) assert.equal((await answerCheck(bank, can, id)).status, 400, id);
  for (const body of [{}, { fine: 1 }, { fine: 'yes' }, { fine: null }]) assert.equal((await bank.send('POST', `/staff/checks/${atm.id}`, { token: can.token, body })).status, 400, JSON.stringify(body));
  await bank.send('GET', `/staff/customers/${ali.userId}`, { token: zeynep.token });
  const looked = bank.db.prepare("SELECT id FROM staff_log WHERE what = 'looked'").get().id;
  assert.equal((await answerCheck(bank, can, looked)).status, 400);
  // Two at once: one answer stays
  const answers = await many(4, () => answerCheck(bank, can, atm.id));
  assert.deepEqual([count(answers, 200), count(answers, 409)], [1, 3]);
  assert.equal((await answerCheck(bank, can, password.id, false)).status, 200);
  // The commands on the server that are about her wait too
  for (const row of toLook.filter((line) => line.detail === 'Zeynep Kaya (zeynep)')) assert.equal((await answerCheck(bank, can, row.id)).status, 200);
  const after = await checksOf(bank, zeynep);
  assert.equal(after.mine.n, 0);
  assert.deepEqual(after.notRight.map((row) => [row.what, row.staff, row.saidBy]), [['password given', 'Zeynep Kaya', 'Can Demir']]);
  assert.deepEqual((await checksOf(bank, can)).toLook.filter((row) => row.staff === 'Zeynep Kaya'), []);
});

attack('what the staff did before the bank had four eyes waits for nobody', async (bank) => {
  const file = join(bank.dir, 'before.db');
  const db = new DatabaseSync(file);
  db.exec(schemaOf(22));
  db.exec(`INSERT INTO users (username, password_hash, name, role) VALUES ('can', 'x', 'Can Demir', 'staff'), ('eve', 'x', 'Eve Ak', 'staff');
    INSERT INTO staff_log (staff_id, what, detail) VALUES (1, 'ATM added', 'ATM 1, old'), (NULL, 'boss made', 'old')`);
  db.close();
  await bank.tool('upgrade-db', { BANK_DB: file });
  assert.deepEqual(read(file, 'SELECT log_id, staff_id, fine FROM staff_checks'), [{ log_id: 1, staff_id: null, fine: 1 }, { log_id: 2, staff_id: null, fine: 1 }]);
});

attack('work that nobody looked at becomes late after 7 days, and never goes away by itself', async (bank) => {
  const zeynep = await bank.boss();
  const can = await bank.staff('can', 'Can Demir');
  await newAtm(bank, zeynep);
  const row = async () => (await checksOf(bank, can)).toLook.find((line) => line.what === 'ATM added');
  assert.equal((await row()).late, false);
  bank.db.exec('DROP TRIGGER IF EXISTS staff_log_no_update');
  for (const [days, late] of [[6, false], [8, true], [400, true]]) {
    bank.db.exec(`UPDATE staff_log SET created_date = datetime('now', '-${days} days')`);
    assert.equal((await row()).late, late, `${days}`);
  }
  // Somebody made a boss on the server: everybody sees that too
  assert.ok((await checksOf(bank, can)).toLook.some((line) => line.what === 'boss made' && line.staff === null));
});

// ---------- Case 76: what is coming up ----------

attack('the next 31 days show exactly what the bank will do, and where money is missing', async (bank) => {
  const ali = await bank.customer('ali', 1_000_000);
  const ayse = await bank.customer('ayse', 0);
  const can = await bank.boss('can', 'Can Demir');
  const coming = async (who = ali) => (await get(bank, '/upcoming', who.token)).body;
  assert.deepEqual([(await coming()).rows, (await coming()).until], [[], localDay(31)]);

  // Once tomorrow, once too late for this list, and every month
  assert.equal((await order(bank, ali, { receiverId: ayse.accountId, amount: 1000, date: localDay(1), day: undefined, note: 'once' })).status, 201);
  assert.equal((await order(bank, ali, { receiverId: ayse.accountId, amount: 2000, date: localDay(32), day: undefined })).status, 201);
  const monthly = (await order(bank, ali, { receiverId: ayse.accountId, amount: 3000, day: Number(localDay(2).slice(8)), note: 'Kira' })).body;
  let { rows } = await coming();
  assert.deepEqual(rows[0], { kind: 'standing order', date: localDay(1), currency: 'TRY', accountId: ali.accountId, receiverId: ayse.accountId, way: 'out', amount: 1000, note: 'once', problem: null, paidOn: null });
  assert.ok(rows.every((row) => row.amount !== 2000), 'the 32nd day');
  assert.equal(rows.filter((row) => row.amount === 3000)[0].date, monthly.nextDate);

  // The instalment is the one that will really be taken, and the time deposit comes back with its interest
  const { loanId } = (await askLoan(bank, ali, { amount: 100_000 })).body;
  assert.ok((await coming()).rows.every((row) => row.kind !== 'loan payment'), 'nobody said yes yet');
  await decide(bank, can, loanId);
  const term = (await lock(bank, ali)).body.accountId;
  assert.ok((await coming()).rows.every((row) => row.kind !== 'time deposit'));
  endsIn(bank, term, 3);
  // One that was ended early brings nothing any more
  const ended = (await lock(bank, ali)).body.accountId;
  endsIn(bank, ended, 5);
  assert.equal((await act(bank, ali, `/terms/${ended}/end`, { password: PASSWORD })).status, 200);
  bank.db.exec("UPDATE loans SET next_date = date('now', 'localtime', '+10 days')");
  ({ rows } = await coming());
  const loan = rows.find((row) => row.kind === 'loan payment');
  const { instalment } = bank.db.prepare('SELECT instalment FROM loans').get();
  assert.deepEqual([loan.amount, loan.date, loan.problem], [instalment, localDay(10), null]);
  assert.equal(rows.filter((row) => row.kind === 'time deposit').length, 1);
  const back = rows.find((row) => row.kind === 'time deposit');
  assert.deepEqual([back.amount, back.way, back.accountId, back.date], [100_000 + earns(termOf(bank, term)), 'in', ali.accountId, termOf(bank, term).end_day]);
  assert.deepEqual(rows.map((row) => row.date), rows.map((row) => row.date).toSorted());

  // Enough for each of the two orders, but not for both: the second one is missing money, until the time deposit is back
  bank.db.exec(`UPDATE accounts SET balance = 3500 WHERE id = ${ali.accountId}`);
  ({ rows } = await coming());
  assert.deepEqual([rows.find((row) => row.amount === 1000).problem, rows.find((row) => row.amount === 3000).problem, rows.find((row) => row.kind === 'loan payment').problem], [null, 'money', null]);
  // An order that is tried again: today, not in the past
  bank.db.exec(`UPDATE standing_orders SET next_date = date('now', 'localtime', '-1 days') WHERE amount = 1000`);
  assert.equal((await coming()).rows[0].date, localDay());
  assert.equal((await coming()).rows.filter((row) => row.amount === 1000).length, 1, 'once is once');
  // Frozen: nothing leaves
  await act(bank, ali, `/accounts/${ali.accountId}/freeze`);
  assert.ok((await coming()).rows.filter((row) => row.way === 'out').every((row) => row.problem === 'frozen' && row.paidOn === null));
  assert.deepEqual((await coming(ayse)).rows, []);
  assert.equal((await bank.send('GET', '/upcoming')).status, 401);
});

// ---------- Case 77: the night always happens, and says so when it doesn't ----------

const backupsOf = (bank) => (existsSync(join(bank.dir, 'backups')) ? readdirSync(join(bank.dir, 'backups')).sort() : []);
const dailiesOf = (bank) => backupsOf(bank).filter((name) => name.endsWith('-daily.db'));
const sealsIn = (file) => read(file, 'SELECT day, seal FROM nights ORDER BY day');
// A daily backup that was made this morning, before the night
function morningBackup(bank, day = localDay()) {
  mkdirSync(join(bank.dir, 'backups'), { recursive: true });
  const name = `bank-${day}_00-00-00-daily.db`;
  bank.db.prepare('VACUUM INTO ?').run(join(bank.dir, 'backups', name));
  return name;
}
// A night of today as if the server had closed it: then a server with night: true waits until the test takes it away
const fakeNight = (bank) => bank.db.prepare('INSERT INTO nights (day, up_to, checked, wrong, seal) VALUES (?, 0, 0, 0, ?)').run(localDay(), 'x'.repeat(64));
// Like a broken disk: one page of the file is rubbish. The night reads every page when it makes the backup
function damage(bank, table) {
  const { rootpage } = bank.db.prepare('SELECT rootpage FROM sqlite_schema WHERE name = ?').get(table);
  const { page_size: size } = bank.db.prepare('PRAGMA page_size').get();
  bank.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const file = openSync(bank.file, 'r+');
  writeSync(file, Buffer.alloc(size, 0x55), 0, size, (rootpage - 1) * size);
  closeSync(file);
}

attack('a night that is saved gets its own backup, also when today has one already, and no backup of today is deleted', async (bank) => {
  await bank.customer('ali', 1000);
  const morning = morningBackup(bank);
  assert.match(await bank.tool('night'), /Today's backup: /);
  const [first, second, ...more] = dailiesOf(bank);
  assert.deepEqual([first, more], [morning, []]);
  assert.deepEqual(sealsIn(join(bank.dir, 'backups', second)), sealsIn(bank.file), "today's backup has not got today's seal in it");
  assert.match(await bank.tool('night'), /Nothing to close/);
  assert.equal(dailiesOf(bank).length, 2, 'one more although the night has its backup');
});

attack('a night without a backup after it is not finished: the server makes it, and the page does not say all right', { orderSeconds: 1, night: true }, async (bank) => {
  fakeNight(bank);
  const morning = morningBackup(bank);
  const can = await bank.staff('can', 'Can Demir');
  await until(() => dailiesOf(bank).some((name) => name !== morning) && !backupsOf(bank).includes('daily.lock'));
  assert.equal((await get(bank, '/staff/overview', can.token)).body.night.backup, true);
});

attack('a backup from before the night is not the backup of that night', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  fakeNight(bank);
  morningBackup(bank);
  assert.equal((await get(bank, '/staff/overview', can.token)).body.night.backup, false);
});

attack('a night that does not work still leaves the backup of today, one and not one every hour', async (bank) => {
  await bank.customer('ali', 1000);
  bank.db.exec("CREATE TRIGGER no_night BEFORE INSERT ON nights BEGIN SELECT RAISE(ABORT, 'no night today'); END");
  for (let i = 0; i < 2; i++) {
    const { stderr, code } = await refusal(bank.tool('night'));
    assert.match(stderr, /The night did not work: no night today/);
    assert.equal(code, 1);
    assert.equal(dailiesOf(bank).length, 1);
  }
});

attack('a number that is too big stops neither the night nor the first page of the staff', async (bank) => {
  const can = await bank.boss('can', 'Can Demir');
  const [ali, ayse] = [await bank.customer('ali', 1000), await bank.customer('ayse', 1000)];
  const overview = () => get(bank, '/staff/overview', can.token);
  assert.equal((await overview()).body.totals.length, 1);
  const unreadable = 'the books: a number in them is too big to be real';
  // One huge balance, then two that JavaScript can count but not together
  for (const [sql, day] of [
    [`UPDATE accounts SET balance = 9100000000000000000 WHERE id = ${ali.accountId}`, -2],
    [`UPDATE accounts SET balance = 9000000000000000 WHERE id IN (${ali.accountId}, ${ayse.accountId})`, -1],
  ]) {
    bank.db.exec(sql);
    assert.match(await bank.tool('night', { TEST_BANK: '1' }), /2 accounts checked, [1-9]\d* wrong/);
    assert.deepEqual(bank.db.prepare('SELECT * FROM night_books').all(), []);
    assert.ok((await get(bank, '/staff/check', can.token)).body.wrong.includes(unreadable));
    const { status, body } = await overview();
    assert.deepEqual([status, body.totals, body.lent, body.broken, body.night.isToday], [200, [], null, true, true]);
    const books = await get(bank, '/staff/books', can.token);
    assert.deepEqual([books.status, books.body.books], [200, []]);
    assert.match(books.body.broken, /too big to be real\. Press "Check every account"/);
    moveNights(bank, -day);
  }
  // A huge number in an old night: the seal says so, and the next night happens anyway
  bank.db.exec('DROP TRIGGER IF EXISTS nights_no_update; UPDATE nights SET up_to = 9100000000000000000');
  assert.match((await get(bank, '/staff/check', can.token)).body.wrong.join(), /the seal is broken/);
  assert.equal((await overview()).status, 200);
  assert.match(await bank.tool('night', { TEST_BANK: '1' }), /Closed the day before/);
  assert.equal(bank.errors, '');
});

attack('a book that does not fit is said by the check, the command and the night', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 100_000);
  await bank.cash('withdrawals', ali, 50_000, 'W-1');
  await bank.result('W-1', 'paid');
  const check = async () => (await get(bank, '/staff/check', can.token)).body.wrong;
  assert.deepEqual(await check(), []);
  // The cash that left was never there, and every account still adds up
  bank.db.exec('DROP TRIGGER withdrawals_no_delete; DELETE FROM withdrawals');
  const unfit = 'the TRY book: it does not fit by 500.00 TRY, a balance, a loan or the safe was changed by hand';
  assert.deepEqual(await check(), [unfit]);
  assert.match((await refusal(bank.tool('check'))).stdout, new RegExp(`${unfit}[\\s\\S]*1 wrong`));
  assert.match(await bank.tool('night'), /1 accounts checked, 1 wrong/);
  assert.equal((await get(bank, '/staff/overview', can.token)).body.night.firstWrong, unfit);
});

attack('the books are read at one moment, so payments never look like a mistake', { servers: 4 }, async (bank) => {
  const can = await bank.boss('can', 'Can Demir');
  const people = [];
  for (let i = 0; i < 6; i++) people.push(await bank.customer(`payer${i}`, 100_000));
  let done = false;
  const paying = people.map(async (who) => {
    while (!done) await bank.cash('deposits', who, 100);
  });
  const unfit = [];
  try {
    for (const end = Date.now() + 8000; Date.now() < end;) {
      const { books } = (await get(bank, '/staff/books', can.token)).body;
      unfit.push(...books.filter((book) => !book.fits));
    }
  } finally {
    done = true;
    await Promise.all(paying);
  }
  assert.deepEqual(unfit, []);
});

attack('the backup that was just made stays, also when the clock of this computer is behind', async (bank) => {
  await bank.customer('ali', 1000);
  mkdirSync(join(bank.dir, 'backups'));
  const later = Array.from({ length: 14 }, (_, i) => `bank-2099-02-${String(i + 1).padStart(2, '0')}_09-00-00-daily.db`);
  for (const name of later) writeFileSync(join(bank.dir, 'backups', name), 'x');
  // And a lock from a clock that was far ahead: it must not block every backup until that day
  const lock = join(bank.dir, 'backups', 'daily.lock');
  writeFileSync(lock, '');
  const ahead = new Date(Date.now() + 365 * 86_400_000);
  utimesSync(lock, ahead, ahead);
  const [made] = (await bank.tool('night')).match(/bank-[\d_-]+-daily\.db/);
  assert.deepEqual(dailiesOf(bank), [made, ...later.slice(1)]);
});

attack('a night the server starts and that does not work says so on the page, and the bank goes on', { orderSeconds: 1, night: true }, async (bank) => {
  bank.db.exec("CREATE TRIGGER no_night BEFORE INSERT ON nights BEGIN SELECT RAISE(ABORT, 'no night today'); END");
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 1000);
  await until(async () => (await get(bank, '/staff/overview', can.token)).body.night.failed);
  assert.equal((await get(bank, '/staff/overview', can.token)).body.night.damaged, false);
  assert.equal((await bank.cash('deposits', ali, 100)).status, 201);
});

// The first page reads the investigations, so there it has nothing but the damage. It does not read the money requests
for (const [table, whole] of [['investigations', false], ['money_requests', true]]) {
  attack(`a damaged file (${table}): the server changes nothing any more, and the staff page still says why`, { orderSeconds: 1, night: true }, async (bank) => {
    fakeNight(bank);
    mkdirSync(join(bank.dir, 'backups'));
    const later = join(bank.dir, 'backups', `bank-${new Date().toLocaleString('sv-SE').replace(' ', '_').replaceAll(':', '-')}-daily.db`);
    writeFileSync(later, 'x');
    const can = await bank.staff('can', 'Can Demir');
    const ali = await bank.customer('ali', 1000);
    assert.equal((await bank.cash('deposits', ali, 100)).status, 201);
    damage(bank, table);
    rmSync(later);
    bank.db.exec('DROP TRIGGER nights_no_delete; DELETE FROM nights');
    // Until the server writes nothing any more. Lowering a limit changes nothing that matters here
    await until(async () => (await act(bank, ali, '/limits', { currency: 'TRY', amount: 1 })).status === 503);
    const { status, body } = await get(bank, '/staff/overview', can.token);
    assert.deepEqual([status, body.night.damaged, body.customers !== undefined], [200, true, whole]);
    const refused = await bank.cash('deposits', ali, 100);
    assert.equal(refused.status, 503);
    assert.match(refused.body.error, /^The bank is damaged\. Nothing was changed/);
    assert.equal(bank.balance(ali), 1100);
    // Also not the 5 minutes of a login, which every message starts again
    bank.db.exec("UPDATE sessions SET expires_at = datetime('now', '+2 minutes')");
    const logins = () => bank.db.prepare('SELECT expires_at FROM sessions ORDER BY token_hash').all().map((row) => row.expires_at);
    const before = logins();
    assert.equal((await get(bank, '/accounts', ali.token)).status, 200, 'reading still works');
    assert.deepEqual(logins(), before);
  });
}

attack('start.bat closes the day before it opens the bank, and a damaged bank stays closed', { skip: process.platform !== 'win32' }, async (bank) => {
  await bank.customer('ali', 1000);
  // Until the bank is open, or until the script ends. Only the bank it started is stopped
  const start = (more = {}) => new Promise((resolve) => {
    const env = { ...process.env, PORT: String(20_000 + Math.floor(Math.random() * 20_000)), NO_BROWSER: '1', TEST_BANK: '', WIFI: '', BANK_DB: bank.file, ...more };
    const program = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'start.ps1')], { env });
    let output = '';
    let stopped = false;
    const look = (part) => {
      output += part;
      const found = /runs as process (\d+)\)[\s\S]*The bank is open/.exec(output);
      if (found !== null && !stopped) {
        stopped = true;
        process.kill(Number(found[1]));
      }
    };
    program.stdout.on('data', look);
    program.stderr.on('data', look);
    program.stdin.end();
    program.on('close', () => resolve(output));
  });
  const good = await start();
  assert.match(good, /Closed the day before[\s\S]*Today's backup:[\s\S]*The bank is open/);
  const [backup, ...more] = dailiesOf(bank);
  assert.deepEqual([more, sealsIn(join(bank.dir, 'backups', backup))], [[], sealsIn(bank.file)]);
  // A night that does not work: a yellow line, and the bank opens anyway
  moveNights(bank, 1);
  rmSync(join(bank.dir, 'backups'), { recursive: true });
  bank.db.exec("CREATE TRIGGER no_night BEFORE INSERT ON nights BEGIN SELECT RAISE(ABORT, 'no night today'); END");
  assert.match(await start(), /no night today[\s\S]*The check of today did not work[\s\S]*The bank is open/);
  rmSync(join(bank.dir, 'backups'), { recursive: true });
  damage(bank, 'money_requests');
  const damaged = await start();
  assert.match(damaged, /The bank is damaged[\s\S]*The bank stays closed/);
  assert.doesNotMatch(damaged, /runs as process/);
});

// ---------- Case 78: an alarm never goes quiet by itself ----------

const wrongNow = async (bank, staff) => (await get(bank, '/staff/check', staff.token)).body.wrong;
const alarmsOf = async (bank, staff) => (await get(bank, '/staff/alarms', staff.token)).body;
const answerIt = (bank, staff, id, text = 'I looked, it was a typing mistake', password = staff.password) => bank.send('POST', `/staff/alarms/${id}`, { token: staff.token, body: { text, password } });
const otherSeal = (what) => `${what}: its seal is not the one in the backups. Somebody changed the bank and made new seals`;
// 1000.00 of ali becomes 9000.00, with the balance, and new seals. Only the bank's file is written
async function changeAndSealAgain(bank, ali) {
  bank.db.exec(`DROP TRIGGER IF EXISTS entries_no_update; UPDATE entries SET amount = 900000, balance_after = 900000 WHERE account_id = ${ali.accountId}; UPDATE accounts SET balance = 900000 WHERE id = ${ali.accountId}`);
  bank.db.exec('DROP TRIGGER IF EXISTS nights_no_update');
  await sealAgain(bank);
}

attack('a line in the staff log does not decide which backups are compared', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 100_000);
  await bank.tool('night');
  assert.deepEqual(await wrongNow(bank, can), []);
  await changeAndSealAgain(bank, ali);
  const found = await wrongNow(bank, can);
  assert.ok(found.includes(otherSeal(`night ${localDay()}`)), found.join());
  // Somebody writes into the file that the bank went back to a backup
  bank.db.exec("INSERT INTO staff_log (what, detail, created_date) VALUES ('bank restored', 'x', datetime('now', '+1 minutes'))");
  assert.deepEqual(await wrongNow(bank, can), found);
});

attack('every daily backup is compared, also an old one behind many newer ones', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 100_000);
  await bank.tool('night');
  const folder = join(bank.dir, 'backups');
  const [real] = dailiesOf(bank);
  renameSync(join(folder, real), join(folder, `bank-${localDay(-10)}_08-00-00-daily.db`));
  await changeAndSealAgain(bank, ali);
  const found = await wrongNow(bank, can);
  assert.ok(found.includes(otherSeal(`night ${localDay()}`)), found.join());
  for (let day = -9; day <= -4; day++) bank.db.prepare('VACUUM INTO ?').run(join(folder, `bank-${localDay(day)}_08-00-00-daily.db`));
  assert.deepEqual(await wrongNow(bank, can), found, 'newer backups with the new seals hid the old one');
});

attack('after going back to a backup with the real restore, twice and forward again, the newer backups are no false alarm', async (bank) => {
  await bank.customer('ali', 1000);
  const places = restoring(bank);
  places.then(); // yesterday's backup: no night in it yet
  places.today();
  const env = { BANK_DB: places.file };
  const folder = join(places.dir, 'backups');
  const list = () => readdirSync(folder).filter((name) => name.endsWith('.db')).sort().reverse();
  const clean = async () => assert.match(await bank.tool('check', env), /, 0 wrong/);
  await bank.tool('night', env);
  for (let i = 0; i < 2; i++) {
    const before = list().filter((name) => name.endsWith('-daily.db') && name !== basename(places.backup));
    assert.equal(before.length, 1);
    await places.go();
    // It is still there, only under another name
    assert.deepEqual(list().filter((name) => name.endsWith('-daily.db')), [basename(places.backup)]);
    assert.ok(list().includes(before[0].replace('-daily.db', '-daily-before.db')), list().join());
    await clean();
    await bank.tool('night', env);
    await clean();
  }
  // Forward again, to the bank of before the first restore
  await wait(1100);
  const first = list().filter((name) => name.endsWith('-before-restore.db')).at(-1);
  await bank.tool('restore', String(list().indexOf(first) + 1), { ...env, input: 'yes\n' });
  await clean();
  await bank.tool('night', env);
  await clean();
});

attack('a newer backup that cannot get another name does not stop the restore, and one line says so', async (bank) => {
  await bank.customer('ali', 1000);
  const places = restoring(bank);
  places.then();
  places.today();
  await bank.tool('night', { BANK_DB: places.file });
  const said = await places.go(failing(bank, 'renameSync', /-daily\.db$/));
  assert.match(said, /The bank is back to bank-2026-12-22[\s\S]*Some newer daily backups could not get another name, so the next check may complain about the seals\./);
});

attack('the staff log, the counts, the safe and the exchange rates have seals too', async (bank) => {
  const zeynep = await bank.boss();
  await bank.customer('ali', 100_000);
  await bank.tool('rate', 'set', 'USD', '42', '43', 'zeynep');
  await bank.tool('atm', 'count', String(bank.atm.id), 'TRY', '200', '200');
  intoSafe(bank, 500);
  await bank.tool('night');
  assert.deepEqual(await wrongNow(bank, zeynep), []);
  assert.deepEqual(bank.db.prepare('SELECT log, up_to > 0 AS used FROM night_logs ORDER BY log').all().map((row) => [row.log, row.used]), [['atm_counts', 1], ['exchange_rates', 1], ['safe_moves', 1], ['staff_log', 1]]);
  const changes = [
    ['the counts of the ATMs', 'atm_counts_no_update', 'UPDATE atm_counts SET counted = expected, left_inside = expected'],
    ['the staff log', 'staff_log_no_update', "UPDATE staff_log SET detail = 'nothing' WHERE what = 'ATM counted'"],
    ['the exchange rates', 'exchange_rates_no_update', 'UPDATE exchange_rates SET buy = buy - 1'],
    ['the safe', 'safe_moves_no_update', 'UPDATE safe_moves SET amount = amount - 1'],
  ];
  for (const [name, trigger, sql] of changes) bank.db.exec(`DROP TRIGGER ${trigger}; ${sql}`);
  const broken = await wrongNow(bank, zeynep);
  for (const [name] of changes) assert.ok(broken.some((line) => line.startsWith(`${name}, night ${localDay()}: the seal is broken`)), `${name}: ${broken}`);
  // New seals: the backup still has the old ones
  await sealAgain(bank);
  assert.deepEqual((await wrongNow(bank, zeynep)).sort(), changes.map(([name]) => otherSeal(`${name}, night ${localDay()}`)).sort());
});

attack('every night seals only the new lines of the other logs, on top of the night before', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  await bank.customer('ali', 1000);
  const env = { TEST_BANK: '1' };
  await bank.tool('night', env);
  moveNights(bank, 1);
  await sealAgain(bank);
  await bank.tool('staff', 'add', 'eve', 'Eve', 'Ak');
  await bank.tool('night', env);
  assert.deepEqual(await wrongNow(bank, can), []);
  const [first, second] = bank.db.prepare("SELECT up_to, seal FROM night_logs WHERE log = 'staff_log' ORDER BY day").all();
  assert.deepEqual([first.up_to, second.up_to], [1, 2]);
  // Without the first one the second one does not fit any more
  bank.db.exec(`DROP TRIGGER night_logs_no_delete; DELETE FROM night_logs WHERE log = 'staff_log' AND day = '${localDay(-1)}'`);
  assert.match((await wrongNow(bank, can)).join(), new RegExp(`the staff log, night ${localDay()}: the seal is broken`));
});

attack('nights and backups from before the other seals are no mistake, and the next night seals all old lines', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  await bank.customer('ali', 1000);
  await bank.tool('night', { TEST_BANK: '1' });
  bank.db.exec('DROP TRIGGER night_logs_no_delete; DELETE FROM night_logs');
  mkdirSync(join(bank.dir, 'backups'));
  writeAsVersion(bank, join(bank.dir, 'backups', `bank-${localDay(-1)}_08-00-00-daily.db`), 23);
  assert.deepEqual(await wrongNow(bank, can), []);
  moveNights(bank, 1);
  rmSync(join(bank.dir, 'backups'), { recursive: true });
  await sealAgain(bank);
  await bank.tool('night', { TEST_BANK: '1' });
  assert.equal(bank.db.prepare("SELECT up_to FROM night_logs WHERE log = 'staff_log'").get().up_to, 1);
  assert.deepEqual(await wrongNow(bank, can), []);
});

attack('what a night found stays until somebody answers it, once, with the own password', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const eve = await bank.staff('eve', 'Eve Ak');
  const ali = await bank.customer('ali', 1000);
  const env = { TEST_BANK: '1' };
  const night = async () => (await get(bank, '/staff/overview', can.token)).body.night;
  bank.db.exec('UPDATE accounts SET balance = 5');
  await bank.tool('night', env);
  const mistake = `account ${ali.accountId}: the balance is 5, but its log says 1000`;
  let { open, waiting, answered } = await alarmsOf(bank, can);
  assert.ok(open.some((alarm) => alarm.text === mistake), JSON.stringify(open));
  assert.deepEqual([waiting, answered, (await night()).alarms], [open.length, [], open.length]);
  // Repaired the next day: the alarm stays, and the same mistake is not a second one
  moveNights(bank, 1);
  await sealAgain(bank);
  await bank.tool('night', env);
  assert.deepEqual((await alarmsOf(bank, can)).open, open.map((alarm) => ({ ...alarm, day: localDay(-1) })));
  bank.db.exec('UPDATE accounts SET balance = 1000');
  const { id } = open.find((alarm) => alarm.text === mistake);
  assert.equal((await get(bank, '/staff/alarms', ali.token)).status, 403);
  assert.equal((await answerIt(bank, { token: ali.token, password: PASSWORD }, id)).status, 403);
  assert.deepEqual(await said(answerIt(bank, can, id, 'typing mistake', 'wrong-password')), [403, 'wrong password']);
  for (const text of [null, '', '  ', 'ok', 'x'.repeat(151), 'a\nb', 7]) assert.equal((await answerIt(bank, can, id, text)).status, 400, String(JSON.stringify(text)));
  assert.deepEqual(await said(answerIt(bank, can, 999_999)), [400, 'there is no mistake with this number']);
  assert.equal((await alarmsOf(bank, can)).waiting, waiting);
  assert.equal((await answerIt(bank, can, id, 'x'.repeat(150))).status, 201);
  assert.deepEqual(await said(answerIt(bank, eve, id)), [409, 'somebody has already answered this']);
  ({ answered } = await alarmsOf(bank, eve));
  assert.deepEqual(answered.map((alarm) => [alarm.id, alarm.text, alarm.staff, alarm.answer]), [[id, mistake, 'Can Demir', 'x'.repeat(150)]]);
  assert.equal((await alarmsOf(bank, eve)).waiting, waiting - 1);
  // Somebody else looks at the answer
  const line = (await checksOf(bank, eve)).toLook.find((row) => row.what === 'alarm answered');
  assert.deepEqual([line.staff, line.detail], ['Can Demir', `alarm ${id}: ${'x'.repeat(150)}`]);
  assert.equal((await answerCheck(bank, can, line.id)).status, 403);
  // An answered one never comes back with the same words. Other words are a new alarm
  for (const balance of [5, 6]) {
    bank.db.exec(`UPDATE accounts SET balance = ${balance}`);
    moveNights(bank, 1);
    await sealAgain(bank);
    await bank.tool('night', env);
  }
  ({ open } = await alarmsOf(bank, can));
  assert.ok(open.every((alarm) => alarm.text !== mistake));
  assert.ok(open.some((alarm) => alarm.text === `account ${ali.accountId}: the balance is 6, but its log says 1000`));
});

attack('one night makes at most 100 new alarms, and the page gets the 50 that wait longest', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali');
  for (let i = 0; i < 130; i++) bank.db.prepare("INSERT INTO accounts (user_id, currency, balance) VALUES (?, 'TRY', 1)").run(ali.userId);
  await bank.tool('night', { TEST_BANK: '1' });
  const { open, waiting } = await alarmsOf(bank, can);
  assert.deepEqual([waiting, open.length], [100, 50]);
  assert.deepEqual(open.map((alarm) => alarm.id), Array.from({ length: 50 }, (_, i) => i + 1));
});

attack('the upgrade turns the mistakes of old nights into alarms, the same words once', async (bank) => {
  const file = join(bank.dir, 'before.db');
  const db = new DatabaseSync(file);
  db.exec(schemaOf(23));
  const add = db.prepare("INSERT INTO nights (day, up_to, checked, wrong, first_wrong, seal) VALUES (?, 0, 1, ?, ?, ?)");
  for (const [day, mistake] of [['2026-12-01', 'account 1: wrong'], ['2026-12-02', null], ['2026-12-03', 'account 1: wrong'], ['2026-12-04', 'account 2: wrong']]) add.run(day, mistake === null ? 0 : 1, mistake, 'x'.repeat(64));
  db.close();
  await bank.tool('upgrade-db', { BANK_DB: file });
  assert.deepEqual(read(file, 'SELECT day, text FROM alarms ORDER BY id'), [{ day: '2026-12-01', text: 'account 1: wrong' }, { day: '2026-12-04', text: 'account 2: wrong' }]);
});

attack('a line that says the bank went back is not hidden by the upgrade', async (bank) => {
  const file = join(bank.dir, 'before.db');
  const db = new DatabaseSync(file);
  db.exec(schemaOf(22));
  db.exec("INSERT INTO staff_log (staff_id, what, detail) VALUES (NULL, 'boss made', 'old'), (NULL, 'bank restored', 'old')");
  db.close();
  await bank.tool('upgrade-db', { BANK_DB: file });
  assert.deepEqual(read(file, 'SELECT log_id FROM staff_checks'), [{ log_id: 1 }]);
});

// ---------- Case 79: check each other ----------

const LINES = ['staff added', 'boss made', 'exchange rate'];

attack('nobody says that their own work is right, also when it was typed on the server', async (bank) => {
  const zeynep = await bank.boss();
  const can = await bank.staff('can', 'Can Demir');
  await bank.tool('rate', 'set', 'USD', '42', '43', 'zeynep');
  const about = bank.db.prepare('SELECT what FROM staff_log WHERE staff_id IS NULL AND user_id = (SELECT id FROM users WHERE username = ?) ORDER BY id').all('zeynep').map((row) => row.what);
  assert.deepEqual(about, LINES);
  const hers = await checksOf(bank, zeynep);
  // What is about Can is the only server line she may answer
  assert.deepEqual(hers.toLook.map((row) => [row.what, row.detail]), [['staff added', 'Can Demir (can)']]);
  assert.deepEqual([hers.waiting, hers.mine.n], [1, 3]);
  const theirs = await checksOf(bank, can);
  assert.deepEqual(theirs.toLook.map((row) => row.what).sort(), [...LINES].sort());
  assert.ok(theirs.toLook.every((row) => row.staff === null && row.customerId === null));
  for (const { id } of theirs.toLook) {
    assert.deepEqual(await said(answerCheck(bank, zeynep, id)), [403, 'this is your own work or about you, so somebody else has to look at it']);
    assert.equal((await answerCheck(bank, can, id)).status, 200);
  }
  // The list of what the staff did never shows a staff member as a customer
  const lines = await staffLog(bank, zeynep);
  assert.equal(lines.length, 4);
  assert.ok(lines.every((line) => line[2] === null), JSON.stringify(lines));
});

attack('ending a boss and closing a staff member say who they are about', async (bank) => {
  await bank.boss();
  await bank.staff('can', 'Can Demir');
  await bank.tool('staff', 'no-boss', 'zeynep');
  await bank.tool('staff', 'close', 'can');
  const about = (what) => bank.db.prepare('SELECT users.username FROM staff_log JOIN users ON users.id = user_id WHERE what = ?').all(what).map((row) => row.username);
  assert.deepEqual([about('boss ended'), about('staff closed')], [['zeynep'], ['can']]);
});

attack('who said right is seen, and somebody else may still say that it is not, once', async (bank) => {
  const zeynep = await bank.boss();
  const can = await bank.staff('can', 'Can Demir');
  const eve = await bank.staff('eve', 'Eve Ak');
  const ali = await bank.customer('ali', 1000);
  await bank.send('POST', `/staff/users/${ali.userId}/password`, { token: zeynep.token, body: { password: zeynep.password } });
  const { id } = (await checksOf(bank, can)).toLook.find((row) => row.what === 'password given');
  assert.equal((await answerCheck(bank, can, id)).status, 200);
  for (const staff of [zeynep, can, eve]) {
    const { right, notRight } = await checksOf(bank, staff);
    assert.deepEqual(right.map((row) => [row.id, row.staff, row.saidBy, row.mayDoubt, row.customerId]), [[id, 'Zeynep Kaya', 'Can Demir', staff !== zeynep, ali.userId]]);
    assert.ok(right[0].saidDate && right[0].date && !('name' in right[0]));
    assert.deepEqual(notRight, []);
  }
  assert.equal((await answerCheck(bank, eve, id, true)).status, 409);
  assert.equal((await answerCheck(bank, zeynep, id, false)).status, 403);
  // Also the one who said right may think again
  assert.equal((await answerCheck(bank, can, id, false)).status, 200);
  const { right, notRight } = await checksOf(bank, zeynep);
  assert.deepEqual(right, []);
  assert.deepEqual(notRight.map((row) => [row.id, row.saidBy, row.rightBy]), [[id, 'Can Demir', 'Can Demir']]);
  assert.equal((await answerCheck(bank, eve, id, false)).status, 409);
  assert.equal((await answerCheck(bank, eve, id, true)).status, 409);
  assert.throws(() => bank.db.exec('DELETE FROM staff_doubts'), /never deleted/);
  // A "not right" said at once is not doubted a second time
  const other = (await checksOf(bank, can)).toLook[0].id;
  assert.equal((await answerCheck(bank, can, other, false)).status, 200);
  assert.equal((await answerCheck(bank, eve, other, false)).status, 409);
});

attack('the list of what was called right holds 20 lines of 30 days', async (bank) => {
  const zeynep = await bank.boss();
  const can = await bank.staff('can', 'Can Demir');
  // Alone in the list, or the 20 lines would hide it anyway
  bank.db.exec("INSERT INTO staff_log (staff_id, what, detail) SELECT id, 'own money', 'old' FROM users WHERE username = 'zeynep'");
  bank.db.exec("INSERT INTO staff_checks (log_id, staff_id, fine, created_date) SELECT MAX(staff_log.id), users.id, 1, datetime('now', '-31 days') FROM staff_log, users WHERE username = 'can'");
  assert.deepEqual((await checksOf(bank, zeynep)).right, []);
  for (let i = 0; i < 22; i++) bank.db.prepare("INSERT INTO staff_log (staff_id, what, detail) VALUES ((SELECT id FROM users WHERE username = 'zeynep'), 'loan', ?)").run(`loan ${i}`);
  const ids = bank.db.prepare("SELECT id FROM staff_log WHERE what = 'loan' ORDER BY id").all().map((row) => row.id);
  const by = bank.db.prepare("SELECT id FROM users WHERE username = 'can'").get().id;
  const say = bank.db.prepare("INSERT INTO staff_checks (log_id, staff_id, fine, created_date) VALUES (?, ?, 1, datetime('now', ?))");
  ids.forEach((id, i) => say.run(id, by, i === 21 ? '-31 days' : `-${22 - i} minutes`));
  const { right } = await checksOf(bank, zeynep);
  assert.deepEqual(right.map((row) => row.detail), Array.from({ length: 20 }, (_, i) => `loan ${20 - i}`));
  assert.equal((await answerCheck(bank, zeynep, ids[0], false)).status, 403);
});

attack('many small things cannot hide a big one', async (bank) => {
  await bank.boss();
  await bank.staff('can', 'Can Demir');
  const add = (who, what, detail) => bank.db.prepare('INSERT INTO staff_log (staff_id, what, detail) VALUES ((SELECT id FROM users WHERE username = ?), ?, ?)').run(who, what, detail);
  for (let i = 0; i < 60; i++) add('can', 'money on hold', `small ${i}`);
  add('can', 'money on hold', 'last small one');
  add('can', 'company added', 'a company of can');
  add('zeynep', 'money on hold', 'one of the boss');
  const eve = await bank.staff('eve', 'Eve Ak');
  const { toLook, waiting } = await checksOf(bank, eve);
  assert.equal(toLook.length, 50);
  assert.ok(waiting > 60);
  const details = toLook.map((row) => row.detail);
  for (const detail of ['small 0', 'a company of can', 'one of the boss']) assert.ok(details.indexOf(detail) < 10 && details.includes(detail), `${detail}: ${details.indexOf(detail)}`);
  assert.ok(details.indexOf('small 1') > details.indexOf('one of the boss'));
});

attack('a closed investigation says its numbers, and leads to the customer without a name', async (bank) => {
  const zeynep = await bank.boss();
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali');
  for (let i = 0; i < 19; i++) await bank.cash('deposits', ali, 100);
  assert.equal((await bank.cash('withdrawals', ali, 100)).status, 201); // is no deposit
  await bank.cash('deposits', ali, 100);
  const [{ seen }] = (await get(bank, '/staff/investigations', can.token)).body;
  assert.equal((await bank.send('POST', '/staff/investigations/1/done', { token: can.token, body: { seen } })).status, 200);
  const line = (await checksOf(bank, zeynep)).toLook.find((row) => row.what === 'investigation closed');
  assert.deepEqual([line.detail, line.customerId], ['investigation 1: 20 deposits, 20.00 TRY', ali.userId]);
  assert.ok(!JSON.stringify(line).includes(ali.name ?? 'Ali'), JSON.stringify(line));
});

attack('a daily backup from the same second as the chosen backup gets another name too', async (bank) => {
  await bank.customer('ali', 1000);
  const places = restoring(bank);
  places.then();
  const folder = join(places.dir, 'backups');
  const chosen = 'bank-2026-12-22_10-00-00-before-v24.db';
  renameSync(places.backup, join(folder, chosen));
  await bank.customer('ayse', 500);
  places.today();
  const env = { BANK_DB: places.file };
  await bank.tool('night', env);
  const [made] = readdirSync(folder).filter((name) => name.endsWith('-daily.db'));
  renameSync(join(folder, made), places.backup);
  const list = readdirSync(folder).filter((name) => name.endsWith('.db')).sort().reverse();
  await bank.tool('restore', String(list.indexOf(chosen) + 1), { ...env, input: 'yes\n' });
  await bank.tool('night', env);
  assert.match(await bank.tool('check', env), /, 0 wrong/);
});

attack('nights after nights with other seals are one mistake, and a later crime is a new one', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali');
  const folder = join(bank.dir, 'backups');
  // A night that happened so many days ago, with the backup of its evening
  const night = async (ago) => {
    await bank.tool('night', 'today-is-right', { TEST_BANK: '1' }); // the nights are far apart
    for (const name of dailiesOf(bank).filter((name) => !name.includes('_08-00-00'))) rmSync(join(folder, name));
    bank.db.exec(`DROP TRIGGER IF EXISTS nights_no_update; DROP TRIGGER IF EXISTS night_books_no_update; DROP TRIGGER IF EXISTS night_logs_no_update;
      PRAGMA foreign_keys = OFF; ${['night_books', 'night_logs', 'nights'].map((table) => `UPDATE ${table} SET day = '${localDay(-ago)}' WHERE day = '${localDay()}';`).join(' ')}
      PRAGMA foreign_keys = ON`);
    await sealAgain(bank);
    mkdirSync(folder, { recursive: true });
    bank.db.prepare('VACUUM INTO ?').run(join(folder, `bank-${localDay(-ago)}_08-00-00-daily.db`));
  };
  // One deposit of ali gets 5.00 bigger, with every number after it, and all seals are made again
  const crime = async (nth) => {
    const { id } = bank.db.prepare('SELECT id FROM entries ORDER BY id LIMIT 1 OFFSET ?').get(nth);
    bank.db.exec(`DROP TRIGGER IF EXISTS entries_no_update; UPDATE entries SET amount = amount + 500, balance_after = balance_after + 500 WHERE id = ${id};
      UPDATE entries SET balance_before = balance_before + 500, balance_after = balance_after + 500 WHERE id > ${id}; UPDATE accounts SET balance = balance + 500 WHERE id = ${ali.accountId}`);
    await sealAgain(bank);
  };
  const seals = async () => (await wrongNow(bank, can)).filter((line) => line.includes('seal'));
  const openSeals = async () => (await alarmsOf(bank, can)).open.filter((alarm) => alarm.text.includes('seal'));
  const run = (from, to) => `night ${localDay(-from)} to ${localDay(-to)}: the seals are not the ones in the backups. Somebody changed the bank and made new seals`;

  // The computer is not on every day
  for (const ago of [30, 22, 15]) {
    await bank.cash('deposits', ali, 1000);
    await night(ago);
  }
  assert.deepEqual(await seals(), []);
  await crime(1);
  assert.deepEqual(await seals(), [run(22, 15)]);
  await night(12);
  const [alarm] = await openSeals();
  assert.equal(alarm.text, run(22, 15));
  assert.equal((await answerIt(bank, can, alarm.id)).status, 201);
  for (const ago of [9, 6, 3]) await night(ago);
  assert.deepEqual([await seals(), await openSeals()], [[run(22, 15)], []]);
  await crime(0);
  await night(1);
  assert.deepEqual((await openSeals()).map((row) => row.text), [run(30, 3)]);
});

attack('a night that fits between two others is not taken into their run', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  await bank.customer('ali', 1000);
  await bank.tool('night', { TEST_BANK: '1' });
  moveNights(bank, 2);
  await sealAgain(bank);
  await bank.tool('night', { TEST_BANK: '1' });
  moveNights(bank, 2);
  await sealAgain(bank);
  await bank.tool('night', { TEST_BANK: '1' });
  mkdirSync(join(bank.dir, 'backups'), { recursive: true });
  for (const name of dailiesOf(bank)) rmSync(join(bank.dir, 'backups', name));
  bank.db.prepare('VACUUM INTO ?').run(join(bank.dir, 'backups', `bank-${localDay()}_08-00-00-daily.db`));
  bank.db.exec(`DROP TRIGGER IF EXISTS nights_no_update; UPDATE nights SET seal = 'x' || substr(seal, 2) WHERE day IN ('${localDay(-4)}', '${localDay()}')`);
  const found = (await wrongNow(bank, can)).filter((line) => line.includes('in the backups'));
  assert.deepEqual(found, [-4, 0].map((day) => `night ${localDay(day)}: its seal is not the one in the backups. Somebody changed the bank and made new seals`));
});

// ---------- Case 80: whoever counts the cash can't look up what should be in the machine ----------

const booksFor = (bank, staff) => get(bank, '/staff/books', staff.token);
const countAs = (bank, staff, atm) => bank.send('POST', `/staff/atms/${atm.id}/count`, { token: staff.token, body: { currency: 'TRY', counted: 0, leftInside: 0, seen: atm.seen, password: staff.password } });
const atmsOf = async (bank, staff) => (await get(bank, '/staff/atms', staff.token)).body;
const sees = async (bank, staff) => {
  const { status } = await booksFor(bank, staff);
  const { body } = await get(bank, '/staff/overview', staff.token);
  assert.equal(body.seesBooks, status === 200);
  assert.equal(body.night.books.length > 0, status === 200);
  return status === 200;
};

attack('a boss sees the books and does not count, everybody else counts and does not see them', async (bank) => {
  const zeynep = await bank.boss();
  const can = await bank.staff('can', 'Can Demir');
  await bank.customer('ali', 1000);
  await bank.tool('night');
  assert.deepEqual([await sees(bank, zeynep), await sees(bank, can)], [true, false]);
  assert.deepEqual(await said(booksFor(bank, can)), [403, "only a boss sees the bank's own books"]);
  const [hers] = await atmsOf(bank, zeynep);
  assert.equal(hers.mayCount, false);
  assert.deepEqual(await said(countAs(bank, zeynep, hers)), [403, `a boss sees the bank's books, so somebody else has to count it. On the server: npm run atm count ${hers.id} TRY <counted> <left inside>`]);
  const [theirs] = await atmsOf(bank, can);
  assert.equal(theirs.mayCount, true);
  assert.equal((await countAs(bank, can, theirs)).status, 201);
  // The command on the server always works
  await bank.tool('atm', 'count', String(hers.id), 'TRY', '0', '0');
  // Not a boss any more: the bank had one, so only a boss
  await bank.tool('staff', 'no-boss', 'zeynep');
  assert.deepEqual([await sees(bank, zeynep), await sees(bank, can)], [false, false]);
  // Also not somebody who can't count any machine
  bank.db.prepare("INSERT INTO staff_log (staff_id, what, detail) VALUES (?, 'ATM new key', ?)").run(idOf(bank, 'can'), `ATM ${hers.id}, x`);
  assert.equal(await sees(bank, can), false);
});

attack('without a boss ever, only somebody who cannot count any machine sees the books', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const eve = await bank.staff('eve', 'Eve Ak');
  await bank.customer('ali', 1000);
  await bank.tool('night');
  assert.deepEqual([await sees(bank, can), await sees(bank, eve)], [false, false]);
  // As if can had given the machine of the bank its key: can counts nothing now
  bank.db.prepare("INSERT INTO staff_log (staff_id, what, detail) VALUES ((SELECT id FROM users WHERE username = 'can'), 'ATM new key', ?)").run(`ATM ${bank.atm.id}, x`);
  assert.deepEqual([await sees(bank, can), await sees(bank, eve)], [true, false]);
  await bank.tool('atm', 'add', 'Ev');
  assert.equal(await sees(bank, can), false);
  for (const { id } of bank.db.prepare('SELECT id FROM atms').all()) await bank.tool('atm', 'close', String(id));
  assert.deepEqual([await sees(bank, can), await sees(bank, eve)], [true, true]);
});

// ---------- Case 81: "Coming up" says what will really happen ----------

// Plays the next days for real, with the bank's own functions and another clock. A new day starts 5 seconds after midnight,
// and the minute after it comes too. Gives back every message to a customer: [day, user, type, amount]
async function liveOn(bank, days) {
  const module = (name) => JSON.stringify(pathToFileURL(join(root, 'src', name)).href);
  const code = `
    import { DatabaseSync } from 'node:sqlite';
    const { db } = await import(${module('db.mjs')});
    const { payTerms } = await import(${module('term-deposits.mjs')});
    const { payLoans } = await import(${module('loans.mjs')});
    const { payOrders } = await import(${module('standing-orders.mjs')});
    const real = new DatabaseSync(':memory:');
    let shift = [];
    for (const name of ['date', 'datetime', 'strftime']) {
      db.function(name, { varargs: true }, (...words) => {
        const at = words.indexOf('now');
        const all = at === -1 ? words : [...words.slice(0, at + 1), ...shift, ...words.slice(at + 1)];
        return real.prepare('SELECT ' + name + '(' + all.map(() => '?') + ') AS value').get(...all).value;
      });
    }
    const happened = [];
    let seen = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM notifications').get().id;
    for (let day = 0; day <= ${days}; day++) {
      for (const second of [5, 65]) {
        shift = day === 0 ? [] : ['localtime', 'start of day', '+' + day + ' days', '+' + second + ' seconds', 'utc'];
        await payTerms();
        await payLoans();
        await payOrders();
        const today = db.prepare("SELECT date('now', 'localtime') AS day").get().day;
        for (const row of db.prepare('SELECT * FROM notifications WHERE id > ? ORDER BY id').all(seen)) {
          seen = row.id;
          happened.push([today, row.user_id, row.type, row.amount]);
        }
      }
    }
    console.log(JSON.stringify(happened));`;
  const program = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, BANK_DB: bank.file } });
  let [text, errors] = ['', ''];
  program.stdout.on('data', (part) => { text += part; });
  program.stderr.on('data', (part) => { errors += part; });
  await once(program, 'close');
  assert.equal(errors, '');
  return JSON.parse(text);
}

const PAID = { 'time deposit': ['term paid'], 'loan payment': ['instalment', 'loan paid'], 'standing order': ['order paid'], bill: ['order paid'] };
const comingUp = async (bank, who) => (await get(bank, '/upcoming', who.token)).body.rows;
const planOf = (row) => [row.date, row.amount, row.problem, row.paidOn];

// Every payment of the list on its day, and no other one. Every order that fails on its first day, and no other one
function sameAsReal(rows, happened, who) {
  const mine = happened.filter(([, user]) => user === who.userId);
  const paid = mine.filter(([, , type]) => Object.values(PAID).flat().includes(type)).map(([day, , type, amount]) => `${day} ${Object.keys(PAID).find((kind) => PAID[kind].includes(type))} ${amount}`);
  const planned = rows.filter((row) => row.problem === null || row.paidOn !== null).map((row) => `${row.paidOn ?? row.date} ${row.kind === 'bill' ? 'standing order' : row.kind} ${row.amount}`);
  assert.deepEqual(planned.toSorted(), paid.toSorted());
  const isOrder = (row) => ['standing order', 'bill'].includes(row.kind);
  const failed = mine.filter(([, , type]) => ['order failed', 'order stopped'].includes(type)).map(([day, , type, amount]) => `${day} ${type === 'order stopped' ? 'stopped' : 'failed'} ${amount}`);
  for (const row of rows.filter(isOrder)) {
    const line = `${row.date} ${row.problem === 'stopped' ? 'stopped' : 'failed'} ${row.amount}`;
    assert.equal(failed.includes(line), row.problem !== null, line);
  }
}

attack('"Coming up" says for every day what the bank really does, for customers with every kind of trouble', async (bank) => {
  const zeynep = await bank.boss();
  const [power, water, ayse] = [await bank.customer('power', 0), await bank.customer('water', 0), await bank.customer('ayse', 0)];
  for (const company of [power, water]) assert.equal((await addCompany(bank, zeynep, company.accountId)).status, 201);
  const once = async (who, amount, day, more = {}) => assert.equal((await order(bank, who, { receiverId: ayse.accountId, amount, date: localDay(day), day: undefined, ...more })).status, 201);
  const monthly = async (who, amount, day, more = {}) => assert.equal((await order(bank, who, { receiverId: ayse.accountId, amount, day: Number(localDay(day).slice(8)), ...more })).status, 201);
  const second = async (who) => (await act(bank, who, '/accounts', { currency: 'TRY' })).body.accountId;
  const borrow = async (who, more) => {
    assert.equal((await decide(bank, zeynep, (await askLoan(bank, who, more)).body.loanId)).status, 200);
    return bank.db.prepare('SELECT instalment FROM loans WHERE user_id = ?').get(who.userId).instalment;
  };
  const dueIn = (who, day) => bank.db.prepare('UPDATE loans SET next_date = ?, day = ? WHERE user_id = ?').run(localDay(day), Number(localDay(day).slice(8)), who.userId);
  const leave = async (who, amount) => bank.transfer(who, { receiverId: ayse.accountId, amount: bank.balance(who) - amount, shownBalance: bank.balance(who), password: PASSWORD });

  // 1. The own daily limit: today, tomorrow, and two payments on one day. A payment to myself doesn't count
  const limited = await bank.customer('limited', 400_000);
  const own = await second(limited);
  assert.equal((await bank.transfer(limited, { receiverId: ayse.accountId, amount: 30_000, shownBalance: 400_000 })).status, 201);
  await act(bank, limited, '/limits', { currency: 'TRY', amount: 50_000 });
  await once(limited, 25_000, 1);
  await once(limited, 40_000, 4);
  await monthly(limited, 20_000, 4);
  await once(limited, 90_000, 6, { receiverId: own });
  await once(limited, 60_000, 8);
  // 2. The instalment is late, and the time deposit comes: the instalment takes it first, so the rent fails, and never works
  const late = await bank.customer('late', 100_000);
  const instalment = await borrow(late, { amount: 300_000, months: 12 });
  const term = (await lock(bank, late)).body.accountId;
  await leave(late, 100);
  dueIn(late, 1);
  endsIn(bank, term, 3);
  const end = Math.round((Date.parse(termOf(bank, term).end_day) - Date.parse(localDay())) / 86_400_000);
  await monthly(late, 90_000, end + 1);
  // 3. Two instalments wait already, and an own order brings the money for them. After that the loan is nearly empty again
  const saver = await bank.customer('saver', 500_000);
  const from = await second(saver);
  const two = await borrow(saver, { amount: 200_000, months: 12 });
  await bank.transfer(saver, { receiverId: from, amount: 600_000, shownBalance: 700_000 });
  await leave(saver, 5);
  bank.db.prepare('UPDATE loans SET next_date = ?, day = ?, late = 1 WHERE user_id = ?').run(localDay(-35), Number(localDay(-35).slice(8)), saver.userId);
  await once(saver, two + 10, 2, { senderId: from, receiverId: saver.accountId });
  await once(saver, two * 2, 5, { senderId: from, receiverId: saver.accountId });
  // 4. Orders that failed already: once and twice, one of them once only. And one account is frozen, the other not
  const tired = await bank.customer('tired', 1000);
  const cold = await second(tired);
  await monthly(tired, 5000, 1);
  await once(tired, 6000, 1);
  await monthly(tired, 700, 2);
  bank.db.exec("UPDATE standing_orders SET failed = 1 WHERE amount = 5000; UPDATE standing_orders SET failed = 2, next_date = date('now', 'localtime', '-2 days') WHERE amount = 6000");
  await once(tired, 100, 3, { receiverId: cold });
  await once(tired, 100, 5, { senderId: cold });
  await act(bank, tired, `/accounts/${cold}/freeze`);
  // 5. Bills: one company leaves the list, and one receiver closes the account
  const payer = await bank.customer('payer', 100_000);
  const gone = await bank.customer('gone', 0);
  for (const company of [power, water]) assert.equal((await billOrder(bank, payer, company.accountId, { day: Number(localDay(company === power ? 2 : 3).slice(8)), amount: company === power ? 1100 : 1200 })).status, 201);
  await monthly(payer, 1300, 4, { receiverId: gone.accountId });
  assert.equal((await act(bank, zeynep, `/staff/companies/${water.accountId}/end`)).status, 200);
  assert.equal((await act(bank, gone, `/accounts/${gone.accountId}/close`)).status, 200);

  // 6. What the bank pays today still counts for the limit just after midnight
  const careful = await bank.customer('careful', 400_000);
  await act(bank, careful, '/limits', { currency: 'TRY', amount: 50_000 });
  await once(careful, 30_001, 1);
  await once(careful, 25_001, 1);
  bank.db.exec("UPDATE standing_orders SET next_date = date('now', 'localtime') WHERE amount = 30001");
  // 7. An order gives up after three tries, and money that comes later is too late for it
  const broke = await bank.customer('broke', 100_000);
  endsIn(bank, (await lock(bank, broke)).body.accountId, 10);
  await once(broke, 4000, 1);

  const people = [limited, late, saver, tired, payer, careful, broke];
  const lists = await Promise.all(people.map((who) => comingUp(bank, who)));
  const before = bank.balance(limited);
  const happened = await liveOn(bank, 31);
  assert.ok(happened.length > 25, `${happened.length}`);
  people.forEach((who, i) => sameAsReal(lists[i], happened, who));
  assert.notEqual(bank.balance(limited), before);

  // The words for it, so the comparison above can't be right for two empty lists
  const [limits, lates, savers, tireds, payers, carefuls, brokes] = lists;
  assert.deepEqual(carefuls.map(planOf), [[localDay(), 30_001, null, null], [localDay(1), 25_001, 'limit', localDay(2)]]);
  assert.deepEqual([brokes.length, planOf(brokes[0])], [2, [localDay(1), 4000, 'money', null]]);
  assert.deepEqual(limits.slice(0, 5).map(planOf), [[localDay(1), 25_000, 'limit', localDay(2)], [localDay(4), 40_000, null, null], [localDay(4), 20_000, 'limit', localDay(5)], [localDay(6), 90_000, null, null], [localDay(8), 60_000, 'limit', null]]);
  assert.deepEqual(lates.slice(0, 3).map(planOf), [[localDay(1), instalment, 'money', localDay(end)], [localDay(end), 100_000 + earns(termOf(bank, term)), null, null], [localDay(end + 1), 90_000, 'money', null]]);
  assert.deepEqual(savers.slice(0, 2).map(planOf), [[localDay(), two, 'money', localDay(2)], [localDay(), two, 'money', localDay(5)]]);
  assert.deepEqual(tireds.filter((row) => row.date === localDay()).map(planOf), [[localDay(), 6000, 'money', null]]);
  assert.deepEqual(tireds.filter((row) => row.accountId === cold).map(planOf), [[localDay(5), 100, 'frozen', null]]);
  assert.deepEqual(payers.filter((row) => row.problem !== null).map(planOf), [[localDay(3), 1200, 'stopped', null], [localDay(4), 1300, 'stopped', null]]);
  assert.ok(payers.some((row) => row.kind === 'bill' && row.amount === 1100 && row.problem === null));
});

// ---------- Case 82: going back wakes up nothing the customer ended, and forgets no "not right" ----------

const done = async (answer) => { const { status, body } = await answer; assert.ok(status < 300, `${status} ${body.error}`); return body; };
const newAccount = async (bank, who, more = {}) => (await done(act(bank, who, '/accounts', { currency: 'TRY', ...more }))).accountId;
const closeIt = (bank, who, id) => done(act(bank, who, `/accounts/${id}/close`));
const statusOf = (file, id) => read(file, `SELECT status FROM accounts WHERE id = ${id}`)[0].status;
const openAgain = /Closed by the customer, but open again because something is still in it in the backup: account ([\d, ]+)/;

attack('a refused or cancelled money request stays that way after going back, and a paid one waits again', async (bank) => {
  const [ali, ayse, veli] = [await bank.customer('ali', 50_000), await bank.customer('ayse', 50_000), await bank.customer('veli', 50_000)];
  const ids = [];
  for (const [who, payer] of [[ali, ayse], [ayse, ali], [veli, ayse], [veli, ali]]) ids.push((await done(askFor(bank, who, payer.accountId))).id);
  const places = restoring(bank);
  places.then();
  await done(act(bank, ayse, `/requests/${ids[0]}/refuse`));
  await done(act(bank, ayse, `/requests/${ids[1]}/cancel`));
  await done(act(bank, ayse, `/requests/${ids[2]}/pay`, { shownBalance: 50_000 }));
  places.today();
  assert.match(await places.go(), /Money requests that were cancelled or refused stay that way: 2\r?\n/);
  assert.deepEqual(read(places.file, 'SELECT status FROM money_requests ORDER BY id').map((row) => row.status), ['refused', 'cancelled', 'waiting', 'waiting']);
  assert.match(places.logged()[0].detail, /, 2 requests$/);
  // The same number, but another request: nothing is taken over
  places.today();
  run(places.file, "UPDATE money_requests SET request_id = 'other-' || id WHERE id = 1; UPDATE money_requests SET created_date = '2000-01-01' WHERE id = 2");
  assert.doesNotMatch(await places.go(), /Money requests/);
});

attack('an account the customer closed is closed again when it is empty in the backup too, with everything that ends with it', async (bank) => {
  const ali = await bank.customer('ali', 50_000);
  const busy = await newAccount(bank, ali);
  await done(act(bank, ali, `/accounts/${busy}/goal`, { amount: 900 }));
  const { orderId } = await done(order(bank, ali, { senderId: busy, receiverId: ali.accountId }));
  const asked = (await done(askFor(bank, ali, 999, { receiverId: busy }))).id;
  const { loanId } = await done(askLoan(bank, ali, { accountId: busy }));
  const places = restoring(bank);
  places.then();
  await closeIt(bank, ali, busy);
  places.today();
  // The bank of today forgot why these ended: closing the account has to end them too, not only the other rules
  run(places.file, `UPDATE standing_orders SET status = 'active'; UPDATE money_requests SET status = 'waiting'; UPDATE loans SET state = 'waiting', decided_date = NULL`);
  const said = await places.go();
  assert.match(said, new RegExp(`Closed again: account ${busy}\\r?\\n`));
  assert.doesNotMatch(said, openAgain);
  assert.deepEqual([statusOf(places.file, busy), statusOf(places.file, ali.accountId)], ['closed', 'active']);
  assert.deepEqual(read(places.file, `SELECT (SELECT status FROM standing_orders WHERE id = ${orderId}) AS o, (SELECT status FROM money_requests WHERE id = ${asked}) AS r, (SELECT state FROM loans WHERE id = ${loanId}) AS l, (SELECT COUNT(*) FROM savings_goals) AS g`), [{ o: 'closed', r: 'cancelled', l: 'cancelled', g: 0 }]);
  assert.match(places.logged()[0].detail, /1 closed/);
  assert.match(await bank.tool('check', { BANK_DB: places.file }), /0 wrong/);
});

attack('a closed account that still has something in it in the backup is open again, and the bank says which', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const [rich, cold, hold, saver, debtor, locker] = await Promise.all([['rich', 1000], ['cold', 1000], ['hold', 1000], ['saver', 1000], ['debtor', 0], ['locker', 200_000]].map(([name, money]) => bank.customer(name, money)));
  const ids = { rich: rich.accountId, cold: await newAccount(bank, cold), hold: hold.accountId, saver: await newAccount(bank, saver, { savings: true }), debtor: debtor.accountId, locker: await newAccount(bank, locker) };
  const spare = await newAccount(bank, rich);
  const other = await newAccount(bank, debtor);
  await done(act(bank, cold, `/accounts/${ids.cold}/freeze`));
  await bank.cash('withdrawals', hold, 1000, 'W-hold');
  bank.db.prepare("UPDATE savings_accounts SET next_month = strftime('%Y-%m', 'now', 'localtime', 'start of month', '-1 day')").run();
  const { loanId } = await done(askLoan(bank, debtor));
  await done(decide(bank, can, loanId));
  await bank.transfer(debtor, { receiverId: other, amount: 1_000_000, shownBalance: 1_000_000 });
  await bank.transfer(locker, { receiverId: ids.locker, amount: 100_000, shownBalance: 200_000 });
  const term = (await done(lock(bank, locker, { fromId: ids.locker, shownBalance: 100_000 }))).accountId;
  const places = restoring(bank);
  places.then();
  // Today nothing hangs on them any more
  await bank.transfer(rich, { receiverId: spare, amount: 1000, shownBalance: 1000 });
  await done(act(bank, locker, `/terms/${term}/end`, { password: PASSWORD }));
  await bank.transfer(locker, { senderId: ids.locker, receiverId: locker.accountId, amount: 100_000, shownBalance: 100_000 });
  bank.db.exec(`DELETE FROM frozen_accounts; UPDATE savings_accounts SET next_month = strftime('%Y-%m', 'now', 'localtime');
    UPDATE withdrawals SET state = 'paid', decided_by = 'atm', decided_date = CURRENT_TIMESTAMP; UPDATE loans SET state = 'paid', remaining = 0`);
  for (const [who, id] of [[rich, ids.rich], [cold, ids.cold], [hold, ids.hold], [saver, ids.saver], [debtor, ids.debtor], [locker, ids.locker]]) await closeIt(bank, who, id);
  places.today();
  const said = await places.go();
  assert.deepEqual(openAgain.exec(said)?.[1].split(', ').map(Number), Object.values(ids).sort((a, b) => a - b));
  assert.doesNotMatch(said, /Closed again/);
  for (const id of Object.values(ids)) assert.equal(statusOf(places.file, id), 'active');
  // The time deposit has its money again and runs. The bank closed its account, not the customer, so it is not in the list
  assert.match(said, /Time deposits that were ended early run again, with their money in them: 1\. The customer can end them again/);
  assert.deepEqual([read(places.file, 'SELECT state FROM term_deposits')[0].state, statusOf(places.file, term)], ['active', 'active']);
  assert.match(await bank.tool('check', { BANK_DB: places.file }), /0 wrong/);
  // One that came to its last day was not ended early
  places.today();
  run(places.file, "UPDATE term_deposits SET state = 'paid'");
  assert.doesNotMatch(await places.go(), /ended early/);
});

// Four ATMs were added, so there are four lines to answer
async function fourLines(bank) {
  const zeynep = await bank.boss();
  const [can, eve] = [await bank.staff('can', 'Can Demir'), await bank.staff('eve', 'Eve Ak')];
  for (const place of ['Ulus', 'Kizilay', 'Bahce', 'Cankaya']) await done(newAtm(bank, zeynep, { place }));
  const lines = (await checksOf(bank, can)).toLook.filter((row) => row.what === 'ATM added').map((row) => row.id);
  return { can, eve, lines };
}
const answers = (file) => read(file, 'SELECT log_id, staff_id, fine FROM staff_checks ORDER BY log_id').map((row) => Object.values(row));
const doubts = (file) => read(file, 'SELECT log_id, staff_id FROM staff_doubts ORDER BY log_id').map((row) => Object.values(row));

for (const version of [22, 23, 24, 25, 26, 27, 28]) {
  attack(`"not right" is not lost by going back to a backup of version ${version}, and "right" is asked again`, async (bank) => {
    const { can, eve, lines: [first, second, third, fourth] } = await fourLines(bank);
    await done(answerCheck(bank, can, first, true));
    const places = restoring(bank);
    writeAsVersion(bank, places.backup, version);
    await done(answerCheck(bank, eve, first, false)); // a doubt about a "right" of before
    await done(answerCheck(bank, can, second, false));
    await done(answerCheck(bank, can, third, true)); // only a "right"
    await done(answerCheck(bank, can, fourth, true));
    await done(answerCheck(bank, eve, fourth, false));
    places.today();
    const said = await places.go();
    const [canId, eveId] = [idOf(bank, 'can'), idOf(bank, 'eve')];
    const [kept, lost, actions] = { 22: [0, 3, 6], 23: [2, 1, 3], 24: [3, 0, 2], 25: [3, 0, 2], 26: [3, 0, 2], 27: [3, 0, 2], 28: [3, 0, 2] }[version];
    if (kept > 0) assert.match(said, new RegExp(`What somebody said is not right stays not right: ${kept}\\r?\\n`));
    else assert.doesNotMatch(said, /stays not right/);
    if (lost > 0) assert.match(said, new RegExp(`this backup can't remember it: ${lost}\\. Look at "Check each other" in the bank of before`));
    else assert.doesNotMatch(said, /can't remember it/);
    assert.match(said, new RegExp(`${actions} things the staff did are only in the bank of before`));
    if (version >= 23) assert.deepEqual(answers(places.file).filter(([id]) => id >= first), [[first, canId, 1], [second, canId, 0], [fourth, eveId, 0]]);
    if (version >= 24) assert.deepEqual(doubts(places.file), [[first, eveId]]);
  });
}

attack('"not right" from somebody or about a line the backup does not know is counted as lost, and nothing is said twice', async (bank) => {
  const { can, lines: [first, second] } = await fourLines(bank);
  await done(answerCheck(bank, can, second, false));
  const places = restoring(bank);
  places.then();
  const yeni = await bank.staff('yeni', 'Yeni Kisi');
  await done(answerCheck(bank, yeni, first, false));
  places.today();
  const said = await places.go();
  assert.match(said, /can't remember it: 1\./);
  assert.doesNotMatch(said, /stays not right/);
  assert.deepEqual(answers(places.file).map(([id]) => id), [second]);
  // The same number, but another line
  places.today();
  run(places.file, `DROP TRIGGER staff_log_no_update; UPDATE staff_log SET created_date = '2000-01-01' WHERE id = ${first}`);
  assert.doesNotMatch(await places.go(), /not right/);
});

attack('the line in the staff log has at most 200 letters, and no number in it is cut', async (bank) => {
  await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 1000);
  const places = restoring(bank);
  places.then();
  await bank.cash('deposits', ali, 100);
  await bank.tool('staff', 'close', 'can');
  places.today();
  // The lost movement still fits, the staff member who left does not
  const code = `import { keepLockedOut } from ${JSON.stringify(pathToFileURL(join(root, 'tools', 'restore-safety.mjs')).href)};
    keepLockedOut(${JSON.stringify(places.backup)}, ${JSON.stringify(places.file)}, 'bank-' + 'x'.repeat(160) + '.db');`;
  const [exitCode] = await once(spawn(process.execPath, ['--input-type=module', '-e', code]), 'close');
  assert.equal(exitCode, 0);
  const [{ detail }] = read(places.backup, "SELECT detail FROM staff_log WHERE what = 'bank restored'");
  assert.equal(detail, `bank-${'x'.repeat(160)}.db: 1 movements lost`);
});

// ---------- Case 83: the safe ----------

const safeOf = async (bank, staff) => done(await get(bank, '/staff/safe', staff.token));
const countBag = (bank, staff, id, amount, password = staff.password) => bank.send('POST', `/staff/safe/bags/${id}`, { token: staff.token, body: { amount, password } });
const inSafe = (bank, currency = 'TRY') => bank.db.prepare('SELECT COALESCE(SUM(amount), 0) AS n FROM safe_moves WHERE currency = ?').get(currency).n;
const safeRows = (db) => db.prepare('SELECT currency, kind, count_id, expected, amount, staff_id FROM safe_moves ORDER BY id').all().map((row) => Object.values(row));

attack('cash from an ATM is a bag until somebody else counted it into the safe, and nobody hears before what should be in it', async (bank) => {
  const zeynep = await bank.boss();
  const [can, eve, deniz] = [await bank.staff('can', 'Can Demir'), await bank.staff('eve', 'Eve Ak'), await bank.staff('deniz', 'Deniz Su')];
  const id = bank.atm.id;
  await bank.customer('ali', 100_000);
  const { bag } = await done(await countIt(bank, can, id, { counted: 100_000, leftInside: 30_000 }));
  // Nobody may find the 700.00 or the 300.00 that make it, in any list
  for (const who of [zeynep, can, eve]) {
    for (const path of ['/staff/safe', '/staff/atms', '/staff/checks', '/staff/overview', ...(who === zeynep ? ['/staff/log', '/staff/books'] : [])]) {
      const text = JSON.stringify(await done(await get(bank, path, who.token)));
      assert.doesNotMatch(text, /(?<!\d)[37]0_?000(?!\d)|(?<!\d)[37]00\.00/, `${who.username ?? who.name} ${path}`);
    }
  }
  assert.deepEqual((await atmRow(bank, eve, id)).counts.map((c) => [c.bag, c.leftInside, c.counted]), [[true, null, 100_000]]);
  assert.deepEqual((await safeOf(bank, eve)).bags.map((b) => [b.id, b.atmId, b.currency, b.staff, b.mayCount]), [[bag, id, 'TRY', 'Can Demir', true]]);
  assert.deepEqual((await safeOf(bank, can)).bags.map((b) => b.mayCount), [false]);
  const no = await countBag(bank, can, bag, 70_000);
  assert.deepEqual([no.status, no.body.error], [403, `you counted this ATM, so somebody else has to count the bag. On the server: npm run safe bag ${bag} <amount>`]);
  // Whoever counts the machine again hears what stayed inside, and with it what is in the bag (only possible in a bank from before #89)
  bank.db.prepare('INSERT INTO atm_counts (atm_id, currency, staff_id, expected, counted, left_inside, up_to) VALUES (?, ?, ?, 30000, 30000, 30000, 1)').run(id, 'TRY', idOf(bank, 'deniz'));
  assert.equal((await countBag(bank, deniz, bag, 70_000)).status, 403);
  assert.equal((await safeOf(bank, deniz)).bags[0].mayCount, false);
  // A count of another currency or machine says nothing about it
  await done(await countIt(bank, eve, id, { currency: 'USD' }));
  await done(await countIt(bank, eve, bank.addAtm().id));

  assert.equal((await countBag(bank, eve, bag, 69_000, 'wrong')).status, 403);
  assert.equal(inSafe(bank), 0);
  assert.deepEqual(await done(await countBag(bank, eve, bag, 69_000)), { atmId: id, currency: 'TRY', expected: 70_000, counted: 69_000, difference: -1000 });
  const again = await countBag(bank, zeynep, bag, 69_000);
  assert.deepEqual([again.status, again.body.error, inSafe(bank)], [409, 'this bag is in the safe already', 69_000]);
  const now = await safeOf(bank, can);
  assert.deepEqual([now.safe, now.bags, now.moves.map((m) => [m.kind, m.atmId, m.amount, m.difference, m.staff])], [[{ currency: 'TRY', amount: 69_000 }], [], [['from ATM', id, 69_000, -1000, 'Eve Ak']]]);
  assert.equal(bank.db.prepare("SELECT detail FROM staff_log WHERE what = 'bag counted'").get().detail, `ATM ${id}, TRY: 690.00 in the bag, 10.00 missing`);
  assert.ok((await checksOf(bank, can)).toLook.some((row) => row.what === 'bag counted'));
  // And now everybody sees what stayed inside
  assert.equal((await atmRow(bank, eve, id)).counts.find((c) => c.currency === 'TRY').leftInside, 30_000);
  assert.throws(() => bank.db.exec('UPDATE safe_moves SET amount = 1'), /never changed/);
  assert.throws(() => bank.db.exec('DELETE FROM safe_moves'), /never deleted/);
});

attack('a bag needs a staff login, a good number and a good amount, and two people at once count it once', async (bank) => {
  const [can, eve, deniz] = [await bank.staff('can', 'Can Demir'), await bank.staff('eve', 'Eve Ak'), await bank.staff('deniz', 'Deniz Su')];
  const ali = await bank.customer('ali', 100_000);
  const { bag } = await done(await countIt(bank, can, bank.atm.id, { counted: 100_000 }));
  const none = await done(await countIt(bank, can, bank.atm.id, { currency: 'USD' }));
  assert.equal(none.bag, null);
  assert.equal((await get(bank, '/staff/safe', ali.token)).status, 403);
  assert.equal((await countBag(bank, ali, bag, 100_000)).status, 403);
  for (const amount of [-1, 1.5, '100', null, undefined, 9007199254740992]) assert.equal((await countBag(bank, eve, bag, amount)).status, 400, String(amount));
  for (const id of [999, 'abc', '-1', none.id]) assert.equal((await countBag(bank, eve, id, 100)).status, 400, String(id));
  const noBag = bank.db.prepare('SELECT MAX(id) AS id FROM atm_counts').get().id;
  assert.deepEqual([(await countBag(bank, eve, noBag, 100)).body.error, inSafe(bank)], ['there is no bag with this number', 0]);
  const both = await Promise.all([eve, deniz, eve, deniz].map((who) => countBag(bank, who, bag, 100_000)));
  assert.deepEqual(both.map((answer) => answer.status).sort(), [201, 409, 409, 409]);
  assert.equal(inSafe(bank), 100_000);
  assert.equal(bank.errors, '');
});

attack('an ATM is filled from the safe, never with more than is in it, and own money comes only over the server', async (bank) => {
  const zeynep = await bank.boss();
  const can = await bank.staff('can', 'Can Demir');
  const id = bank.atm.id;
  const fill = (leftInside, currency = 'TRY') => found(countIt(bank, can, id, { currency, counted: 0, leftInside }));
  assert.deepEqual(await fill(100), [409, 'there are only 0.00 TRY in the safe']);
  assert.match(await bank.tool('safe', 'in', 'TRY', '300,00'), /In the safe now: 300\.00 TRY/);
  assert.deepEqual(await fill(30_001), [409, 'there are only 300.00 TRY in the safe']);
  assert.deepEqual(await fill(100, 'USD'), [409, 'there are only 0.00 USD in the safe']);
  await assert.rejects(bank.tool('atm', 'count', String(id), 'TRY', '0', '300.01'), /only 300\.00 TRY/);
  assert.equal(counts(bank), 0, 'nothing of a refused count is saved');
  assert.deepEqual(bank.db.prepare('SELECT what FROM staff_log').all().map((row) => row.what).filter((what) => what === 'ATM counted'), []);
  assert.deepEqual(await fill(20_000), [0, 0, 0]);
  assert.equal(inSafe(bank), 10_000);
  await assert.rejects(bank.tool('safe', 'out', 'TRY', '100.01'), /only 100\.00 TRY/);
  for (const words of [['in', 'TRY', '0'], ['in', 'GBP', '5'], ['in', 'TRY', '-5'], ['out', 'TRY', 'x'], ['bag', 'x', '5'], ['bag', '1', '5']]) {
    await assert.rejects(bank.tool('safe', ...words), /Refused, nothing was changed/, words.join(' '));
  }
  assert.match(await bank.tool('safe', 'out', 'TRY', '100'), /In the safe now: 0\.00 TRY/);
  await bank.tool('safe', 'in', 'USD', '7');
  const { TRY, USD } = await booksNow(bank, zeynep);
  assert.deepEqual([TRY.machines, TRY.safe, TRY.ownMoney, TRY.own, TRY.fits, TRY.bags], [20_000, 0, 20_000, 20_000, true, 0]);
  assert.deepEqual([USD.safe, USD.own, USD.fits], [700, 700, true]);
  assert.deepEqual((await checksOf(bank, can)).toLook.filter((row) => row.what === 'own money').map((row) => [row.staff, row.detail]), [[null, '300.00 TRY into the safe'], [null, '100.00 TRY out of the safe'], [null, '7.00 USD into the safe']]);
  // One staff member alone: the server command counts the bag
  assert.match(await bank.tool('atm', 'count', String(id), 'TRY', '200', '50'), /on its way to the safe\. Somebody else counts it: on the staff page, or npm run safe bag (\d+) <amount>/);
  assert.match(await bank.tool('safe'), /In the safe: 7\.00 USD[\s\S]*Bag (\d+): TRY from ATM \d+ \([^)]+\), taken out by somebody on the server[\s\S]*1 bag is on the way/);
  assert.match(await bank.tool('safe', 'bag', String((await safeOf(bank, can)).bags[0].id), '151'), /expected 150\.00 TRY, you counted 151\.00: 1\.00 too much/);
});

attack('the books know where the cash is: machines and bags are one number, and what a bag lost is lost', async (bank) => {
  const zeynep = await bank.boss();
  const [can, eve] = [await bank.staff('can', 'Can Demir'), await bank.staff('eve', 'Eve Ak')];
  const other = bank.addAtm();
  const ali = await bank.customer('ali', 100_000);
  await bank.cash('deposits', ali, 20_000, undefined, other.key);
  const book = async () => { const { TRY } = await booksNow(bank, zeynep); return [TRY.machines, TRY.bags, TRY.safe, TRY.cash, TRY.counted, TRY.own, TRY.fits]; };
  assert.deepEqual(await book(), [120_000, 0, 0, 120_000, 0, 0, true]);
  const { bag } = await done(await countIt(bank, can, bank.atm.id, { counted: 100_000, leftInside: 40_000 }));
  assert.deepEqual(await book(), [120_000, 1, 0, 120_000, 0, 0, true], 'a waiting bag changes nothing');
  await bank.cash('deposits', ali, 1000);
  await bank.cash('withdrawals', ali, 3000, 'W-1');
  await bank.result('W-1', 'paid');
  await bank.cash('withdrawals', ali, 5000, 'W-2');
  await bank.result('W-2', 'jammed');
  assert.deepEqual(await book(), [118_000, 1, 0, 118_000, 0, 0, true]);
  await done(await countBag(bank, eve, bag, 55_000));
  assert.deepEqual(await book(), [58_000, 0, 55_000, 113_000, -5000, -5000, true]);
  // Money from the safe goes into the other machine
  await done(await countIt(bank, can, other.id, { counted: 20_000, leftInside: 50_000 }));
  assert.deepEqual(await book(), [88_000, 0, 25_000, 113_000, -5000, -5000, true]);
  assert.deepEqual((await done(await get(bank, '/staff/check', can.token))).wrong, []);
  // Somebody changes what should have been in the bag by hand
  bank.db.exec("DROP TRIGGER safe_moves_no_update; UPDATE safe_moves SET expected = 55000 WHERE kind = 'from ATM'");
  assert.equal((await book()).at(-1), false);
  assert.match((await done(await get(bank, '/staff/check', can.token))).wrong.join(), /the TRY book: it does not fit by 50.00 TRY, a balance, a loan or the safe was changed by hand/);
});

attack('a safe that is too full is refused, and does not break the page', async (bank) => {
  const [can, eve] = [await bank.staff('can', 'Can Demir'), await bank.staff('eve', 'Eve Ak')];
  await bank.customer('ali', 100);
  const { bag } = await done(await countIt(bank, can, bank.atm.id, { counted: 100 }));
  intoSafe(bank, 5);
  const no = await countBag(bank, eve, bag, Number.MAX_SAFE_INTEGER);
  assert.deepEqual([no.status, no.body.error, inSafe(bank)], [400, 'this is more cash than a safe can hold', 5]);
  assert.equal((await countBag(bank, eve, bag, Number.MAX_SAFE_INTEGER - 5)).status, 201);
  assert.equal((await safeOf(bank, eve)).safe[0].amount, Number.MAX_SAFE_INTEGER);
  assert.equal(bank.errors, '');
});

attack('the safe is in the seal of the night: a changed line is found', { night: true }, async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  intoSafe(bank, 50_000);
  await bank.tool('night');
  assert.deepEqual((await done(await get(bank, '/staff/check', can.token))).wrong, []);
  bank.db.exec('DROP TRIGGER safe_moves_no_update; UPDATE safe_moves SET amount = 40000');
  assert.match((await done(await get(bank, '/staff/check', can.token))).wrong.join(), /the safe, night \d{4}-\d\d-\d\d: the seal is broken/);
});

attack('old counts come into the safe with the upgrade: never below 0, no old bag waits, old seals stay right', async (bank) => {
  const { db, file } = await oldBank(bank, 24);
  const add = (currency, counted, left) => db.prepare('INSERT INTO atm_counts (atm_id, currency, expected, counted, left_inside, up_to) VALUES (1, ?, 0, ?, ?, 0)').run(currency, counted, left);
  add('TRY', 100, 40); add('TRY', 40, 540); add('USD', 0, 70); add('TRY', 540, 540); add('TRY', 540, 0); add('USD', 70, 90); add('EUR', 30, 10);
  db.exec(`INSERT INTO nights (day, up_to, checked, wrong, seal) VALUES ('2026-12-01', 0, 0, 0, '${'a'.repeat(64)}'); INSERT INTO night_logs VALUES ('2026-12-01', 'atm_counts', 7, '${'b'.repeat(64)}')`);
  db.close();
  assert.match(await bank.tool('upgrade-db', { BANK_DB: file }), /Upgraded to version 28/);
  const after = new DatabaseSync(file);
  assert.deepEqual(safeRows(after).slice(0, 2).sort(), [['TRY', 'own money', null, null, 440, null], ['USD', 'own money', null, null, 90, null]]);
  assert.deepEqual(safeRows(after).slice(2), [
    ['TRY', 'from ATM', 1, 60, 60, null], ['TRY', 'to ATM', 2, null, -500, null], ['USD', 'to ATM', 3, null, -70, null],
    ['TRY', 'from ATM', 5, 540, 540, null], ['USD', 'to ATM', 6, null, -20, null], ['EUR', 'from ATM', 7, 20, 20, null]]);
  const lowest = after.prepare('SELECT MIN(inside) AS n FROM (SELECT SUM(amount) OVER (PARTITION BY currency ORDER BY id) AS inside FROM safe_moves)').get().n;
  assert.equal(lowest, 0);
  assert.deepEqual(Object.values(after.prepare('SELECT * FROM night_logs').get()), ['2026-12-01', 'atm_counts', 7, 'b'.repeat(64)]);
  assert.throws(() => after.exec('DELETE FROM night_logs'), /never deleted/);
  assert.deepEqual(shape(after), shape(bank.db));
  after.close();
});

// ---------- Case 84: the bank's days ----------

attack('the days of the bank: 31 at a time, holes are counted, and the books only for people who may see them', async (bank) => {
  const zeynep = await bank.boss();
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali');
  assert.deepEqual(await done(await get(bank, '/staff/days', can.token)), { days: [], next: null });
  const night = (day) => bank.db.prepare('INSERT INTO nights (day, up_to, checked, wrong, seal) VALUES (?, 0, 3, 0, ?)').run(day, 'a'.repeat(64));
  const book = (day, currency, own) => bank.db.prepare('INSERT INTO night_books (day, currency, has, owes, own) VALUES (?, ?, ?, 0, ?)').run(day, currency, own, own);
  const first = new Date('2026-10-01T00:00:00Z');
  const dayAt = (i) => new Date(first.getTime() + i * 86_400_000).toISOString().slice(0, 10);
  const all = [];
  for (let i = 0; i < 40; i++) if (i < 20 || i > 24) all.push(dayAt(i));
  for (const day of all) night(day); // 35 days, five are missing
  book(dayAt(8), 'TRY', 900);
  book(dayAt(9), 'TRY', 100); book(dayAt(9), 'USD', -5);
  const page = await done(await get(bank, '/staff/days', zeynep.token));
  assert.deepEqual(page.days.map((d) => d.day), all.toReversed().slice(0, 31));
  assert.equal(page.next, all.toReversed()[30]);
  assert.deepEqual(page.days.filter((d) => d.notChecked > 0).map((d) => [d.day, d.notChecked]), [[dayAt(25), 5]]);
  assert.deepEqual(page.days.find((d) => d.day === dayAt(9)).books, [{ currency: 'USD', own: -5, change: -5 }, { currency: 'TRY', own: 100, change: -800 }]);
  const older = await done(await get(bank, `/staff/days?before=${page.next}`, zeynep.token));
  assert.deepEqual([older.days.map((d) => d.day), older.next], [all.toReversed().slice(31), null]);
  // The books of a night say what should be in the machines
  assert.doesNotMatch(JSON.stringify(await done(await get(bank, '/staff/days', can.token))), /own|change/);
  for (const before of ['x', '2026-10-1', '2020-01-01', "' OR 1"]) assert.equal((await get(bank, `/staff/days?before=${encodeURIComponent(before)}`, can.token)).status, 400, before);
  assert.equal((await get(bank, '/staff/days', ali.token)).status, 403);
  // A day that was closed while the clock was wrong stays where it was closed
  night('2026-01-01');
  assert.deepEqual((await done(await get(bank, '/staff/days', can.token))).days.slice(0, 2).map((d) => [d.day, d.notChecked]), [['2026-01-01', 0], [dayAt(39), 0]]);
  assert.equal(bank.errors, '');
});

// ---------- Case 87: is today really today? ----------

const closedOn = (bank, day) => bank.db.prepare('INSERT INTO nights (day, up_to, checked, wrong, seal) VALUES (?, 0, 0, 0, ?)').run(day, 'x'.repeat(64));
const strangeNow = async (bank, staff) => (await done(await get(bank, '/staff/overview', staff.token))).strange;
const sayRight = (bank, staff, day = localDay(), password = staff.password) => bank.send('POST', '/staff/clock', { token: staff.token, body: { day, password } });
const NOT_SURE = [409, 'the bank is not sure which day it is, a staff member has to look first'];

attack('the bank asks which day it is: more than 10 days after the last closed one, or before it', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  assert.equal(await strangeNow(bank, can), null, 'a new bank has nothing to compare with');
  // The newest one counts, not the highest day: a closed day of "next year" is forgotten after the next night
  for (const [ago, strange] of [[-400, true], [11, true], [10, false], [0, false], [-1, true], [9, false], [30, true]]) {
    closedOn(bank, localDay(-ago));
    assert.deepEqual(await strangeNow(bank, can), strange ? { day: localDay(), lastClosed: localDay(-ago) } : null, `closed ${ago} days ago`);
  }
});

attack('while the bank is not sure, nothing happens by date, but customers send money and take cash. After a yes everything happens', { orderSeconds: 1, night: true }, async (bank) => {
  const zeynep = await bank.boss();
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 1_000_000);
  const ayse = await bank.customer('ayse', 50_000);
  const term = (await done(await lock(bank, ali))).accountId;
  const { loanId } = await done(await askLoan(bank, ayse));
  const body = { senderId: ali.accountId, receiverId: ayse.accountId, amount: 700, day: 5, requestId: randomUUID(), password: PASSWORD };
  await done(await act(bank, ali, '/orders', body));
  await until(() => nightsOf(bank).length === 1 && readdirSync(join(bank.dir, 'backups')).some((name) => name.endsWith('daily.db')));
  // First the day is strange, and then everything is due
  bank.db.exec('PRAGMA foreign_keys = OFF; DROP TRIGGER nights_no_update; DROP TRIGGER night_logs_no_update; DROP TRIGGER night_books_no_update; BEGIN');
  for (const table of ['nights', 'night_logs', 'night_books']) bank.db.exec(`UPDATE ${table} SET day = date(day, '-11 days')`);
  bank.db.exec('COMMIT');
  bank.db.exec(`UPDATE standing_orders SET next_date = '${localDay()}'`);
  endsIn(bank, term, 0);
  await new Promise((resolve) => { setTimeout(resolve, 3500); }); // three rounds of the server
  assert.deepEqual([bank.db.prepare('SELECT state FROM term_deposits').get().state, bank.db.prepare('SELECT next_date FROM standing_orders').get().next_date, nightsOf(bank).length], ['active', localDay(), 1]);

  const answer = async (sent) => { const { status, body: said } = await sent; return [status, said.error]; };
  assert.deepEqual(await answer(lock(bank, ali)), NOT_SURE);
  assert.deepEqual(await answer(askLoan(bank, ali)), NOT_SURE);
  assert.deepEqual(await answer(decide(bank, can, loanId)), NOT_SURE);
  assert.deepEqual(await answer(act(bank, ali, '/orders', { ...body, requestId: randomUUID() })), NOT_SURE);
  assert.ok((await act(bank, ali, '/orders', body)).status < 300, 'the same message again is only answered');
  const { number } = await done(await bank.transfer(ali, { receiverId: ayse.accountId, amount: 100, shownBalance: bank.balance(ali) }));
  assert.ok(number !== null);
  assert.ok((await bank.cash('withdrawals', ayse, 1000)).status < 300);

  assert.equal((await sayRight(bank, can, localDay(), 'wrong')).status, 403);
  assert.equal((await sayRight(bank, ali, localDay(), PASSWORD)).status, 403);
  // The page was open since yesterday
  for (const day of [localDay(-1), localDay(1), undefined, 'x']) assert.deepEqual(await answer(sayRight(bank, can, day ?? null)), [409, 'it is another day now, please look again']);
  assert.notEqual(await strangeNow(bank, can), null);
  const both = await Promise.all([can, zeynep, can, zeynep].map((who) => sayRight(bank, who)));
  assert.deepEqual(both.map(({ status, body: said }) => [status, said.day]), Array(4).fill([200, localDay()]));
  assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM clock_checks').get().n, 1);
  assert.equal(bank.db.prepare("SELECT COUNT(*) AS n FROM staff_log WHERE what = 'day confirmed'").get().n, 1);
  assert.equal([...(await checksOf(bank, can)).toLook, ...(await checksOf(bank, zeynep)).toLook].filter((row) => row.what === 'day confirmed').length, 1, 'somebody else looks at it');
  await until(() => bank.db.prepare('SELECT state FROM term_deposits').get().state === 'paid' && bank.db.prepare('SELECT next_date FROM standing_orders').get().next_date > localDay() && nightsOf(bank).length === 2);
  assert.equal(await strangeNow(bank, can), null);
  await done(await lock(bank, ali));
  assert.throws(() => bank.db.exec('DELETE FROM clock_checks'), /never deleted/);
  // This test moved a closed day by hand, and the night found that
  await until(() => bank.errors !== '');
  assert.match(bank.errors, /^THE NIGHTLY CHECK FOUND SOMETHING WRONG: night .*: the seal is broken.*\n$/);
});

attack('on a strange day the server command makes only a backup, and closes the day after "today-is-right"', async (bank) => {
  await bank.staff('can', 'Can Demir');
  closedOn(bank, localDay(3));
  const first = await bank.tool('night');
  assert.match(first, new RegExp(`THE BANK IS NOT SURE WHICH DAY IT IS: this computer says ${localDay()}, and the last day the bank closed is ${localDay(3)}[\\s\\S]*If it is right: npm run night today-is-right[\\s\\S]*Today's backup: `));
  assert.deepEqual([nightsOf(bank).length, readdirSync(join(bank.dir, 'backups')).length], [1, 1]);
  assert.match(await bank.tool('night', 'today-is-right'), new RegExp(`Today is ${localDay()}\\. What waited happens now\\.[\\s\\S]*Closed the day before ${localDay()}`));
  assert.deepEqual({ ...bank.db.prepare('SELECT day, staff_id FROM clock_checks').get() }, { day: localDay(), staff_id: null });
  assert.match(await bank.tool('night', 'today-is-right'), /sure about today already/);
  assert.equal(nightsOf(bank).length, 2);
});

// ---------- Case 85: ask for it back ----------

const askBack = (bank, who, ref, more = {}) => act(bank, who, `/accounts/${who.accountId}/ask-back`, { ref, requestId: randomUUID(), ...more });
const historyOf = async (bank, who) => (await done(await get(bank, `/accounts/${who.accountId}/history`, who.token))).rows;
async function payTo(bank, from, to, amount, more = {}) {
  const requestId = randomUUID();
  await done(await bank.transfer(from, { receiverId: to.accountId, amount, shownBalance: bank.balance(from), requestId, ...more }));
  return requestId;
}

attack('a payment can be asked back once: the other one decides, and gives it back once', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 500);
  const ref = await payTo(bank, ali, ayse, 300, { note: 'rent' });
  assert.equal((await historyOf(bank, ali))[0].back, 'can');
  assert.equal((await historyOf(bank, ayse))[0].back, null, 'money that came in has no button');
  // Two clicks and two devices at the same moment: one request
  const requestId = randomUUID();
  const same = await many(10, () => askBack(bank, ali, ref, { requestId }));
  const other = await many(5, () => askBack(bank, ali, ref));
  assert.equal(new Set(same.map((one) => one.body.id)).size, 1);
  assert.ok(same.every((one) => one.status === 201));
  assert.ok(other.every((one) => one.status === 409 && one.body.error === 'you already asked for this payment once'));
  assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM money_requests').get().n, 1);
  assert.equal(bank.balance(ayse), 800, 'nothing is taken by force');

  const [asked] = (await requestsOf(bank, ayse)).forMe;
  assert.deepEqual([asked.name, asked.amount, asked.note, asked.receiverId], ['Test Customer', 300, 'back: rent', ali.accountId]);
  assert.equal(asked.backFrom, bank.db.prepare('SELECT created_date AS date FROM transfers').get().date);
  assert.equal((await news(bank, ayse)).rows[0].type, 'asked back');
  assert.equal((await historyOf(bank, ali))[0].back, 'asked');
  const paid = await many(8, () => act(bank, ayse, `/requests/${asked.id}/pay`, { shownBalance: 800 }));
  assert.ok(paid.every((one) => one.status === 201 && one.body.balance === 500));
  assert.deepEqual([bank.balance(ali), bank.balance(ayse)], [1000, 500]);
  assert.equal((await historyOf(bank, ali))[1].back, 'given back');
  assert.deepEqual([(await requestsOf(bank, ali)).mine[0].status, (await requestsOf(bank, ali)).mine[0].backFrom], ['paid', asked.backFrom]);
  // The money that came back is not asked back again, or two people could go on for ever
  const [answer] = await historyOf(bank, ayse);
  assert.deepEqual([answer.type, answer.back], ['sent', null]);
  assert.deepEqual(await said(askBack(bank, ayse, answer.ref)), [400, "this payment can't be asked back"]);
  assert.equal((await askBack(bank, ali, ref)).status, 409);
});

attack('a no and no answer are the end of it, and a normal request stays a normal request', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 500);
  const mehmet = await bank.customer('mehmet', 500);
  const zeynep = await bank.customer('zeynep', 500);
  const [first, second, third] = [await payTo(bank, ali, ayse, 100), await payTo(bank, ali, mehmet, 100), await payTo(bank, ali, zeynep, 100)];
  const { id: no } = await done(await askBack(bank, ali, first));
  const { id: late } = await done(await askBack(bank, ali, second));
  const { id: cancelled } = await done(await askBack(bank, ali, third));
  assert.equal((await requestsOf(bank, ayse)).forMe[0].note, null);
  await done(await act(bank, ayse, `/requests/${no}/refuse`));
  await done(await act(bank, ali, `/requests/${cancelled}/cancel`));
  bank.db.prepare("UPDATE money_requests SET created_date = datetime('now', '-15 days') WHERE id = ?").run(late);
  assert.deepEqual((await historyOf(bank, ali)).slice(0, 3).map((row) => row.back), ['cancelled', 'no answer', 'kept']);
  assert.equal((await news(bank, ali)).rows[0].type, 'kept');
  for (const ref of [first, second, third]) assert.equal((await askBack(bank, ali, ref)).status, 409);
  assert.equal((await act(bank, mehmet, `/requests/${late}/pay`, { shownBalance: 600 })).status, 400);
  // The old kind
  const { id } = await done(await askFor(bank, ali, ayse.accountId));
  assert.deepEqual([(await requestsOf(bank, ayse)).forMe[0].backFrom, (await news(bank, ayse)).rows[0].type], [null, 'asked']);
  await done(await act(bank, ayse, `/requests/${id}/refuse`));
  assert.equal((await news(bank, ali)).rows[0].type, 'refused');
  assert.throws(() => bank.db.exec('DELETE FROM payment_returns'), /never deleted/);
});

attack('only my own payment to another person, for 30 days, and never a bill', async (bank) => {
  const boss = await bank.boss();
  const ali = await bank.customer('ali', 10_000);
  const ayse = await bank.customer('ayse', 500);
  const power = await bank.customer('power');
  await done(await addCompany(bank, boss, power.accountId));
  const WRONG = [400, "this payment can't be asked back"];
  const bill = await payTo(bank, ali, power, 100);
  const second = (await done(await act(bank, ali, '/accounts', { currency: 'TRY' }))).accountId;
  const own = randomUUID();
  await done(await bank.transfer(ali, { receiverId: second, amount: 100, shownBalance: bank.balance(ali), requestId: own }));
  const ref = await payTo(bank, ali, ayse, 100);
  for (const wrong of [bill, own, randomUUID(), undefined, null, 5, '']) assert.deepEqual(await said(askBack(bank, ali, wrong)), WRONG, String(wrong));
  assert.deepEqual((await historyOf(bank, ali)).map((row) => row.back), ['can', null, null, null]);
  // Somebody else's payment, also with the right number
  assert.deepEqual(await said(askBack(bank, ayse, ref)), WRONG);
  assert.deepEqual(await said(act(bank, ayse, `/accounts/${ali.accountId}/ask-back`, { ref, requestId: randomUUID() })), [400, 'account not found']);
  assert.equal((await askBack(bank, ali, ref, { requestId: 5 })).status, 400);
  const age = (days) => bank.db.exec(`DROP TRIGGER IF EXISTS transfers_no_update; UPDATE transfers SET created_date = strftime('%Y-%m-%d %H:%M:%f', 'now', '-${days} days', '+1 minute') WHERE request_id = '${ref}'`);
  age(31);
  assert.deepEqual([await said(askBack(bank, ali, ref)), (await historyOf(bank, ali))[0].back], [[400, 'a payment can be asked back for 30 days'], null]);
  age(30);
  assert.equal((await historyOf(bank, ali))[0].back, 'can');
  await done(await askBack(bank, ali, ref));
  assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM payment_returns').get().n, 1);
});

attack('asking back has the limits of every request, and paying back needs the password above 1000', async (bank) => {
  const ali = await bank.customer('ali', 1_000_000);
  const ayse = await bank.customer('ayse', 500);
  const long = await payTo(bank, ali, ayse, 200_000, { password: PASSWORD, note: 'x'.repeat(60) });
  const next = await payTo(bank, ali, ayse, 100);
  const requestId = randomUUID();
  const { id } = await done(await askBack(bank, ali, long, { requestId }));
  assert.deepEqual((await requestsOf(bank, ayse)).forMe[0].note, `back: ${'x'.repeat(54)}`);
  assert.match((await askBack(bank, ali, next)).body.error, /please wait for the answer/);
  assert.equal((await askBack(bank, ali, next, { requestId })).status, 400, 'the number of another request');
  assert.equal((await historyOf(bank, ali))[0].back, 'can', 'a refused question does not count');
  assert.equal((await act(bank, ayse, `/requests/${id}/pay`, { shownBalance: 200_600 })).status, 403);
  await done(await act(bank, ayse, `/requests/${id}/pay`, { shownBalance: 200_600, password: PASSWORD }));
  // Two payments that look the same: the number of the first question is not good for the second payment
  const [twin, other] = [await payTo(bank, ali, ayse, 50), await payTo(bank, ali, ayse, 50)];
  const number = randomUUID();
  const { id: asked } = await done(await askBack(bank, ali, twin, { requestId: number }));
  assert.deepEqual(await said(askBack(bank, ali, other, { requestId: number })), [400, 'this receipt number belongs to something else']);
  await done(await act(bank, ayse, `/requests/${asked}/refuse`));
  bank.db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 8)
    INSERT INTO money_requests (user_id, request_id, receiver_account_id, payer_account_id, reaches, amount) SELECT (SELECT user_id FROM accounts WHERE id = ${ali.accountId}), 'n' || i, ${ali.accountId}, 900 + i, 0, 1 FROM n`);
  assert.match((await askBack(bank, ali, next)).body.error, /at most 10 times/);
});

// ---------- Case 86: "This wasn't me" ----------

const reportIt = (bank, who, ref, accountId = who.accountId) => act(bank, who, `/accounts/${accountId}/report`, { ref });
const reportsOf = async (bank, staff) => done(await get(bank, '/staff/reports', staff.token));
const answerTo = (bank, staff, id, answer, password = staff.password) => bank.send('POST', `/staff/reports/${id}`, { token: staff.token, body: { answer, password } });
const frozenOf = (bank) => bank.db.prepare('SELECT account_id AS id FROM frozen_accounts ORDER BY account_id').all().map((row) => row.id);

attack('"This wasn\'t me" freezes everything, logs the others out and tells the staff, all at once and only once', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 1_000_000);
  const ayse = await bank.customer('ayse', 500);
  const second = (await done(await act(bank, ali, '/accounts', { currency: 'USD' }))).accountId;
  const term = (await done(await lock(bank, ali))).accountId;
  const thief = { ...ali, token: (await bank.login('ali', PASSWORD)).body.token };
  const taken = await payTo(bank, thief, ayse, 5000);
  await done(await bank.cash('withdrawals', thief, 700));
  const rows = await historyOf(bank, ali);
  assert.deepEqual(rows.map((row) => [row.type, row.report?.state ?? null]), [['withdrawal', 'can'], ['sent', 'can'], ['sent', null], ['deposit', null], ['deposit', null]]);
  assert.equal(rows[1].report.ref, `sent:${taken}`);
  assert.deepEqual(frozenOf(bank), []);

  const answers = await many(12, () => reportIt(bank, ali, rows[1].report.ref));
  assert.ok(answers.every((one) => one.status === 201), JSON.stringify(answers[0].body));
  assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM payment_reports').get().n, 1);
  assert.deepEqual(frozenOf(bank), [ali.accountId, second], 'the time deposit is locked anyway');
  assert.equal((await get(bank, '/accounts', thief.token)).status, 401, 'the thief is out');
  assert.equal((await get(bank, '/accounts', ali.token)).status, 200);
  assert.match((await bank.transfer(ali, { receiverId: ayse.accountId, amount: 1, shownBalance: bank.balance(ali) })).body.error, /frozen/);
  assert.equal((await news(bank, ali)).rows.filter((row) => row.type === 'reported').length, 1);
  assert.equal(bank.balance(ayse), 5500, 'no money moves by itself');
  assert.ok((await news(bank, ayse)).rows.every((row) => row.type === 'received'), 'the receiver hears nothing');
  assert.equal((await done(await get(bank, '/staff/overview', can.token))).reports, 1);

  // Unfrozen on purpose: the same report again freezes nothing
  await done(await bank.send('POST', '/password', { token: ali.token, body: { oldPassword: PASSWORD, newPassword: NEW_PASSWORD } }));
  await done(await act(bank, ali, `/accounts/${ali.accountId}/unfreeze`, { password: NEW_PASSWORD }));
  await done(await reportIt(bank, ali, rows[1].report.ref));
  assert.deepEqual(frozenOf(bank), [second]);
  await done(await reportIt(bank, ali, rows[0].report.ref));
  assert.deepEqual(frozenOf(bank), [ali.accountId, second]);
  assert.deepEqual((await historyOf(bank, ali)).slice(0, 2).map((row) => row.report.state), ['reported', 'reported']);
  assert.throws(() => bank.db.exec('DELETE FROM payment_reports'), /never deleted/);
  assert.ok(term > second);
});

attack('only my own payment to somebody else or my own cash can be reported, for 90 days and 10 a day', async (bank) => {
  const ali = await bank.customer('ali', 100_000);
  const ayse = await bank.customer('ayse', 500);
  const second = (await done(await act(bank, ali, '/accounts', { currency: 'TRY' }))).accountId;
  const own = randomUUID();
  await done(await bank.transfer(ali, { receiverId: second, amount: 100, shownBalance: 100_000, requestId: own }));
  const ref = `sent:${await payTo(bank, ali, ayse, 100)}`;
  const WRONG = [400, "this payment can't be reported"];
  const deposit = bank.db.prepare("SELECT atm_id, request_id FROM entries WHERE type = 'deposit' AND account_id = ?").get(ali.accountId);
  for (const wrong of [`sent:${own}`, `cash:${deposit.atm_id}:${deposit.request_id}`, 'sent:', undefined, 5, null, "' OR 1=1 --"]) assert.deepEqual(await said(reportIt(bank, ali, wrong)), WRONG, String(wrong));
  // The receiver has no button and can't freeze the sender, and a stranger neither
  assert.equal((await historyOf(bank, ayse))[0].report, null);
  assert.deepEqual(await said(reportIt(bank, ayse, ref)), WRONG);
  assert.deepEqual(await said(reportIt(bank, ayse, ref, ali.accountId)), [400, 'account not found']);
  assert.equal((await bank.send('POST', `/accounts/${ali.accountId}/report`, { body: { ref } })).status, 401);
  // A jammed withdrawal: the money is back
  await done(await bank.cash('withdrawals', ayse, 100));
  bank.db.exec("UPDATE withdrawals SET state = 'jammed', decided_by = 'staff', decided_date = CURRENT_TIMESTAMP");
  assert.equal((await historyOf(bank, ayse))[0].report, null);
  assert.deepEqual(frozenOf(bank), []);
  const age = (days) => bank.db.exec(`DROP TRIGGER IF EXISTS transfers_no_update; UPDATE transfers SET created_date = strftime('%Y-%m-%d %H:%M:%f', 'now', '-${days} days', '+1 minute')`);
  age(91);
  assert.deepEqual([await said(reportIt(bank, ali, ref)), (await historyOf(bank, ali))[0].report], [[400, 'a payment can be reported for 90 days, please go to the bank'], null]);
  age(90);
  bank.db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10) INSERT INTO payment_reports (number, user_id) SELECT 1000 + i, (SELECT user_id FROM accounts WHERE id = ${ali.accountId}) FROM n`);
  assert.match((await reportIt(bank, ali, ref)).body.error, /at most 10 payments in 24 hours/);
  bank.db.exec("DROP TRIGGER payment_reports_no_delete; DELETE FROM payment_reports WHERE id = 1");
  await done(await reportIt(bank, ali, ref));
});

attack('the staff answers a report once, never whoever gave the customer a password, and only what is true', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const eve = await bank.staff('eve', 'Eve Ak');
  const ali = await bank.customer('ali', 1_000_000);
  const mehmet = await bank.customer('mehmet', 1000);
  const ayse = await bank.customer('ayse', 500);
  const small = await payTo(bank, ali, ayse, 100);
  const big = await payTo(bank, ali, ayse, 200_000, { password: PASSWORD });
  const other = await payTo(bank, mehmet, ayse, 100);
  await done(await bank.cash('withdrawals', ali, 300));
  const cash = (await historyOf(bank, ali))[0].report.ref;
  for (const ref of [small, big]) await done(await reportIt(bank, ali, `sent:${ref}`));
  await done(await reportIt(bank, ali, cash));
  await done(await reportIt(bank, mehmet, `sent:${other}`));
  const aliId = idOf(bank, 'ali');
  bank.db.prepare("INSERT INTO password_resets (user_id, staff_id, changed, created_date) VALUES (?, ?, 1, datetime('now', '-35 days'))").run(aliId, idOf(bank, 'eve'));
  // After the payments: could not have made them, and is not named
  bank.db.prepare("INSERT INTO password_resets (user_id, staff_id, changed, created_date) VALUES (?, ?, 1, datetime('now', '+1 minute'))").run(aliId, idOf(bank, 'can'));

  const looks = () => bank.db.prepare("SELECT COUNT(*) AS n FROM staff_log WHERE what = 'looked' AND detail LIKE 'reported payment %'").get().n;
  const { open, answered } = await reportsOf(bank, can);
  await reportsOf(bank, can);
  assert.equal(looks(), 4, 'reading the list is written down');
  assert.deepEqual([open.map((row) => [row.name, row.amount, row.type, row.approved, row.others, row.passwords.map((one) => one.name).join(), row.toAccount, row.atm, row.mayAnswer]), answered], [[
    ['Test Customer', 100, 'sent', false, 1, 'Eve Ak', ayse.accountId, null, true], ['Test Customer', 100, 'sent', false, 1, '', ayse.accountId, null, true], ['Test Customer', 200_000, 'sent', true, 1, 'Eve Ak', ayse.accountId, null, true],
    ['Test Customer', 300, 'withdrawal', false, 0, 'Eve Ak', null, bank.atm.id, true]], []]);
  assert.deepEqual((await reportsOf(bank, eve)).open.map((row) => row.mayAnswer), [false, true, false, false]);

  assert.equal((await answerTo(bank, eve, open[0].id, 'come')).status, 403);
  assert.equal((await answerTo(bank, can, open[0].id, 'come', 'wrong')).status, 403);
  assert.equal((await answerTo(bank, ali, open[0].id, 'come', PASSWORD)).status, 403);
  assert.match((await answerTo(bank, can, open[0].id, 'yours')).body.error, /nobody typed the password/);
  for (const wrong of ['no', undefined, null]) assert.equal((await answerTo(bank, can, open[0].id, wrong)).status, 400);
  assert.equal((await answerTo(bank, can, 99, 'come')).status, 400);
  const both = await many(2, () => answerTo(bank, can, open[0].id, 'come')); // more at once look like somebody who tries passwords
  assert.deepEqual(both.map((one) => one.status).sort(), [200, 409]);
  await done(await answerTo(bank, can, open[2].id, 'yours'));
  assert.deepEqual((await news(bank, ali)).rows.slice(0, 2).map((row) => [row.type, row.amount, row.name]), [['report yours', 200_000, null], ['report come', 100, null]]);
  assert.deepEqual((await historyOf(bank, ali)).slice(0, 3).map((row) => row.report.state), ['reported', 'yours', 'come']);
  const after = await reportsOf(bank, can);
  assert.deepEqual([after.open.length, after.answered.map((row) => [row.answer, row.answeredBy])], [2, [['yours', 'Can Demir'], ['come', 'Can Demir']]]);
  assert.equal((await done(await get(bank, '/staff/overview', can.token))).reports, 2);
  assert.equal((await checksOf(bank, eve)).toLook.filter((row) => row.what === 'report answered').length, 2, 'the others look at the answers');
  // Nothing that a customer can read says that somebody else reported something, or that there is an investigation
  for (const who of [ali, ayse, mehmet]) {
    for (const path of ['/accounts', '/overview', '/notifications', `/accounts/${who.accountId}/history`, '/me', '/requests', '/messages']) {
      const text = JSON.stringify((await get(bank, path, who.token)).body);
      assert.doesNotMatch(text, /investigat|others|Can Demir|Eve/i, path);
      if (who === ayse) assert.doesNotMatch(text, /reported|"come"|"yours"/, path);
    }
  }
});

attack('going back to a backup says how many reported payments it does not know', async (bank) => {
  await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 500);
  const ref = `sent:${await payTo(bank, ali, ayse, 100)}`;
  const places = restoring(bank);
  writeAsVersion(bank, places.backup, 27);
  await done(await reportIt(bank, ali, ref));
  places.today();
  const text = await places.go();
  assert.match(text, /Customers reported payments they did not make, and this backup doesn't know it: 1\. Look at "Reported payments" in the bank of before/);
  assert.match(text, /Frozen again: account/);
});

// ---------- Again #73 to #81: rules that no test looked at ----------

attack('every log, every book and the night itself are in the seal', { fill: true }, async (bank) => {
  const staff = { token: (await bank.login('zeynep', '1234')).body.token };
  const [{ account }] = bank.db.prepare('SELECT id AS account FROM accounts LIMIT 1').all();
  const { last } = bank.db.prepare('SELECT MAX(number) AS last FROM (SELECT number FROM entries UNION ALL SELECT number FROM transfers UNION ALL SELECT number FROM exchanges UNION ALL SELECT number FROM loan_moves)').get();
  bank.db.exec(`INSERT INTO interest (number, account_id, month, rate, amount, balance_before, balance_after) VALUES (${last + 1}, ${account}, '2026-01', 2000, 5, 0, 5)`);
  await bank.tool('night', { TEST_BANK: '1' });
  const broken = async () => (await wrongNow(bank, staff)).some((line) => line.startsWith(`night ${localDay()}: the seal is broken`));
  assert.equal(await broken(), false);
  for (const table of ['entries', 'transfers', 'interest', 'exchanges', 'loan_moves', 'nights', 'night_books']) bank.db.exec(`DROP TRIGGER ${table}_no_update`);
  const changes = [
    ...['entries', 'transfers', 'interest', 'exchanges', 'loan_moves'].map((table) => [table, ['created_date'], ["'2026-01-01 00:00:00.000'"]]),
    ['night_books', ['has', 'own'], ['has + 1', 'own + 1']], ['night_books', ['owes', 'own'], ['owes + 1', 'own - 1']],
    ['nights', ['checked'], ['checked + 1']], ['nights', ['wrong', 'first_wrong'], ['7', "'something'"]], ['nights', ['first_wrong'], ["'nothing'"]],
  ];
  for (const [table, columns, values] of changes) {
    const before = bank.db.prepare(`SELECT rowid AS row, ${columns} FROM ${table} LIMIT 1`).get();
    assert.ok(before !== undefined, `${table} is empty, so this proves nothing`);
    bank.db.exec(`UPDATE ${table} SET ${columns.map((column, i) => `${column} = ${values[i]}`)} WHERE rowid = ${before.row}`);
    assert.equal(await broken(), true, `${table} ${columns}`);
    bank.db.prepare(`UPDATE ${table} SET ${columns.map((column) => `${column} = ?`)} WHERE rowid = ?`).run(...columns.map((column) => before[column]), before.row);
    assert.equal(await broken(), false, `${table} ${columns} back again`);
  }
});

attack('every single number of a count is in its seal', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  await bank.customer('ali', 100_000);
  await bank.tool('atm', 'count', String(bank.atm.id), 'TRY', '900', '900');
  await bank.tool('night', { TEST_BANK: '1' });
  bank.db.exec('DROP TRIGGER atm_counts_no_update');
  for (const column of ['expected', 'counted', 'left_inside']) {
    assert.deepEqual((await wrongNow(bank, can)).filter((line) => line.startsWith('the counts')), []);
    bank.db.exec(`UPDATE atm_counts SET ${column} = ${column} - 1`);
    assert.equal((await wrongNow(bank, can)).filter((line) => line.startsWith('the counts')).length, 1, column);
    bank.db.exec(`UPDATE atm_counts SET ${column} = ${column} + 1`);
  }
});

attack('the books say how much more or less it is since the night, and no sum in lira without every rate', async (bank) => {
  const zeynep = await bank.boss();
  await bank.customer('ali', 1000);
  await bank.tool('safe', 'in', 'TRY', '500');
  const now = async () => done(await booksFor(bank, zeynep));
  const lira = async () => (await now()).books.find((book) => book.currency === 'TRY');
  assert.equal((await lira()).change, null, 'no night yet');
  assert.equal((await now()).together, 50_000);
  await bank.tool('night', { TEST_BANK: '1' });
  assert.equal((await lira()).change, 0);
  await bank.tool('safe', 'in', 'TRY', '20');
  assert.equal((await lira()).change, 2000);
  await bank.tool('safe', 'out', 'TRY', '50');
  assert.equal((await lira()).change, -3000);
  await bank.tool('safe', 'in', 'USD', '10');
  assert.equal((await now()).together, null, 'nobody knows what a dollar costs');
  await bank.tool('rate', 'set', 'USD', '40', '41', 'zeynep');
  assert.equal((await now()).together, 47_000 + 40_000);
});

// ---------- Case 88: "This wasn't me" keeps its promise ----------

const NEW = 'Dolmabahce-7-boats';
const newPassword = (bank, who) => bank.send('POST', '/password', { token: who.token, body: { oldPassword: PASSWORD, newPassword: NEW } });
const unfreezeIt = (bank, who, password, id = who.accountId) => act(bank, who, `/accounts/${id}/unfreeze`, { password });

attack('after a report the old password unfreezes nothing, a new one does, and a normal freeze stays simple', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 500);
  const second = (await done(await act(bank, ali, '/accounts', { currency: 'USD' }))).accountId;
  const [first, other] = [await payTo(bank, ali, ayse, 100), await payTo(bank, ali, ayse, 100)];
  // Without a report
  await done(await act(bank, ali, `/accounts/${ali.accountId}/freeze`));
  await done(await unfreezeIt(bank, ali, PASSWORD));
  await done(await reportIt(bank, ali, `sent:${first}`));
  // The thief logs in again with the password they know
  const thief = { ...ali, token: (await bank.login('ali', PASSWORD)).body.token };
  for (const who of [thief, ali]) assert.deepEqual(await said(unfreezeIt(bank, who, PASSWORD)), [409, 'you reported a payment, so somebody may know your password. Change it on the Profile page first, then unfreeze']);
  assert.deepEqual(frozenOf(bank), [ali.accountId, second]);
  await done(await newPassword(bank, ali));
  assert.equal((await get(bank, '/accounts', thief.token)).status, 401);
  assert.equal((await unfreezeIt(bank, ali, PASSWORD)).status, 403);
  for (const id of [ali.accountId, second]) await done(await unfreezeIt(bank, ali, NEW, id));
  assert.deepEqual(frozenOf(bank), []);
  // A new report needs a new password again
  await done(await reportIt(bank, ali, `sent:${other}`));
  assert.equal((await unfreezeIt(bank, ali, NEW)).status, 409);
});

attack('a report names everybody who gave a password before the payment, and if that is everybody the server command answers', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 1_000_000);
  const ayse = await bank.customer('ayse', 500);
  const gave = (who, when) => bank.db.prepare(`INSERT INTO password_resets (user_id, staff_id, changed, created_date) VALUES (?, ?, 1, datetime('now', '${when}'))`).run(idOf(bank, 'ali'), idOf(bank, who));
  gave('can', '-80 days');
  const ref = await payTo(bank, ali, ayse, 200_000, { password: PASSWORD });
  await done(await reportIt(bank, ali, `sent:${ref}`));
  // Alone in the bank: nobody else could answer
  assert.equal((await reportsOf(bank, can)).open[0].mayAnswer, true);
  const eve = await bank.staff('eve', 'Eve Ak');
  gave('eve', '-40 days');
  for (const who of [can, eve]) {
    const { open: [row] } = await reportsOf(bank, who);
    assert.deepEqual([row.passwords.map((one) => one.name), row.mayAnswer], [['Eve Ak', 'Can Demir'], false]);
    const answer = await answerTo(bank, who, row.id, 'yours');
    assert.equal(answer.status, 403);
    assert.match(answer.body.error, new RegExp(`npm run reports yours ${row.id} <staff username>`));
  }
  // A password given after the payment has nothing to do with it
  const deniz = await bank.staff('deniz', 'Deniz Su');
  gave('deniz', '+1 minutes');
  const { open: [late] } = await reportsOf(bank, deniz);
  assert.deepEqual([late.passwords.length, late.mayAnswer], [2, true]);
  bank.db.exec("UPDATE users SET status = 'closed' WHERE username = 'deniz'");
  const list = await bank.tool('reports');
  assert.match(list, /report 1: Test Customer \(user \d+, ali\), 2000\.00 TRY to Test Customer \(user \d+\), .* with the password\r?\n {2}Eve Ak gave[^\n]*\n {2}Can Demir gave[^\n]*\n1 open\./);
  for (const words of [['come', '1'], ['no', '1', 'can'], ['come', '1', 'ali'], ['come', '1', 'nobody'], ['come', '7', 'can'], ['come', 'x', 'can']]) await assert.rejects(bank.tool('reports', ...words), words.join(' '));
  assert.match(await bank.tool('reports', 'yours', '1', 'can'), /Report 1 is answered/);
  await assert.rejects(bank.tool('reports', 'come', '1', 'can'), /already answered/);
  assert.equal((await news(bank, ali)).rows[0].type, 'report yours');
  const { detail } = bank.db.prepare("SELECT detail FROM staff_log WHERE what = 'report answered'").get();
  assert.match(detail, /made with the password, on the server$/);
});

attack('cash that jams after it was reported still gets an answer, and jammed cash is no new report', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 1000);
  await bank.cash('withdrawals', ali, 100, 'W-1');
  await bank.cash('withdrawals', ali, 200, 'W-2');
  const [second, first] = await historyOf(bank, ali);
  await done(await reportIt(bank, ali, first.report.ref));
  await bank.result('W-1', 'jammed');
  await bank.result('W-2', 'jammed');
  assert.deepEqual(await said(reportIt(bank, ali, second.report.ref)), [400, 'the cash never came out, and the money is back in your account']);
  // No button for it either
  assert.deepEqual((await historyOf(bank, ali)).filter((row) => row.type === 'withdrawal' && row.amount === 200).map((row) => row.report), [null]);
  const { open } = await reportsOf(bank, can);
  assert.deepEqual(open.map((row) => [row.amount, row.jammed, row.mayAnswer]), [[100, true, true]]);
  assert.equal((await done(await get(bank, '/staff/overview', can.token))).reports, 1);
  await done(await answerTo(bank, can, open[0].id, 'come'));
  assert.equal((await done(await get(bank, '/staff/overview', can.token))).reports, 0);
});

attack('fifty small reports of others do not hide a real one', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const ayse = await bank.customer('ayse', 500);
  const report = (who) => bank.db.prepare('INSERT INTO payment_reports (number, user_id) SELECT number, user_id FROM transfers JOIN accounts ON accounts.id = sender_account_id WHERE sender_account_id = ? ORDER BY number').run(who.accountId);
  for (let i = 0; i < 5; i++) {
    const who = await bank.customer(`small${i}`, 1000);
    for (let n = 0; n < 10; n++) await payTo(bank, who, ayse, 1);
    report(who);
  }
  const ali = await bank.customer('ali', 1_000_000);
  await payTo(bank, ali, ayse, 200_000, { password: PASSWORD });
  report(ali);
  const { open } = await reportsOf(bank, can);
  assert.equal(open.length, 50);
  assert.equal(open[5].amount, 200_000, 'the first one of every customer comes first');
  assert.equal('turn' in open[0], false);
});

// ---------- Case 89: a hidden number must not come out on another page ----------

attack('whoever does not see the books sees no sums on the first page either', async (bank) => {
  const zeynep = await bank.boss();
  const can = await bank.staff('can', 'Can Demir');
  await bank.customer('ali', 1000);
  const first = async (who) => done(await get(bank, '/staff/overview', who.token));
  const [boss, staff] = [await first(zeynep), await first(can)];
  assert.deepEqual([boss.totals[0].balance, boss.lent.amount], [1000, 0]);
  assert.deepEqual([staff.totals, staff.lent, staff.seesBooks, staff.customers], [[], { n: 0, late: 0 }, false, 1]);
  assert.doesNotMatch(JSON.stringify(staff), /"balance"|"amount"/);
});

attack('a machine is not counted again while its bag waits, or two counts together say what is in the bag', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const eve = await bank.staff('eve', 'Eve Ak');
  await bank.customer('ali', 100_000);
  const { id } = bank.atm;
  const { bag } = await done(await countIt(bank, can, id, { counted: 100_000, leftInside: 30_000 }));
  for (const who of [can, eve]) {
    assert.deepEqual(await said(countIt(bank, who, id, { counted: 30_000, leftInside: 30_000 })), [409, `first somebody has to count the bag of this ATM into the safe. On the server: npm run safe bag ${bag} <amount>`]);
  }
  assert.doesNotMatch(JSON.stringify([(await get(bank, '/staff/atms', eve.token)).body, (await checksOf(bank, eve)).toLook]), /30000|300\.00|70000|700\.00/);
  // Another currency and another machine have nothing to do with it
  await done(await countIt(bank, can, id, { currency: 'USD', counted: 0, leftInside: 0 }));
  await done(await countIt(bank, can, bank.addAtm().id, { counted: 0, leftInside: 0 }));
  await bank.tool('safe', 'bag', String(bag), '700');
  await done(await countIt(bank, can, id, { counted: 30_000, leftInside: 30_000 }));
});

attack('a second mistake in the same book is a new alarm, also after the first one was answered', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  await bank.customer('ali', 100_000);
  await bank.tool('atm', 'count', String(bank.atm.id), 'TRY', '1000', '1000');
  bank.db.exec('DROP TRIGGER atm_counts_no_update');
  const wrongBy = (kurus) => bank.db.exec(`UPDATE atm_counts SET left_inside = left_inside + ${kurus}, counted = counted + ${kurus}, expected = expected + ${kurus}`);
  wrongBy(500);
  await bank.tool('night', { TEST_BANK: '1' });
  const [alarm] = (await alarmsOf(bank, can)).open;
  assert.match(alarm.text, /^the TRY book: it does not fit by 5\.00 TRY/);
  await done(await answerIt(bank, can, alarm.id));
  wrongBy(9_000_000);
  moveNights(bank, 1);
  await bank.tool('night', { TEST_BANK: '1' });
  assert.deepEqual((await alarmsOf(bank, can)).open.filter((row) => row.text.includes('book')).map((row) => row.text.slice(0, 45)), ['the TRY book: it does not fit by 90005.00 TRY']);
});

// ---------- Case 90: the bad day ----------

attack('a file that breaks after the day was closed: whoever finds it first stops the bank, and the night finds it too', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 1000);
  await done(await act(bank, ali, '/messages', { text: 'Hello', requestId: randomUUID() }));
  assert.match(await bank.tool('night'), /Closed the day before/);
  assert.match(await bank.tool('night'), /Nothing to close/);
  damage(bank, 'messages');
  assert.equal((await bank.cash('deposits', ali, 100)).status, 201, 'nobody knows it yet');
  const { stderr, code } = await refusal(bank.tool('night'));
  assert.equal(code, 2);
  assert.match(stderr, /The bank is damaged/);
  assert.match((await get(bank, '/messages', ali.token)).body.error, /The bank is damaged/);
  assert.equal((await bank.cash('deposits', ali, 100)).status, 503);
  assert.equal(bank.balance(ali), 1100);
  assert.equal((await get(bank, '/staff/overview', can.token)).body.night.damaged, true);
});

attack('a backup with a date from the future is not the backup of tonight', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  await bank.customer('ali', 1000);
  fakeNight(bank);
  mkdirSync(join(bank.dir, 'backups'));
  writeFileSync(join(bank.dir, 'backups', 'bank-2099-12-28_10-00-00-daily.db'), 'x');
  assert.equal((await get(bank, '/staff/overview', can.token)).body.night.backup, false);
  assert.match(await bank.tool('night'), /Today's backup: /);
  assert.equal((await get(bank, '/staff/overview', can.token)).body.night.backup, true);
});

attack('the first page of the staff also stops a damaged bank, when it is the first one to find it', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 1000);
  await done(await act(bank, ali, '/messages', { text: 'Hello', requestId: randomUUID() }));
  await bank.tool('night');
  damage(bank, 'messages');
  assert.equal((await bank.cash('deposits', ali, 100)).status, 201);
  assert.equal((await get(bank, '/staff/overview', can.token)).body.night.damaged, true);
  assert.equal((await bank.cash('deposits', ali, 100)).status, 503);
});

// ---------- Case 91: going back to a backup doesn't lose an open mistake silently ----------

attack('going back to a backup says how many open mistakes of the night it does not know', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 1000);
  const places = restoring(bank);
  // A mistake the backup knows too is not lost
  bank.db.exec('UPDATE accounts SET balance = 7');
  await bank.tool('night', { TEST_BANK: '1' });
  const old = (await alarmsOf(bank, can)).open.map((alarm) => alarm.text);
  assert.ok(old.length > 0);
  moveNights(bank, 1);
  await sealAgain(bank);
  places.then();
  bank.db.exec('UPDATE accounts SET balance = 5');
  await bank.tool('night', { TEST_BANK: '1' });
  const open = (await alarmsOf(bank, can)).open.filter((alarm) => !old.includes(alarm.text));
  assert.ok(open.length >= 2, JSON.stringify(open));
  assert.ok(open.some((alarm) => alarm.text.startsWith(`account ${ali.accountId}:`)));
  // An answered one is no longer open
  assert.equal((await answerIt(bank, can, open[0].id)).status, 201);
  places.today();
  const text = await places.go();
  assert.ok(text.includes(`The night found mistakes that nobody answered, and this backup doesn't know them: ${open.length - 1}. Look at "Checks" in the bank of before`), text);
  const [{ detail }] = read(places.file, "SELECT detail FROM staff_log WHERE what = 'bank restored' ORDER BY id DESC LIMIT 1");
  assert.ok(detail.includes(`: ${open.length - 1} open mistakes lost`), detail);
});

attack('every column of the staff log, the counts, the safe and the exchange rates is in its seal', async (bank) => {
  const zeynep = await bank.boss();
  const can = await bank.staff('can', 'Can Demir');
  const eve = await bank.staff('eve', 'Eve Ak');
  const ali = await bank.customer('ali', 100_000);
  await giveNew(bank, zeynep, ali.userId);
  const { bag } = await done(await countIt(bank, can, bank.atm.id, { counted: 100_000, leftInside: 30_000 }));
  await done(await countBag(bank, eve, bag, 69_000));
  await bank.tool('rate', 'set', 'USD', '40', '41', 'zeynep');
  bank.db.exec("INSERT INTO exchange_rates (currency, buy, sell, staff_id) SELECT 'USD', 400000, 410000, id FROM users WHERE username = 'zeynep'");
  await bank.tool('night', { TEST_BANK: '1' });
  const seals = { staff_log: 'the staff log', atm_counts: 'the counts of the ATMs', safe_moves: 'the safe', exchange_rates: 'the exchange rates' };
  const broken = async (name) => (await wrongNow(bank, zeynep)).some((line) => line.startsWith(name) && line.includes('seal'));
  const other = { currency: 'EUR', kind: 'to ATM' };
  bank.db.exec('PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON');
  for (const [table, name] of Object.entries(seals)) {
    bank.db.exec(`DROP TRIGGER ${table}_no_update`);
    // The columns come from the table itself: a new one that nobody seals is found here
    for (const { name: column } of bank.db.prepare(`PRAGMA table_info(${table})`).all()) {
      const row = bank.db.prepare(`SELECT rowid AS row, ${column} AS value FROM ${table} WHERE ${column} IS NOT NULL ORDER BY rowid DESC LIMIT 1`).get();
      assert.ok(row !== undefined, `${table}.${column} is empty, so this proves nothing`);
      const changed = other[column] ?? (typeof row.value === 'number' ? row.value + 1000 : `${row.value}x`);
      const at = column === 'id' ? changed : row.row;
      bank.db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`).run(changed, row.row);
      assert.equal(await broken(name), true, `${table}.${column}`);
      bank.db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`).run(row.value, at);
      assert.equal(await broken(name), false, `${table}.${column} back again`);
    }
  }
});

// What a second person looks at, and what nobody has to. A new word in the staff log has to be in one of the two lists
const LOOKED_AT = ['ATM added', 'ATM new key', 'ATM closed', 'ATM counted', 'bag counted', 'own money', 'exchange rate', 'company added', 'loan', 'money on hold',
  'password given', 'investigation closed', 'boss made', 'staff added', 'bank restored', 'alarm answered', 'day confirmed', 'report answered'];
const NOT_LOOKED_AT = ['company ended', 'exchange stopped', 'boss ended', 'staff closed', 'message', 'looked'];

attack('everything the staff does waits for a second look, or is on the list of what does not', async (bank) => {
  const can = await bank.staff('can', 'Can Demir');
  await bank.staff('eve', 'Eve Ak');
  const add = bank.db.prepare("INSERT INTO staff_log (staff_id, what, detail) SELECT id, ?, 'x' FROM users WHERE username = 'eve'");
  for (const what of [...LOOKED_AT, ...NOT_LOOKED_AT]) add.run(what);
  const seen = (await checksOf(bank, can)).toLook.filter((row) => row.staff === 'Eve Ak').map((row) => row.what);
  assert.deepEqual(seen.sort(), [...LOOKED_AT].sort());
  const code = ['src', 'tools'].flatMap((folder) => readdirSync(folder).filter((name) => name.endsWith('.mjs')).map((name) => readFileSync(join(folder, name), 'utf8'))).join('\n');
  const words = [...code.matchAll(/logStaff\([^,]+, ([^,]+),/g)].flatMap(([, what]) => [...what.matchAll(/'([^']+)'/g)].map(([, word]) => word));
  assert.ok(words.length >= 20, String(words.length));
  for (const word of words) assert.ok([...LOOKED_AT, ...NOT_LOOKED_AT].includes(word), `${word} is in no list`);
});
