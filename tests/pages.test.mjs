// The pages in a real browser: the Edge that is already on the computer, without a window. Nothing is installed.
// It talks to Edge the way the developer tools do. No Edge (or Chrome) on the computer: these tests are skipped

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { PASSWORD, startBank } from './bank.mjs';

const browserFile = [
  process.env.BROWSER_FILE,
  ...['ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA'].flatMap((name) => (process.env[name] === undefined ? []
    : [join(process.env[name], 'Microsoft', 'Edge', 'Application', 'msedge.exe'), join(process.env[name], 'Google', 'Chrome', 'Application', 'chrome.exe')])),
  '/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium',
].find((file) => file !== undefined && existsSync(file));
const skip = browserFile === undefined ? 'there is no Edge or Chrome on this computer' : false;

let edge;
let folder;
let socket;
let lastId = 0;
const answers = new Map();
let events = [];

function command(method, params = {}, sessionId = undefined) {
  const id = ++lastId;
  socket.send(JSON.stringify({ id, method, params, sessionId }));
  return new Promise((resolve, reject) => { answers.set(id, { resolve, reject }); });
}

before(async () => {
  if (skip) return;
  folder = mkdtempSync(join(tmpdir(), 'bank-pages-')); // its own empty profile, not the one of the person at this computer
  edge = spawn(browserFile, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${folder}`, '--no-first-run', '--disable-gpu', '--disable-extensions', 'about:blank']);
  const address = await new Promise((resolve, reject) => {
    let text = '';
    edge.stderr.on('data', (part) => {
      text += part;
      const found = /ws:\/\/\S+/.exec(text);
      if (found !== null) resolve(found[0]);
    });
    edge.on('close', () => reject(new Error(`the browser did not start: ${text}`)));
  });
  socket = new WebSocket(address);
  await once(socket, 'open');
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.id === undefined) return events.push(message);
    const { resolve, reject } = answers.get(message.id);
    answers.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  });
});

after(async () => {
  if (edge === undefined) return;
  const ended = once(edge, 'close');
  await command('Browser.close').catch(() => {});
  await ended;
  rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

// One window with its own login. Every error of the page is collected
async function openPage(url) {
  const { browserContextId } = await command('Target.createBrowserContext');
  const { targetId } = await command('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await command('Target.attachToTarget', { targetId, flatten: true });
  for (const domain of ['Page', 'Runtime', 'Log']) await command(`${domain}.enable`, {}, sessionId);
  await command('Page.navigate', { url }, sessionId);
  const page = {
    // Runs one line in the page and gives back what it is
    run: async (expression) => {
      const { result, exceptionDetails } = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (exceptionDetails !== undefined) throw new Error(`${expression}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
      return result.value;
    },
    // Waits until it is true. The page may be on its way to another address meanwhile
    until: async (expression) => {
      const end = Date.now() + 15_000;
      while (Date.now() < end) {
        if (await page.run(`Boolean(${expression})`).catch(() => false)) return;
        await sleep(50);
      }
      throw new Error(`this never became true: ${expression}\nThe page says: ${(await page.run('document.body.innerText')).slice(0, 1500)}`);
    },
    size: (width, height = 800) => command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId),
    // Like a person: a real key press and real letters, not only a changed value
    type: async (selector, text) => {
      await page.run(`document.querySelector(${JSON.stringify(selector)}).select()`);
      await page.run(`document.querySelector(${JSON.stringify(selector)}).focus()`);
      await command('Input.insertText', { text }, sessionId);
    },
    key: async (key, code) => {
      for (const type of ['rawKeyDown', 'char', 'keyUp']) await command('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code, text: type === 'char' && key === 'Enter' ? '\r' : undefined }, sessionId);
    },
    press: async (text, inside = 'body') => {
      const button = `[...document.querySelectorAll(${JSON.stringify(`${inside} button`)})].find((b) => b.offsetParent !== null && !b.disabled && b.textContent.trim() === ${JSON.stringify(text)})`;
      await page.until(button);
      await page.run(`{ const b = ${button}; b.focus(); b.click(); }`);
    },
    errors: () => events.filter((event) => event.sessionId === sessionId).flatMap(({ method, params }) => {
      if (method === 'Runtime.exceptionThrown') return [params.exceptionDetails.exception?.description ?? params.exceptionDetails.text];
      // A refused message (403, 409) is an answer, not a mistake of the page
      if (method === 'Log.entryAdded' && params.entry.level === 'error' && params.entry.source !== 'network') return [params.entry.text];
      return [];
    }),
    close: () => command('Target.disposeBrowserContext', { browserContextId }),
  };
  await page.until("document.readyState === 'complete' && document.body !== null");
  return page;
}

function pageTest(name, options, run) {
  if (run === undefined) [options, run] = [{}, options];
  test(name, { timeout: 90_000, skip }, async () => {
    const bank = await startBank(options);
    events = [];
    let page;
    try {
      page = await openPage(bank.url);
      await run(bank, page);
      assert.deepEqual(page.errors(), []);
      assert.equal(bank.errors, '');
    } finally {
      await page?.close().catch(() => {});
      await bank.stop();
    }
  });
}

async function logIn(page, username, password) {
  await page.type('#login-form [name=username]', username);
  await page.type('#login-form [name=password]', password);
  await page.key('Enter', 13);
}
// What a screen reader would read aloud: a place with role="status" that has a text and is on the screen
const spoken = "[...document.querySelectorAll('[role=status]')].filter((p) => p.offsetParent !== null).map((p) => p.innerText.trim()).join('|')";

pageTest('a customer logs in with the keyboard and sends money', async (bank, page) => {
  const ali = await bank.customer('ali', 100_000);
  const ayse = await bank.customer('ayse');
  await logIn(page, 'ali', 'wrong-password');
  await page.until(`${spoken} !== ''`);
  await logIn(page, 'ali', PASSWORD);
  await page.until("location.pathname === '/customer.html' && document.querySelector('#totals .value') !== null");
  await page.run("location.hash = '#/send'");
  await page.until("document.querySelector('#send-form [name=from]').options.length > 0");
  await page.type('#send-form [name=to]', String(ayse.accountId));
  await page.type('#send-form [name=amount]', '250,50');
  await page.press('Continue', '#send-form');
  await page.until("document.querySelector('dialog[open]') !== null");
  assert.equal(bank.balance(ayse), 0, 'nothing leaves before the yes');
  // Escape is a no, and the focus is back where it was
  await page.key('Escape', 27);
  await page.until("document.querySelector('dialog') === null");
  assert.equal(await page.run('document.activeElement.textContent.trim()'), 'Continue');
  // The Cancel button too: the browser does that only for a window that was really closed
  await page.press('Continue', '#send-form');
  await page.press('Cancel', 'dialog');
  await page.until("document.querySelector('dialog') === null");
  assert.equal(await page.run('document.activeElement.textContent.trim()'), 'Continue');
  assert.equal(bank.balance(ayse), 0);
  await page.press('Continue', '#send-form');
  await page.until("document.querySelector('dialog[open] .primary') !== null");
  // Two clicks at once
  await page.run("{ const yes = document.querySelector('dialog .primary'); yes.click(); yes.click(); }");
  await page.until(`${spoken}.includes('250,50')`);
  assert.deepEqual([bank.balance(ali), bank.balance(ayse)], [74_950, 25_050]);
});

pageTest('the staff counts an ATM in one form, and a typing mistake loses nothing', async (bank, page) => {
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 190_050);
  await logIn(page, 'can', can.password);
  await page.until("location.pathname === '/staff.html'");
  await page.run("location.hash = '#/atms'");
  await page.press('Count the cash');
  await page.until("document.querySelectorAll('dialog label').length === 4");
  assert.equal(await page.run("document.querySelector('dialog').innerText.includes('1.900,50')"), false, 'the form shows what should be inside');
  assert.equal(await page.run("[...document.querySelectorAll('dialog input')].map((input) => input.value).join('')"), '', 'nothing is typed already');
  // The place for messages is there before the message, or a screen reader may miss it
  assert.equal(await page.run("document.querySelectorAll('dialog [role=status]').length"), 1);
  await page.type('dialog [name=counted]', '1900,50');
  await page.type('dialog [name=leftInside]', 'x');
  await page.type('dialog [name=password]', can.password);
  await page.press('Save the count', 'dialog');
  await page.until(`${spoken}.includes('write the amounts')`);
  await page.type('dialog [name=leftInside]', '500');
  await page.type('dialog [name=password]', 'wrong-password');
  await page.press('Save the count', 'dialog');
  await page.until(`${spoken}.includes('password')`);
  assert.equal(await page.run("document.querySelector('dialog [name=counted]').value"), '1900,50');
  await page.type('dialog [name=password]', can.password);
  await page.press('Save the count', 'dialog');
  await page.until(`${spoken}.includes('nothing missing')`);
  assert.deepEqual({ ...bank.db.prepare('SELECT counted, left_inside FROM atm_counts').get() }, { counted: 190_050, left_inside: 50_000 });

  // Its bag is in the safe now, or nobody could count this machine again
  bank.db.exec("INSERT INTO safe_moves (currency, kind, count_id, expected, amount) VALUES ('TRY', 'from ATM', 1, 140050, 140050)");
  // The bank is slow, and somebody presses Escape: the window stays until the answer is here. Otherwise nobody would hear that money is missing
  await page.press('Count the cash');
  await page.until("document.querySelector('dialog[open]') !== null");
  for (const [name, text] of [['counted', '400'], ['leftInside', '400'], ['password', can.password]]) await page.type(`dialog [name=${name}]`, text);
  bank.db.exec('BEGIN IMMEDIATE'); // everybody else has to wait
  await page.press('Save the count', 'dialog');
  for (let i = 0; i < 3; i++) await page.key('Escape', 27);
  await sleep(300);
  assert.equal(await page.run("document.querySelector('dialog[open]') !== null"), true);
  bank.db.exec('ROLLBACK');
  await page.until(`document.querySelector('dialog') === null && ${spoken}.includes('100,00')`);
  bank.db.exec('DROP TRIGGER IF EXISTS atm_counts_no_delete; DELETE FROM atm_counts WHERE id > 1');
  await page.run('location.reload()');
  await sleep(500);

  // Somebody uses the machine while the form is open: the count is refused and the page is loaded again
  await page.press('Count the cash');
  await page.until("document.querySelector('dialog[open]') !== null");
  await bank.cash('deposits', ali, 1000);
  for (const [name, text] of [['counted', '500'], ['leftInside', '500'], ['password', can.password]]) await page.type(`dialog [name=${name}]`, text);
  await page.press('Save the count', 'dialog');
  await page.until(`document.querySelector('dialog') === null && ${spoken}.includes('meanwhile')`);
  assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM atm_counts').get().n, 1);
});

pageTest('a bag goes from the machine into the safe, and the page never says before what should be in it', { fill: true }, async (bank, page) => {
  await logIn(page, 'can', '1234');
  await page.until("location.pathname === '/staff.html'");
  await page.run("location.hash = '#/atms'");
  // Can took the cash out, so there is only the reason and no button
  await page.until("document.querySelector('#safe').innerText.includes('You counted this ATM, somebody else has to count the bag')");
  assert.equal(await page.run("document.querySelectorAll('#safe button').length"), 0);
  // Not enough in the safe: the form stays open with everything in it
  await page.run("[...[...document.querySelectorAll('#atm-list tbody tr')].find((r) => r.innerText.includes('Ulus')).querySelectorAll('button')].find((b) => b.textContent === 'Count the cash').click()");
  for (const [name, text] of [['counted', '0'], ['leftInside', '900000'], ['password', '1234']]) await page.type(`dialog [name=${name}]`, text);
  await page.press('Save the count', 'dialog');
  await page.until(`${spoken}.includes('in the safe')`);
  assert.equal(await page.run("document.querySelector('dialog [name=leftInside]').value"), '900000');
  await page.press('Cancel', 'dialog');

  await page.run("document.getElementById('log-out').click()");
  await page.until("location.pathname === '/' && document.querySelector('#login-form') !== null");
  await logIn(page, 'zeynep', '1234');
  await page.until("location.pathname === '/staff.html'");
  await page.run("location.hash = '#/checks'");
  await page.until("document.querySelector('#books').innerText.includes('Cash in the machines and on its way to the safe')");
  await page.run("location.hash = '#/atms'");
  await page.until("document.querySelector('#atm-list').innerText.includes('cash taken out, on its way to the safe')");
  await page.press('Count it into the safe', '#safe');
  await page.until("document.querySelector('dialog[open]') !== null");
  const should = "['2.000,00', '2000,00', '2000.00']"; // what is in the bag of the test bank
  assert.equal(await page.run(`${should}.some((text) => document.body.innerText.includes(text))`), false);
  await page.type('dialog [name=amount]', '1990');
  await page.type('dialog [name=password]', 'wrong-password');
  await page.press('Put it into the safe', 'dialog');
  await page.until(`${spoken}.includes('password')`);
  assert.equal(await page.run("document.querySelector('dialog [name=amount]').value"), '1990');
  await page.type('dialog [name=password]', '1234');
  await page.press('Put it into the safe', 'dialog');
  await page.until(`document.querySelector('dialog') === null && ${spoken}.includes('The bag is in the safe: ') && ${spoken}.includes('10,00') && ${spoken}.includes('missing')`);
  await page.until("document.querySelector('#safe').innerText.includes('A bag from an ATM') && document.querySelectorAll('#safe button').length === 0");
});

pageTest('every page of the staff and of a customer opens without an error', async (bank, page) => {
  const zeynep = await bank.boss();
  await bank.customer('ali', 100_000);
  const walk = async () => {
    const sections = await page.run("[...new Set([...document.querySelectorAll('[data-section]')].map((b) => b.dataset.section))]");
    assert.ok(sections.length >= 5);
    for (const name of sections) {
      await page.run(`location.hash = ${JSON.stringify(`#/${name}`)}`);
      await page.until(`document.getElementById(${JSON.stringify(name)}).hidden === false`);
      await sleep(150); // its messages to the bank
      assert.doesNotMatch(await page.run('document.body.innerText'), /undefined|\bnull\b|NaN|\[object/, name);
    }
  };
  await logIn(page, 'zeynep', zeynep.password);
  await page.until("location.pathname === '/staff.html'");
  await walk();
  await page.press('Log out');
  await page.until("location.pathname === '/' && document.querySelector('#login-form') !== null");
  await logIn(page, 'ali', PASSWORD);
  await page.until("location.pathname === '/customer.html'");
  await walk();
});

pageTest('nothing is cut off, on a big screen, a small one and a phone', { fill: true }, async (bank, page) => {
  const problems = [];
  const walk = async () => {
    const sections = await page.run("[...new Set([...document.querySelectorAll('[data-section]')].map((b) => b.dataset.section))]");
    for (const width of [1450, 1366, 1280, 1210, 1120, 1010, 900, 780, 390]) {
      await page.size(width);
      for (const name of sections) {
        await page.run(`location.hash = ${JSON.stringify(`#/${name}`)}`);
        await page.until(`document.getElementById(${JSON.stringify(name)}).hidden === false`);
        await sleep(100);
        // How many pixels are too wide: of the whole page, and on a big screen of a table in its box
        const [whole, inTable] = await page.run(`[document.documentElement.scrollWidth - document.documentElement.clientWidth,
          Math.max(0, ...[...document.querySelectorAll('main .table-box')].filter((b) => b.offsetParent !== null).map((b) => b.scrollWidth - b.clientWidth))]`);
        if (whole > 0) problems.push(`${name} at ${width}: ${whole} too wide`);
        if (inTable > 0 && width >= 1280) problems.push(`${name} at ${width}: a table is ${inTable} too wide`);
      }
    }
  };
  await logIn(page, 'zeynep', '1234');
  await page.until("location.pathname === '/staff.html'");
  await walk();
  await page.run("document.getElementById('log-out').click()");
  await page.until("location.pathname === '/' && document.querySelector('#login-form') !== null");
  await logIn(page, 'ali', '1234');
  await page.until("location.pathname === '/customer.html'");
  await walk();
  assert.deepEqual(problems, []);
});

pageTest('one staff member says that what a boss did is not right, and the boss sees it too', { fill: true }, async (bank, page) => {
  await logIn(page, 'can', '1234');
  await page.until("location.pathname === '/staff.html'");
  await page.run("location.hash = '#/checks'");
  await page.until("document.querySelector('#check-list').innerText.includes('Ulus')");
  // Can counts the machines, so only the boss sees the books
  await page.until("document.querySelector('#books').innerText === 'Only a boss sees the bank\\'s own books.'");
  await page.run("[...[...document.querySelectorAll('#check-list tbody tr')].find((r) => r.innerText.includes('Ulus')).querySelectorAll('button')].find((b) => b.textContent === 'Not right').click()");
  await page.press('Not right', 'dialog');
  await page.until("document.querySelector('#check-list').innerText.includes('Can Demir says: not right')");
  await page.until("document.querySelector('#check-message').innerText === 'Saved.'");
  for (const [username, expected] of [['zeynep', "document.querySelector('#check-list').innerText.includes('Can Demir says: not right') && document.querySelector('#books').innerText.includes('The bank owes')"], ['ali', "document.querySelector('#upcoming').innerText.includes('Kira')"]]) {
    const other = await openPage(bank.url);
    try {
      await logIn(other, username, '1234');
      await other.until("location.pathname !== '/'");
      if (username === 'zeynep') await other.run("location.hash = '#/checks'");
      await other.until(expected);
      assert.deepEqual(other.errors(), []);
    } finally {
      await other.close();
    }
  }
});

pageTest('the night tile opens the mistakes, and an answer is saved there', async (bank, page) => {
  const can = await bank.staff('can', 'Can Demir');
  await bank.customer('ali', 1000);
  bank.db.exec('UPDATE accounts SET balance = 5');
  await bank.tool('night');
  const waiting = () => bank.db.prepare('SELECT COUNT(*) AS n FROM alarms WHERE id NOT IN (SELECT alarm_id FROM alarm_answers)').get().n;
  const many = waiting();
  assert.ok(many >= 1);
  await logIn(page, 'can', can.password);
  const tile = "document.querySelector('#night')";
  await page.until(`${tile} !== null && ${tile}.innerText.includes('${many === 1 ? '1 mistake waits' : `${many} mistakes wait`} for an answer') && ${tile}.classList.contains('todo')`);
  await page.size(1280, 400);
  await page.run(`${tile}.click()`);
  await page.until("document.activeElement.textContent === 'Mistakes the bank found' && document.activeElement.getBoundingClientRect().top >= document.querySelector('.topbar').getBoundingClientRect().bottom");
  for (let left = many; left > 0; left--) {
    await page.until(`[...document.querySelectorAll('#alarm-list button')].length === ${left} && document.querySelector('dialog') === null`);
    await page.press('Answer', '#alarm-list');
    await page.until("document.querySelector('dialog[open]') !== null");
    await page.type('dialog [name=text]', 'a typing mistake');
    await page.type('dialog [name=password]', can.password);
    await page.press('Save the answer', 'dialog');
  }
  await page.until("document.querySelector('dialog') === null && document.querySelectorAll('#alarm-list button').length === 0 && document.querySelector('#alarm-list').innerText.includes('a typing mistake')");
  await page.run("location.hash = '#/overview'");
  await page.until(`${tile}.innerText.includes('wrong, already answered') && !${tile}.classList.contains('todo')`);
});

pageTest('after an answer the card says so and the keyboard goes on with the next line', async (bank, page) => {
  const zeynep = await bank.boss();
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 1000);
  await bank.send('POST', `/staff/users/${ali.userId}/password`, { token: zeynep.token, body: { password: zeynep.password } });
  await logIn(page, 'can', can.password);
  const rows = "document.querySelectorAll('#check-list .to-look tbody tr')";
  await page.until(`document.querySelector('#work').innerText.toUpperCase().includes('CHECK EACH OTHER') && !document.body.innerText.includes('Four eyes') && !document.body.innerText.includes('Last night')`);
  await page.size(1280, 400);
  await page.run("[...document.querySelectorAll('#work button')].find((b) => b.innerText.toUpperCase().includes('CHECK EACH OTHER')).click()");
  await page.until("document.activeElement.textContent === 'Check each other' && document.activeElement.getBoundingClientRect().top >= document.querySelector('.topbar').getBoundingClientRect().bottom");
  assert.equal(await page.run('location.hash'), '#/checks');
  for (let left = 3; left > 0; left--) {
    await page.until(`${rows}.length === ${left} && document.querySelector('dialog') === null`);
    await page.run(`${rows}[0].querySelector('button').click()`);
    await page.press('It is right', 'dialog');
    await page.until(`document.querySelector('#check-message').innerText === 'Saved.' && document.querySelector('#check-message').getAttribute('role') === 'status' && ${left === 1
      ? "document.activeElement === document.querySelector('#checks-part h2')"
      : `${rows}.length === ${left - 1} && document.activeElement === ${rows}[0].querySelector('button')`}`);
  }
  // The customer page from a line of the list, and it is written down
  await page.run("[...document.querySelectorAll('#check-list button')].find((b) => b.textContent === 'Customer').click()");
  await page.until(`document.body.innerText.includes('user ${ali.userId}')`);
  await sleep(300);
  assert.equal(bank.db.prepare("SELECT COUNT(*) AS n FROM staff_log WHERE what = 'looked' AND user_id = ?").get(ali.userId).n, 1);
});

pageTest('"Coming up" says why a payment will not work on its day, and when it will', async (bank, page) => {
  const ali = await bank.customer('ali', 100_000);
  const ayse = await bank.customer('ayse', 0);
  const day = (move) => bank.db.prepare("SELECT date('now', 'localtime', ?) AS day").get(`${move} days`).day;
  const send = async (path, body) => assert.ok((await bank.send('POST', path, { token: ali.token, body })).status < 300, path);
  const order = (amount, move) => send('/orders', { senderId: ali.accountId, receiverId: ayse.accountId, amount, date: day(move), password: PASSWORD, requestId: crypto.randomUUID() });
  await send('/limits', { currency: 'TRY', amount: 50_000 });
  await order(40_000, 3);
  await order(20_000, 3);
  await order(45_000, 10);
  await logIn(page, 'ali', PASSWORD);
  await page.until("document.querySelectorAll('#upcoming tbody tr').length === 3");
  const words = await page.run("[...document.querySelectorAll('#upcoming tbody tr')].map((row) => row.innerText.replace(/\\s+/g, ' '))");
  const [year, month, date] = day(4).split('-');
  assert.doesNotMatch(words[0], /limit|money|paid/);
  assert.ok(words[1].includes('More than your own daily limit') && words[1].includes(`Will be paid on ${date}.${month}.${year}`), words[1]);
  assert.ok(words[2].includes('Not enough money') && !words[2].includes('Will be paid'), words[2]);
  assert.match(await page.run("document.querySelector('#upcoming-until').textContent"), /interest on your savings/);
  await send(`/accounts/${ali.accountId}/freeze`, {});
  await page.run('location.reload()');
  await page.until("(document.querySelector('#upcoming')?.innerText.match(/This account is frozen/g) ?? []).length === 3");
});

pageTest('the list of the bank\'s days shows days nobody checked, and "Older" goes on', async (bank, page) => {
  const zeynep = await bank.boss();
  const add = bank.db.prepare("INSERT INTO nights (day, up_to, checked, wrong, first_wrong, seal) VALUES (date('2026-12-20', ?), 0, 7, ?, ?, ?)");
  for (let i = 40; i > 0; i--) if (i !== 3 && i !== 4) add.run(`-${i} days`, i === 2 ? 5 : 0, i === 2 ? 'x' : null, 'a'.repeat(64));
  const book = bank.db.prepare("INSERT INTO night_books (day, currency, has, owes, own) VALUES (?, 'TRY', ?, 0, ?)");
  book.run('2026-12-15', 5000, 5000);
  book.run('2026-12-18', 3000, 3000);
  await logIn(page, 'zeynep', zeynep.password);
  await page.until("location.pathname === '/staff.html'");
  await page.run("location.hash = '#/checks'");
  const lines = "[...document.querySelectorAll('#days tbody tr')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim())";
  await page.until(`${lines}.length === 32`); // 31 days and one line for the two that are missing
  const shown = await page.run(lines);
  assert.match(shown[0], /^19\.12\.2026 7 0/);
  assert.match(shown[1], /^18\.12\.2026 7 5 .*30,00.*−20,00/);
  assert.equal(shown[2], 'Not checked: 2 days');
  assert.match(shown[3], /^15\.12\.2026/);
  await page.press('Older', '#days');
  await page.until(`${lines}.length === 7`);
  assert.match((await page.run(lines))[0], /^16\.11\.2026/);
  await page.press('Newest', '#days');
  await page.until(`${lines}.length === 32`);
});

pageTest('the first page asks if today is really today, and a yes needs the password', async (bank, page) => {
  const can = await bank.staff('can', 'Can Demir');
  bank.db.exec(`INSERT INTO nights (day, up_to, checked, wrong, seal) VALUES ('2025-01-02', 0, 0, 0, '${'a'.repeat(64)}')`);
  await logIn(page, 'can', can.password);
  const asks = "document.querySelector('#clock')?.innerText.includes('The bank was last closed on Thursday, 2 January 2025') || document.querySelector('#clock')?.innerText.includes('The bank was last closed on Thursday 2 January 2025')";
  await page.until(asks);
  await page.press('Yes, it is', '#clock');
  await page.type('dialog input', 'wrong');
  await page.press('Yes, it is', 'dialog');
  await page.until(`${spoken}.includes('password')`);
  assert.equal(await page.run(`Boolean(${asks})`), true);
  await page.press('Yes, it is', '#clock');
  await page.type('dialog input', can.password);
  await page.press('Yes, it is', 'dialog');
  await page.until(`document.querySelector('#clock').innerText === '' && ${spoken}.includes('What waited happens')`);
});

pageTest('a payment is asked back in the history, and the other one keeps it', async (bank, page) => {
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 500);
  await bank.transfer(ali, { receiverId: ayse.accountId, amount: 300, shownBalance: 1000 });
  await logIn(page, 'ali', PASSWORD);
  await page.until("location.pathname !== '/'");
  await page.run("location.hash = '#/accounts'");
  await page.press('History');
  await page.press('Ask for it back');
  await page.until("document.querySelector('dialog')?.innerText.includes('They decide')");
  await page.press('Ask for it back', 'dialog');
  await page.until("document.body.innerText.includes('Asked back')");
  const other = await openPage(bank.url);
  await logIn(other, 'ayse', PASSWORD);
  await other.until("location.pathname !== '/'");
  await other.run("location.hash = '#/send'");
  await other.until("document.querySelector('#requests-for-me').innerText.includes('wants money back that came on')");
  await other.press('Keep it');
  await other.until(`${spoken}.includes('You keep it. No money moved.')`);
  await page.run("location.hash = '#/send'");
  await page.until("document.querySelector('#my-requests').innerText.includes('They keep it')");
  assert.deepEqual(other.errors(), []);
  await other.close();
});

pageTest('"This wasn\'t me" says first what happens, and the staff answers it', async (bank, page) => {
  const can = await bank.staff('can', 'Can Demir');
  const ali = await bank.customer('ali', 1000);
  const ayse = await bank.customer('ayse', 500);
  await bank.transfer(ali, { receiverId: ayse.accountId, amount: 300, shownBalance: 1000 });
  await logIn(page, 'ali', PASSWORD);
  await page.until("location.pathname !== '/'");
  await page.run("location.hash = '#/accounts'");
  await page.press('History');
  await page.press("This wasn't me");
  await page.until("document.querySelector('dialog')?.innerText.includes('All your accounts are frozen at once') && document.querySelector('dialog').innerText.includes('does not take money back by itself')");
  assert.equal(bank.db.prepare('SELECT COUNT(*) AS n FROM frozen_accounts').get().n, 0);
  await page.press("It wasn't me", 'dialog');
  await page.until("document.querySelector('#details').innerText.includes('the bank looks at it') && document.querySelector('#account-list').innerText.toLowerCase().includes('frozen')");
  const staff = await openPage(bank.url);
  await logIn(staff, 'can', can.password);
  await staff.until("document.querySelector('#work')?.innerText.toLowerCase().includes('reported payments')");
  await staff.run("[...document.querySelectorAll('#work button')].find((b) => b.innerText.toLowerCase().includes('reported payments')).click()");
  await staff.press('Come to the bank', '#report-list');
  await staff.type('dialog input', can.password);
  await staff.press('Send the answer', 'dialog');
  await staff.until("document.querySelector('#report-list').innerText.includes('Nobody reported a payment.') && document.querySelector('#report-list').innerText.includes('Can Demir')");
  assert.deepEqual(staff.errors(), []);
  await staff.close();
  await page.run("location.hash = '#/news'");
  await page.until("document.body.innerText.includes('please come to the bank with your ID card')");
});
