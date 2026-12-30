// What customers do with their money, and everything that can go wrong with it

import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PASSWORD, root } from './bank.mjs';
import {
  act, addCompany, age, answers, askFor, askLoan, attack, changePassword, checksOf, circle, count, decide, deposit, done, endsIn, firstRate, get,
  giveNew, idOf, interestRows, LIRA, localDay, lock, long, makeDue, many, NEW, NEW_PASSWORD, newPassword, newRate, news, oldRates, openSavings, order,
  rateIdOf, read, restoring, said, send, staffLog, swap, termOf, timed, until, wait, writeAsVersion,
} from './helpers.mjs';

attack('a normal day works', async (bank) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse');
  assert.equal((await bank.transfer(ali, { receiverId: ayse.accountId, amount: 300, shownBalance: 1000 })).body.balance, 700);
  assert.equal((await bank.cash('withdrawals', ayse, 100)).body.balance, 200);
  const history = (await bank.send('GET', `/accounts/${ayse.accountId}/history`, { token: ayse.token })).body;
  assert.equal(history.rows.length, 2);
  assert.equal(bank.errors, '');
});

// ---------- Case 20: overview, statements, recipients, closing an account ----------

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

// ---------- Case 24: notes, account names, notifications ----------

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

const orderRow = (bank, id) => bank.db.prepare('SELECT * FROM standing_orders WHERE id = ?').get(id);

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

// ---------- Case 32: savings accounts with interest ----------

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

// ---------- Case 44: time deposits ----------

const terms = async (bank, who) => (await get(bank, '/terms', who.token)).body.terms;
const accountRow = (bank, id) => ({ ...bank.db.prepare('SELECT balance, status FROM accounts WHERE id = ?').get(id) });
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

// ---------- Case 57: nobody wins by going around in circles with the exchange rate ----------

const ACROSS = 'the bank must not buy for more than it sold in the last 24 hours, or sell for less than it bought. If the old rate was a typing mistake, stop it and correct it on the server: npm run rate set <USD|EUR> <buy> <sell> <username>';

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

// ---------- Case 88: "This wasn't me" keeps its promise ----------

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
