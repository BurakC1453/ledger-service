import { ask, el, say } from './api.js';
import { qrPicture } from './qr.js';

try {
  const { bank, setup, fingerprint, fresh } = await ask('GET', '/phone-info');
  const show = (place, address) => document.getElementById(place).replaceChildren(qrPicture(address), el('p', { class: 'center' }, el('strong', {}, address)));
  show('setup-code', setup);
  show('bank-code', bank);
  document.getElementById('fingerprint').textContent = fingerprint;
  document.getElementById('codes').hidden = document.getElementById('more').hidden = false;
  if (fresh) say(document.querySelector('.message-place'), 'The certificate is new. Every phone needs step 1 once, also if you did it before.', 'hold');
} catch (error) {
  say(document.querySelector('.message-place'), error.message);
}
