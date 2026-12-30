import { checkThisAtm, amountText, ask, askForm, askPassword, askText, badge, chat, dayText, exchangeRateText, parseMoney, parseRate, el, logOut, menu, needLogin, say, stateBadge, sure, table, thisAtm, when, withNote } from './api.js';
import { dayChart } from './chart.js';
import { showProfile } from './profile.js';

needLogin('staff');

const messageOf = (section) => document.querySelector(`#${section} .message-place`);
const OUT = ['sent', 'withdrawal', 'exchanged out', 'loan payment'];
const WHAT = { sent: 'Sent', received: 'Received', deposit: 'Deposit', withdrawal: 'Withdrawal', 'money back': 'Money back', interest: 'Interest', 'exchanged out': 'Exchanged', 'exchanged in': 'Exchanged', loan: 'Loan', 'loan payment': 'Loan payment' };
// A person with the numbers behind the name: the name, then "user 2 · ali" under it
const person = (name, ...ids) => el('span', {}, name, el('span', { class: 'sub' }, ids.filter(Boolean).join(' · ')));

// ---------- Overview ----------

async function showOverview() {
  showRates();
  try {
    const bank = await ask('GET', '/staff/overview');
    // Work first: what waits for the staff. A click opens that page
    const work = (label, count, section, card) => el('button', { type: 'button', class: `tile ${count > 0 ? 'todo' : ''}`, onclick: () => openAt(section, card) },
      el('span', { class: 'label' }, label), el('span', { class: 'value' }, count), el('span', { class: 'note' }, count > 0 ? 'waiting for you' : 'nothing to do'));
    // A damaged bank: nothing on this page can be believed, only that it is damaged
    if (bank.customers === undefined) {
      for (const id of ['totals', 'chart']) document.getElementById(id).replaceChildren();
      document.getElementById('work').replaceChildren(nightTile(bank.night));
      return;
    }
    showClock(bank.strange);
    document.getElementById('work').replaceChildren(
      work('Money on hold', bank.waiting, 'hold'),
      work('Check each other', bank.toLook, 'checks', 'checks-part'),
      work('Messages', bank.messages, 'messages'),
      work('Loans', bank.loans, 'loans'),
      work('Reported payments', bank.reports, 'investigations', 'reports-part'),
      work('Open investigations', bank.investigations, 'investigations'),
      nightTile(bank.night));
    const tile = (label, value, note) => el('div', { class: 'tile' }, el('div', { class: 'label' }, label), el('div', { class: 'value' }, value), el('div', { class: 'note plain' }, note));
    document.getElementById('totals').replaceChildren(
      tile('Customers', bank.customers, `${bank.accounts} open accounts · ${bank.atms} ATMs`),
      bank.broken ? tile('The sums of money', 'Look at this', 'A number is too big to be real. Press "Check every account"')
        : bank.seesBooks ? tile('Lent to customers', amountText(bank.lent.amount, 'TRY'), `${bank.lent.n} open ${bank.lent.n === 1 ? 'loan' : 'loans'} · ${bank.lent.late} late`)
          : tile('Open loans', bank.lent.n, `${bank.lent.late} late`),
      ...bank.totals.map((t) => tile(`All ${t.currency} together`, amountText(t.balance, t.currency), `${t.accounts} ${t.accounts === 1 ? 'account' : 'accounts'} · ${amountText(t.interest, t.currency)} interest paid`)));
    dayChart(document.getElementById('chart'), { today: bank.today, rows: bank.days, series: [{ key: 'movements', name: 'Movements' }], text: String });
  } catch (error) {
    say(messageOf('overview'), error.message);
  }
}

// The day looks wrong: the bank was closed for long, or the clock of its computer jumped. It asks before it pays anything by date
function showClock(strange) {
  document.getElementById('clock').replaceChildren(strange === null ? '' : el('div', { class: 'card clock' },
    el('h2', {}, `Is today really ${longDay(strange.day)}?`),
    el('p', {}, `The bank was last closed on ${longDay(strange.lastClosed)}. Until somebody says yes, no interest, instalments and standing orders happen.`),
    el('div', { class: 'buttons' }, el('button', { type: 'button', class: 'primary', onclick: () => sayDayIsRight(strange.day) }, 'Yes, it is')),
    el('p', { class: 'muted' }, 'No? Set the clock of this computer right and start the bank again.')));
}
const longDay = (day) => new Date(`${day}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

async function sayDayIsRight(day) {
  const password = await askPassword(`Is today ${longDay(day)}? Look at a phone or a calendar`, 'Yes, it is');
  if (password === null) return;
  let problem;
  await ask('POST', '/staff/clock', { day, password }).catch((error) => { problem = error.message; });
  await showOverview();
  say(messageOf('overview'), problem ?? 'Saved. What waited happens in the next minute.', problem === undefined ? 'good' : 'bad');
}

// What is wrong with the daily check, undefined = nothing. The worst first
function nightProblem(night) {
  if (night.damaged) return 'The bank is damaged. Close it and go back to a backup';
  if (night.failed) return 'It did not work. Look at the black window';
  if (night.day === null) return 'Not checked yet';
  // Silence is a bad sign too, so an old night is not "all right"
  if (!night.isToday) return `Last time on ${dayText(night.day)}`;
  if (night.alarms > 0) return `${night.alarms} ${night.alarms === 1 ? 'mistake waits' : 'mistakes wait'} for an answer`;
  if (night.backup === false) return 'No backup today';
  return undefined;
}

// Nothing is waiting: what the last night said
function nightNote(night) {
  if (night.wrong > 0) return `${night.wrong} wrong, already answered`;
  return `${night.checked} accounts checked, 0 wrong${night.backup ? ', backup made' : ''}`;
}

function nightTile(night) {
  const problem = nightProblem(night);
  return el('button', { type: 'button', class: `tile ${problem ? 'todo' : ''}`, id: 'night', onclick: () => openAt('checks', 'alarms-part') },
    el('span', { class: 'label' }, 'Daily check'), el('span', { class: 'value' }, problem ? 'Look at this' : 'All right'), el('span', { class: 'note plain' }, problem ?? nightNote(night)));
}

// A tile takes the eyes and the keyboard to the card it is about. That card is on another page, so first it has to be there
let wantedCard;
function openAt(section, card) {
  wantedCard = card;
  open(section);
}

function jumpTo(id) {
  const card = document.getElementById(id);
  if (card.hidden) return;
  card.scrollIntoView();
  card.querySelector('h2').focus({ preventScroll: true });
}

// ---------- Checks ----------

async function showChecksPage() {
  const card = wantedCard;
  wantedCard = undefined;
  showBooks();
  showResets();
  showLog();
  await Promise.all([showAlarms(), showChecks(), showDays()]);
  if (card !== undefined) jumpTo(card);
}

// ---------- Mistakes the bank found ----------

async function showAlarms() {
  try {
    const { waiting, open, answered } = await ask('GET', '/staff/alarms');
    document.getElementById('alarms-part').hidden = waiting === 0 && answered.length === 0;
    document.getElementById('alarm-list').replaceChildren(
      table(open, [
        ['Mistake', (a) => a.text], ['Found', (a) => dayText(a.day)],
        ['', (a) => el('button', { type: 'button', class: 'small', onclick: () => answerAlarm(a) }, 'Answer'), 'end'],
      ], 'Every mistake has an answer.'),
      waiting > open.length ? el('p', { class: 'muted' }, `${waiting - open.length} more after these.`) : '',
      answered.length === 0 ? '' : table(answered, [
        ['Answered', (a) => el('span', {}, a.text, el('span', { class: 'sub' }, `found ${dayText(a.day)}`))],
        ['What it was', (a) => a.answer], ['Who', (a) => a.staff], ['Date', (a) => when(a.date)],
      ], ''));
  } catch (error) {
    say(messageOf('checks'), error.message);
  }
}

async function answerAlarm(alarm) {
  const answered = await askForm(alarm.text, [
    ['What was it? Your name stays with the answer', el('input', { name: 'text', maxlength: 150, required: true, autocomplete: 'off' })],
    ['Your own staff password', el('input', { name: 'password', type: 'password', maxlength: 200, required: true, autocomplete: 'current-password' })],
  ], 'Save the answer', async ([text, password]) => {
    try {
      await ask('POST', `/staff/alarms/${alarm.id}`, { text, password });
    } catch (error) {
      if (error.status !== 409) return error.message;
    }
    return undefined;
  });
  if (answered === null) return;
  await showChecksPage();
  say(messageOf('checks'), 'Saved.', 'good');
}

// ---------- The bank's days ----------

const signed = (kurus, currency) => `${kurus < 0 ? '−' : ''}${amountText(Math.abs(kurus), currency)}`;

async function showDays(before) {
  try {
    const { days, next } = await ask('GET', `/staff/days${before ? `?before=${before}` : ''}`);
    // Days nobody checked are a line of their own, between the two days they are between
    const lines = days.flatMap((day) => (day.notChecked === 0 ? [day] : [day, { missing: day.notChecked }]));
    const currencies = ['TRY', 'USD', 'EUR'].filter((currency) => days.some((day) => day.books.some((book) => book.currency === currency)));
    const own = (day, currency) => {
      const book = day.books?.find((row) => row.currency === currency);
      if (book === undefined) return '';
      const change = book.change === null || book.change === 0 ? '' : el('span', { class: 'sub' }, `${book.change > 0 ? '+' : ''}${signed(book.change, currency)}`);
      return el('span', { class: 'amount' }, signed(book.own, currency), change);
    };
    document.getElementById('days').replaceChildren(table(lines, [
      ['Day', (d) => (d.missing ? badge(`Not checked: ${d.missing} ${d.missing === 1 ? 'day' : 'days'}`, 'hold') : dayText(d.day))],
      ['Accounts checked', (d) => d.checked ?? '', 'num'],
      ['Wrong', (d) => (d.missing ? '' : d.wrong === 0 ? '0' : badge(d.wrong, 'bad')), 'num'],
      ...currencies.map((currency) => [`The bank's own, ${currency}`, (d) => own(d, currency), 'num']),
    ], 'No day is closed yet.'), el('div', { class: 'pager' },
      before ? el('button', { type: 'button', class: 'small', onclick: () => showDays().then(toDays) }, 'Newest') : '',
      next ? el('button', { type: 'button', class: 'small', onclick: () => showDays(next).then(toDays) }, 'Older') : ''));
  } catch (error) {
    say(messageOf('checks'), error.message);
  }
}
const toDays = () => document.getElementById('days-title').scrollIntoView();

// ---------- The bank's own books ----------

async function showBooks() {
  try {
    const { books, together, since, broken } = await ask('GET', '/staff/books');
    if (broken) return document.getElementById('books').replaceChildren(el('p', { class: 'hold' }, broken));
    const line = (label, key, kind = '') => ({ label, key, kind });
    const lines = [
      line(books.some((book) => book.bags > 0) ? 'Cash in the machines and on its way to the safe' : 'Cash in the machines', 'machines'), line('Cash in the safe', 'safe'), line('Lent to customers', 'lent'), line('The bank has', 'has', 'strong'),
      line('On the accounts of customers', 'balances'), line('On hold', 'hold'), line('The bank owes', 'owes', 'strong'),
      line("The bank's own", 'own', 'strong'), ...(since ? [line(`Changed since ${dayText(since)}`, 'change')] : []),
      line('It comes from', undefined, 'strong'), line('Own money the bank got', 'ownMoney'), line('Cash the machines had at the start', 'start'), line('Missing (−) or too much at counts', 'counted'),
      line('Interest from loans', 'loanInterest'), line('Interest paid to customers', 'interestPaid'), line('Exchanged with customers', 'exchanged'),
    ].filter(({ key, kind }) => key === undefined || kind === 'strong' || books.some((book) => book[key] !== 0));
    document.getElementById('books').replaceChildren(table(books.length === 0 ? [] : lines, [
      ['', (l) => (l.kind ? el('strong', {}, l.label) : l.label)],
      ...books.map((book) => [book.currency, (l) => (l.key === undefined ? '' : el(l.kind ? 'strong' : 'span', { class: 'amount' }, signed(l.key === 'interestPaid' ? -book[l.key] : book[l.key], book.currency))), 'num']),
    ], 'No money yet.'),
    books.length > 1 && together !== null ? el('p', { class: 'muted' }, `All together: ${signed(together, 'TRY')}, if everything was exchanged back into lira at the rates of now.`) : '',
    ...books.filter((book) => !book.fits).map((book) => el('p', { class: 'hold' }, `The ${book.currency} book does not fit: a balance, a loan or the safe was changed by hand. Check every account.`)));
  } catch (error) {
    if (error.status === 403) return document.getElementById('books').replaceChildren(el('p', { class: 'muted' }, 'Only a boss sees the bank\'s own books.'));
    say(messageOf('checks'), error.message);
  }
}

// ---------- Check each other ----------

async function showChecks() {
  try {
    const { toLook, waiting, mine, alone, notRight, right } = await ask('GET', '/staff/checks');
    const who = (r) => r.staff ?? el('span', { class: 'muted' }, 'On the server');
    const what = (r) => el('span', {}, DID[r.what] ?? r.what, el('span', { class: 'sub' }, r.detail));
    // Look first, then answer. The customer page writes down that it was looked at
    const customer = (r) => r.customerId !== null && el('button', { type: 'button', class: 'small', onclick: () => showCustomer(r.customerId) }, 'Customer');
    const answer = (r, fine) => el('button', { type: 'button', class: fine ? 'small' : 'small danger', onclick: () => answerCheck(r, fine) }, fine ? 'It is right' : 'Not right');
    document.getElementById('check-list').replaceChildren(
      notRight.length === 0 ? '' : table(notRight, [
        ['Not right', what], ['Who', who], ['Date', (r) => when(r.date)],
        ['', (r) => el('span', {}, badge(`${r.saidBy} says: not right`, 'bad'), r.rightBy && el('span', { class: 'sub' }, `${r.rightBy} had said it is right`))],
      ], ''),
      table(toLook, [
        ['What', what], ['Who', who],
        ['Date', (r) => el('span', {}, when(r.date), r.late && el('span', { class: 'sub hold' }, 'waiting for more than 7 days'))],
        ['', (r) => el('div', { class: 'buttons right' }, answer(r, true), answer(r, false), customer(r)), 'end'],
      ], 'Nothing to look at.', 'to-look'),
      waiting > toLook.length ? el('p', { class: 'muted' }, `${waiting - toLook.length} more after these.`) : '',
      mine.n === 0 ? '' : el('p', { class: 'muted' }, alone
        ? `Nobody else works here, so nobody has looked at ${mine.n} ${mine.n === 1 ? 'thing' : 'things'} you did.`
        : `${mine.n} ${mine.n === 1 ? 'thing' : 'things'} you did ${mine.n === 1 ? 'waits' : 'wait'} for somebody else, the oldest since ${when(mine.oldest)}.`),
      right.length === 0 ? '' : table(right, [
        ['Called right', what], ['Who', who], ['Date', (r) => when(r.date)],
        ['Right, said', (r) => el('span', {}, r.saidBy, el('span', { class: 'sub' }, when(r.saidDate)))],
        ['', (r) => el('div', { class: 'buttons right' }, r.mayDoubt && answer(r, false), customer(r)), 'end'],
      ], ''));
  } catch (error) {
    say(messageOf('checks'), error.message);
  }
}

async function answerCheck(row, fine) {
  if (!await sure(fine ? 'Is this right?' : 'Is something not right?', [['What', DID[row.what] ?? row.what], ['Details', row.detail], ['Who', row.staff ?? 'On the server'],
    fine ? 'Only say yes if you really know it. Your name stays with it.' : 'Everybody at the bank will see it, also the person who did it. It stays.'], fine ? 'It is right' : 'Not right')) return;
  let problem;
  await ask('POST', `/staff/checks/${row.id}`, { fine }).catch((error) => { problem = error.message; });
  await showChecksPage();
  // The answer is said inside the card, and the keyboard goes on with the next line
  say(document.getElementById('check-message'), problem ?? 'Saved.', problem === undefined ? 'good' : 'bad');
  (document.querySelector('#check-list .to-look button') ?? document.querySelector('#checks-part h2')).focus();
}

// ---------- Accounts and who is who ----------

const searchForm = document.getElementById('search-form');

async function showAccounts() {
  showCompanies();
  const search = searchForm.search.value.trim();
  try {
    const found = await ask('GET', `/staff/accounts${search ? `?search=${encodeURIComponent(search)}` : ''}`);
    document.getElementById('account-list').replaceChildren(table(found, [
      ['Account', (a) => el('strong', {}, `No. ${a.id}`)],
      ['Owner', (a) => person(a.name, `user ${a.userId}`, a.username)],
      ['Currency', (a) => a.currency],
      ['Status', (a) => (a.userStatus === 'active' ? stateBadge(a.status) : badge('User closed'))],
      ['On hold', (a) => (a.onHold > 0 ? el('span', { class: 'amount hold' }, amountText(a.onHold, a.currency)) : el('span', { class: 'muted' }, '–')), 'num'],
      ['Balance', (a) => el('span', { class: 'amount' }, amountText(a.balance, a.currency)), 'num'],
      ['', (a) => el('div', { class: 'buttons right' },
        el('button', { type: 'button', class: 'small', onclick: () => showCustomer(a.userId) }, 'Customer'),
        a.userStatus === 'active' && el('button', { type: 'button', class: 'small', onclick: () => newPassword(a) }, 'New password'),
        el('button', { type: 'button', class: 'small', onclick: () => showHistory(a.id) }, 'History')), 'end'],
    ], search ? 'No account matches.' : 'No accounts yet.'));
  } catch (error) {
    say(messageOf('accounts'), error.message);
  }
}

// ---------- Companies for bills ----------

async function showCompanies() {
  try {
    document.getElementById('company-list').replaceChildren(table(await ask('GET', '/staff/companies'), [
      ['Company', (c) => el('strong', {}, c.name)],
      ['Account', (c) => `No. ${c.id}`],
      ['Customer numbers', (c) => `${c.digits} digits`],
      ['', (c) => el('button', { type: 'button', class: 'small danger', onclick: () => endCompany(c) }, 'Take off the list'), 'end'],
    ], 'No companies yet.'));
  } catch (error) {
    say(messageOf('accounts'), error.message);
  }
}

async function makeCompany(customer, account) {
  const text = await askText(`Bills for ${customer.name}`, 'How many digits do its customer numbers have? 4 to 12', '10', { inputmode: 'numeric', maxlength: 2, yes: 'Continue' });
  if (text === null) return;
  if (!await sure('Put this company on the list?', [['Company', customer.name], ['Account', `No. ${account.id}`], ['Customer numbers', `${text} digits`], 'Every customer will trust it. Check its papers first. Your name stays in the log.'], 'Continue')) return;
  const password = await askPassword('Your own staff password', 'Put it on the list');
  if (password === null) return;
  let problem;
  await ask('POST', '/staff/companies', { accountId: account.id, digits: Number(text), password }).catch((error) => { problem = error.message; });
  await showCompanies();
  await showCustomer(customer.id);
  say(messageOf('accounts'), problem ?? `Customers can pay bills to ${customer.name} now.`, problem ? 'bad' : 'good');
  window.scrollTo(0, 0);
}

async function endCompany(company) {
  if (!await sure('Take this company off the list?', [['Company', company.name], 'Nobody can pay bills to it any more. Payments that were already made stay.'], 'Take it off', true)) return;
  let problem;
  await ask('POST', `/staff/companies/${company.id}/end`).catch((error) => { problem = error.message; });
  await showCompanies();
  say(messageOf('accounts'), problem ?? `${company.name} is not on the list any more.`, problem ? 'bad' : 'good');
  window.scrollTo(0, 0);
}

// The customer forgot the password and stands here with an ID card
async function newPassword(account) {
  if (!await sure(`New password for ${account.name}?`, [['Customer', `user ${account.userId} · ${account.username}`],
    'Only if they stand in front of you with their ID card.', 'They are logged out everywhere, and no money can leave for 24 hours. Your name stays in the log and the customer is told.'], 'Continue')) return;
  const own = await askPassword('Your own staff password', 'Make a new password');
  if (own === null) return;
  const box = document.getElementById('new-password');
  try {
    const { password } = await ask('POST', `/staff/users/${account.userId}/password`, { password: own });
    say(messageOf('accounts'), '');
    box.replaceChildren(el('div', { class: 'card' },
      el('h2', {}, `New password for ${account.name}`),
      el('p', { class: 'muted' }, 'Shown only this once. It works for 24 hours, and the customer has to choose an own one with it:'),
      el('code', { class: 'key' }, password),
      el('div', { class: 'buttons' }, el('button', { type: 'button', onclick: () => box.replaceChildren() }, 'I gave it to the customer'))));
    box.scrollIntoView();
  } catch (error) {
    say(messageOf('accounts'), error.message);
  }
}

const DID = { 'money on hold': 'Money on hold', 'investigation closed': 'Closed an investigation', 'ATM added': 'Added an ATM', 'ATM closed': 'Closed an ATM', 'ATM new key': 'Gave an ATM a new key', 'ATM counted': 'Counted an ATM', 'bag counted': 'Counted a bag', 'own money': 'Own money of the bank', 'staff added': 'New staff member',
  'staff closed': 'Staff member left', 'password given': 'Gave a new password', 'exchange rate': 'Set an exchange rate', 'exchange stopped': 'Stopped exchanging', loan: 'Decided a loan', 'company added': 'Put a company on the list', 'company ended': 'Took a company off the list', message: 'Answered a message', 'alarm answered': 'Answered a mistake', looked: 'Looked at', 'day confirmed': 'Said that the day is right', 'report answered': 'Answered a reported payment', 'boss made': 'Became a boss', 'boss ended': 'Is no boss any more', 'bank restored': 'Went back to a backup' };

async function showLog(before) {
  try {
    const { boss } = await ask('GET', '/me');
    document.getElementById('log-part').hidden = !boss;
    if (!boss) return;
    const { rows, next } = await ask('GET', `/staff/log${before ? `?before=${before}` : ''}`);
    document.getElementById('staff-log').replaceChildren(table(rows, [
      ['Date', (r) => when(r.date)],
      ['Who', (r) => (r.staff ? person(r.staff, r.staffUsername) : el('span', { class: 'muted' }, 'On the server'))],
      ['What', (r) => DID[r.what] ?? r.what],
      ['Customer', (r) => (r.userId ? person(r.name, `user ${r.userId}`, r.username) : '')],
      ['Details', (r) => r.detail],
    ], 'Nothing yet.'), el('div', { class: 'pager' },
      before ? el('button', { type: 'button', class: 'small', onclick: () => showLog().then(toLog) }, 'Newest') : '',
      next ? el('button', { type: 'button', class: 'small', onclick: () => showLog(next).then(toLog) }, 'Older') : ''));
  } catch (error) {
    say(messageOf('checks'), error.message);
  }
}
const toLog = () => document.getElementById('log-title').scrollIntoView();

async function showRates() {
  try {
    document.getElementById('rate-list').replaceChildren(table(await ask('GET', '/exchange-rates'), [
      ['Currency', (r) => el('strong', {}, r.currency)],
      ['We buy for', (r) => `${exchangeRateText(r.buy)} ₺`, 'num'],
      ['We sell for', (r) => `${exchangeRateText(r.sell)} ₺`, 'num'],
      ['Since', (r) => when(r.date), 'num'],
      ['', (r) => (r.stopped ? badge('Stopped until the next rate', 'bad') : el('button', { type: 'button', class: 'small danger', onclick: () => stopRate(r) }, 'Stop')), 'end'],
    ], 'No rates yet. A boss sets the first one. Without one nobody can exchange money.'));
  } catch (error) {
    say(messageOf('overview'), error.message);
  }
}

async function stopRate(rate) {
  if (!await sure(`Stop exchanging ${rate.currency}?`, [['We buy for', `${exchangeRateText(rate.buy)} ₺`], ['We sell for', `${exchangeRateText(rate.sell)} ₺`], 'For a wrong rate. Nobody can exchange this currency until a boss sets a new rate.'], 'Stop it', true)) return;
  let problem;
  await ask('POST', '/staff/exchange-rates/stop', { currency: rate.currency }).catch((error) => { problem = error.message; });
  await showRates();
  say(messageOf('overview'), problem ?? `Nobody can exchange ${rate.currency} now, until a boss sets a new rate.`, problem ? 'bad' : 'good');
  window.scrollTo(0, 0);
}

document.getElementById('rate-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target;
  const [buy, sell] = [parseRate(form.buy.value), parseRate(form.sell.value)];
  let text = 'please write the rates like 42,10';
  let good = false;
  if (buy && sell) {
    const currency = form.currency.value;
    if (!await sure(`New rate for ${currency}?`, [['We buy for', `${exchangeRateText(buy)} ₺`], ['We sell for', `${exchangeRateText(sell)} ₺`], 'It works at once, for every customer. Your name stays in the log.'], 'Continue')) return;
    const password = await askPassword('Your own staff password', 'Set the rate');
    if (password === null) return;
    try {
      await ask('POST', '/staff/exchange-rates', { currency, buy, sell, password });
      form.buy.value = form.sell.value = '';
      [text, good] = [`The new rate for ${currency} works now.`, true];
      await showRates();
    } catch (error) {
      text = error.message;
    }
  }
  say(messageOf('overview'), text, good ? 'good' : 'bad');
  window.scrollTo(0, 0);
});

// ---------- Loans ----------

async function showLoans() {
  try {
    const loans = await ask('GET', '/staff/loans');
    const who = ['Customer', (l) => person(l.name, `user ${l.userId}`, l.username)];
    document.getElementById('loans-waiting').replaceChildren(table(loans.filter((l) => l.state === 'waiting'), [
      ['Customer', (l) => el('span', {}, person(l.name, `user ${l.userId}`, l.username),
        l.passwordFrom && el('span', { class: 'sub hold' }, `New password from ${l.passwordFrom} on ${when(l.passwordDate)}. Did the customer really ask for this loan?`))],
      ['Asked', (l) => when(l.date)],
      ['Customer since', (l) => when(l.since)],
      ['Loans paid back', (l) => l.paidBefore, 'num'],
      ['Has now', (l) => amountText(l.lira, 'TRY'), 'num'],
      ['Wants', (l) => el('strong', {}, amountText(l.amount, 'TRY')), 'num'],
      ['Every month', (l) => `${l.months} x ${amountText(l.instalment, 'TRY')}`, 'num'],
      ['', (l) => el('div', { class: 'buttons' }, el('button', { type: 'button', class: 'small', onclick: () => decideLoan(l, false) }, 'No'),
        l.gavePassword ? badge('You gave them a password, somebody else says yes', 'hold') : l.mayLend ? el('button', { type: 'button', class: 'small primary', onclick: () => decideLoan(l, true) }, 'Yes') : badge('A boss says yes', 'hold')), 'end'],
    ], 'Nobody is waiting.'));
    document.getElementById('loans-open').replaceChildren(table(loans.filter((l) => l.state === 'active'), [
      who,
      ['Account', (l) => `No. ${l.accountId}`],
      ['State', (l) => (l.late ? badge('Late', 'bad') : badge('On time', 'good'))],
      ['Paid', (l) => `${l.paid} of ${l.months}`, 'num'],
      ['Next payment', (l) => dayText(l.nextDate), 'num'],
      ['Still owed', (l) => amountText(l.remaining, 'TRY'), 'num'],
    ], 'Nobody owes anything.'));
  } catch (error) {
    say(messageOf('loans'), error.message);
  }
}

async function decideLoan(loan, yes) {
  if (!await sure(yes ? 'Lend this money?' : 'Say no to this loan?', [['Customer', loan.name], ['Amount', amountText(loan.amount, 'TRY')], ['Pays back', `${loan.months} x ${amountText(loan.instalment, 'TRY')}`],
    yes ? 'The money is in their account at once. Your name stays with the loan.' : 'They can ask again after 24 hours.'], 'Continue', !yes)) return;
  const password = await askPassword('Your own staff password', yes ? 'Lend it' : 'Say no');
  if (password === null) return;
  let problem;
  await ask('POST', `/staff/loans/${loan.id}`, { yes, password }).catch((error) => { problem = error.message; });
  await showLoans();
  say(messageOf('loans'), problem ?? (yes ? `${loan.name} has the money now.` : `${loan.name} was told no.`), problem ? 'bad' : 'good');
}

// ---------- Messages ----------

async function showMessages() {
  document.getElementById('conversation').replaceChildren();
  try {
    document.getElementById('message-list').replaceChildren(table(await ask('GET', '/staff/messages'), [
      ['Customer', (m) => person(m.name, `user ${m.userId}`, m.username)],
      ['Last message', (m) => (m.text.length > 60 ? `${m.text.slice(0, 60)}…` : m.text)],
      ['Date', (m) => when(m.date)],
      ['State', (m) => (m.waiting ? badge('Waiting', 'hold') : badge('Answered', 'good'))],
      ['', (m) => el('button', { type: 'button', class: 'small', onclick: () => showConversation(m) }, 'Open'), 'end'],
    ], 'Nobody has written yet.'));
  } catch (error) {
    say(messageOf('messages'), error.message);
  }
}

async function showConversation(customer) {
  try {
    const messages = await ask('GET', `/staff/messages/${customer.userId}`);
    const form = el('form', {}, el('label', {}, 'Answer', el('input', { name: 'text', maxlength: 300, autocomplete: 'off', required: true })), el('button', { type: 'submit', class: 'primary' }, 'Send'));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      let problem = '';
      await ask('POST', `/staff/messages/${customer.userId}`, { text: form.text.value, lastSeen: messages.at(-1).id }).catch((error) => { problem = error.message; });
      const written = form.text.value;
      await showMessages();
      await showConversation(customer);
      if (problem) document.querySelector('#conversation input').value = written; // nothing typed gets lost
      say(messageOf('messages'), problem);
    });
    const place = document.getElementById('conversation');
    place.replaceChildren(el('div', { class: 'card gap' }, el('h2', {}, customer.name), chat(messages, (m) => m.fromBank, (m) => m.staff ?? customer.name), form));
    place.scrollIntoView();
  } catch (error) {
    say(messageOf('messages'), error.message);
  }
}

async function showResets() {
  try {
    document.getElementById('reset-list').replaceChildren(table(await ask('GET', '/staff/resets'), [
      ['Date', (r) => when(r.date)],
      ['Customer', (r) => person(r.name, `user ${r.userId}`, r.username)],
      ['Given by', (r) => r.staff],
      ['State', (r) => (r.changed ? badge('Own password chosen', 'good') : badge('Not used yet', 'hold'))],
    ], 'Nobody forgot their password yet.'));
  } catch (error) {
    say(messageOf('checks'), error.message);
  }
}

// Everything about one customer. Opening it is saved in the staff log
async function showCustomer(userId) {
  try {
    const c = await ask('GET', `/staff/customers/${userId}`);
    const signs = [c.status === 'closed' && badge('User closed'), c.locked && badge('Login locked, wrong passwords', 'bad'), c.guessed && badge('Many wrong passwords from new places: only known places can log in', 'bad'), c.newPassword && badge('Has not used the new password yet', 'hold'),
      c.investigations > 0 && badge('Open investigation, do not tell them', 'bad'), c.waitsSince && badge(`Waits for an answer since ${when(c.waitsSince)}`, 'hold')].filter(Boolean);
    const place = document.getElementById('customer');
    place.replaceChildren(el('div', { class: 'card gap' },
      el('div', { class: 'card-head' }, el('h2', {}, c.name, el('span', { class: 'sub' }, `user ${c.id} · ${c.username} · customer since ${when(c.since)} · ${c.orders} standing orders`)),
        el('button', { type: 'button', class: 'small', onclick: () => place.replaceChildren() }, 'Close')),
      signs.length > 0 && el('div', { class: 'buttons' }, signs),
      el('h3', {}, 'Accounts'),
      table(c.accounts, [
        ['Account', (a) => el('strong', {}, `No. ${a.id}`)],
        ['Kind', (a) => (a.company ? 'Company' : a.term ? 'Time deposit' : a.savings ? 'Savings' : 'Normal')],
        ['Since', (a) => when(a.since)],
        ['Status', (a) => stateBadge(a.status)],
        ['Balance', (a) => el('span', { class: 'amount' }, amountText(a.balance, a.currency)), 'num'],
        ['', (a) => el('div', { class: 'buttons right' },
          a.status === 'active' && a.currency === 'TRY' && !a.savings && !a.term && !a.company && el('button', { type: 'button', class: 'small', onclick: () => makeCompany(c, a) }, 'Make it a company'),
          el('button', { type: 'button', class: 'small', onclick: () => showHistory(a.id) }, 'History')), 'end'],
      ], 'No accounts yet.'),
      el('h3', {}, 'Loans'),
      table(c.loans, [
        ['Asked', (l) => when(l.date)],
        ['State', (l) => (l.late ? badge('Late', 'bad') : badge(LOAN_STATE[l.state] ?? l.state))],
        ['Loan', (l) => amountText(l.amount, 'TRY'), 'num'],
        ['Paid', (l) => `${l.paid} of ${l.months}`, 'num'],
        ['Still owed', (l) => amountText(l.state === 'active' ? l.remaining : 0, 'TRY'), 'num'],
      ], 'Never asked for a loan.')));
    place.scrollIntoView();
  } catch (error) {
    say(messageOf('accounts'), error.message);
  }
}
const LOAN_STATE = { waiting: 'Waiting', active: 'Paying back', paid: 'Paid back', refused: 'Refused', cancelled: 'Cancelled' };

async function showHistory(accountId, before) {
  try {
    const { owner, rows, next } = await ask('GET', `/staff/accounts/${accountId}/history${before ? `?before=${before}` : ''}`);
    const place = document.getElementById('history');
    place.replaceChildren(
      el('h2', {}, `History · account No. ${owner.id} (${owner.currency}) of ${owner.name}`,
        el('span', { class: 'sub' }, `user ${owner.userId} · ${owner.username}`)),
      table(rows, [
        ['#', (r) => el('span', { class: 'muted' }, r.number)],
        ['Date', (r) => when(r.date)],
        ['What', (r) => WHAT[r.type] ?? r.type],
        ['From / to', (r) => (['interest', 'loan', 'loan payment'].includes(r.type) ? 'The bank' : r.type.startsWith('exchanged') ? `with account ${r.otherAccount}` : r.otherUser === null ? `ATM ${r.atm}` : withNote(person(r.name, `user ${r.otherUser}`, `account ${r.otherAccount}`), r.note))],
        ['State', (r) => (r.state ? stateBadge(r.state) : '')],
        ['Amount', (r) => el('span', { class: `amount ${OUT.includes(r.type) ? 'out' : 'in'}` },
          `${OUT.includes(r.type) ? '−' : '+'}${amountText(r.amount, owner.currency)}`), 'num'],
        ['Balance after', (r) => el('span', { class: 'amount' }, amountText(r.balance, owner.currency)), 'num'],
      ], 'Nothing happened on this account yet.', 'moves'),
      el('div', { class: 'pager' },
        before ? el('button', { type: 'button', class: 'small', onclick: () => showHistory(accountId) }, 'Newest') : '',
        next ? el('button', { type: 'button', class: 'small', onclick: () => showHistory(accountId, next) }, 'Older') : ''),
    );
    place.scrollIntoView();
  } catch (error) {
    say(messageOf('accounts'), error.message);
  }
}

searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  document.getElementById('history').replaceChildren();
  document.getElementById('customer').replaceChildren();
  showAccounts();
});

// ---------- Money on hold ----------

async function showHold() {
  try {
    const waiting = await ask('GET', '/staff/withdrawals');
    document.getElementById('hold-list').replaceChildren(table(waiting, [
      ['Withdrawal', (w) => el('strong', {}, `No. ${w.id}`)],
      ['Since', (w) => when(w.date)],
      ['ATM', (w) => person(`ATM ${w.atm_id}`, w.place)],
      ['Account', (w) => `No. ${w.account_id}`],
      ['Amount', (w) => el('span', { class: 'amount hold' }, amountText(w.amount, w.currency)), 'num'],
      ['', (w) => (!w.mayDecide ? el('span', { class: 'muted' }, `You set up this ATM, somebody else has to decide. On the server: npm run atm paid ${w.id} or npm run atm jammed ${w.id}`) : el('div', { class: 'buttons' },
        el('button', { type: 'button', class: 'small', onclick: () => decide(w, 'paid') }, 'The cash came out'),
        el('button', { type: 'button', class: 'small danger', onclick: () => decide(w, 'jammed') }, 'Still inside: give it back'))), 'end'],
    ], 'Nothing is on hold.'));
  } catch (error) {
    say(messageOf('hold'), error.message);
  }
}

async function decide(withdrawal, result) {
  const paid = result === 'paid';
  if (!await sure(paid ? 'The cash came out?' : 'The cash is still inside?', [
    ['Withdrawal', `No. ${withdrawal.id}`], ['ATM', `${withdrawal.atm_id} · ${withdrawal.place}`], ['Amount', amountText(withdrawal.amount, withdrawal.currency)],
    `Only after you counted the machine. ${paid ? 'The customer paid this money.' : 'The customer gets the money back.'} This can't be changed later.`,
  ], paid ? 'It came out' : 'Give it back', !paid)) return;
  const password = await askPassword('Your own staff password', paid ? 'It came out' : 'Give it back');
  if (password === null) return;
  try {
    await ask('POST', `/staff/withdrawals/${withdrawal.id}`, { result, password });
    say(messageOf('hold'), `Withdrawal ${withdrawal.id}: ${result === 'paid' ? 'the cash came out' : 'the customer got the money back'}.`, 'good');
  } catch (error) {
    say(messageOf('hold'), error.message);
  }
  await showHold();
}

// ---------- Investigations ----------

// "This wasn't me": payments that customers say somebody else made
const ANSWERS = { come: 'Please come to the bank with your ID card. We look at it together.', yours: 'We looked at it. This payment was made with your login and your password.' };
function showReports({ open, answered }) {
  const columns = [
    ['Customer', (r) => person(r.name, `user ${r.userId}`, r.username)],
    ['Payment', (r) => el('span', {}, el('strong', { class: 'amount' }, amountText(r.amount, r.currency)), el('span', { class: 'sub' }, `${when(r.date)} · from No. ${r.accountId}${r.approved ? ' · with the password' : ' · no password was asked'}`))],
    ['To', (r) => (r.toAccount === null ? el('span', {}, `ATM ${r.atm}`, el('span', { class: 'sub' }, r.place)) : person(r.toName, `user ${r.toUser}`, `No. ${r.toAccount}`))],
    ['Look at', (r) => el('span', {}, r.others > 0 ? el('span', { class: 'badge bad' }, `${r.others} other ${r.others === 1 ? 'customer' : 'customers'} reported this receiver`) : '',
      r.jammed ? el('span', { class: 'sub' }, 'The cash never came out, the money is back') : '',
      ...r.passwords.map((one) => el('span', { class: 'sub hold' }, `${one.name} gave a password before it, on ${when(one.date)}`)))],
  ];
  document.getElementById('report-list').replaceChildren(table(open, [...columns,
    ['', (r) => (r.mayAnswer ? el('div', { class: 'buttons right' }, el('button', { type: 'button', class: 'small', onclick: () => answerReport(r, 'come') }, 'Come to the bank'),
      r.approved ? el('button', { type: 'button', class: 'small', onclick: () => answerReport(r, 'yours') }, 'It was their password') : '')
      : el('span', { class: 'muted' }, 'You gave this customer a password before it, somebody else has to answer')), 'end'],
  ], 'Nobody reported a payment.'), ...(answered.length === 0 ? [] : [el('h2', {}, 'Answered'), table(answered, [...columns, ['Answer', (r) => el('span', {}, ANSWERS[r.answer], el('span', { class: 'sub' }, `${r.answeredBy}, ${when(r.answered)}`))]])]));
}

async function answerReport(row, answer) {
  const password = await askPassword(`${row.name} will read: "${ANSWERS[answer]}"`, 'Send the answer');
  if (password === null) return;
  const problem = await ask('POST', `/staff/reports/${row.id}`, { answer, password }).then(() => undefined, (error) => error.message);
  await showInvestigations();
  say(messageOf('investigations'), problem ?? 'The answer is sent.', problem ? 'bad' : 'good');
}

async function showInvestigations() {
  const card = wantedCard;
  wantedCard = undefined;
  try {
    showReports(await ask('GET', '/staff/reports'));
    const open = await ask('GET', '/staff/investigations');
    document.getElementById('investigation-list').replaceChildren(table(open, [
      ['No.', (i) => el('strong', {}, i.id)],
      ['Opened', (i) => when(i.date)],
      ['Customer', (i) => person(i.name, `user ${i.user_id}`, i.username)],
      ['Deposits', (i) => el('span', {}, String(i.deposits), el('span', { class: 'sub' }, `from ${i.minutes === 30 ? '30 minutes' : '24 hours'} before it was opened until now`))],
      ['Money', (i) => i.totals],
      ['ATMs', (i) => i.atms],
      ['', () => stateBadge('open')],
      ['', (i) => (i.mayClose ? el('button', { type: 'button', class: 'small', onclick: () => finish(i) }, 'Done') : el('span', { class: 'muted' }, `You set up this ATM, somebody else has to close this. On the server: npm run investigate done ${i.id}`)), 'end'],
    ], 'No open investigations.'));
    if (card !== undefined) jumpTo(card);
  } catch (error) {
    say(messageOf('investigations'), error.message);
  }
}

async function finish(investigation) {
  if (!await sure('Investigation finished?', [['No.', investigation.id], ['Customer', investigation.name], ['Deposits', investigation.deposits], ['Money', investigation.totals ?? '–']], 'Finished')) return;
  try {
    await ask('POST', `/staff/investigations/${investigation.id}/done`, { seen: investigation.seen });
    say(messageOf('investigations'), `Investigation ${investigation.id} is closed.`, 'good');
  } catch (error) {
    say(messageOf('investigations'), error.message);
  }
  await showInvestigations();
}

// ---------- ATMs ----------

function showThisAtm() {
  const atm = thisAtm.get();
  document.getElementById('this-atm').replaceChildren(el('p', { class: 'muted' }, atm === null
    ? 'This computer is not an ATM.'
    : ['This computer is ', el('strong', {}, `ATM ${atm.id}`), ` · ${atm.place}. `,
      el('button', { type: 'button', class: 'link', onclick: () => { thisAtm.forget(); showAtms(); } }, 'Stop being an ATM')]));
}

const FIRST_COUNT = 'This was the first count. If somebody filled the machine before it, money can still be missing.';

// What was taken out or put in at a count, empty if the cash stayed as it was
// As long as a bag waits, the bank doesn't say how much is in it
const movedText = ({ counted, leftInside, currency, bag }) => (bag ? ' · cash taken out, on its way to the safe' : counted === leftInside ? ''
  : ` · ${amountText(Math.abs(counted - leftInside), currency)} ${counted > leftInside ? 'taken out' : 'put in'}`);

// The last count of every currency. It shows what was missing only after the count was saved
const countLines = (atm) => el('span', {},
  atm.pleaseCount && el('span', { class: 'line' }, badge('Please count', 'hold')),
  atm.counts.map((count) => el('span', { class: 'line' }, `${when(count.date)} · ${count.staff ?? 'On the server'} · `,
    count.difference === 0 ? 'nothing missing' : count.difference < 0 ? badge(`${amountText(-count.difference, count.currency)} missing`, 'bad') : badge(`${amountText(count.difference, count.currency)} too much`, 'hold'),
    movedText(count),
    count.first && count.difference > 0 && el('span', { class: 'sub' }, FIRST_COUNT))),
  atm.counts.length === 0 && !atm.pleaseCount && el('span', { class: 'muted' }, '–'),
  !atm.mayCount && el('span', { class: 'sub' }, `${atm.seesBooks ? 'You see the bank\'s books' : 'You set up this ATM'}, somebody else has to count it. On the server: npm run atm count ${atm.id} TRY <counted> <left inside>`),
  atm.mayCount && atm.cantCount.length > 0 && el('span', { class: 'sub' }, `You decided about money on hold here, somebody else has to count ${atm.cantCount.join(', ')}. On the server: npm run atm count ${atm.id} ${atm.cantCount[0]} <counted> <left inside>`));

// The expected sum is not shown here: whoever counts shouldn't just copy it.
// atm.seen: if somebody used or counted the ATM since this page was loaded, the bank refuses and we load it again
async function countCash(atm) {
  const cash = (name) => el('input', { name, inputmode: 'decimal', maxlength: 16, required: true, placeholder: '1900,50', autocomplete: 'off' });
  const free = ['TRY', 'USD', 'EUR'].filter((code) => !atm.cantCount.includes(code));
  let result;
  await askForm(`Count the cash of ATM ${atm.id} · ${atm.place}`, [
    ['Currency', el('select', { name: 'currency' }, free.map((code) => el('option', {}, code)))],
    ['How much cash is in the machine?', cash('counted')],
    [['How much stays inside now?', el('span', { class: 'sub' }, 'More than you counted comes out of the safe. Less: the rest goes into a bag, and somebody else counts it into the safe.')], cash('leftInside')],
    ['Your own staff password', el('input', { name: 'password', type: 'password', maxlength: 200, required: true, autocomplete: 'current-password' })],
  ], 'Save the count', async ([currency, countedText, leftText, password]) => {
    const [counted, leftInside] = [parseMoney(countedText), parseMoney(leftText)];
    if (counted === null || leftInside === null) return 'please write the amounts like 1900 or 1900,50';
    try {
      const { difference, first, bag } = await ask('POST', `/staff/atms/${atm.id}/count`, { currency, counted, leftInside, seen: atm.seen, password });
      // Too much is never good news: something is not as the bank thinks
      const found = difference === 0 ? 'nothing missing' : `${amountText(Math.abs(difference), currency)} ${difference < 0 ? 'missing' : 'too much'}`;
      result = [`ATM ${atm.id} is counted: ${found}.${first && difference > 0 ? ` ${FIRST_COUNT}` : ''}${bag !== null ? ' Now somebody else counts the bag into the safe.' : ''}`, difference < 0 ? 'bad' : difference > 0 ? 'hold' : 'good'];
    } catch (error) {
      // A wrong password, or not enough in the safe: the amounts stay in the form. Somebody was faster: the page is loaded again
      if (error.status !== 409 || error.message.includes('in the safe')) return error.message;
      result = [error.message, 'bad'];
    }
    return undefined;
  });
  if (result === undefined) return; // Cancel
  await showAtms();
  say(messageOf('atms'), ...result);
}

async function showAtms() {
  await checkThisAtm();
  showThisAtm();
  showSafe();
  try {
    const [atms, { boss }] = [await ask('GET', '/staff/atms'), await ask('GET', '/me')];
    document.getElementById('atm-form').hidden = !boss;
    const here = thisAtm.get()?.id;
    document.getElementById('atm-list').replaceChildren(table(atms, [
      ['ATM', (a) => el('strong', { class: 'whole' }, `ATM ${a.id}`)],
      ['Place', (a) => a.place],
      ['Since', (a) => when(a.date)],
      ['Last count', countLines],
      ['Status', (a) => el('span', {}, stateBadge(a.status), String(a.id) === here ? [' ', badge('this computer', 'accent')] : '')],
      ['', (a) => el('div', { class: 'buttons right' },
        a.mayCount && a.cantCount.length < 3 && el('button', { type: 'button', class: 'small', onclick: () => countCash(a) }, 'Count the cash'),
        a.status === 'active' && String(a.id) !== here && boss && el('button', { type: 'button', class: 'small primary', onclick: () => useHere(a) }, 'Use this computer'),
        a.status === 'active' && el('button', { type: 'button', class: 'small danger', onclick: () => closeAtm(a) }, 'Close (stolen or broken)')), 'end'],
    ], 'No ATMs yet.'));
  } catch (error) {
    say(messageOf('atms'), error.message);
  }
}

// ---------- The safe ----------

const MOVE = { 'own money': 'Own money of the bank', 'from ATM': 'A bag from an ATM', 'to ATM': 'Put into an ATM' };

async function showSafe() {
  try {
    const { safe, bags, moves } = await ask('GET', '/staff/safe');
    document.getElementById('safe').replaceChildren(
      safe.length === 0 ? el('p', { class: 'muted' }, 'Nothing is in the safe yet. On the server: npm run safe in TRY <amount>')
        : el('div', { class: 'tiles' }, safe.map((s) => el('div', { class: 'tile' }, el('div', { class: 'label' }, s.currency), el('div', { class: 'value' }, amountText(s.amount, s.currency))))),
      bags.length === 0 ? '' : table(bags, [
        ['On its way', (b) => el('span', {}, `${b.currency} from ATM ${b.atmId}`, el('span', { class: 'sub' }, b.place))],
        ['Taken out by', (b) => b.staff ?? 'On the server'], ['Date', (b) => when(b.date)],
        ['', (b) => (b.mayCount ? el('button', { type: 'button', class: 'small', onclick: () => countBag(b) }, 'Count it into the safe')
          : el('span', { class: 'sub' }, `You counted this ATM, somebody else has to count the bag. On the server: npm run safe bag ${b.id} <amount>`)), 'end'],
      ], ''),
      moves.length === 0 ? '' : table(moves, [
        ['Last moves', (m) => el('span', {}, MOVE[m.kind], m.atmId !== null && el('span', { class: 'sub' }, `ATM ${m.atmId}`))],
        ['Who', (m) => m.staff ?? 'On the server'], ['Date', (m) => when(m.date)],
        ['Amount', (m) => el('span', {}, `${m.amount < 0 ? '−' : ''}${amountText(Math.abs(m.amount), m.currency)}`,
          m.difference !== null && m.difference !== 0 && el('span', { class: 'sub' }, badge(`${amountText(Math.abs(m.difference), m.currency)} ${m.difference < 0 ? 'missing' : 'too much'}`, m.difference < 0 ? 'bad' : 'hold'))), 'num'],
      ], ''));
  } catch (error) {
    say(messageOf('atms'), error.message);
  }
}

// What should be in the bag is said only after it was counted
async function countBag(bag) {
  let result;
  await askForm(`Count the bag from ATM ${bag.atmId}`, [
    [`How much ${bag.currency} is in the bag?`, el('input', { name: 'amount', inputmode: 'decimal', maxlength: 16, required: true, placeholder: '1900,50', autocomplete: 'off' })],
    ['Your own staff password', el('input', { name: 'password', type: 'password', maxlength: 200, required: true, autocomplete: 'current-password' })],
  ], 'Put it into the safe', async ([text, password]) => {
    const amount = parseMoney(text);
    if (amount === null) return 'please write the amount like 1900 or 1900,50';
    try {
      const { difference, currency } = await ask('POST', `/staff/safe/bags/${bag.id}`, { amount, password });
      result = difference === 0 ? ['The bag is in the safe: nothing missing.', 'good']
        : [`The bag is in the safe: ${amountText(Math.abs(difference), currency)} ${difference < 0 ? 'missing' : 'too much'}.`, difference < 0 ? 'bad' : 'hold'];
    } catch (error) {
      if (error.status !== 409) return error.message;
      result = [error.message, 'bad'];
    }
    return undefined;
  });
  if (result === undefined) return; // Cancel
  await showAtms();
  say(messageOf('atms'), ...result);
}

// This computer becomes the ATM, also when nobody kept the key from the day it was added
async function useHere(atm) {
  if (!await sure(`Make this computer ATM ${atm.id}?`, [['Place', atm.place], 'If another machine is this ATM now, it stops working.'], 'Use this computer')) return;
  const password = await askPassword('Your own staff password', 'Use this computer');
  if (password === null) return;
  try {
    const { key } = await ask('POST', `/staff/atms/${atm.id}/key`, { password });
    thisAtm.save({ key, id: String(atm.id), place: atm.place });
    document.getElementById('new-atm').replaceChildren();
    say(messageOf('atms'), `This computer is now ATM ${atm.id}. Customers can use it on their ATM page.`, 'good');
  } catch (error) {
    say(messageOf('atms'), error.message);
  }
  await showAtms();
}

async function closeAtm(atm) {
  if (!await sure(`Close ATM ${atm.id}?`, [['Place', atm.place], 'Its key stops working at once, and it can never open again.'], 'Close it', true)) return;
  try {
    await ask('POST', `/staff/atms/${atm.id}/close`);
    if (thisAtm.get()?.id === String(atm.id)) thisAtm.forget();
    say(messageOf('atms'), `ATM ${atm.id} is closed.`, 'good');
  } catch (error) {
    say(messageOf('atms'), error.message);
  }
  await showAtms();
}

document.getElementById('atm-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target;
  const place = form.place.value.trim();
  const password = await askPassword('Your own staff password', 'Add the ATM');
  if (password === null) return;
  try {
    const { atmId, key } = await ask('POST', '/staff/atms', { place, password });
    form.reset();
    say(messageOf('atms'), '');
    // The key is shown only now. Either this computer keeps it, or somebody puts it in a machine
    const box = document.getElementById('new-atm');
    box.replaceChildren(el('div', { class: 'card' },
      el('h2', {}, `ATM ${atmId} · ${place} is added`),
      el('p', { class: 'muted' }, 'Its secret key, shown only this once:'),
      el('code', { class: 'key' }, key),
      el('div', { class: 'buttons' },
        el('button', { type: 'button', class: 'primary', onclick: () => {
          thisAtm.save({ key, id: String(atmId), place });
          box.replaceChildren();
          say(messageOf('atms'), `This computer is now ATM ${atmId}. Customers can use it on their ATM page.`, 'good');
          showAtms();
        } }, 'Use this computer'),
        el('button', { type: 'button', onclick: () => box.replaceChildren() }, 'I wrote the key down'))));
    await showAtms();
  } catch (error) {
    say(messageOf('atms'), error.message);
  }
});

// ---------- Check ----------

document.getElementById('check-button').addEventListener('click', async () => {
  const place = document.getElementById('check-result');
  try {
    const { checked, wrong } = await ask('GET', '/staff/check');
    place.replaceChildren(
      el('p', { class: `message ${wrong.length === 0 ? 'good' : 'bad'}` }, `${checked} accounts checked, ${wrong.length} wrong. Every loan, exchange, withdrawal and time deposit was checked too.`),
      ...wrong.map((line) => el('p', { class: 'message bad' }, line)));
  } catch (error) {
    say(place, error.message);
  }
});

const open = menu({ overview: showOverview, checks: showChecksPage, accounts: showAccounts, messages: showMessages, loans: showLoans, hold: showHold, investigations: showInvestigations, atms: showAtms, profile: showProfile }, 'overview');
document.getElementById('log-out').addEventListener('click', () => logOut());
