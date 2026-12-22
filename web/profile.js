// The profile page, the same for customers and staff: who am I, my password, my devices
import { ask, badge, el, login, logOut, say, table, when } from './api.js';

export async function showProfile() {
  const section = document.getElementById('profile');
  const message = section.querySelector('.message-place');
  let me;
  try {
    me = await ask('GET', '/me');
  } catch (error) {
    return say(message, error.message);
  }

  const form = el('form', { class: 'card' },
    el('h2', {}, 'Change my password'),
    // Hidden, but password managers need to know whose password this is
    el('input', { name: 'username', autocomplete: 'username', value: me.username, hidden: true, readonly: true }),
    el('label', {}, 'Password now', el('input', { name: 'old', type: 'password', autocomplete: 'current-password', required: true, maxlength: 200 })),
    el('label', {}, 'New password ', el('small', {}, 'at least 9 characters, not easy to guess'),
      el('input', { name: 'new', type: 'password', autocomplete: 'new-password', required: true, maxlength: 200 })),
    el('label', {}, 'New password again', el('input', { name: 'again', type: 'password', autocomplete: 'new-password', required: true, maxlength: 200 })),
    el('p', { class: 'muted small-text' }, 'Every other device is logged out.'),
    el('button', { type: 'submit', class: 'primary' }, 'Change the password'));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (form.new.value !== form.again.value) return say(message, 'the two new passwords are not the same');
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      await ask('POST', '/password', { oldPassword: form.old.value, newPassword: form.new.value });
      await showProfile();
      say(message, 'Your password is changed. Every other device is logged out.', 'good');
    } catch (error) {
      form.old.value = '';
      say(message, error.message);
    } finally {
      button.disabled = false;
    }
  });

  document.getElementById('profile-part').replaceChildren(
    el('div', { class: 'two' },
      el('div', { class: 'stack' },
        el('div', { class: 'card' },
          el('h2', {}, me.name),
          el('dl', {},
            el('dt', {}, 'Username'), el('dd', {}, me.username),
            el('dt', {}, me.role === 'staff' ? 'Staff since' : 'Customer since'), el('dd', {}, when(me.since)))),
        el('div', { class: 'card' },
          el('h2', {}, 'Where I am logged in'),
          table(me.devices, [
            ['Logged in', (d) => when(d.since)],
            ['', (d) => (d.here ? badge('this device', 'accent') : badge('another device', 'hold'))],
          ]),
          el('div', { class: 'buttons above' },
            me.devices.length > 1 && el('button', { type: 'button', onclick: async () => {
              try {
                await ask('DELETE', '/sessions/others');
                await showProfile();
                say(message, 'The other devices are logged out.', 'good');
              } catch (error) {
                say(message, error.message);
              }
            } }, 'Log out the other devices'),
            el('button', { type: 'button', class: 'danger', onclick: () => logOut(true) }, 'Log out everywhere')))),
      form));
  say(message, me.mustChange ? 'This password is from the bank. Please choose your own one first, then everything opens. For safety no money can leave for 24 hours.' : '');
}
