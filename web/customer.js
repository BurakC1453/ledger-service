import { ask, el, logOut, menu, money, needLogin, newRequestId, parseMoney, say, table, thisAtm, when } from './api.js';

needLogin('customer');

let accounts = [];
const messageOf = (section) => document.querySelector(`#${section} .message-place`);

// The accounts, as the bank has them right now
async function loadAccounts() {
  accounts = await ask('GET', '/accounts');
  return accounts;
}

const accountName = (account) => `No. ${account.id} · ${account.currency} · ${money(account.balance)}`;
function accountChoice(select, onlyActive = true) {
  const chosen = select.value;
  select.replaceChildren(...accounts.filter((a) => !onlyActive || a.status === 'active')
    .map((a) => el('option', { value: a.id, selected: String(a.id) === chosen }, accountName(a))));
}

// ---------- My accounts ----------

async function showAccounts() {
  try {
    await loadAccounts();
  } catch (error) {
    return say(messageOf('accounts'), error.message);
  }
  document.getElementById('account-list').replaceChildren(table(accounts, [
    ['Account', (a) => `No. ${a.id}`],
    ['Currency', (a) => a.currency],
    ['Balance', (a) => el('span', { class: 'amount' }, money(a.balance))],
    ['On hold', (a) => (a.onHold > 0 ? el('span', { class: 'amount hold', title: 'an ATM has not said yet if the cash came out' }, money(a.onHold)) : '–')],
    ['Status', (a) => a.status],
    ['', (a) => el('button', { type: 'button', onclick: () => showHistory(a) }, 'History')],
  ], 'You have no account yet. Open one below.'));
}

async function showHistory(account, before) {
  const place = document.getElementById('history');
  try {
    const page = await ask('GET', `/accounts/${account.id}/history${before ? `?before=${before}` : ''}`);
    const rows = table(page.rows, [
      ['Date', (r) => when(r.date)],
      ['What', (r) => r.type],
      ['Who', (r) => r.name ?? 'ATM'],
      ['Amount', (r) => el('span', { class: `amount ${['sent', 'withdrawal'].includes(r.type) ? 'out' : 'in'}` }, money(r.amount))],
      ['Balance after', (r) => el('span', { class: 'amount' }, money(r.balance))],
      ['', (r) => (r.state === 'waiting' ? 'on hold' : r.state ?? '')],
    ], 'Nothing happened on this account yet.');
    place.replaceChildren(
      el('h2', {}, `History of account No. ${account.id} (${account.currency})`), rows,
      page.next ? el('button', { type: 'button', onclick: () => showHistory(account, page.next) }, 'Older') : '',
      before ? el('button', { type: 'button', onclick: () => showHistory(account) }, 'Newest') : '',
    );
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
  if (amount === null || amount === 0) return say(messageOf('send'), 'please write the amount like 250 or 250.50');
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
    say(messageOf('send'), `Sent ${money(amount)} ${sender.currency}. Your balance is ${money(balance)}.`, 'good');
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
    return place.replaceChildren(el('div', { class: 'card' },
      el('p', {}, 'This computer is not an ATM.'),
      el('p', { class: 'muted' }, 'The staff can make it one: Staff entry → ATMs → add an ATM → "Make this computer this ATM".')));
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
    el('label', {}, 'Amount ', el('small', {}, 'at most 5000 at once'), el('input', { name: 'amount', inputmode: 'decimal', placeholder: '500.00', required: true })),
    el('button', { type: 'submit', class: 'primary' }, 'Deposit'));
  const withdraw = el('form', { class: 'card' },
    el('h2', {}, 'Take cash out'),
    el('label', {}, 'From ', el('select', { name: 'account' })),
    el('label', {}, 'Amount ', el('input', { name: 'amount', inputmode: 'decimal', placeholder: '200.00', required: true })),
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
    el('p', { class: 'muted' }, `This computer is ATM ${atm.id} (${atm.place}).`),
    el('div', { class: 'two' }, deposit, withdraw));
}

async function cash(type, form, requestId) {
  const atm = thisAtm.get();
  const amount = parseMoney(form.amount.value);
  if (amount === null || amount === 0) {
    say(messageOf('atm'), 'please write the amount like 500 or 500.50');
    return false;
  }
  const body = { accountId: Number(form.account.value), amount, requestId };
  const passwordPart = form.querySelector('.password-part');
  if (passwordPart && !passwordPart.hidden) body.password = form.password.value;
  try {
    const { balance } = await ask('POST', type === 'deposit' ? '/deposits' : '/withdrawals', body, { atmKey: atm.key });
    if (type === 'deposit') {
      say(messageOf('atm'), `${money(amount)} is in your account. Your balance is ${money(balance)}.`, 'good');
      form.reset();
      await showAtm();
    } else {
      waitingCash = { requestId, amount, balance };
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
  const tell = async (result) => {
    try {
      await ask('POST', '/withdrawals/result', { requestId: waitingCash.requestId, result }, { atmKey: atm.key });
      say(messageOf('atm'), result === 'paid'
        ? `Take your ${money(waitingCash.amount)}. Your balance is ${money(waitingCash.balance)}.`
        : `Sorry, the machine jammed. The ${money(waitingCash.amount)} is back in your account.`, result === 'paid' ? 'good' : 'bad');
      waitingCash = null;
      await showAtm();
    } catch (error) {
      say(messageOf('atm'), error.message);
    }
  };
  place.replaceChildren(el('div', { class: 'card cash' },
    el('h2', {}, `${money(waitingCash.amount)} is coming out…`),
    el('p', { class: 'muted' }, 'The money is on hold until the machine says what happened.'),
    el('div', { class: 'buttons' },
      el('button', { type: 'button', class: 'primary', onclick: () => tell('paid') }, 'The cash came out'),
      el('button', { type: 'button', class: 'danger', onclick: () => tell('jammed') }, 'The machine jammed'))));
}

// ---------- Menu ----------

menu({ accounts: showAccounts, send: showSend, atm: showAtm }, 'accounts');
document.getElementById('log-out').addEventListener('click', () => logOut());
document.getElementById('log-out-all').addEventListener('click', () => logOut(true));
