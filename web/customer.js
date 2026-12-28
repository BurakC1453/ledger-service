import { answerLost, checkThisAtm, CATEGORIES, amountText, badge, chat, exchangeRateText, ask, askPassword, askText, dayText, el, logOut, menu, needLogin, needsSameId, newRequestId, openDeposits, parseMoney, say, stateBadge, sure, table, thisAtm, when, withNote } from './api.js';
import { dayChart } from './chart.js';
import { showProfile } from './profile.js';
import { showStatement } from './statement.js';

needLogin('customer');

let accounts = [];
const messageOf = (section) => document.querySelector(`#${section} .message-place`);
const OUT = ['sent', 'withdrawal', 'exchanged out', 'loan payment'];
const WHAT = { sent: 'Sent', received: 'Received', deposit: 'Deposit', withdrawal: 'Withdrawal', 'money back': 'Money back', interest: 'Interest', 'exchanged out': 'Exchanged', 'exchanged in': 'Exchanged', loan: 'Loan', 'loan payment': 'Loan payment' };

// The accounts, as the bank has them right now
async function loadAccounts() {
  accounts = await ask('GET', '/accounts');
  return accounts;
}

const accountName = (account) => `${account.name ? `${account.name} · ` : ''}No. ${account.id} · ${amountText(account.balance, account.currency)}`;
// A time deposit is never in a list: nothing can go in or out of it
function accountChoice(select, noSavings = false) {
  const chosen = select.value;
  select.replaceChildren(...accounts.filter((a) => a.status === 'active' && !a.term && !(noSavings && a.savings))
    .map((a) => el('option', { value: a.id, selected: String(a.id) === chosen }, accountName(a))));
}

// ---------- Overview ----------

// One tile per currency: everything together, and what is on hold. Whole kuruş added up, never doubles
function showTotals() {
  const totals = new Map();
  for (const account of accounts.filter((a) => a.status === 'active')) { // a closed one is always empty
    const total = totals.get(account.currency) ?? { balance: 0, onHold: 0, locked: 0, count: 0 };
    total.balance += account.balance;
    total.onHold += account.onHold;
    if (account.term) total.locked += account.balance;
    total.count += 1;
    totals.set(account.currency, total);
  }
  document.getElementById('totals').replaceChildren(...[...totals].map(([currency, total]) => el('div', { class: 'tile' },
    el('div', { class: 'label' }, `${currency} · ${total.count} ${total.count === 1 ? 'account' : 'accounts'}`),
    el('div', { class: 'value' }, amountText(total.balance, currency)),
    total.onHold > 0 ? el('div', { class: 'note' }, `${amountText(total.onHold, currency)} on hold`) : '',
    total.locked > 0 ? el('div', { class: 'note' }, `${amountText(total.locked, currency)} of it in time deposits`) : '')));
}

// How far every savings goal is
function showGoals() {
  const goals = accounts.filter((a) => a.goal !== null && a.status === 'active');
  document.getElementById('goals').replaceChildren(...(goals.length === 0 ? [] : [el('div', { class: 'card' }, el('h2', {}, 'Savings goals'), goals.map(goalBar))]));
}
function goalBar(account) {
  const { balance, goal, currency } = account;
  const percent = balance >= goal ? 100 : Math.min(99, Math.floor(balance / goal * 100)); // 100 only when it's really all there
  return el('div', { class: 'goal' },
    el('div', { class: 'pair' }, el('strong', {}, account.name ?? `No. ${account.id}`), el('span', { class: percent === 100 ? 'badge good' : 'muted' }, percent === 100 ? 'Reached' : `${percent}%`)),
    el('progress', { max: 100, value: percent, 'aria-label': `${percent}% of the goal` }),
    el('span', { class: 'sub' }, `${amountText(balance, currency)} of ${amountText(goal, currency)}`));
}

// One month, one bar per category. The longest bar is the biggest category of that currency
let month; // nothing = this month
const categoryName = (category) => (category === 'cash' ? 'Cash' : category === 'loan' ? 'Loan payments' : CATEGORIES[category] ?? category);

const budgetForm = document.getElementById('budget-form');
budgetForm.category.replaceChildren(...[...Object.keys(CATEGORIES), 'cash'].map((value) => el('option', { value }, categoryName(value))));
budgetForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const text = budgetForm.amount.value.trim();
  const amount = text === '' ? null : parseMoney(text);
  const name = categoryName(budgetForm.category.value);
  let problem = text !== '' && !amount ? 'please write the amount like 2000 or 2000,50, or leave it empty for no budget' : undefined;
  if (problem === undefined) await ask('POST', '/budgets', { category: budgetForm.category.value, amount }).catch((error) => { problem = error.message; });
  if (problem === undefined) {
    budgetForm.amount.value = '';
    await showSpending();
  } else window.scrollTo(0, 0);
  say(messageOf('overview'), problem ?? (amount === null ? `No budget for ${name} any more.` : `Budget for ${name}: ${amountText(amount, 'TRY')} a month. You get a message when you go over it.`), problem ? 'bad' : 'good');
});

async function showSpending() {
  try {
    const answer = await ask('GET', `/spending${month ? `?month=${month}` : ''}`);
    month = answer.month;
    const [year, number] = month.split('-').map(Number);
    const move = (by) => { const day = new Date(Date.UTC(year, number - 1 + by, 1)); return day.toISOString().slice(0, 7); };
    document.getElementById('spending-title').textContent = `Where the money went, ${new Date(year, number - 1).toLocaleString('en', { month: 'long' })} ${year}`;
    document.getElementById('month-before').onclick = () => { month = move(-1); showSpending(); };
    const after = document.getElementById('month-after');
    const now = new Date();
    after.disabled = month >= `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    after.onclick = () => { month = move(1); showSpending(); };
    // A category with a budget is there too when nothing was spent on it yet
    const planned = answer.budgets.filter((b) => !answer.rows.some((r) => r.currency === 'TRY' && r.category === b.category)).map((b) => ({ currency: 'TRY', category: b.category, amount: 0 }));
    const rows = [...answer.rows, ...planned];
    document.getElementById('spending').replaceChildren(...(rows.length === 0 ? [el('p', { class: 'muted' }, 'Nothing was spent this month.')] : rows.map((row) => {
      const most = Math.max(...rows.filter((r) => r.currency === row.currency).map((r) => r.amount));
      const name = categoryName(row.category);
      const budget = row.currency === 'TRY' ? answer.budgets.find((b) => b.category === row.category)?.amount : undefined;
      const over = budget !== undefined && row.amount > budget;
      const text = budget === undefined ? amountText(row.amount, row.currency) : `${amountText(row.amount, row.currency)} of ${amountText(budget, row.currency)}`;
      return el('div', { class: 'goal' },
        el('div', { class: 'pair' }, el('span', {}, name, over ? [' ', badge('Over budget', 'bad')] : ''), el('span', { class: 'amount' }, text)),
        el('progress', { class: over ? 'spent over' : 'spent', max: budget ?? most, value: Math.min(row.amount, budget ?? most), 'aria-label': `${name}: ${text}` }));
    })));
  } catch (error) {
    say(messageOf('overview'), error.message);
  }
}

const signed = (row, currency) => el('span', { class: `amount ${OUT.includes(row.type) ? 'out' : 'in'}` },
  `${OUT.includes(row.type) ? '−' : '+'}${amountText(row.amount, currency)}`);

let chartCurrency = null; // which currency the chart shows

async function showOverview() {
  showSpending();
  showUpcoming();
  try {
    const [me, { today, days, latest }] = await Promise.all([ask('GET', '/me'), ask('GET', '/overview'), loadAccounts()]);
    document.getElementById('hello').textContent = `Hello, ${me.name}`;
    showTotals();
    showGoals();

    // One currency at a time: liras and dollars can't share one scale
    const currencies = [...new Set(accounts.map((a) => a.currency))];
    if (!currencies.includes(chartCurrency)) chartCurrency = days[0]?.currency ?? currencies[0];
    const draw = () => {
      document.getElementById('chart-currency').replaceChildren(...(currencies.length < 2 ? [] : currencies.map((currency) => el('button', {
        type: 'button', class: `chip ${currency === chartCurrency ? 'active' : ''}`, onclick: () => { chartCurrency = currency; draw(); },
      }, currency))));
      dayChart(document.getElementById('chart'), {
        today, rows: days.filter((row) => row.currency === chartCurrency),
        series: [{ key: 'moneyIn', name: 'In' }, { key: 'moneyOut', name: 'Out', down: true }],
        text: (kurus) => amountText(kurus, chartCurrency),
      });
    };
    draw();

    if (!searching) showMovements(latest, accounts.length === 0 ? 'You have no account yet. Open one on the Accounts page.' : 'Nothing happened yet.');
  } catch (error) {
    say(messageOf('overview'), error.message);
  }
}

// What the bank will do by itself in the next 31 days
const PROBLEMS = { money: 'Not enough money', limit: 'More than your own daily limit', frozen: 'This account is frozen', stopped: 'The receiver can\'t get it any more' };
const PLANNED = { 'time deposit': 'Time deposit ends', 'loan payment': 'Loan instalment', 'standing order': 'Standing order', bill: 'Bill' };
async function showUpcoming() {
  try {
    const { until, rows } = await ask('GET', '/upcoming');
    document.getElementById('upcoming-part').hidden = rows.length === 0;
    document.getElementById('upcoming-until').textContent = `Planned until ${dayText(until)}. Payments you make yourself and the interest on your savings are not in it.`;
    document.getElementById('upcoming').replaceChildren(table(rows, [
      ['What', (r) => el('span', {}, el('strong', {}, PLANNED[r.kind]), r.note && el('span', { class: 'sub' }, r.note))],
      ['Day', (r) => dayText(r.date)],
      ['Account', (r) => `No. ${r.accountId}${r.receiverId ? ` → No. ${r.receiverId}` : ''}`],
      ['', (r) => (r.problem === null ? '' : el('span', {}, badge(PROBLEMS[r.problem], 'bad'), r.paidOn && el('span', { class: 'sub' }, `Will be paid on ${dayText(r.paidOn)}`)))],
      ['Amount', (r) => el('span', { class: `amount ${r.way === 'in' ? 'in' : ''}` }, `${r.way === 'in' ? '+' : '−'}${amountText(r.amount, r.currency)}`), 'num'],
    ], ''));
  } catch (error) {
    say(messageOf('overview'), error.message);
  }
}

function showMovements(rows, empty) {
  document.getElementById('latest').replaceChildren(table(rows, [
    ['What', (r) => el('span', {}, el('strong', {}, WHAT[r.type] ?? r.type), el('span', { class: 'sub' }, r.name ?? 'ATM', r.note ? ` · “${r.note}”` : ''))],
    ['Date', (r) => when(r.date)],
    ['Account', (r) => `No. ${r.accountId}`],
    ['State', (r) => (r.state ? stateBadge(r.state) : '')],
    ['Amount', (r) => signed(r, r.currency), 'num'],
  ], empty, 'moves'));
}

// Search in all my accounts. The answer takes the place of the latest movements
const searchForm = document.getElementById('search-form');
let searching = false;
searchForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const place = messageOf('overview');
  const words = new URLSearchParams();
  for (const name of ['text', 'from', 'to', 'way']) if (searchForm[name].value.trim()) words.set(name, searchForm[name].value.trim());
  for (const name of ['min', 'max']) {
    if (!searchForm[name].value.trim()) continue;
    const amount = parseMoney(searchForm[name].value);
    if (amount === null) {
      window.scrollTo(0, 0);
      return say(place, 'please write the amount like 250 or 250,50');
    }
    words.set(name, amount);
  }
  try {
    const { rows, more, complete } = await ask('GET', `/search?${words}`);
    searching = true;
    say(place, '');
    showMovements(rows, 'Nothing fits.');
    const all = rows.length === 1 ? '1 movement' : `${rows.length} movements`;
    document.getElementById('latest-title').textContent = more ? `The newest ${all} that fit` : `Found ${all}`;
    if (more || !complete) {
      document.getElementById('latest').append(el('p', { class: 'muted' }, more ? 'There are more. Choose fewer days or a longer word to see the others.' : 'You have very many movements, so the oldest ones were not searched.'));
    }
    document.getElementById('search-end').hidden = false;
    document.getElementById('latest-title').scrollIntoView();
  } catch (error) {
    say(place, error.message);
    window.scrollTo(0, 0);
  }
});
document.getElementById('search-end').addEventListener('click', () => {
  searching = false;
  searchForm.reset();
  document.getElementById('search-end').hidden = true;
  document.getElementById('latest-title').textContent = 'Latest movements';
  showOverview();
});
for (const button of document.querySelectorAll('[data-go]')) button.addEventListener('click', () => open(button.dataset.go));

// ---------- My accounts ----------

const details = document.getElementById('details'); // the history or the statement of one account

const rateText = (rate) => `${String(rate / 100).replace('.', ',')}%`; // 2000 -> "20%", only for the screen

async function showAccounts() {
  try {
    await loadAccounts();
  } catch (error) {
    return say(messageOf('accounts'), error.message);
  }
  document.getElementById('account-list').replaceChildren(table(accounts.filter((a) => !a.term), [
    ['Account', (a) => el('span', {}, el('strong', {}, a.name ?? `No. ${a.id}`), a.name ? el('span', { class: 'sub' }, `No. ${a.id}`) : '',
      a.savings && a.status === 'active' ? el('span', { class: 'sub savings' }, `Savings ${rateText(a.savings.rate)} · ${amountText(a.savings.soFar, a.currency)} so far this month`) : '')],
    ['Currency', (a) => a.currency],
    ['Status', (a) => stateBadge(a.frozen ? 'frozen' : a.status)],
    ['On hold', (a) => (a.onHold > 0
      ? el('span', { class: 'amount hold', title: 'an ATM has not said yet if the cash came out' }, amountText(a.onHold, a.currency))
      : el('span', { class: 'muted' }, '–')), 'num'],
    ['Balance', (a) => el('span', { class: 'amount' }, amountText(a.balance, a.currency)), 'num'],
    ['', (a) => el('div', { class: 'buttons right' },
      a.status === 'active' && a.balance === 0 && a.onHold === 0 && !a.frozen && el('button', { type: 'button', class: 'small danger', onclick: () => closeAccount(a) }, 'Close'),
      el('button', { type: 'button', class: 'small', onclick: () => rename(a) }, 'Name'),
      a.status === 'active' && el('button', { type: 'button', class: 'small', onclick: () => changeGoal(a) }, 'Goal'),
      a.status === 'active' && el('button', { type: 'button', class: 'small', onclick: () => changeFreeze(a) }, a.frozen ? 'Unfreeze' : 'Freeze'),
      el('button', { type: 'button', class: 'small', onclick: () => showStatement(a, details, messageOf('accounts')) }, 'Statement'),
      el('button', { type: 'button', class: 'small', onclick: () => showHistory(a) }, 'History')), 'end'],
  ], 'You have no account yet. Open one with the button above.'));
  showTerms();
  try {
    showExchange(await ask('GET', '/exchange-rates'));
    showLimits(await ask('GET', '/limits'));
  } catch (error) {
    say(messageOf('accounts'), error.message);
  }
}

// ---------- Time deposits ----------

const termForm = document.getElementById('term-form');
let termId = newRequestId();
const TERM_STATE = { active: ['Locked', 'accent'], paid: ['Paid', 'good'], broken: ['Ended early', ''] };

async function showTerms() {
  try {
    const { offer, terms } = await ask('GET', '/terms');
    const lira = accounts.filter((a) => a.status === 'active' && a.currency === offer.currency && !a.term);
    termForm.hidden = lira.length === 0;
    const chosen = termForm.from.value;
    termForm.from.replaceChildren(...lira.map((a) => el('option', { value: a.id, selected: String(a.id) === chosen }, accountName(a))));
    if (termForm.months.options.length === 0) termForm.months.replaceChildren(...Object.entries(offer.rates).map(([n, rate]) => el('option', { value: n }, `${n} months · ${rateText(rate)} a year`)));
    document.getElementById('term-limits').textContent = `at least ${amountText(offer.min, offer.currency)}`;
    document.getElementById('term-list').replaceChildren(table(terms, [
      ['Deposit', (t) => el('span', {}, el('strong', {}, `${t.months} months, ${rateText(t.rate)}`), el('span', { class: 'sub' }, `No. ${t.accountId} · back to No. ${t.fromId}`))],
      ['Status', (t) => badge(...TERM_STATE[t.state])],
      ['Last day', (t) => dayText(t.endDay)],
      ['Amount', (t) => el('span', { class: 'amount' }, amountText(t.amount, offer.currency)), 'num'],
      ['Interest', (t) => el('span', { class: 'amount' }, amountText(t.state === 'broken' ? 0 : t.interest, offer.currency)), 'num'],
      ['', (t) => (t.state === 'active' ? el('button', { type: 'button', class: 'small danger', onclick: () => endTerm(t) }, 'End it early') : ''), 'end'],
    ], lira.length === 0 ? 'Open an account in lira first.' : 'None yet.'));
  } catch (error) {
    say(messageOf('accounts'), error.message);
  }
}

termForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const place = messageOf('accounts');
  const amount = parseMoney(termForm.amount.value);
  const months = Number(termForm.months.value);
  const from = accounts.find((a) => String(a.id) === termForm.from.value);
  let text = 'please write the amount like 5000 or 5000,50';
  let good = false;
  if (amount && from) {
    try {
      // The bank does the sum, so the page can never promise something else
      const plan = await ask('GET', `/terms/plan?amount=${amount}&months=${months}`);
      if (!await sure('Lock this money?', [['Amount', amountText(amount, 'TRY')], ['Interest', `${amountText(plan.interest, 'TRY')} (${rateText(plan.rate)} a year)`], ['Back on', dayText(plan.endDay)],
        ['You get', amountText(amount + plan.interest, 'TRY')], 'If you end it early you get your money back, but no interest.'], 'Lock it')) return;
      const { endDay } = await ask('POST', '/terms', { fromId: from.id, amount, months, shownBalance: from.balance, requestId: termId });
      [text, good] = [`${amountText(amount, 'TRY')} are locked until ${dayText(endDay)}.`, true];
      termId = newRequestId();
      termForm.amount.value = '';
    } catch (error) {
      if (!needsSameId(error)) termId = newRequestId();
      text = error.message;
    }
    await showAccounts();
  }
  say(place, text, good ? 'good' : 'bad');
  window.scrollTo(0, 0);
});

async function endTerm(term) {
  if (!await sure('End this time deposit early?', [['You get back', amountText(term.amount, 'TRY')], ['You lose', `${amountText(term.interest, 'TRY')} interest`], ['It would end on', dayText(term.endDay)]], 'Continue', true)) return;
  const password = await askPassword('Ending it early needs your password', 'End it');
  if (password === null) return;
  let problem;
  await ask('POST', `/terms/${term.accountId}/end`, { password }).catch((error) => { problem = error.message; });
  await showAccounts();
  say(messageOf('accounts'), problem ?? `${amountText(term.amount, 'TRY')} are back on account No. ${term.fromId}.`, problem ? 'bad' : 'good');
  window.scrollTo(0, 0);
}

// ---------- Exchange ----------

const exchangeForm = document.getElementById('exchange-form');
let exchangeId = newRequestId();
let exchangeRates = [];

function showExchange(rates) {
  exchangeRates = rates;
  document.getElementById('exchange-rates').replaceChildren(rates.length === 0
    ? el('p', { class: 'muted' }, 'The bank has not set a rate yet.')
    : table(rates, [
      ['Currency', (r) => el('span', {}, el('strong', {}, r.currency), r.stopped && el('span', { class: 'sub' }, 'Stopped for now'))],
      ['You get for one', (r) => `${exchangeRateText(r.buy)} ₺`, 'num'],
      ['You pay for one', (r) => `${exchangeRateText(r.sell)} ₺`, 'num'],
      ['Since', (r) => when(r.date), 'num'],
    ]));
  accountChoice(exchangeForm.from);
  accountChoice(exchangeForm.to);
  // Start with two accounts that fit together
  if (exchangeForm.from.value === exchangeForm.to.value) {
    const from = accounts.find((a) => String(a.id) === exchangeForm.from.value);
    const fits = accounts.find((a) => a.status === 'active' && !a.term && (a.currency === 'TRY') !== (from?.currency === 'TRY'));
    if (fits) exchangeForm.to.value = fits.id;
  }
}

exchangeForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const place = messageOf('accounts');
  const fail = (text) => { say(place, text); window.scrollTo(0, 0); };
  const amount = parseMoney(exchangeForm.amount.value);
  if (amount === null || amount === 0) return fail('please write the amount like 250 or 250,50');
  const [from, to] = [exchangeForm.from, exchangeForm.to].map((select) => accounts.find((a) => String(a.id) === select.value));
  if (!from || !to || (from.currency === 'TRY') === (to.currency === 'TRY')) return fail('choose one account in lira and one in dollars or euros');
  const rate = exchangeRates.find((r) => r.currency === (from.currency === 'TRY' ? to.currency : from.currency));
  if (rate === undefined) return fail('the bank has no rate for this currency yet');
  if (rate.stopped) return fail('the bank has stopped exchanging this currency for now, please try again later');
  // The same sum as in the bank (src/exchange.mjs), rounded down. The bank's own answer is the one that counts
  const received = Number(from.currency === 'TRY' ? BigInt(amount) * 10_000n / BigInt(rate.sell) : BigInt(amount) * BigInt(rate.buy) / 10_000n);
  if (!await sure('Exchange this money?', [['You give', `${amountText(amount, from.currency)} · No. ${from.id}`], ['You get', `${amountText(received, to.currency)} · No. ${to.id}`],
    ['Rate', `1 ${rate.currency} = ${exchangeRateText(from.currency === 'TRY' ? rate.sell : rate.buy)} ₺`], "It can't be taken back. Exchanging it back costs money, because the bank sells for more than it buys."], 'Continue')) return;
  const password = await askPassword('Exchanging needs your password', 'Exchange');
  if (password === null) return;
  let text;
  let good = false;
  try {
    const answer = await ask('POST', '/exchanges', { fromId: from.id, toId: to.id, amount, shownBalance: from.balance, rateId: rate.id, requestId: exchangeId, password });
    text = `You got ${amountText(answer.received, to.currency)}.`;
    good = true;
    exchangeId = newRequestId();
    exchangeForm.amount.value = '';
  } catch (error) {
    if (!needsSameId(error)) exchangeId = newRequestId();
    text = error.message;
  }
  await showAccounts();
  say(place, text, good ? 'good' : 'bad');
  window.scrollTo(0, 0);
});

function showLimits(limits) {
  document.getElementById('limits').replaceChildren(table(limits, [
    ['Currency', (l) => l.currency],
    ['Gone in the last 24 hours', (l) => el('span', { class: 'amount' }, amountText(l.gone, l.currency)), 'num'],
    ['Limit', (l) => (l.limit === null ? el('span', { class: 'muted' }, 'none') : el('span', { class: 'amount' }, amountText(l.limit, l.currency))), 'num'],
    ['', (l) => el('button', { type: 'button', class: 'small', onclick: () => changeLimit(l) }, 'Change'), 'end'],
  ], 'Open an account first.'));
}

async function changeLimit({ currency, limit }) {
  const text = await askText(`Daily limit in ${currency}`, 'How much may leave in 24 hours? Empty = no limit', limit === null ? '' : amountText(limit).replaceAll('.', ''), { inputmode: 'decimal' });
  if (text === null) return;
  const body = { currency, amount: text.trim() === '' ? null : parseMoney(text) };
  if (text.trim() !== '' && !body.amount) return say(messageOf('accounts'), 'please write the amount like 500 or 500,50');
  // Lower works at once. Higher or none: the bank asks for the password
  if (limit !== null && (body.amount === null || body.amount > limit)) {
    body.password = await askPassword('Raising the limit needs your password', 'Raise it');
    if (body.password === null) return;
  }
  let problem;
  await ask('POST', '/limits', body).catch((error) => { problem = error.message; });
  await showAccounts();
  say(messageOf('accounts'), problem ?? (body.amount === null ? `No daily limit in ${currency} any more.` : `At most ${amountText(body.amount, currency)} can leave in 24 hours.`), problem ? 'bad' : 'good');
}

async function rename(account) {
  const name = await askText(`Account No. ${account.id}`, 'Name, only you see it', account.name ?? '');
  if (name === null) return;
  try {
    await ask('POST', `/accounts/${account.id}/name`, { name });
    say(messageOf('accounts'), '');
  } catch (error) {
    say(messageOf('accounts'), error.message);
  }
  await showAccounts();
}

async function changeGoal(account) {
  const old = account.goal === null ? '' : amountText(account.goal).replaceAll('.', '');
  const text = await askText(`Goal for account No. ${account.id}`, 'How much do you want to save? Empty = no goal', old, { inputmode: 'decimal' });
  if (text === null) return;
  const amount = text.trim() === '' ? null : parseMoney(text);
  if (text.trim() !== '' && (amount === null || amount === 0)) return say(messageOf('accounts'), 'please write the amount like 5000 or 5000,50');
  try {
    await ask('POST', `/accounts/${account.id}/goal`, { amount });
    say(messageOf('accounts'), amount === null ? 'The goal is removed.' : 'The goal is saved. You see it on the Overview.', 'good');
  } catch (error) {
    say(messageOf('accounts'), error.message);
  }
}

// Freezing is one click and a yes. Unfreezing needs the password
async function changeFreeze(account) {
  const body = {};
  if (account.frozen) {
    body.password = await askPassword(`Unfreeze account No. ${account.id}?`, 'Unfreeze');
    if (body.password === null) return;
  } else if (!await sure(`Freeze account No. ${account.id}?`, ['No money can leave it: no transfers, no ATM, no standing orders. Money can still come in.', 'You can unfreeze it with your password.'], 'Freeze')) return;
  try {
    await ask('POST', `/accounts/${account.id}/${account.frozen ? 'unfreeze' : 'freeze'}`, body);
    say(messageOf('accounts'), account.frozen ? `Account No. ${account.id} works again.` : `Account No. ${account.id} is frozen.`, 'good');
  } catch (error) {
    say(messageOf('accounts'), error.message);
  }
  await showAccounts();
}

async function closeAccount(account) {
  if (!await sure(`Close account No. ${account.id}?`, ['It can never open again. Its history stays, and you can still read it.',
    ...(account.savings?.soFar > 0 ? [`The interest of this month (${amountText(account.savings.soFar, account.currency)}) is lost. Close it after the 1st to keep it.`] : [])], 'Close it', true)) return;
  try {
    await ask('POST', `/accounts/${account.id}/close`);
    details.replaceChildren();
    say(messageOf('accounts'), `Account No. ${account.id} is closed.`, 'good');
  } catch (error) {
    say(messageOf('accounts'), error.message);
  }
  await showAccounts();
}

// Only for money I sent to others. A change is saved at once
function categoryChoice(account, row) {
  const select = el('select', { class: 'small', 'aria-label': 'Category', onchange: async () => {
    try {
      await ask('POST', `/accounts/${account.id}/category`, { ref: row.ref, category: select.value });
      say(messageOf('accounts'), '');
    } catch (error) {
      say(messageOf('accounts'), error.message);
    }
  } }, Object.entries(CATEGORIES).map(([value, text]) => el('option', { value, selected: value === (row.category ?? 'other') }, text)));
  return select;
}

// "I paid you": one transfer on its own page to print or save as a PDF
async function showReceipt(account, ref) {
  try {
    const receipt = await ask('GET', `/accounts/${account.id}/receipt?ref=${encodeURIComponent(ref)}`);
    const line = (label, value) => [el('dt', {}, label), el('dd', {}, value)];
    details.replaceChildren(el('div', { class: 'card receipt' },
      el('h2', {}, 'Ledger Bank · Receipt'),
      el('p', { class: 'big amount' }, amountText(receipt.amount, receipt.currency)),
      el('dl', {}, line('Date', when(receipt.date)), line('From', `${receipt.fromName} · No. ${receipt.fromAccount}`), line('To', `${receipt.toName} · No. ${receipt.toAccount}`),
        receipt.note ? line('Note', receipt.note) : '', line('Receipt number', receipt.ref)),
      el('div', { class: 'buttons above no-print' },
        el('button', { type: 'button', class: 'primary', onclick: () => window.print() }, 'Print or save as PDF'),
        el('button', { type: 'button', onclick: () => showHistory(account) }, 'Back to the history'))));
    details.scrollIntoView();
  } catch (error) {
    say(messageOf('accounts'), error.message);
  }
}

const dayOf = (date) => when(date).split(' ')[0];
// "I sent this to the wrong person." Once for each payment, and the other one decides
const BACK = { asked: ['Asked back', 'hold'], 'given back': ['Given back', 'good'], kept: ['They keep it', 'bad'], cancelled: ['Asked, then cancelled', ''], 'no answer': ['Asked, no answer', ''] };
function backButton(account, row) {
  if (row.back === null) return '';
  if (row.back !== 'can') return el('span', { class: `badge ${BACK[row.back][1]}` }, BACK[row.back][0]);
  const requestId = newRequestId(); // one for this button: a double click asks once
  return el('button', { type: 'button', class: 'quiet', onclick: async () => {
    if (!await sure('Ask for this payment back?', [['From', row.name], ['Amount', amountText(row.amount, account.currency)], ['Sent', when(row.date)],
      "They decide. The bank can't take back money that has arrived, and you can ask only once for each payment."], 'Ask for it back')) return;
    try {
      await ask('POST', `/accounts/${account.id}/ask-back`, { ref: row.ref, requestId });
      await showHistory(account);
      say(messageOf('accounts'), `${row.name} was asked. You see the answer here and on the Send money page.`, 'good');
    } catch (error) {
      say(messageOf('accounts'), error.message);
    }
  } }, 'Ask for it back');
}

// "This wasn't me." First what will happen, then it happens at once, without a password
const REPORTED = { reported: ['Reported, the bank looks at it', 'hold'], come: ['Reported: please come to the bank', 'hold'], yours: ['Reported: made with your password', ''] };
function reportButton(account, row) {
  if (row.report === null) return '';
  if (row.report.state !== 'can') return el('span', { class: `badge ${REPORTED[row.report.state][1]}` }, REPORTED[row.report.state][0]);
  return el('button', { type: 'button', class: 'quiet', onclick: async () => {
    if (!await sure("This wasn't you?", [[row.name ? 'To' : 'Cash from', row.name ?? 'an ATM'], ['Amount', amountText(row.amount, account.currency)], ['Date', when(row.date)],
      'All your accounts are frozen at once: no transfers, no ATM, no standing orders. Money can still come in.', 'To unfreeze them, you first choose a new password.', 'All other devices are logged out, and the bank looks at it.',
      'The bank does not take money back by itself.'], "It wasn't me", true)) return;
    try {
      await ask('POST', `/accounts/${account.id}/report`, { ref: row.report.ref });
      await showAccounts();
      await showHistory(account);
      say(messageOf('accounts'), 'Your accounts are frozen and the bank knows it. Now choose a new password on the Profile page. Then you can unfreeze your accounts.', 'good');
    } catch (error) {
      say(messageOf('accounts'), error.message);
    }
  } }, "This wasn't me");
}

async function showHistory(account, before) {
  const place = details;
  try {
    const page = await ask('GET', `/accounts/${account.id}/history${before ? `?before=${before}` : ''}`);
    const rows = table(page.rows, [
      ['Date', (r) => when(r.date)],
      ['What', (r) => WHAT[r.type] ?? r.type],
      ['From / to', (r) => withNote(r.name ?? el('span', { class: 'muted' }, 'ATM'), r.note)],
      ['Category', (r) => (r.ref ? categoryChoice(account, r) : '')],
      ['State', (r) => (r.state ? stateBadge(r.state) : '')],
      ['Amount', (r) => signed(r, account.currency), 'num'],
      ['Balance after', (r) => el('span', { class: 'amount' }, amountText(r.balance, account.currency)), 'num'],
      ['', (r) => el('div', { class: 'buttons right' }, reportButton(account, r), backButton(account, r), r.ref ? el('button', { type: 'button', class: 'small', onclick: () => showReceipt(account, r.ref) }, 'Receipt') : ''), 'end'],
    ], 'Nothing happened on this account yet.', 'moves');
    place.replaceChildren(
      el('h2', {}, `History · account No. ${account.id} (${account.currency})`), rows,
      el('div', { class: 'pager' },
        before ? el('button', { type: 'button', class: 'small', onclick: () => showHistory(account) }, 'Newest') : '',
        page.next ? el('button', { type: 'button', class: 'small', onclick: () => showHistory(account, page.next) }, 'Older') : ''),
    );
    place.scrollIntoView();
  } catch (error) {
    say(messageOf('accounts'), error.message);
  }
}

document.getElementById('open-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const currency = event.target.currency.value;
  const savings = event.target.kind.value === 'savings';
  try {
    if (savings) {
      const rate = rateText((await ask('GET', '/rates'))[currency]);
      if (!await sure(`Open a savings account in ${currency}?`, [['Interest per year', rate], 'The bank counts the lowest balance of every day and pays on the 1st of the next month.',
        'Money can leave it only to your own accounts, and not at an ATM.'], 'Open it')) return;
    }
    const { accountId } = await ask('POST', '/accounts', { currency, savings });
    say(messageOf('accounts'), `Account No. ${accountId} is open.`, 'good');
    await showAccounts();
  } catch (error) {
    say(messageOf('accounts'), error.message);
  }
});

// ---------- Send money ----------

const sendForm = document.getElementById('send-form');
sendForm.category.replaceChildren(el('option', { value: '' }, 'Like last time'), ...Object.entries(CATEGORIES).map(([value, text]) => el('option', { value }, text)));
// One receipt number per transfer. Sent again with the password, it keeps the same number,
// so a double click can never send the money twice
let sendId = newRequestId();

// Now or every month? A standing order always needs the password: later nobody is at the screen to say yes
const monthly = () => sendForm.when.value === 'month';
const later = () => sendForm.when.value !== 'now';
function showWhen() {
  document.getElementById('send-day').hidden = !monthly();
  document.getElementById('send-date').hidden = sendForm.when.value !== 'date';
  sendForm.date.required = sendForm.when.value === 'date';
  document.getElementById('send-category').hidden = later(); // every payment gets the last one for this receiver, or it's chosen in the history
  document.getElementById('send-password').hidden = !later();
  sendForm.password.value = '';
}
sendForm.when.addEventListener('change', showWhen);

function showOrders(orders) {
  document.getElementById('orders').replaceChildren(table(orders, [
    ['To', (o) => withNote(o.company ?? `No. ${o.receiverId}`, o.note)],
    ['From', (o) => `No. ${o.senderId}`],
    ['When', (o) => (o.once ? 'once' : `every month on day ${o.day}`)],
    ['Next', (o) => dayText(o.nextDate)],
    ['Amount', (o) => el('span', { class: 'amount' }, amountText(o.amount, o.currency)), 'num'],
    ['', (o) => el('button', { type: 'button', class: 'small danger', onclick: () => stopOrder(o) }, 'Stop'), 'end'],
  ], 'None yet. Choose "Every month" or "Once, on a later day" above, for the rent or a bill for example.'));
}

async function stopOrder(order) {
  if (!await sure('Stop this payment?', [['To', order.company ?? `No. ${order.receiverId}`], ['Amount', amountText(order.amount, order.currency)], 'Payments that were already made stay.'], 'Stop it', true)) return;
  let problem;
  await ask('POST', `/orders/${order.id}/stop`).catch((error) => { problem = error.message; });
  await showSend();
  say(messageOf('send'), problem ?? 'The payment is stopped.', problem ? 'bad' : 'good');
}

async function showSend() {
  try {
    await loadAccounts();
    accountChoice(sendForm.from);
    accountChoice(requestForm.into);
    showCompanies(await ask('GET', '/companies'));
    const [people, orders, requests] = await Promise.all([ask('GET', '/recipients'), ask('GET', '/orders'), ask('GET', '/requests')]);
    showOrders(orders);
    showRequests(requests);
    const mine = accounts.filter((a) => a.status === 'active' && !a.term);
    // A click fills in the number, and picks an account of the same currency to send from
    const chip = (id, text, currency) => el('button', { type: 'button', class: 'chip', onclick: () => {
      sendForm.to.value = id;
      const from = mine.find((a) => String(a.id) === sendForm.from.value);
      if (from?.currency !== currency || from.id === id) {
        const better = mine.filter((a) => a.currency === currency && a.id !== id).sort((a, b) => b.balance - a.balance)[0];
        if (better) sendForm.from.value = better.id;
      }
      sendForm.amount.focus();
    } }, text);
    document.getElementById('recipients').replaceChildren(
      ...people.map((who) => chip(who.accountId, `${who.name} · No. ${who.accountId}`, who.currency)),
      ...(mine.length < 2 ? [] : mine.map((a) => chip(a.id, `${a.name ?? 'My'} · No. ${a.id} · ${a.currency}`, a.currency))));
  } catch (error) {
    say(messageOf('send'), error.message);
  }
}

sendForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const amount = parseMoney(sendForm.amount.value);
  if (amount === null || amount === 0) return say(messageOf('send'), 'please write the amount like 250 or 250,50');
  const sender = accounts.find((a) => String(a.id) === sendForm.from.value);
  if (sender === undefined) return say(messageOf('send'), 'please choose an account');
  const body = {
    senderId: sender.id, receiverId: Number(sendForm.to.value), amount, requestId: sendId, note: sendForm.note.value, category: sendForm.category.value,
    // The balance this screen showed: if it changed meanwhile, the bank refuses (before-check)
    shownBalance: sender.balance,
  };
  if (!document.getElementById('send-password').hidden) body.password = sendForm.password.value;
  const everyMonth = monthly();
  const planned = later();
  if (everyMonth) body.day = Number(sendForm.day.value);
  else if (planned) body.date = sendForm.date.value;
  if (!await sure(everyMonth ? 'Send this every month?' : planned ? 'Send this later?' : 'Send this money?', [
    ...(everyMonth ? [['Every month on', `day ${body.day}`]] : planned ? [['On', dayText(body.date)]] : []),
    ...(body.note.trim() ? [['For', body.note]] : []),
    ['From', `No. ${sender.id}`], ['To', `No. ${body.receiverId}`], ['Amount', amountText(amount, sender.currency)], planned ? 'You can stop it whenever you want, before it leaves.' : "A transfer can't be taken back.",
  ], everyMonth ? 'Start it' : planned ? 'Plan it' : 'Send')) return;
  const button = sendForm.querySelector('button[type=submit]');
  button.disabled = true;
  try {
    const answer = await ask('POST', planned ? '/orders' : '/transfers', body);
    sendForm.reset();
    showWhen();
    sendId = newRequestId();
    await showSend();
    say(messageOf('send'), planned ? `It is planned. The ${everyMonth ? 'first ' : ''}${amountText(amount, sender.currency)} leave on ${dayText(answer.nextDate)}.`
      : `Sent ${amountText(amount, sender.currency)}. Your balance is ${amountText(answer.balance, sender.currency)}.`, 'good');
  } catch (error) {
    if (error.status === 403 && /password/.test(error.message)) {
      document.getElementById('send-password').hidden = false;
      sendForm.password.focus();
    } else if (/balance has changed/.test(error.message)) {
      await showSend();
    }
    if (!needsSameId(error)) sendId = newRequestId();
    sendForm.password.value = '';
    say(messageOf('send'), error.message);
  } finally {
    button.disabled = false;
  }
});

// ---------- Bills ----------

const billForm = document.getElementById('bill-form');
let billId = newRequestId();
let companies = [];

function showCompanies(list) {
  companies = list;
  const lira = accounts.filter((a) => a.status === 'active' && a.currency === 'TRY' && !a.savings && !a.term);
  const chosen = [billForm.company.value, billForm.from.value];
  billForm.company.replaceChildren(...companies.map((c) => el('option', { value: c.id, selected: String(c.id) === chosen[0] }, c.name)));
  billForm.from.replaceChildren(...lira.map((a) => el('option', { value: a.id, selected: String(a.id) === chosen[1] }, accountName(a))));
  document.getElementById('no-companies').hidden = companies.length > 0;
  document.getElementById('bill-part').hidden = companies.length === 0;
  if (billForm.company.value !== chosen[0]) showCompany();
}
// The number from the last bill is filled in, so nobody types it twice
function showCompany() {
  const company = companies.find((c) => String(c.id) === billForm.company.value);
  document.getElementById('bill-digits').textContent = company ? `${company.digits} digits, it's on your bill` : '';
  billForm.number.value = company?.lastNumber ?? '';
}
billForm.company.addEventListener('change', showCompany);
const showBillDay = () => { document.getElementById('bill-day').hidden = billForm.when.value !== 'month'; };
billForm.when.addEventListener('change', showBillDay);

billForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const place = messageOf('send');
  const company = companies.find((c) => String(c.id) === billForm.company.value);
  const from = accounts.find((a) => String(a.id) === billForm.from.value);
  const amount = parseMoney(billForm.amount.value);
  const number = billForm.number.value.trim();
  let text;
  let good = false;
  if (!company || !from) text = 'please choose a company and an account';
  else if (!amount) text = 'please write the amount like 350 or 350,50';
  else {
    const everyMonth = billForm.when.value === 'month';
    if (!await sure(everyMonth ? 'Pay this bill every month?' : 'Pay this bill?', [...(everyMonth ? [['Every month on', `day ${billForm.day.value}`]] : []), ['Company', company.name], ['Customer number', number], ['From', `No. ${from.id}`], ['Amount', amountText(amount, 'TRY')], everyMonth ? 'Always this amount. You can stop it whenever you want.' : "Check the number twice, a payment can't be taken back."], everyMonth ? 'Start it' : 'Pay')) return;
    const body = { senderId: from.id, companyId: company.id, number, amount, shownBalance: from.balance, requestId: billId };
    if (everyMonth) body.day = Number(billForm.day.value);
    const pay = () => ask('POST', '/bills', body);
    try {
      const { balance, nextDate } = await pay().catch(async (error) => {
        if (error.status !== 403 || !/type your password/.test(error.message)) throw error;
        body.password = await askPassword('The bank needs your password for this', everyMonth ? 'Start it' : 'Pay');
        if (body.password === null) throw new Error(everyMonth ? 'Nothing was planned.' : 'Nothing was paid.');
        return pay();
      });
      [text, good] = [everyMonth ? `It is planned. The first ${amountText(amount, 'TRY')} go to ${company.name} on ${dayText(nextDate)}.` : `Paid ${amountText(amount, 'TRY')} to ${company.name}. Your balance is ${amountText(balance, 'TRY')}. The receipt is in the history of the account.`, true];
      billId = newRequestId();
      billForm.amount.value = '';
      billForm.when.value = 'now';
      showBillDay();
    } catch (error) {
      if (!needsSameId(error)) billId = newRequestId();
      text = error.message;
    }
    await showSend();
  }
  say(place, text, good ? 'good' : 'bad');
  window.scrollTo(0, 0);
});

// ---------- Money requests ----------

const requestForm = document.getElementById('request-form');
let askId = newRequestId(); // like sendId: a double click asks only once

const BACK_OF = { waiting: 'asked', paid: 'given back', refused: 'kept', cancelled: 'cancelled', 'no answer': 'no answer' };
function showRequests({ forMe, mine }) {
  document.getElementById('requests-for-me').replaceChildren(...(forMe.length === 0 ? [] : [el('h2', {}, 'Somebody asks you'), table(forMe, [
    ['Who', (r) => withNote(el('span', {}, el('strong', {}, r.name), el('span', { class: 'sub' }, `No. ${r.receiverId}`),
      r.backFrom && el('span', { class: 'sub' }, `wants money back that came on ${dayOf(r.backFrom)}. You don't have to.`)), r.note)],
    ['From my account', (r) => `No. ${r.payerId}`],
    ['Amount', (r) => el('span', { class: 'amount' }, amountText(r.amount, r.currency)), 'num'],
    ['', (r) => el('div', { class: 'buttons right' },
      el('button', { type: 'button', class: 'small', onclick: () => answerRequest(r, 'refuse') }, r.backFrom ? 'Keep it' : 'Refuse'),
      el('button', { type: 'button', class: 'small primary', onclick: () => pay(r) }, r.backFrom ? 'Give it back' : 'Pay')), 'end'],
  ])]));
  document.getElementById('my-requests').replaceChildren(el('h2', {}, 'I asked for'), table(mine, [
    ['From', (r) => withNote(`No. ${r.payerId}`, r.note)],
    ['Status', (r) => (r.backFrom ? el('span', { class: `badge ${BACK[BACK_OF[r.status]][1]}` }, BACK[BACK_OF[r.status]][0]) : r.status === 'waiting' ? el('span', { class: 'badge hold' }, 'Waiting') : stateBadge(r.status))],
    ['Amount', (r) => el('span', { class: 'amount' }, amountText(r.amount, r.currency)), 'num'],
    ['', (r) => (r.status === 'waiting' ? el('button', { type: 'button', class: 'small', onclick: () => answerRequest(r, 'cancel') }, 'Cancel') : ''), 'end'],
  ], 'Nothing yet.'));
}

async function answerRequest(request, what) {
  let problem;
  await ask('POST', `/requests/${request.id}/${what}`).catch((error) => { problem = error.message; });
  await showSend();
  say(messageOf('send'), problem ?? (what === 'refuse' ? request.backFrom ? 'You keep it. No money moved.' : 'You refused it. No money moved.' : 'The request is cancelled.'), problem ? 'bad' : 'good');
}

async function pay(request) {
  const from = accounts.find((a) => a.id === request.payerId);
  if (!await sure(request.backFrom ? 'Give this money back?' : 'Pay this request?', [
    ['To', `${request.name} · No. ${request.receiverId}`], ...(request.note ? [['For', request.note]] : []), ['From', `No. ${request.payerId}`], ['Amount', amountText(request.amount, request.currency)],
    request.backFrom ? `It is the money that came on ${dayOf(request.backFrom)}. You don't have to, and a transfer can't be taken back.` : "Only pay people you know. Anybody can ask, and a transfer can't be taken back.",
  ], request.backFrom ? 'Give it back' : 'Pay')) return;
  const body = { shownBalance: from.balance };
  let answer;
  let problem;
  const send = async () => { answer = await ask('POST', `/requests/${request.id}/pay`, body); };
  try {
    await send().catch(async (error) => {
      if (error.status !== 403) throw error;
      body.password = await askPassword('The bank needs your password for this', 'Pay');
      if (body.password === null) throw new Error('Nothing was paid.');
      await send();
    });
  } catch (error) {
    problem = error.message;
  }
  await showSend();
  say(messageOf('send'), problem ?? `Paid ${amountText(request.amount, request.currency)}. Your balance is ${amountText(answer.balance, request.currency)}.`, problem ? 'bad' : 'good');
}

requestForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const amount = parseMoney(requestForm.amount.value);
  if (amount === null || amount === 0) return say(messageOf('send'), 'please write the amount like 150 or 150,50');
  const button = requestForm.querySelector('button[type=submit]');
  button.disabled = true;
  try {
    await ask('POST', '/requests', { receiverId: Number(requestForm.into.value), payerId: Number(requestForm.payer.value), amount, note: requestForm.note.value, requestId: askId });
    askId = newRequestId();
    requestForm.reset();
    await showSend();
    say(messageOf('send'), 'The request is on its way. If the number is wrong or has another currency, nobody sees it and it ends after 14 days.', 'good');
  } catch (error) {
    if (!needsSameId(error)) askId = newRequestId();
    say(messageOf('send'), error.message);
  } finally {
    button.disabled = false;
    window.scrollTo(0, 0); // the message is at the top
  }
});

// ---------- ATM ----------
// Only a computer the staff made an ATM has the machine's key. The customer still has to be logged in:
// the machine and the customer both prove who they are, like at a real ATM

// After a lost answer the next try keeps its number, so the same cash is never counted twice.
// Kept here and not in showAtm: looking at another page and coming back must not make new ones
let depositId = newRequestId();
let withdrawId = newRequestId();
let unclearWithdrawal = null; // the receipt number of a withdrawal that got no clear answer

// news: what happened just before, to say together with what finishDeposits finds out
async function showAtm(news = []) {
  const place = document.getElementById('atm-part');
  await checkThisAtm();
  const atm = thisAtm.get();
  const sayNews = () => news.length > 0 && say(messageOf('atm'), news.map(([text]) => text).join(' '), news.every(([, kind]) => kind === 'good') ? 'good' : 'bad');
  // No old form stays here: nobody should start something new while the last thing is not clear
  const tryAgain = (error) => {
    place.replaceChildren(el('div', { class: 'empty' }, el('button', { type: 'button', onclick: () => showAtm() }, 'Try again')));
    say(messageOf('atm'), [...news.map(([text]) => text), error.message].join(' '));
  };
  if (atm === null) {
    place.replaceChildren(el('div', { class: 'empty' },
      el('p', {}, 'This computer is not an ATM yet.'),
      el('p', { class: 'muted' }, 'A boss of the bank can make it one: log in as staff in this browser, open ATMs and press "Use this computer".')));
    if (openDeposits.all().length === 0) return sayNews();
    try {
      await loadAccounts();
      await finishDeposits(null, news);
    } catch (error) {
      return tryAgain(error);
    }
    return sayNews();
  }
  try {
    await loadAccounts();
    await finishDeposits(atm, news);
    // Asked from the bank and not remembered here, so F5 or a new login doesn't lose it
    const [coming] = await ask('GET', '/withdrawals/waiting', undefined, { atmKey: atm.key });
    if (coming !== undefined) {
      showCash(place, atm, coming);
      return sayNews();
    }
  } catch (error) {
    return tryAgain(error);
  }
  sayNews();

  const deposit = el('form', { class: 'card' },
    el('h2', {}, 'Put cash in'),
    el('label', {}, 'Into ', el('select', { name: 'account' })),
    el('label', {}, 'Amount ', el('small', {}, 'at most 5000 at once'), el('input', { name: 'amount', inputmode: 'decimal', placeholder: '500,00', required: true })),
    el('button', { type: 'submit', class: 'primary' }, 'Deposit'));
  const withdraw = el('form', { class: 'card' },
    el('h2', {}, 'Take cash out'),
    el('label', {}, 'From ', el('select', { name: 'account' })),
    el('label', {}, 'Amount ', el('input', { name: 'amount', inputmode: 'decimal', placeholder: '200,00', required: true })),
    el('label', { class: 'password-part', hidden: true }, 'Password ', el('small', {}, 'above 1000 in 24 hours'),
      el('input', { name: 'password', type: 'password', autocomplete: 'current-password' })),
    el('button', { type: 'submit', class: 'primary' }, 'Withdraw'));
  accountChoice(deposit.account);
  accountChoice(withdraw.account, true); // no cash out of savings

  deposit.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (await cash('deposit', deposit, depositId)) depositId = newRequestId();
  });
  withdraw.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (await cash('withdrawal', withdraw, withdrawId)) withdrawId = newRequestId();
  });

  place.replaceChildren(
    el('p', { class: 'muted' }, 'This computer is ', el('strong', {}, `ATM ${atm.id}`), ` · ${atm.place}`),
    el('div', { class: 'two' }, deposit, withdraw));
}

// The cash was put in, but the answer got lost. On the same ATM the same message once more settles it. A computer that
// is not that ATM any more can only ask if it was counted. A deposit is never forgotten without saying what happened
async function finishDeposits(atm, news) {
  for (const { atmId, ...body } of openDeposits.all()) {
    const account = accounts.find((a) => a.id === body.accountId);
    if (account === undefined) continue; // another customer's: it waits for them
    const money = amountText(body.amount, account.currency);
    const counted = async () => {
      await loadAccounts();
      const { balance } = accounts.find((a) => a.id === body.accountId);
      news.push([`The answer to your last deposit got lost. The ${money} are in your account, counted once. Your balance is ${amountText(balance, account.currency)}.`, 'good']);
    };
    if (atmId === atm?.id) {
      try {
        await ask('POST', '/deposits', body, { atmKey: atm.key });
        await counted();
      } catch (error) {
        if (answerLost(error) || error.status === 401) throw error; // still nobody knows, or a new login first: keep it
        news.push([`Your last deposit of ${money} was not counted: ${error.message}`, 'bad']);
      }
    } else if ((await ask('GET', `/deposits/${body.requestId}?atm=${atmId}`)).counted) {
      await counted();
    } else {
      news.push([`Your last deposit of ${money} at ATM ${atmId} was not counted. Ask the staff about your cash.`, 'bad']);
    }
    openDeposits.remove(body.requestId);
    if (body.requestId === depositId) depositId = newRequestId();
  }
}

// Gives back true when this receipt number is used up and the next try needs a new one
async function cash(type, form, requestId) {
  const atm = thisAtm.get();
  const amount = parseMoney(form.amount.value);
  if (amount === null || amount === 0) {
    say(messageOf('atm'), 'please write the amount like 500 or 500,50');
    return false;
  }
  const account = accounts.find((a) => String(a.id) === form.account.value);
  const body = { accountId: Number(form.account.value), amount, requestId };
  const passwordPart = form.querySelector('.password-part');
  if (passwordPart && !passwordPart.hidden) body.password = form.password.value;
  if (type === 'deposit') {
    // The last try got no answer and now it says something else: first find out about the last one
    const last = openDeposits.all().find((d) => d.requestId === requestId);
    if (last !== undefined && (last.accountId !== body.accountId || last.amount !== amount)) {
      await showAtm();
      return false;
    }
    openDeposits.add({ atmId: atm.id, ...body });
  }
  try {
    const { balance } = await ask('POST', type === 'deposit' ? '/deposits' : '/withdrawals', body, { atmKey: atm.key });
    if (type === 'deposit') {
      openDeposits.remove(requestId);
      form.reset();
      await showAtm([[`${amountText(amount, account?.currency)} is in your account. Your balance is ${amountText(balance, account?.currency)}.`, 'good']]);
    } else {
      unclearWithdrawal = null;
      say(messageOf('atm'), '');
      await showAtm();
    }
    return true;
  } catch (error) {
    // A refused key or login (401) says nothing about an earlier try: the deposit is kept and settled later
    if (type === 'deposit' && !answerLost(error) && error.status !== 401) openDeposits.remove(requestId);
    if (type === 'withdrawal' && answerLost(error)) unclearWithdrawal = requestId;
    if (passwordPart && error.status === 403 && /password/.test(error.message)) {
      passwordPart.hidden = false;
      form.password.focus();
    }
    if (form.password) form.password.value = '';
    const tooOld = thisAtm.get() === null; // the bank refused this computer's key
    if (!tooOld) say(messageOf('atm'), error.message);
    else if (type === 'deposit') {
      // showAtm asks the bank if it was counted and says so
      await showAtm([['This computer is not an ATM any more.', 'bad']]);
    } else {
      await showAtm([[unclearWithdrawal === requestId
        ? 'This computer is not an ATM any more. The money of your last withdrawal may be on hold: look at your account or ask the staff.'
        : 'This computer is not an ATM any more. No money was moved.', 'bad']]);
    }
    return !needsSameId(error);
  }
}

// The machine opens its door. In a real ATM a sensor says this, here the person at the PC does
function showCash(place, atm, { requestId, accountId, amount, currency }) {
  const balance = accounts.find((a) => a.id === accountId)?.balance ?? 0; // the money on hold is already gone from it
  const tell = async (result) => {
    try {
      await ask('POST', '/withdrawals/result', { requestId, result }, { atmKey: atm.key });
      if (requestId === withdrawId) withdrawId = newRequestId();
      say(messageOf('atm'), result === 'paid'
        ? `Take your ${amountText(amount, currency)}. Your balance is ${amountText(balance, currency)}.`
        : `Sorry, the machine jammed. The ${amountText(amount, currency)} is back in your account.`, result === 'paid' ? 'good' : 'bad');
      await showAtm();
    } catch (error) {
      if (error.status === 409) await showAtm(); // the staff was faster
      say(messageOf('atm'), error.message);
    }
  };
  place.replaceChildren(el('div', { class: 'card cash' },
    stateBadge('waiting'),
    el('h2', {}, `${amountText(amount, currency)} is coming out…`),
    el('p', { class: 'muted' }, 'The money is on hold until the machine says what happened.'),
    el('div', { class: 'buttons' },
      el('button', { type: 'button', class: 'primary', onclick: () => tell('paid') }, 'The cash came out'),
      el('button', { type: 'button', class: 'danger', onclick: () => tell('jammed') }, 'The machine jammed'))));
}

// ---------- Notifications ----------

const NEWS = {
  received: (n) => [`${n.name} sent you ${amountText(n.amount, n.currency)}`, 'good'],
  'money back': (n) => [`The ATM jammed: ${amountText(n.amount, n.currency)} is back in your account`, 'good'],
  'password changed': () => ['Your password was changed. Was it not you? Go to the bank at once', 'hold'],
  locked: () => ['Somebody typed your password wrong 3 times. That address has to wait 15 minutes', 'bad'],
  guessed: () => ['Somebody typed many wrong passwords for your name, from many places. For a day you can only log in where you logged in before. Is your password easy to guess? Then change it', 'bad'],
  'order paid': (n) => [`Your standing order paid ${amountText(n.amount, n.currency)}`, 'accent'],
  'order failed': (n) => [`Your standing order of ${amountText(n.amount, n.currency)} did not work. Is there enough money, is the account not frozen, and is your daily limit high enough? It is tried on 3 days`, 'bad'],
  answer: () => ['The bank answered your message, see below', 'accent'],
  interest: (n) => [`Your savings earned ${amountText(n.amount, n.currency)} interest`, 'good'],
  'term paid': (n) => [`Your time deposit is finished: ${amountText(n.amount, n.currency)} with the interest are in your account`, 'good'],
  loan: (n) => [`The bank said yes: your loan of ${amountText(n.amount, n.currency)} is in your account`, 'good'],
  'loan refused': (n) => [`The bank said no to your loan of ${amountText(n.amount, n.currency)}`, 'bad'],
  instalment: (n) => [`You paid ${amountText(n.amount, n.currency)} of your loan`, 'accent'],
  'loan paid': (n) => [`You paid the last ${amountText(n.amount, n.currency)}. Your loan is paid back`, 'good'],
  'loan late': (n) => [`${amountText(n.amount, n.currency)} for your loan are due, but the bank couldn't take them. Is there enough money, and is the account not frozen? The bank keeps trying`, 'bad'],
  budget: (n) => [`You went over your budget of ${amountText(n.amount, n.currency)} for ${categoryName(n.note)} this month`, 'hold'],
  asked: (n) => [`${n.name} asks you for ${amountText(n.amount, n.currency)}. Answer it on the Send money page`, 'accent'],
  reported: (n) => [`You reported a payment of ${amountText(n.amount, n.currency)}. Your accounts are frozen, and the bank looks at it. Choose a new password on the Profile page, then you can unfreeze them`, 'hold'],
  'report come': (n) => [`The ${amountText(n.amount, n.currency)} you reported: please come to the bank with your ID card. We look at it together`, 'hold'],
  'report yours': (n) => [`The ${amountText(n.amount, n.currency)} you reported: we looked at it. This payment was made with your login and your password`, 'hold'],
  'asked back': (n) => [`${n.name} wants ${amountText(n.amount, n.currency)} back that came to you. You decide, on the Send money page`, 'accent'],
  kept: (n) => [`The ${amountText(n.amount, n.currency)} you asked back: they keep it`, 'bad'],
  refused: (n) => [`Your request for ${amountText(n.amount, n.currency)} was refused`, 'bad'],
  'password reset': () => ['The bank gave you a new password, because somebody asked for it with your ID card. Was it not you? Go to the bank at once', 'hold'],
  unfrozen: () => ['The account was unfrozen with your password. Was it not you? Go to the bank at once', 'hold'],
  'order stopped': (n) => [`Your standing order of ${amountText(n.amount, n.currency)} was stopped: the receiver can't get money any more, or the bank took the company off its list`, 'bad'],
};

// The number on the bell. Only asked when a page opens, not every few seconds:
// every message to the bank keeps the login alive, and then the 5 quiet minutes would never end
function showUnseen(unseen) {
  const count = document.getElementById('unseen');
  count.textContent = unseen > 9 ? '9+' : unseen;
  count.hidden = unseen === 0;
}

async function showMessages() {
  try {
    const messages = await ask('GET', '/messages');
    document.getElementById('my-messages').replaceChildren(messages.length === 0 ? el('p', { class: 'muted' }, 'A question, or something is wrong? Write to us.')
      : chat(messages, (m) => !m.fromBank, (m) => (m.fromBank ? 'Ledger Bank' : 'You')));
  } catch (error) {
    say(messageOf('news'), error.message);
  }
}

document.getElementById('message-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    await ask('POST', '/messages', { text: form.text.value });
    form.reset();
    say(messageOf('news'), '');
    await showMessages();
  } catch (error) {
    say(messageOf('news'), error.message);
    window.scrollTo(0, 0);
  } finally {
    button.disabled = false;
  }
});

async function showNews() {
  showMessages();
  try {
    const { rows } = await ask('GET', '/notifications');
    document.getElementById('news-list').replaceChildren(rows.length === 0 ? el('div', { class: 'empty' }, 'Nothing new.')
      : el('ul', { class: 'news' }, rows.map((n) => {
        const [text, kind] = NEWS[n.type]?.(n) ?? [n.type, ''];
        return el('li', { class: n.seen ? '' : 'new' }, el('i', { class: `dot ${kind}` }),
          el('div', {}, withNote(text, n.note), el('span', { class: 'sub' }, `${when(n.date)}${n.accountId ? ` · account No. ${n.accountId}` : ''}`)));
      })));
    if (rows.length > 0) await ask('POST', '/notifications/seen', { upTo: rows[0].id });
    showUnseen(0);
  } catch (error) {
    say(messageOf('news'), error.message);
  }
}

// Every page also looks if there is something new
const andBell = (show) => () => {
  ask('GET', '/notifications').then(({ unseen }) => showUnseen(unseen)).catch(() => {});
  return show();
};

// ---------- Loans ----------

const loanForm = document.getElementById('loan-form');
const LOAN_STATE = { waiting: ['Waiting for the bank', 'hold'], active: ['Open', 'accent'], paid: ['Paid back', 'good'], refused: ['Refused', 'bad'], cancelled: ['Taken back', ''] };

async function showLoans() {
  try {
    await loadAccounts();
    const { offer, loans } = await ask('GET', '/loans');
    loanForm.account.replaceChildren(...accounts.filter((a) => a.status === 'active' && a.currency === offer.currency && !a.savings && !a.term).map((a) => el('option', { value: a.id }, accountName(a))));
    if (loanForm.months.options.length === 0) loanForm.months.replaceChildren(...offer.months.map((n) => el('option', { value: n, selected: n === 12 }, `${n} months`)));
    document.getElementById('loan-limits').textContent = `${amountText(offer.min, offer.currency)} to ${amountText(offer.max, offer.currency)}, ${rateText(offer.rate)} interest a month`;
    loanForm.hidden = loans.some((l) => l.state === 'waiting' || l.state === 'active'); // one at a time
    document.getElementById('my-loans').replaceChildren(...loans.map((loan) => {
      const [text, kind] = loan.late ? ['Late', 'bad'] : LOAN_STATE[loan.state];
      const open = loan.state === 'active';
      const back = Math.floor((loan.amount - loan.remaining) / loan.amount * 100);
      return el('div', { class: 'card gap' },
        el('div', { class: 'pair' }, el('h2', {}, `${amountText(loan.amount, 'TRY')} for ${loan.months} months`), badge(text, kind)),
        open ? el('progress', { max: 100, value: back, 'aria-label': `${back}% paid back` }) : '',
        el('dl', {},
          ...(open ? [el('dt', {}, 'Still owed'), el('dd', {}, amountText(loan.remaining, 'TRY')), el('dt', {}, 'Next payment'), el('dd', {}, dayText(loan.nextDate)),
            el('dt', {}, 'Payments made'), el('dd', {}, `${loan.paid} of ${loan.months}`)] : []),
          el('dt', {}, 'Every month'), el('dd', {}, amountText(loan.instalment, 'TRY')),
          el('dt', {}, 'Account'), el('dd', {}, `No. ${loan.accountId}`),
          el('dt', {}, 'Asked'), el('dd', {}, when(loan.date))),
        el('div', { class: 'buttons above' },
          open && !loan.late && el('button', { type: 'button', onclick: () => payOff(loan) }, 'Pay everything back now'),
          loan.state === 'waiting' && el('button', { type: 'button', class: 'danger', onclick: () => cancelLoan(loan) }, 'Take it back')));
    }));
  } catch (error) {
    say(messageOf('loans'), error.message);
  }
}

// The bank does the sum, so the page can never promise something else. An older answer never replaces a newer one
let planNumber = 0;
async function showPlan() {
  const place = document.getElementById('loan-plan');
  const mine = ++planNumber;
  const amount = parseMoney(loanForm.amount.value);
  if (!amount) return place.replaceChildren();
  let part;
  try {
    const plan = await ask('GET', `/loans/plan?amount=${amount}&months=${loanForm.months.value}`);
    part = el('dl', {}, el('dt', {}, 'Every month'), el('dd', {}, amountText(plan.instalment, 'TRY')), el('dt', {}, 'Together'), el('dd', {}, amountText(plan.total, 'TRY')),
      el('dt', {}, 'Of that interest'), el('dd', {}, amountText(plan.total - plan.amount, 'TRY')));
  } catch (error) {
    part = el('p', { class: 'muted' }, error.message);
  }
  if (mine === planNumber) place.replaceChildren(part);
}
loanForm.amount.addEventListener('change', showPlan);
loanForm.months.addEventListener('change', showPlan);

// Does one thing with a loan, shows the page again and says how it went
async function loanAction(work, done) {
  let problem;
  await work().catch((error) => { problem = error.message; });
  await showLoans();
  say(messageOf('loans'), problem ?? done, problem ? 'bad' : 'good');
  window.scrollTo(0, 0);
  return problem === undefined;
}

loanForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const amount = parseMoney(loanForm.amount.value);
  if (!amount) return say(messageOf('loans'), 'please write the amount like 10000');
  const months = Number(loanForm.months.value);
  const accountId = Number(loanForm.account.value);
  let plan;
  try {
    plan = await ask('GET', `/loans/plan?amount=${amount}&months=${months}`);
  } catch (error) {
    return say(messageOf('loans'), error.message);
  }
  if (!await sure('Ask for this loan?', [['You get', amountText(amount, 'TRY')], ['Every month', amountText(plan.instalment, 'TRY')], ['For', `${months} months`],
    ['You pay back', amountText(plan.total, 'TRY')], 'The bank decides first. Until then you can take it back.'], 'Continue')) return;
  const password = await askPassword('A loan needs your password', 'Ask the bank');
  if (password === null) return;
  if (await loanAction(() => ask('POST', '/loans', { accountId, amount, months, password }), 'The bank got it. You get a notification when it decides.')) {
    loanForm.amount.value = '';
    showPlan();
  }
});

async function cancelLoan(loan) {
  if (!await sure('Take this loan request back?', [['Amount', amountText(loan.amount, 'TRY')]], 'Take it back', true)) return;
  await loanAction(() => ask('POST', `/loans/${loan.id}/cancel`), 'You took it back.');
}

async function payOff(loan) {
  if (!await sure('Pay everything back now?', [['Still owed', amountText(loan.remaining, 'TRY')], ['Interest of this month', amountText(loan.payOff - loan.remaining, 'TRY')],
    ['Together', amountText(loan.payOff, 'TRY')], ['From', `No. ${loan.accountId}`]], 'Pay it back')) return;
  await loanAction(() => ask('POST', `/loans/${loan.id}/pay-off`, { amount: loan.payOff }), 'Your loan is paid back.');
}

// ---------- Menu ----------

const open = menu({
  overview: andBell(showOverview), accounts: andBell(showAccounts), send: andBell(showSend), loans: andBell(showLoans), atm: andBell(showAtm), profile: andBell(showProfile), news: showNews,
}, 'overview');
document.getElementById('log-out').addEventListener('click', () => logOut());
