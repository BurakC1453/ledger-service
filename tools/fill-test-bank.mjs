// Fills an EMPTY bank with made-up people, so everything can be tried without typing for an hour.
// test-bank.bat runs this for db/test/bank.db. Never for the real bank: BANK_DB must be given, and nobody may be in it

import { randomUUID } from 'node:crypto';
import { FILLING_MARK, TEST_BANK_MARK } from '../src/test-mark.mjs';

const PASSWORD = '1234'; // too easy for the real bank on purpose: these people don't exist
if (process.env.TEST_BANK !== '1' || !process.env.BANK_DB) {
  console.error('This is only for the test bank: double-click test-bank.bat.');
  process.exit(1);
}

const { change, db } = await import('../src/db.mjs');
if (db.prepare('PRAGMA application_id').get().application_id === FILLING_MARK) {
  console.error('Filling the test bank was cut off, so it is not complete.');
  process.exit(1); // start.ps1 says what to do
}
if (db.prepare('SELECT 1 FROM users UNION ALL SELECT 1 FROM atms LIMIT 1').get() !== undefined) {
  console.log('The test bank already has people in it, nothing was changed.');
  process.exit(0);
}
// Only a bank that was empty gets the mark of a test bank, and only when everything is in it (at the end)
db.exec(`PRAGMA application_id = ${FILLING_MARK}`);
const { addAtm } = await import('../src/atm.mjs');
const { moveOwnMoney } = await import('../src/safe.mjs');
const { countAtm, seenNow } = await import('../src/atm-count.mjs');
const { addCompany } = await import('../src/bills.mjs');
const { setBoss } = await import('../src/boss.mjs');
const { nextNumber } = await import('../src/check-log.mjs');
const { checkAllAccounts } = await import('../src/check-all.mjs');
const { deposit } = await import('../src/deposit.mjs');
const { createUser } = await import('../src/create-user.mjs');
const { exchange, listExchangeRates, setRate } = await import('../src/exchange.mjs');
const { askLoan, decideLoan } = await import('../src/loans.mjs');
const { writeToBank } = await import('../src/messages.mjs');
const { openAccount } = await import('../src/open-account.mjs');
const { hashPassword } = await import('../src/password.mjs');
const { addStaff } = await import('../src/staff.mjs');
const { addOrder } = await import('../src/standing-orders.mjs');
const { openTerm } = await import('../src/term-deposits.mjs');
const { transfer } = await import('../src/transfer.mjs');
const { withdraw } = await import('../src/withdraw.mjs');

// The people. They get a good password first, like everybody, and then the easy one
const good = randomUUID();
const [ali, ayse, mehmet] = [await createUser('ali', good, 'Ali Yılmaz'), await createUser('ayse', good, 'Ayşe Demir'), await createUser('mehmet', good, 'Mehmet Öztürk')];
const power = await createUser('elektrik', good, 'Ankara Elektrik');
const kerem = await createUser('kerem', good, 'Kerem Şahin');
const zeynep = (await addStaff('zeynep', 'Zeynep Kaya')).userId;
const can = (await addStaff('can', 'Can Demir')).userId;
await setBoss('zeynep', true);
const easy = await hashPassword(PASSWORD);
await change(() => db.prepare('UPDATE users SET password_hash = ?').run(easy));

await moveOwnMoney('TRY', 10_000_000);
const { atmId } = await addAtm('Kızılay Metro', zeynep);
await setRate(zeynep, 'USD', 421_000, 429_000);
await setRate(zeynep, 'EUR', 495_000, 504_500);
const [aliLira, ayseLira, mehmetLira] = [await openAccount(ali, 'TRY'), await openAccount(ayse, 'TRY'), await openAccount(mehmet, 'TRY')];
await openAccount(ali, 'TRY', true);
const aliDollars = await openAccount(ali, 'USD');
const powerLira = await openAccount(power, 'TRY');
await addCompany(zeynep, powerLira, 8);

// The last weeks, oldest first: [days ago, from, to, kuruş, note, category]. null = cash at the ATM
const PAST = [
  [40, null, aliLira, 500_000], [39, null, ayseLira, 450_000], [38, null, mehmetLira, 300_000],
  [35, aliLira, ayseLira, 120_000, 'Kira', 'home'], [33, aliLira, null, 20_000], [30, ayseLira, mehmetLira, 25_050, 'Pizza', 'food'],
  [27, null, aliLira, 400_000], [24, aliLira, mehmetLira, 18_990, 'Market', 'food'], [21, mehmetLira, aliLira, 7500, 'Kahve'],
  [18, aliLira, mehmetLira, 45_000, 'Elektrik', 'bills'], [14, null, ayseLira, 250_000], [11, ayseLira, aliLira, 60_000, 'Tatil'],
  [8, aliLira, null, 30_000], [5, aliLira, ayseLira, 120_000, 'Kira', 'home'], [3, mehmetLira, aliLira, 12_500, 'Sinema'], [1, aliLira, mehmetLira, 8250, 'Taksi', 'transport'],
];
await change(() => {
  const balanceOf = (id) => db.prepare('SELECT balance FROM accounts WHERE id = ?').get(id).balance;
  const setBalance = db.prepare('UPDATE accounts SET balance = ? WHERE id = ?');
  for (const [daysAgo, from, to, amount, note, category] of PAST) {
    const date = db.prepare("SELECT strftime('%Y-%m-%d %H:%M:%f', 'now', ?) AS date").get(`-${daysAgo} days`).date;
    if (from !== null && to !== null) {
      const [sender, receiver] = [balanceOf(from), balanceOf(to)];
      const { lastInsertRowid: id } = db.prepare(`
        INSERT INTO transfers (number, sender_account_id, receiver_account_id, request_id, amount, approved, sender_balance_before, sender_balance_after, receiver_balance_before, receiver_balance_after, created_date)
        VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
      `).run(nextNumber(), from, to, randomUUID(), amount, sender, sender - amount, receiver, receiver + amount, date);
      setBalance.run(sender - amount, from);
      setBalance.run(receiver + amount, to);
      if (note) db.prepare('INSERT INTO transfer_notes (transfer_id, note) VALUES (?, ?)').run(id, note);
      if (category) db.prepare('INSERT INTO transfer_categories (transfer_id, category) VALUES (?, ?)').run(id, category);
    } else {
      const account = from ?? to;
      const before = balanceOf(account);
      const after = from === null ? before + amount : before - amount;
      const { lastInsertRowid: id } = db.prepare(`
        INSERT INTO entries (number, account_id, atm_id, request_id, type, approved, amount, balance_before, balance_after, created_date) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
      `).run(nextNumber(), account, atmId, randomUUID(), from === null ? 'deposit' : 'withdrawal', amount, before, after, date);
      setBalance.run(after, account);
      if (from !== null) db.prepare("INSERT INTO withdrawals (entry_id, state, decided_by, decided_date) VALUES (?, 'paid', 'atm', ?)").run(id, date);
    }
  }
});

// And something for today: a transfer, a question and a loan for the staff to answer
await transfer(ayse, ayseLira, aliLira, 15_000, db.prepare('SELECT balance FROM accounts WHERE id = ?').get(ayseLira).balance, randomUUID(), () => {}, 'Teşekkürler');
await openTerm(mehmet, { fromId: mehmetLira, amount: 100_000, months: 6, shownBalance: db.prepare('SELECT balance FROM accounts WHERE id = ?').get(mehmetLira).balance, requestId: randomUUID() });
await writeToBank(ayse, 'Merhaba, when is the bank open on Saturday?');
await askLoan(mehmet, { accountId: mehmetLira, amount: 4_000_000, months: 12 });

// For the bank's own books and "Coming up": a loan that runs, a few dollars, and the rent every month
const balance = (id) => db.prepare('SELECT balance FROM accounts WHERE id = ?').get(id).balance;
const loanId = await askLoan(ayse, { accountId: ayseLira, amount: 300_000, months: 6 });
await decideLoan(can, loanId, true);
await exchange({ fromId: aliLira, toId: aliDollars, amount: 85_800, shownBalance: balance(aliLira), rateId: listExchangeRates().find((rate) => rate.currency === 'USD').id, requestId: randomUUID() }, () => {});
await addOrder(ali, { senderId: aliLira, receiverId: ayseLira, amount: 120_000, day: 5, note: 'Kira', requestId: randomUUID() }, () => {});

// Work for the staff: 200 lira were missing at the last count, the cash that was taken out waits for somebody else to count it, and a power cut left a withdrawal on hold
const inside = db.prepare("SELECT SUM(CASE type WHEN 'withdrawal' THEN -amount ELSE amount END) AS cash FROM entries WHERE atm_id = ?").get(atmId).cash;
await countAtm(atmId, { currency: 'TRY', counted: inside - 20_000, leftInside: inside - 220_000, seen: seenNow(atmId) }, can);
await withdraw(ali, aliLira, 30_000, atmId, randomUUID(), true);

// A crime to solve (README, "Catch the cheating boss"): the boss set up a machine and a friend "put in" 55 000 there.
// Only 5000 of it are real cash. Every number in the bank fits together, so only counting finds it
const { atmId: secondAtm } = await addAtm('Ulus Çarşı', zeynep);
const keremLira = await openAccount(kerem, 'TRY');
for (let i = 0; i < 11; i++) await deposit(kerem, keremLira, 500_000, secondAtm, randomUUID());

const { checked, wrong } = checkAllAccounts();
if (wrong.length > 0) throw new Error(`the test bank is wrong: ${wrong.join(', ')}`);
db.exec(`PRAGMA application_id = ${TEST_BANK_MARK}`);
console.log(`The test bank is ready: ${checked} accounts. Customers ali, ayse, mehmet, kerem, and the company elektrik. Staff zeynep (a boss) and can. Every password is ${PASSWORD}`);
