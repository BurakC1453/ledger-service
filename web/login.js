import { ask, login, say } from './api.js';

const message = document.getElementById('message');
const loginForm = document.getElementById('login-form');
const joinForm = document.getElementById('join-form');
let entry = 'customer';

// A message from the page we came from, like "logged out"
const out = new URLSearchParams(location.search).get('out');
if (out) say(message, out, out.startsWith('logged out') ? 'good' : 'bad');

for (const tab of document.querySelectorAll('[data-entry]')) {
  tab.addEventListener('click', () => {
    entry = tab.dataset.entry;
    for (const other of document.querySelectorAll('[data-entry]')) other.classList.toggle('active', other === tab);
    document.getElementById('join-part').hidden = entry === 'staff';
    document.getElementById('staff-note').hidden = entry !== 'staff';
    say(message, '');
  });
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(loginForm);
  try {
    const { token, role } = await ask('POST', '/sessions', { username: form.get('username'), password: form.get('password'), as: entry });
    login.save(token, role);
    location.href = role === 'staff' ? '/staff.html' : '/customer.html';
  } catch (error) {
    say(message, error.message);
    loginForm.password.value = '';
  }
});

document.getElementById('show-join').addEventListener('click', () => {
  joinForm.hidden = !joinForm.hidden;
});

joinForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(joinForm);
  try {
    await ask('POST', '/users', { username: form.get('username'), name: form.get('name'), password: form.get('password') });
    say(message, 'Welcome! You can log in now.', 'good');
    loginForm.username.value = form.get('username');
    joinForm.reset();
    joinForm.hidden = true;
    loginForm.password.focus();
  } catch (error) {
    say(message, error.message);
  }
});
