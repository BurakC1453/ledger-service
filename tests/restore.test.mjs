// New versions of the tables, and going back to a backup

import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { MAX_DEPOSIT, PASSWORD, root } from './bank.mjs';
import {
  act, addCompany, age, alarmsOf, answerCheck, answerIt, answers, askFor, askLoan, attack, changePassword, checksOf, contents, countBag, countIt, decide,
  done, failing, giveNew, idOf, localDay, lock, long, moveNights, NEW_PASSWORD, newAtm, newAtmKey, NEWEST, oldBank, order, read, refusal, restoring, run,
  said, sealAgain, shape, short, until, upgradeText, writeAsVersion, wrongNow,
} from './helpers.mjs';

// ---------- Case 23: new tables without emptying the bank ----------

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

// ---------- Case 60: a restore does not wake up what was locked out ----------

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

// ---------- Case 82: going back wakes up nothing the customer ended, and forgets no "not right" ----------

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
