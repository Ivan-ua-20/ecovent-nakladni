// Тестовий надавач КЕП і ключі: створюються на льоту, з ДСТУ 4145, як справжні. На порталі їм ніхто не довіряє.
import { testing as T } from '../../public/vendor/kep.js';

const { Buffer, Certificate, Message, hashes } = T;
const der = (tag, ...parts) => { const b = Buffer.concat(parts.map((x) => Buffer.from(x))); return Buffer.concat([Buffer.from(b.length < 128 ? [tag, b.length] : b.length < 256 ? [tag, 0x81, b.length] : [tag, 0x82, b.length >> 8, b.length & 255]), b]); };
const oid = (s) => {
  const n = s.split('.').map(Number);
  const out = [n[0] * 40 + n[1]];
  for (const x of n.slice(2)) { const p = [x & 127]; for (let y = x >> 7; y; y >>= 7) p.unshift((y & 127) | 128); out.push(...p); }
  return der(6, out);
};
const link = (id, url) => der(0x30, der(0x30, oid(id), der(0x86, Buffer.from(url))));
let serial = 100;

function issue({ issuer = null, subject, ca = false, codes = {}, ocsp = '', tsp = '', from, to, usage = 0xc0 }) {
  const key = T.curve().keygen();
  const signer = issuer?.key || key;
  const hash = hashes.Gost34311;
  const base = Certificate.signCert({ privkey: key, hash, certData: { serial: ++serial, issuer: issuer?.subject || subject, subject, valid: { from, to }, usage: der(3, [usage === 0xc0 ? 6 : 0, usage]).toString('binary') } });
  const tbs = base.ob.tbsCertificate;
  tbs.extensions[1].extnValue = der(4, signer.pub().keyid({ hash }));
  const add = (extnID, extnValue) => tbs.extensions.push({ extnID, extnValue });
  if (ca) add('basicConstraints', der(0x30, der(1, [0xff])));
  const ids = [['1.2.804.2.1.1.1.11.1.4.1.1', codes.personal], ['1.2.804.2.1.1.1.11.1.4.2.1', codes.company]].filter((x) => x[1]);
  if (ids.length) add('subjectDirectoryAttributes', der(0x30, ...ids.map(([id, v]) => der(0x30, oid(id), der(0x31, der(0x13, Buffer.from(v)))))));
  if (ocsp) add('authorityInfoAccess', link('1.3.6.1.5.5.7.48.1', ocsp));
  if (tsp) add('subjectInfoAccess', link('1.3.6.1.5.5.7.48.3', tsp));
  const raw = signer.sign(hash(Certificate.encodeTBS(tbs)), 'le');
  const ob = { tbsCertificate: tbs, signatureAlgorithm: { algorithm: 'Dstu4145le' }, signature: { unused: 0, data: der(4, raw) } };
  return { key, subject, cert: Certificate.from_asn1(Buffer.from(new Certificate(ob).as_asn1())) };
}

const YEAR = 365 * 86400e3;
export function testCa(name = 'Тестовий надавач порталу') {
  const from = new Date(Date.now() - 2 * YEAR); const to = new Date(Date.now() + 5 * YEAR);
  const root = issue({ subject: { commonName: name }, ca: true, from, to, usage: 0x06 });
  // Перелік довірених: один кореневий сертифікат (як kep-cas.p7b).
  const cas = (others = []) => {
    const m = others.length ? new Message(Buffer.from(others)) : new Message({ type: 'signedData', cert: root.cert, dataHash: Buffer.alloc(32, 1), hash: hashes.Gost34311, signer: root.key });
    m.info.certificate = [...(others.length ? m.info.certificate : []), root.cert.ob];
    return new Uint8Array(m.as_asn1());
  };
  const person = ({ name: n = 'Тестенко', given = 'Тест Тестович', personal = '1234567890', company = '', password = 'пароль-1', days = 365, ago = 1, ocsp = '', tsp = '', usage } = {}) => {
    const p = issue({ issuer: root, subject: { commonName: `${n} ${given}`, surname: n, givenName: given }, codes: { personal, company }, ocsp, tsp, usage, from: new Date(Date.now() - ago * 86400e3), to: new Date(Date.now() + days * 86400e3) });
    return { cert: new Uint8Array(p.cert.as_asn1()), key: new Uint8Array(p.key.to_pbes2(password, T.keyAlgo())), password };
  };
  return { cas, person };
}
