// The staff: what they may do, what a dishonest one can't, and who looks at it

import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MAX_DEPOSIT, PASSWORD } from './bank.mjs';
import {
  act, age, alarmsOf, answerCheck, answerIt, answers, askFor, askLoan, atmRow, attack, bagsIn, booksFor, booksNow, changePassword, checksOf, circle,
  count, countBag, countIt, dailiesOf, decide, done, finishCase, found, get, giveNew, idOf, intoSafe, localDay, long, makeDue, many, moveNights,
  NEW_PASSWORD, newAtm, newAtmKey, newRate, news, oldBank, oldRates, openSavings, order, rateIdOf, read, refusal, restoring, run, said, schemaOf,
  sealAgain, seenOf, shape, short, STAFF_PAGES, staffLog, swap, until, wrongNow,
} from './helpers.mjs';

// ---------- Case 18: the staff gets a login ----------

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

// ---------- Case 31: a forgotten password ----------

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

// ---------- Case 37: what the staff did ----------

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

// ---------- Case 49: nobody at the bank makes money alone ----------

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

// ---------- Case 54: counting the cash in a machine ----------

const MEANWHILE = 'somebody used or counted this ATM meanwhile, please look at the last count and count again';
const counts = (bank) => bank.db.prepare('SELECT COUNT(*) AS n FROM atm_counts').get().n;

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

// ---------- Case 75: four eyes ----------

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

// ---------- Case 83: the safe ----------

const safeOf = async (bank, staff) => done(await get(bank, '/staff/safe', staff.token));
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
