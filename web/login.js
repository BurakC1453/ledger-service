import { ask, login, say } from './api.js';

const loginPart = document.getElementById('login-part');
const joinPart = document.getElementById('join-part');
const loginForm = document.getElementById('login-form');
const joinForm = document.getElementById('join-form');
const loginMessage = loginPart.querySelector('.message-place');
const joinMessage = joinPart.querySelector('.message-place');
let entry = 'customer';

// A message from the page we came from, like "logged out"
const out = new URLSearchParams(location.search).get('out');
if (out) say(loginMessage, out, out.startsWith('logged out') ? 'good' : 'bad');

// Log in and go to the right page
async function logIn(username, password, as) {
  const { token, role } = await ask('POST', '/sessions', { username, password, as });
  login.save(token, role);
  location.href = role === 'staff' ? '/staff.html' : '/customer.html';
}

for (const tab of document.querySelectorAll('[data-entry]')) {
  tab.addEventListener('click', () => {
    entry = tab.dataset.entry;
    for (const other of document.querySelectorAll('[data-entry]')) other.classList.toggle('active', other === tab);
    document.getElementById('join-link').hidden = entry === 'staff';
    document.getElementById('staff-note').hidden = entry !== 'staff';
    say(loginMessage, '');
  });
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(loginForm);
  try {
    await logIn(form.get('username'), form.get('password'), entry);
  } catch (error) {
    say(loginMessage, error.message);
    loginForm.password.value = '';
  }
});

// Joining takes the place of the login form, and back
function showJoin(yes) {
  loginPart.hidden = yes;
  joinPart.hidden = !yes;
  say(loginMessage, '');
  say(joinMessage, '');
  (yes ? joinForm.username : loginForm.username).focus();
}
document.getElementById('show-join').addEventListener('click', () => showJoin(true));
document.getElementById('show-login').addEventListener('click', () => showJoin(false));

// Join, then log in at once with the same username and password: nobody has to type them twice
joinForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(joinForm);
  const username = form.get('username');
  const password = form.get('password');
  try {
    await ask('POST', '/users', { username, name: form.get('name'), password });
  } catch (error) {
    return say(joinMessage, error.message);
  }
  try {
    await logIn(username, password, 'customer');
  } catch (error) {
    // Joined, but logging in didn't work (for example too many logins this minute): log in by hand
    joinForm.reset();
    showJoin(false);
    loginForm.username.value = username;
    say(loginMessage, `Welcome! You joined, but please log in: ${error.message}`);
  }
});

// Chrome and Edge tell the page when it can become an app with its own icon and window
const install = document.getElementById('install');
let installer = null;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installer = event;
  install.hidden = false;
});
install.addEventListener('click', async () => {
  install.hidden = true;
  await installer?.prompt();
  installer = null;
});
