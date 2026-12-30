// The check, the books, the seals and the end of every day

import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PASSWORD, root } from './bank.mjs';
import {
  act, alarmsOf, answerCheck, answerIt, answers, askLoan, atmRow, attack, backupsOf, bagsIn, booksFor, booksNow, checksOf, circle, count, countIt,
  dailiesOf, decide, done, endsIn, failing, firstRate, found, get, interestRows, intoSafe, localDay, lock, many, moveNights, newRate, read, refusal,
  restoring, said, schemaOf, sealAgain, swap, termOf, until, wait, writeAsVersion, wrongNow,
} from './helpers.mjs';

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

// ---------- Case 77: the night always happens, and says so when it doesn't ----------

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
