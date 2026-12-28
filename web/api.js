// Shared by every page: talking to the bank, money, dates, and building the screen.
// Data is only ever put on the screen as text (textContent), never as HTML, so a name like
// "<script>" stays a name and can't run as code

// The login lives in this tab only (sessionStorage) and is gone when the tab closes
export const login = {
  get token() { return sessionStorage.getItem('token'); },
  get role() { return sessionStorage.getItem('role'); },
  save(token, role) { sessionStorage.setItem('token', token); sessionStorage.setItem('role', role); },
  forget() { sessionStorage.removeItem('token'); sessionStorage.removeItem('role'); },
};

// The ATM this computer is, if the staff made it one (it stays when the browser closes, like a real machine)
export const thisAtm = {
  get() {
    const key = localStorage.getItem('atmKey');
    return key === null ? null : { key, id: localStorage.getItem('atmId'), place: localStorage.getItem('atmPlace') };
  },
  save({ key, id, place }) { localStorage.setItem('atmKey', key); localStorage.setItem('atmId', id); localStorage.setItem('atmPlace', place); },
  // The unfinished deposits stay: the customer still has to hear if their cash was counted
  forget() { for (const name of ['atmKey', 'atmId', 'atmPlace']) localStorage.removeItem(name); },
};

// Deposits this machine told the bank about, but the answer never came: { atmId, accountId, amount, requestId }.
// They survive F5, a logout, and this computer not being that ATM any more. Sent again with the same number,
// the bank counts each of them exactly once
export const openDeposits = {
  all() {
    try {
      return JSON.parse(localStorage.getItem('atmDeposits')) ?? [];
    } catch {
      return [];
    }
  },
  add(deposit) { localStorage.setItem('atmDeposits', JSON.stringify([...this.all().filter((d) => d.requestId !== deposit.requestId), deposit])); },
  remove(requestId) { localStorage.setItem('atmDeposits', JSON.stringify(this.all().filter((d) => d.requestId !== requestId))); },
};

// Asks the bank if this computer's key is still good. After the bank was emptied, or when another computer
// became this ATM, it isn't: then this computer is no ATM any more. No answer at all changes nothing
export async function checkThisAtm() {
  const atm = thisAtm.get();
  if (atm === null) return;
  const answer = await fetch('/this-atm', { headers: { 'Atm-Key': atm.key } }).catch(() => null);
  if (answer?.status === 401) thisAtm.forget();
}

export class BankAnswer extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// The bank forgets a login after 5 quiet minutes. The page leaves too, so no balance stays on the screen
// of somebody who walked away
const QUIET_MS = 5 * 60_000;
let lastMessage = Date.now();
export function leaveWhenQuiet() {
  setInterval(() => {
    if (Date.now() - lastMessage < QUIET_MS) return;
    login.forget();
    location.href = `/?out=${encodeURIComponent('5 quiet minutes, please log in again')}`;
  }, 5000);
}

// One message to the bank. A run-out login sends the person back to the login page
export async function ask(method, path, body, { atmKey } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (login.token) headers.Authorization = `Bearer ${login.token}`;
  if (atmKey) headers['Atm-Key'] = atmKey;
  lastMessage = Date.now();
  let answer;
  try {
    answer = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new BankAnswer(0, 'the bank does not answer. Is it running (npm start)?');
  }
  const data = await answer.json().catch(() => ({}));
  // The machine was refused, not the person: they stay logged in
  if (answer.status === 401 && data.error === 'this machine is not allowed') thisAtm.forget();
  else if (answer.status === 401 && path !== '/sessions') {
    login.forget();
    location.href = `/?out=${encodeURIComponent(data.error ?? 'please log in again')}`;
  }
  // Logged in with a password from the staff: nothing works until there is an own one
  if (answer.status === 409 && data.error === 'please choose your own password first') location.hash = '/profile';
  if (!answer.ok) throw new BankAnswer(answer.status, data.error ?? 'something went wrong');
  return data;
}

// Every receipt number is new. A message sent again on purpose (with the password) keeps its number
export const newRequestId = () => crypto.randomUUID();

// No clear answer: the bank may have done it, or not. "Too many messages" (429) is none either:
// it says nothing about the same message sent before
export const answerLost = (error) => error.status === 0 || error.status >= 500 || error.status === 429;

// After an error: may the next try get a new receipt number? Not when the answer got lost (the bank may have
// done it already, so only the same number is safe), and not when the bank only wants the password first
export const needsSameId = (error) => answerLost(error) || error.status === 403;

// "12,50" or "12.50" -> 1250 kuruş. Only whole numbers, never a double (golden rule 1)
export function parseMoney(text) {
  const match = /^\s*(\d{1,13})(?:[.,](\d{1,2}))?\s*$/.exec(text);
  if (match === null) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '0').padEnd(2, '0'));
}

// A rate: "42,1234" <-> 421234 (1/10000 lira). Whole numbers only, like money
export function parseRate(text) {
  const match = /^\s*(\d{1,4})(?:[.,](\d{1,4}))?\s*$/.exec(text);
  return match === null ? null : Number(match[1]) * 10_000 + Number((match[2] ?? '0').padEnd(4, '0'));
}
export const exchangeRateText = (rate) => `${Math.floor(rate / 10_000)},${String(rate % 10_000).padStart(4, '0')}`;

// What two people wrote to each other, oldest first. mine(m) = it belongs on the right side
export function chat(messages, mine, writer) {
  return el('div', { class: 'chat' }, messages.map((m) => el('div', { class: `bubble ${mine(m) ? 'mine' : ''}` }, el('p', {}, m.text), el('span', { class: 'sub' }, `${writer(m)} · ${when(m.date)}`))));
}

// 123456 -> "1234.56"
export function money(kurus) {
  const sign = kurus < 0 ? '-' : '';
  const value = Math.abs(kurus);
  return `${sign}${Math.floor(value / 100)}.${String(value % 100).padStart(2, '0')}`;
}

// For the screen, the Turkish way: 250050 kuruş in TRY -> "2.500,50 ₺". Whole numbers only, no doubles
const SIGNS = { TRY: '₺', USD: '$', EUR: '€' };
export function amountText(kurus, currency) {
  const minus = kurus < 0 ? '−' : '';
  const value = Math.abs(kurus);
  const whole = String(Math.floor(value / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const sign = currency === undefined ? '' : ` ${SIGNS[currency] ?? currency}`;
  return `${minus}${whole},${String(value % 100).padStart(2, '0')}${sign}`;
}

// A little colored label: kind = 'good', 'bad', 'hold', 'accent' or nothing (grey)
export function badge(text, kind = '') {
  return el('span', { class: `badge ${kind}` }, text);
}

// How a state looks everywhere
export function stateBadge(state) {
  const looks = { active: ['Active', 'good'], closed: ['Closed', ''], waiting: ['On hold', 'hold'], paid: ['Paid', 'good'], jammed: ['Jammed', 'bad'], open: ['Open', 'hold'],
    frozen: ['Frozen', 'accent'], refused: ['Refused', 'bad'], cancelled: ['Cancelled', ''], 'no answer': ['No answer', ''] };
  const [text, kind] = looks[state] ?? [state, ''];
  return badge(text, kind);
}

// The bank writes UTC times; people read their own clock
export function when(date) {
  return new Date(`${date.replace(' ', 'T')}Z`).toLocaleString('tr-TR');
}

// el('td', { class: 'x' }, 'text', child) -> a new element. Text is always text, never HTML
export function el(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
    else if (value === true) element.setAttribute(name, '');
    else if (value !== false && value !== undefined && value !== null) element.setAttribute(name, value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    element.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return element;
}

// A table from rows: columns = [['Header', (row) => cell, 'num' or 'end'], ...]
// 'num' = a number, right-aligned; 'end' = buttons at the right end
// look: 'moves' = movements of money, on a phone two or three short lines each
export function table(rows, columns, empty = 'Nothing here yet.', look = '') {
  if (rows.length === 0) return el('div', { class: 'empty' }, empty);
  return el('div', { class: `table-box ${look}` }, el('table', {},
    el('thead', {}, el('tr', {}, columns.map(([header, , kind]) => el('th', { class: kind }, header)))),
    el('tbody', {}, rows.map((row) => el('tr', {}, columns.map(([header, cell, kind]) => el('td', { class: kind, 'data-label': header }, cell(row))))))));
}

// A short message at the top of a section: kind = 'good' or 'bad'. role="status": a screen reader reads it aloud
export function say(place, text, kind = 'bad') {
  place.setAttribute('role', 'status');
  place.replaceChildren(text ? el('p', { class: `message ${kind}` }, text) : '');
  if (text) place.scrollIntoView({ block: 'nearest' }); // the button may be far below it
}

// A window in the middle of the screen. fill(answer, state) gives its content, answer(value) closes it.
// state.busy = true: the bank is working on it. Then nobody can close the window, or they would never hear what happened
// Escape and the back gesture of a phone give cancelled. Afterwards the focus is back on the button that opened it
function dialog(title, cancelled, fill) {
  return new Promise((resolve) => {
    const state = { busy: false };
    const answer = (value) => {
      if (box.open) box.close();
      box.remove();
      resolve(value);
    };
    const box = el('dialog', { class: 'card', 'aria-label': title });
    box.append(...fill(answer, state));
    box.addEventListener('cancel', (event) => { if (state.busy) event.preventDefault(); }); // Escape
    box.addEventListener('close', () => {
      if (state.busy) box.showModal(); // pressing Escape again and again closes it anyway
      else answer(cancelled);
    });
    document.body.append(box);
    box.showModal();
    box.querySelector('input')?.select();
  });
}

// "Are you sure?" in the bank's own look. true only after the yes button; Escape and Cancel are no
export const sure = (title, lines = [], yes = 'Yes', danger = false) => dialog(title, false, (answer) => [
  el('h2', {}, title),
  ...lines.map((line) => (Array.isArray(line) ? el('p', { class: 'pair' }, el('span', { class: 'muted' }, line[0]), el('strong', {}, line[1])) : el('p', {}, line))),
  el('div', { class: 'buttons' },
    el('button', { type: 'button', onclick: () => answer(false) }, 'Cancel'),
    el('button', { type: 'button', class: danger ? 'danger' : 'primary', onclick: () => answer(true) }, yes))]);

// Asks for several things at once. fields: [[label, input or select], ...]. null = Cancel.
// send(values): gives back undefined when it's done, or what is wrong. Then the window stays open with everything that was typed
export const askForm = (title, fields, yes, send = () => undefined) => dialog(title, null, (answer, state) => {
  const problem = el('div', { role: 'status' });
  const button = el('button', { type: 'submit', class: 'primary' }, yes);
  const cancel = el('button', { type: 'button', onclick: () => answer(null) }, 'Cancel');
  const submit = async (event) => {
    event.preventDefault();
    const values = fields.map(([, input]) => input.value);
    if (state.busy) return; // a double click is one answer
    state.busy = button.disabled = cancel.disabled = true;
    const wrong = await send(values);
    state.busy = button.disabled = cancel.disabled = false;
    if (wrong === undefined) answer(values);
    else say(problem, wrong);
  };
  return [el('form', { onsubmit: submit },
    el('h2', {}, title), problem, fields.map(([label, input]) => el('label', {}, label, input)),
    el('div', { class: 'buttons' }, cancel, button))];
});

// Asks for one line of text. null = Cancel. more: { type: 'password', yes: 'Unfreeze' } for other questions
export async function askText(title, label, value = '', { maxlength = 30, type = 'text', inputmode, yes = 'Save' } = {}) {
  const input = el('input', { name: 'text', type, inputmode, value, maxlength, autocomplete: type === 'password' ? 'current-password' : 'off' });
  const values = await askForm(title, [[label, input]], yes);
  return values === null ? null : values[0];
}

// The bank wants the password: asks for it in the middle of the screen
export const askPassword = (title, yes) => askText(title, 'Password', '', { type: 'password', maxlength: 200, yes });

// Who the money came from or went to, and what it was for
export const withNote = (who, note) => (note ? el('span', {}, who, el('span', { class: 'sub note-text' }, `“${note}”`)) : who);

// What money was for. 'cash' can't be chosen, the bank knows it
export const CATEGORIES = { home: 'Home', bills: 'Bills', food: 'Food', transport: 'Transport', shopping: 'Shopping', fun: 'Fun', other: 'Other' };

// "2027-01-15" -> "15.01.2027"
export const dayText = (day) => day.split('-').reverse().join('.');

// The menu: shows one section at a time. The section is in the address (#/send), so the back button
// of the browser or the phone goes to the section before, and a reload stays where you are
export function menu(sections, first) {
  const buttons = document.querySelectorAll('[data-section]');
  const show = () => {
    const wanted = location.hash.slice(2);
    const name = Object.hasOwn(sections, wanted) ? wanted : first;
    for (const button of buttons) {
      button.classList.toggle('active', button.dataset.section === name);
      if (button.dataset.section === name) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    for (const section of document.querySelectorAll('main > section')) section.hidden = section.id !== name;
    document.querySelector(`#${name} .message-place`).replaceChildren(); // old news
    window.scrollTo(0, 0);
    sections[name]();
  };
  for (const button of buttons) {
    button.addEventListener('click', () => (location.hash === `#/${button.dataset.section}` ? show() : open(button.dataset.section)));
  }
  const open = (name) => { location.hash = `/${name}`; };
  window.addEventListener('hashchange', show);
  leaveWhenQuiet();
  show();
  return open;
}

// The page needs a login of this role, or it goes back to the login page
export function needLogin(role) {
  if (login.token === null || login.role !== role) {
    location.href = '/';
    throw new Error('not logged in');
  }
}

export async function logOut(everywhere = false) {
  await ask('DELETE', everywhere ? '/sessions/all' : '/sessions').catch(() => {});
  login.forget();
  location.href = `/?out=${encodeURIComponent(everywhere ? 'logged out everywhere' : 'logged out')}`;
}
