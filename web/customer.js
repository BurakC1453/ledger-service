import { amountText, ask, el, logOut, menu, needLogin, newRequestId, parseMoney, say, stateBadge, table, thisAtm, when } from './api.js';

needLogin('customer');

let accounts = [];
const messageOf = (section) => document.querySelector(`#${section} .message-place`);
const OUT = ['sent', 'withdrawal'];
const WHAT = { sent: 'Sent', received: 'Received', deposit: 'Deposit', withdrawal: 'Withdrawal', 'money back': 'Money back' };

// The accounts, as the bank has them right now
async function loadAccounts() {
  accounts = await ask('GET', '/accounts');
  return accounts;
}

const accountName = (account) => `No. ${account.id} · ${amountText(account.balance, account.currency)}`;
function accountChoice(select, onlyActive = true) {
  const chosen = select.value;
  select.replaceChildren(...accounts.filter((a) => !onlyActive || a.status === 'active')
    .map((a) => el('option', { value: a.id, selected: String(a.id) === chosen }, accountName(a))));
}

// ---------- My accounts ----------

// One tile per currency: everything together, and what is on hold. Whole kuruş added up, never doubles
function showTotals() {
  const totals = new Map();
  for (const account of accounts) {
    const total = totals.get(account.currency) ?? { balance: 0, onHold: 0, count: 0 };
    total.balance += account.balance;
    total.onHold += account.onHold;
    total.count += 1;
    totals.set(account.currency, total);
  }
  document.getElementById('totals').replaceChildren(...[...totals].map(([currency, total]) => el('div', { class: 'tile' },
    el('div', { class: 'label' }, `${currency} · ${total.count} ${total.count === 1 ? 'account' : 'accounts'}`),
    el('div', { class: 'value' }, amountText(total.balance, currency)),
    total.onHold > 0 ? el('div', { class: 'note' }, `${amountText(total.onHold, currency)} on hold`) : '')));
}

async function showAccounts() {
  try {
    await loadAccounts();
  } catch (error) {
    return say(messageOf('accounts'), error.message);
  }
  showTotals();
  document.getElementById('account-list').replaceChildren(table(accounts, [
    ['Account', (a) => el('strong', {}, `No. ${a.id}`)],
    ['Currency', (a) => a.currency],
    ['Status', (a) => stateBadge(a.status)],
    ['On hold', (a) => (a.onHold > 0
      ? el('span', { class: 'amount hold', title: 'an ATM has not said yet if the cash came out' }, amountText(a.onHold, a.currency))
      : el('span', { class: 'muted' }, '–')), 'num'],
    ['Balance', (a) => el('span', { class: 'amount' }, amountText(a.balance, a.currency)), 'num'],
    ['', (a) => el('button', { type: 'button', class: 'small', onclick: () => showHistory(a) }, 'History'), 'end'],
  ], 'You have no account yet. Open one with the button above.'));
}

async function showHistory(account, before) {
  const place = document.getElementById('history');
  try {
    const page = await ask('GET', `/accounts/${account.id}/history${before ? `?before=${before}` : ''}`);
    const money = (r, kurus) => amountText(kurus, account.currency);
    const rows = table(page.rows, [
      ['Date', (r) => when(r.date)],
      ['What', (r) => WHAT[r.type] ?? r.type],
      ['From / to', (r) => r.name ?? el('span', { class: 'muted' }, 'ATM')],
      ['', (r) => (r.state ? stateBadge(r.state) : '')],
      ['Amount', (r) => el('span', { class: `amount ${OUT.includes(r.type) ? 'out' : 'in'}` }, `${OUT.includes(r.type) ? '−' : '+'}${money(r, r.amount)}`), 'num'],
      ['Balance after', (r) => el('span', { class: 'amount' }, money(r, r.balance)), 'num'],
    ], 'Nothing happened on this account yet.');
    place.replaceChildren(
      el('h2', {}, `History · account No. ${account.id} (${account.currency})`), rows,
      el('div', { class: 'pager' },
        before ? el('button', { type: 'button', class: 'small', onclick: () => showHistory(account) }, 'Newest') : '',
        page.next ? el('button', { type: 'button', class: 'small', onclick: () => showHistory(account, page.next) }, 'Older') : ''),
    );
    place.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    say(messageOf('accounts'), error.message);
  }
}

document.getElementById('open-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const { accountId } = await ask('POST', '/accounts', { currency: event.target.currency.value });
    say(messageOf('accounts'), `Account No. ${accountId} is open.`, 'good');
    await showAccounts();
  } catch (error) {
    say(messageOf('accounts'), error.message);
  }
});

// ---------- Send money ----------

const sendForm = document.getElementById('send-form');
// One receipt number per transfer. Sent again with the password, it keeps the same number,
// so a double click can never send the money twice
let sendId = newRequestId();

async function showSend() {
  try {
    await loadAccounts();
    accountChoice(sendForm.from);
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
    senderId: sender.id, receiverId: Number(sendForm.to.value), amount, requestId: sendId,
    // The balance this screen showed: if it changed meanwhile, the bank refuses (before-check)
    shownBalance: sender.balance,
  };
  if (!document.getElementById('send-password').hidden) body.password = sendForm.password.value;
  const button = sendForm.querySelector('button');
  button.disabled = true;
  try {
    const { balance } = await ask('POST', '/transfers', body);
    say(messageOf('send'), `Sent ${amountText(amount, sender.currency)}. Your balance is ${amountText(balance, sender.currency)}.`, 'good');
    sendForm.reset();
    document.getElementById('send-password').hidden = true;
    sendId = newRequestId();
    await showSend();
  } catch (error) {
    if (error.status === 403 && /password/.test(error.message)) {
      document.getElementById('send-password').hidden = false;
      sendForm.password.focus();
    } else if (/balance has changed/.test(error.message)) {
      await showSend();
    } else {
      sendId = newRequestId();
    }
    sendForm.password.value = '';
    say(messageOf('send'), error.message);
  } finally {
    button.disabled = false;
  }
});

// ---------- ATM ----------
// Only a computer the staff made an ATM has the machine's key. The customer still has to be logged in:
// the machine and the customer both prove who they are, like at a real ATM

let waitingCash = null; // a withdrawal: did the cash come out?

async function showAtm() {
  const place = document.getElementById('atm-part');
  const atm = thisAtm.get();
  if (atm === null) {
    return place.replaceChildren(el('div', { class: 'empty' },
      el('p', {}, 'This computer is not an ATM.'),
      el('p', { class: 'muted' }, 'The staff can make it one: Staff entry → ATMs → Add an ATM → "Make this computer this ATM".')));
  }
  try {
    await loadAccounts();
  } catch (error) {
    return say(messageOf('atm'), error.message);
  }
  if (waitingCash !== null) return showCash(place, atm);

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
  accountChoice(withdraw.account);

  let withdrawId = newRequestId();
  deposit.addEventListener('submit', (event) => {
    event.preventDefault();
    cash('deposit', deposit, newRequestId());
  });
  withdraw.addEventListener('submit', async (event) => {
    event.preventDefault();
    const done = await cash('withdrawal', withdraw, withdrawId);
    if (done) withdrawId = newRequestId();
  });

  place.replaceChildren(
    el('p', { class: 'muted' }, 'This computer is ', el('strong', {}, `ATM ${atm.id}`), ` · ${atm.place}`),
    el('div', { class: 'two' }, deposit, withdraw));
}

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
  try {
    const { balance } = await ask('POST', type === 'deposit' ? '/deposits' : '/withdrawals', body, { atmKey: atm.key });
    if (type === 'deposit') {
      say(messageOf('atm'), `${amountText(amount, account?.currency)} is in your account. Your balance is ${amountText(balance, account?.currency)}.`, 'good');
      form.reset();
      await showAtm();
    } else {
      waitingCash = { requestId, amount, balance, currency: account?.currency };
      say(messageOf('atm'), '');
      await showAtm();
    }
    return true;
  } catch (error) {
    if (passwordPart && error.status === 403 && /password/.test(error.message)) {
      passwordPart.hidden = false;
      form.password.focus();
    }
    if (form.password) form.password.value = '';
    say(messageOf('atm'), error.message);
    return false;
  }
}

// The machine opens its door. In a real ATM a sensor says this, here the person at the PC does
function showCash(place, atm) {
  const { amount, balance, currency } = waitingCash;
  const tell = async (result) => {
    try {
      await ask('POST', '/withdrawals/result', { requestId: waitingCash.requestId, result }, { atmKey: atm.key });
      say(messageOf('atm'), result === 'paid'
        ? `Take your ${amountText(amount, currency)}. Your balance is ${amountText(balance, currency)}.`
        : `Sorry, the machine jammed. The ${amountText(amount, currency)} is back in your account.`, result === 'paid' ? 'good' : 'bad');
      waitingCash = null;
      await showAtm();
    } catch (error) {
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

// ---------- Menu ----------

menu({ accounts: showAccounts, send: showSend, atm: showAtm }, 'accounts');
document.getElementById('log-out').addEventListener('click', () => logOut());
document.getElementById('log-out-all').addEventListener('click', () => logOut(true));
