import { X509Certificate, createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// HTTPS needs a certificate. Normally a company sells or gives one for a web address, but nobody does that for an
// address at home, so the bank makes two of its own:
//   the root: the phone is told once to trust it
//   the bank's: signed by the root, for this home network only
// The root's secret key is THROWN AWAY right after signing. A phone that trusts a root believes everything it signs,
// also a false bank or mail website, so nobody may ever be able to use it again
const DAYS = 800; // an iPhone refuses more than 825
const EARLIEST_RENEWAL = 30;

// ---------- A certificate is written in DER: every part is [what it is, how long it is, the content] ----------
const part = (tag, ...content) => {
  const body = Buffer.concat(content);
  if (body.length < 128) return Buffer.concat([Buffer.from([tag, body.length]), body]);
  const length = body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 255];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
};
const list = (...parts) => part(0x30, ...parts);
const bytes = (content) => part(0x04, content);
const bits = (content, unused = 0) => part(0x03, Buffer.from([unused]), content);
const yes = part(0x01, Buffer.from([255]));
const text = (value) => part(0x0c, Buffer.from(value, 'utf8'));
const time = (date) => part(0x17, Buffer.from(`${date.toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`));
function id(dotted) {
  const [first, second, ...rest] = dotted.split('.').map(Number);
  const out = [first * 40 + second];
  for (let number of rest) {
    const seven = [number & 127];
    while ((number >>= 7) > 0) seven.unshift((number & 127) | 128);
    out.push(...seven);
  }
  return part(0x06, Buffer.from(out));
}
const extension = (dotted, important, content) => list(id(dotted), ...(important ? [yes] : []), bytes(content));
const nameOf = (value) => list(part(0x31, list(id('2.5.4.3'), text(value))));
const ECDSA_SHA256 = list(id('1.2.840.10045.4.3.2'));

function certificate({ subject, issuer, publicKey, signWith, extensions, now }) {
  const day = 24 * 60 * 60 * 1000;
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x40; // never negative, never starting with 0
  const content = list(
    part(0xa0, part(0x02, Buffer.from([2]))), part(0x02, serial), ECDSA_SHA256, nameOf(issuer),
    list(time(new Date(now - day)), time(new Date(now + DAYS * day))),
    nameOf(subject), publicKey.export({ type: 'spki', format: 'der' }), part(0xa3, list(...extensions)),
  );
  const der = list(content, ECDSA_SHA256, bits(sign('sha256', content, signWith)));
  return `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
}

// addresses: like 192.168.1.121. The certificate is good for the whole home network (192.168.1.1 to .254),
// because the router may give this computer another number tomorrow, and nobody wants to set up the phone again
export function makeCertificates(address, now = Date.now()) {
  const root = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const bank = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const keyId = (key) => createHash('sha1').update(key.export({ type: 'spki', format: 'der' })).digest(); // only a label
  const rootName = `Ledger Bank Wi-Fi ${randomBytes(3).toString('hex')}`;
  const network = address.split('.').slice(0, 3).map(Number);
  const everyAddress = Array.from({ length: 254 }, (_, i) => part(0x87, Buffer.from([...network, i + 1])));
  const rootCertificate = certificate({
    subject: rootName, issuer: rootName, publicKey: root.publicKey, signWith: root.privateKey, now,
    extensions: [
      extension('2.5.29.19', true, list(yes, part(0x02, Buffer.from([0])))), // may sign, but only directly
      extension('2.5.29.15', true, bits(Buffer.from([0b00000110]), 1)), // only for signing certificates
      extension('2.5.29.14', false, bytes(keyId(root.publicKey))),
    ],
  });
  const bankCertificate = certificate({
    subject: 'Ledger Bank', issuer: rootName, publicKey: bank.publicKey, signWith: root.privateKey, now,
    extensions: [
      extension('2.5.29.19', true, list()), // may sign nothing
      extension('2.5.29.15', true, bits(Buffer.from([0b10000000]), 7)),
      extension('2.5.29.37', false, list(id('1.3.6.1.5.5.7.3.1'))), // only for a website
      extension('2.5.29.17', false, list(...everyAddress)),
      extension('2.5.29.14', false, bytes(keyId(bank.publicKey))),
      extension('2.5.29.35', false, list(part(0x80, keyId(root.publicKey)))),
    ],
  });
  return { root: rootCertificate, cert: bankCertificate, key: bank.privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}

// The same ones again as long as they fit, so a phone is set up only once. Another network, or too old: new ones
export function loadCertificates(folder, address, now = Date.now()) {
  const file = join(folder, 'certificates.json');
  if (existsSync(file)) {
    try {
      const old = JSON.parse(readFileSync(file, 'utf8'));
      const cert = new X509Certificate(old.cert);
      const root = new X509Certificate(old.root);
      const lasts = Date.parse(cert.validTo) - now > EARLIEST_RENEWAL * 24 * 60 * 60 * 1000;
      if (lasts && cert.checkIP(address) !== undefined && cert.verify(root.publicKey) && cert.checkPrivateKey(createPrivateKey(old.key))) return { ...old, fresh: false };
    } catch { /* broken: new ones */ }
  }
  const made = makeCertificates(address, now);
  mkdirSync(folder, { recursive: true });
  writeFileSync(file, JSON.stringify(made), { mode: 0o600 });
  return { ...made, fresh: true };
}
