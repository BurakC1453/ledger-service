import { ask, el, logOut, menu, money, needLogin, say, table, thisAtm, when } from './api.js';

needLogin('staff');

const messageOf = (section) => document.querySelector(`#${section} .message-place`);
// The staff decides with money: one more "are you sure?" before it happens
const sure = (question) => window.confirm(question);

// ---------- Accounts and who is who ----------

const searchForm = document.getElementById('search-form');

async function showAccounts() {
  const search = searchForm.search.value.trim();
  try {
    const found = await ask('GET', `/staff/accounts${search ? `?search=${encodeURIComponent(search)}` : ''}`);
    document.getElementById('account-list').replaceChildren(table(found, [
      ['Account', (a) => `No. ${a.id}`],
      ['Owner', (a) => `${a.name} (user ${a.userId}, ${a.username})`],
      ['Currency', (a) => a.currency],
      ['Balance', (a) => el('span', { class: 'amount' }, money(a.balance))],
      ['On hold', (a) => (a.onHold > 0 ? el('span', { class: 'amount hold' }, money(a.onHold)) : '–')],
      ['Status', (a) => (a.userStatus === 'active' ? a.status : `user ${a.userStatus}`)],
      ['', (a) => el('button', { type: 'button', onclick: () => showHistory(a.id) }, 'History')],
    ], search ? 'No account matches.' : 'No accounts yet.'));
  } catch (error) {
    say(messageOf('accounts'), error.message);
  }
}

async function showHistory(accountId, before) {
  try {
    const { owner, rows, next } = await ask('GET', `/staff/accounts/${accountId}/history${before ? `?before=${before}` : ''}`);
    document.getElementById('history').replaceChildren(
      el('h2', {}, `Account No. ${owner.id} (${owner.currency}) of ${owner.name}, user ${owner.userId} (${owner.username})`),
      table(rows, [
        ['#', (r) => r.number],
        ['Date', (r) => when(r.date)],
        ['What', (r) => r.type],
        ['Who', (r) => (r.otherUser === null ? `ATM ${r.atm}` : `${r.name} (user ${r.otherUser}, account ${r.otherAccount})`)],
        ['Amount', (r) => el('span', { class: `amount ${['sent', 'withdrawal'].includes(r.type) ? 'out' : 'in'}` }, money(r.amount))],
        ['Balance after', (r) => el('span', { class: 'amount' }, money(r.balance))],
        ['', (r) => (r.state === 'waiting' ? 'on hold' : r.state ?? '')],
      ], 'Nothing happened on this account yet.'),
      next ? el('button', { type: 'button', onclick: () => showHistory(accountId, next) }, 'Older') : '',
      before ? el('button', { type: 'button', onclick: () => showHistory(accountId) }, 'Newest') : '',
    );
  } catch (error) {
    say(messageOf('accounts'), error.message);
  }
}

searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  document.getElementById('history').replaceChildren();
  showAccounts();
});

// ---------- Money on hold ----------

async function showHold() {
  try {
    const waiting = await ask('GET', '/staff/withdrawals');
    document.getElementById('hold-list').replaceChildren(table(waiting, [
      ['Withdrawal', (w) => w.id],
      ['Since', (w) => when(w.date)],
      ['ATM', (w) => `${w.atm_id} (${w.place})`],
      ['Account', (w) => `No. ${w.account_id}`],
      ['Amount', (w) => el('span', { class: 'amount' }, money(w.amount))],
      ['', (w) => el('div', { class: 'buttons' },
        el('button', { type: 'button', onclick: () => decide(w, 'paid') }, 'The cash came out'),
        el('button', { type: 'button', class: 'danger', onclick: () => decide(w, 'jammed') }, 'Still inside: give it back'))],
    ], 'Nothing is on hold.'));
  } catch (error) {
    say(messageOf('hold'), error.message);
  }
}

async function decide(withdrawal, result) {
  const question = result === 'paid'
    ? `You counted ATM ${withdrawal.atm_id}: the ${money(withdrawal.amount)} of withdrawal ${withdrawal.id} came out?`
    : `You counted ATM ${withdrawal.atm_id}: the ${money(withdrawal.amount)} of withdrawal ${withdrawal.id} is still inside? The customer gets it back.`;
  if (!sure(question)) return;
  try {
    await ask('POST', `/staff/withdrawals/${withdrawal.id}`, { result });
    say(messageOf('hold'), `Withdrawal ${withdrawal.id}: ${result === 'paid' ? 'the cash came out' : 'the customer got the money back'}.`, 'good');
  } catch (error) {
    say(messageOf('hold'), error.message);
  }
  await showHold();
}

// ---------- Investigations ----------

async function showInvestigations() {
  try {
    const open = await ask('GET', '/staff/investigations');
    document.getElementById('investigation-list').replaceChildren(table(open, [
      ['No.', (i) => i.id],
      ['Opened', (i) => when(i.date)],
      ['Customer', (i) => `${i.name} (user ${i.user_id}, ${i.username})`],
      ['Deposits in 30 min', (i) => i.deposits],
      ['Money', (i) => i.totals],
      ['ATMs', (i) => i.atms],
      ['', (i) => el('button', { type: 'button', onclick: () => finish(i) }, 'Done')],
    ], 'No open investigations.'));
  } catch (error) {
    say(messageOf('investigations'), error.message);
  }
}

async function finish(investigation) {
  if (!sure(`Investigation ${investigation.id} of ${investigation.name} is finished?`)) return;
  try {
    await ask('POST', `/staff/investigations/${investigation.id}/done`);
    say(messageOf('investigations'), `Investigation ${investigation.id} is closed.`, 'good');
  } catch (error) {
    say(messageOf('investigations'), error.message);
  }
  await showInvestigations();
}

// ---------- ATMs ----------

function showThisAtm() {
  const atm = thisAtm.get();
  document.getElementById('this-atm').replaceChildren(atm === null
    ? el('p', { class: 'muted' }, 'This computer is not an ATM.')
    : el('p', {}, `This computer is ATM ${atm.id} (${atm.place}). `,
      el('button', { type: 'button', class: 'link', onclick: () => { thisAtm.forget(); showAtms(); } }, 'Stop being an ATM')));
}

async function showAtms() {
  showThisAtm();
  try {
    const atms = await ask('GET', '/staff/atms');
    document.getElementById('atm-list').replaceChildren(table(atms, [
      ['ATM', (a) => a.id],
      ['Place', (a) => a.place],
      ['Since', (a) => when(a.date)],
      ['Status', (a) => a.status],
      ['', (a) => (a.status === 'active' ? el('button', { type: 'button', class: 'danger', onclick: () => closeAtm(a) }, 'Close (stolen or broken)') : '')],
    ], 'No ATMs yet.'));
  } catch (error) {
    say(messageOf('atms'), error.message);
  }
}

async function closeAtm(atm) {
  if (!sure(`Close ATM ${atm.id} (${atm.place})? Its key stops working at once.`)) return;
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
  const place = event.target.place.value.trim();
  try {
    const { atmId, key } = await ask('POST', '/staff/atms', { place });
    event.target.reset();
    // The key is shown only now. Either this computer keeps it, or somebody puts it in a machine
    const box = document.getElementById('new-atm');
    box.replaceChildren(el('div', { class: 'card' },
      el('h2', {}, `ATM ${atmId} (${place}) is added`),
      el('p', {}, 'Its secret key, shown only this once:'),
      el('code', { class: 'key' }, key),
      el('div', { class: 'buttons' },
        el('button', { type: 'button', class: 'primary', onclick: () => {
          thisAtm.save({ key, id: String(atmId), place });
          box.replaceChildren();
          say(messageOf('atms'), `This computer is now ATM ${atmId}. Customers can use it on their ATM page.`, 'good');
          showAtms();
        } }, 'Make this computer this ATM'),
        el('button', { type: 'button', onclick: () => box.replaceChildren() }, 'I wrote the key down'))));
    await showAtms();
  } catch (error) {
    say(messageOf('atms'), error.message);
  }
});

// ---------- Check ----------

document.getElementById('check-button').addEventListener('click', async () => {
  try {
    const { checked, wrong } = await ask('GET', '/staff/check');
    say(messageOf('check'), `${checked} accounts checked, ${wrong.length} wrong.`, wrong.length === 0 ? 'good' : 'bad');
    document.getElementById('check-result').replaceChildren(...wrong.map((line) => el('p', { class: 'message bad' }, line)));
  } catch (error) {
    say(messageOf('check'), error.message);
  }
});

menu({ accounts: showAccounts, hold: showHold, investigations: showInvestigations, atms: showAtms }, 'accounts');
document.getElementById('log-out').addEventListener('click', () => logOut());
