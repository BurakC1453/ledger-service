import { X509Certificate } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { dirname, join } from 'node:path';
import { BankError } from './bank-error.mjs';
import { loadCertificates } from './certificate.mjs';
import { db } from './db.mjs';
import { readLimit } from './limits.mjs';

// The second door of the bank, for phones on the same Wi-Fi. Closed unless WIFI=1 (phone-test-bank.bat).
// Two things listen on it:
//   the bank itself, encrypted (https), for customers only
//   a tiny setup page (http) that gives the phone the certificate. It knows nothing about the bank
const WIFI_PORT = readLimit('WIFI_PORT', 3443);
const SETUP_PORT = readLimit('SETUP_PORT', 3080);

let open = null; // what the PC page shows: nothing until the door is open

// Only addresses that exist inside a home. 127.x is this computer itself (for the tests)
const isHome = (address) => /^(10|127)\.\d+\.\d+\.\d+$|^192\.168\.\d+\.\d+$|^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(address);

// Which of this computer's addresses goes out to the network? Nothing is sent: the system only picks one.
// (192.0.2.1 is an address that belongs to nobody)
async function ownAddress() {
  if (process.env.WIFI_ADDRESS) return process.env.WIFI_ADDRESS;
  const socket = createSocket('udp4');
  try {
    socket.connect(9, '192.0.2.1');
    await once(socket, 'connect');
    return socket.address().address;
  } catch {
    return '';
  } finally {
    socket.close();
  }
}

export const overWifi = (req) => req.socket.encrypted === true;

// The names this door may be called. For the check against other websites in server.mjs
export const wifiHost = () => open?.address;

// Only customers over the Wi-Fi. The staff works at the bank's own computer, and cash only moves at the machine there.
// So a staff password that somebody stole is worth nothing on the Wi-Fi
export function customersOnly(req, res, next) {
  if (overWifi(req)) throw new BankError("this only works at the bank's own computer", 403);
  next();
}

// Only for the page on the PC (phone.html)
export function phoneInfo() {
  if (open === null) throw new BankError('the bank is not open for phones, start it with phone-test-bank.bat', 404);
  return open;
}

export async function openWifi(app) {
  const address = await ownAddress();
  if (!isHome(address)) throw new Error('This computer is not on a home network, so phones can\'t reach it. Is the Wi-Fi on?');
  const folder = process.env.WIFI_FOLDER || join(dirname(db.location()), 'wifi');
  const { root, cert, key, fresh } = loadCertificates(folder, address);
  const bank = `https://${address}:${WIFI_PORT}/`;
  const listen = async (server, port) => {
    server.listen(port, address); // only this one address, not every network of this computer
    await once(server, 'listening');
  };
  await listen(createSecureServer({ cert, key }, app), WIFI_PORT);
  await listen(setupServer(root, bank), SETUP_PORT);
  open = { address, bank, setup: `http://${address}:${SETUP_PORT}/`, fingerprint: new X509Certificate(root).fingerprint256, fresh };
  return open;
}

// Three answers and nothing else: the page, its style, and the certificate
function setupServer(root, bank) {
  const page = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Ledger Bank · Set up this phone</title><link rel="stylesheet" href="/setup.css"></head>
<body><h1>Set up this phone</h1>
<p>Only once. After it, the phone knows that it really talks to the bank.</p>
<p><a class="button" href="/ledger-bank.crt">1. Download the certificate</a></p>
<h2>2. iPhone</h2>
<ol><li>Use Safari, and press "Allow".</li><li>Settings → General → VPN &amp; Device Management → Ledger Bank Wi-Fi → Install.</li>
<li>Settings → General → About → Certificate Trust Settings → switch on Ledger Bank Wi-Fi.</li></ol>
<h2>2. Android</h2>
<ol><li>Open Settings and search for "CA certificate".</li><li>Press "Install anyway" and choose ledger-bank.crt from the downloads.</li></ol>
<p><a class="button" href="${bank}">3. Open the bank</a></p>
<h2>4. Make it an app</h2>
<p>iPhone: Share → Add to Home Screen. Android: the menu ⋮ → Add to Home screen or Install app.</p>
<p class="small">When you don't need it any more, delete the certificate in the same place in the settings.</p></body></html>`;
  const style = `body{font:17px/1.5 system-ui,sans-serif;background:#07080f;color:#eef0ff;margin:0 auto;padding:1.5rem;max-width:34rem}h1{font-size:1.5rem}h2{font-size:1.1rem;margin-top:1.75rem}
li{margin:.4rem 0}.button{display:block;text-align:center;background:#5b6cff;color:#fff;padding:.9rem;border-radius:.6rem;text-decoration:none;font-weight:600}.small{font-size:.85rem;color:#a5a9c9}`;
  const answers = {
    '/': ['text/html; charset=utf-8', page],
    '/setup.css': ['text/css', style],
    '/ledger-bank.crt': ['application/x-x509-ca-cert', root],
  };
  return createServer((req, res) => {
    const answer = req.method === 'GET' && Object.hasOwn(answers, req.url) ? answers[req.url] : undefined;
    res.writeHead(answer === undefined ? 404 : 200, {
      'Content-Type': answer?.[0] ?? 'text/plain', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'",
      ...(req.url === '/ledger-bank.crt' && answer ? { 'Content-Disposition': 'attachment; filename="ledger-bank.crt"' } : {}),
    });
    res.end(answer?.[1] ?? 'not here');
  });
}
