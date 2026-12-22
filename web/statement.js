// A statement of one account: choose the days, look at it, print it, or save it for Excel
import { amountText, ask, el, say, stateBadge, table, when, withNote } from './api.js';

const OUT = ['sent', 'withdrawal', 'exchanged out', 'loan payment'];
const WHAT = { sent: 'Sent', received: 'Received', deposit: 'Deposit', withdrawal: 'Withdrawal', 'money back': 'Money back', interest: 'Interest', 'exchanged out': 'Exchanged', 'exchanged in': 'Exchanged', loan: 'Loan', 'loan payment': 'Loan payment' };
const two = (number) => String(number).padStart(2, '0');
const dayOf = (date) => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;

// Excel in Turkish wants ; between the cells and a comma in numbers. In quotes, and never starting with
// = + - @ in a text cell, because Excel would run that as a formula
const cell = (text) => `"${String(text).replaceAll('"', '""').replace(/^[=+\-@]/, "'$&")}"`;
const plainMoney = (kurus) => `${kurus < 0 ? '-' : ''}${Math.floor(Math.abs(kurus) / 100)},${two(Math.abs(kurus) % 100)}`;

export function statementFile(account, data) {
  const lines = [
    ['Date', 'What', 'From / to', 'Note', 'State', 'Amount', 'Balance after', 'Currency'].map(cell),
    ...data.rows.map((r) => [cell(when(r.date)), cell(WHAT[r.type] ?? r.type), cell(r.name ?? 'ATM'), cell(r.note ?? ''), cell(r.state ?? ''),
      plainMoney(OUT.includes(r.type) ? -r.amount : r.amount), plainMoney(r.balance), cell(account.currency)]),
  ];
  return `\uFEFF${lines.map((line) => line.join(';')).join('\r\n')}\r\n`; // the first sign tells Excel that ş and ğ are UTF-8
}

function save(name, text) {
  const link = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/csv' })), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export async function showStatement(account, place, message) {
  const now = new Date();
  const form = el('form', { class: 'inline no-print' },
    el('label', {}, 'From', el('input', { type: 'date', name: 'from', required: true, value: dayOf(new Date(now.getFullYear(), now.getMonth(), 1)) })),
    el('label', {}, 'To', el('input', { type: 'date', name: 'to', required: true, value: dayOf(now) })),
    el('button', { type: 'submit', class: 'primary' }, 'Show'));
  const result = el('div');
  const load = async () => {
    try {
      const data = await ask('GET', `/accounts/${account.id}/statement?from=${form.from.value}&to=${form.to.value}`);
      const money = (kurus) => amountText(kurus, account.currency);
      const tile = (label, value) => el('div', { class: 'tile' }, el('div', { class: 'label' }, label), el('div', { class: 'value' }, value));
      result.replaceChildren(
        el('div', { class: 'tiles four' }, tile('At the start', money(data.opening)), tile('In', money(data.moneyIn)), tile('Out', money(data.moneyOut)), tile('At the end', money(data.closing))),
        table(data.rows, [
          ['Date', (r) => when(r.date)],
          ['What', (r) => WHAT[r.type] ?? r.type],
          ['From / to', (r) => withNote(r.name ?? el('span', { class: 'muted' }, 'ATM'), r.note)],
          ['State', (r) => (r.state ? stateBadge(r.state) : '')],
          ['Amount', (r) => el('span', { class: `amount ${OUT.includes(r.type) ? 'out' : 'in'}` }, `${OUT.includes(r.type) ? '−' : '+'}${money(r.amount)}`), 'num'],
          ['Balance after', (r) => el('span', { class: 'amount' }, money(r.balance)), 'num'],
        ], 'Nothing happened in these days.', 'moves'),
        el('div', { class: 'pager no-print' },
          el('button', { type: 'button', class: 'small', onclick: () => save(`account-${account.id}-${data.from}-${data.to}.csv`, statementFile(account, data)) }, 'Save for Excel (CSV)'),
          el('button', { type: 'button', class: 'small', onclick: () => window.print() }, 'Print')));
      say(message, '');
    } catch (error) {
      say(message, error.message);
    }
  };
  form.addEventListener('submit', (event) => { event.preventDefault(); load(); });
  place.replaceChildren(el('h2', {}, `Statement · account No. ${account.id} (${account.currency})`), form, result);
  await load();
  place.scrollIntoView();
}
