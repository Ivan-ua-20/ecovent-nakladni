// Підпис і перевірка КЕП (ДСТУ 4145) — працює лише в браузері користувача (public/core/kep-worker.js) і в тестах.
// Ключ і пароль нікуди не передаються: назовні йде лише запит до надавача (сертифікат, позначка часу, стан).
// post(kind, url, bytes) → Promise<Uint8Array | null>: як саме надіслати запит, вирішує той, хто викликає.
import { Buffer } from 'buffer';
import gost89 from 'gost89';
import { Box, Certificate, models, std_curve } from 'jkurwa';
import { algos, hashes } from 'dstucrypt-algos';

const { Message } = models;
const DSTU = ['Dstu4145le', 'Dstu4145leWithDstu7564'];
const GOST = 'Gost34311';
const KUPYNA = 'Dstu7564-256';
const buf = (x) => Buffer.from(x.buffer ? new Uint8Array(x.buffer, x.byteOffset, x.byteLength) : new Uint8Array(x));
const err = (code, message) => Object.assign(new Error(message), { code });
const ms = (d) => (d ? Number(new Date(d)) : null);

// Із переліку ЦЗО лишаємо чинні сертифікати ДСТУ (решта алгоритмів тут не перевіряється) — файл утричі менший.
export function filterCas(p7b) {
  const msg = new Message(buf(p7b));
  msg.info.certificate = msg.info.certificate.filter((ob) => {
    try { const c = new Certificate(ob, true); return c.pubkeyAlgorithm === 'Dstu4145le' && DSTU.includes(c.signatureAlgorithm) && c.valid.to > Date.now(); } catch { return false; }
  });
  return msg.as_asn1();
}

const hashOf = (cert) => (cert.signatureAlgorithm === 'Dstu4145leWithDstu7564' ? KUPYNA : GOST);
// Адреси надавача в сертифікаті: бібліотека дивиться лише на перший запис переліку, а потрібний може бути не першим.
const norm = (cert) => {
  for (const [ext, id] of [[cert.extension.authorityInfoAccess, 'ocsp'], [cert.extension.subjectInfoAccess, 'tsp']]) if (ext && ext.id !== id) { ext.link = ext[id] || null; ext.id = id; }
  return cert;
};
// Надавачі інколи пишуть замість коду «0» чи «-»: справжній код — від 8 знаків (ЄДРПОУ, ІПН, паспорт).
const cleanCode = (s) => { const x = String(s || '').replace(/[^0-9A-Za-zА-Яа-яІіЇїЄєҐґ]/g, ''); return x.length < 8 || /^0+$/.test(x) ? '' : x; };

export function certInfo(cert) {
  const s = cert.subject;
  const ipn = cert.extension.ipn || {};
  const personal = cleanCode(ipn.DRFO);
  const company = cleanCode(ipn.EDRPOU);
  return {
    name: [s.surname, s.givenName].filter(Boolean).join(' ') || s.commonName || '',
    cn: s.commonName || '',
    org: s.organizationName || '',
    title: s.title || '',
    personal,
    company,
    stamp: Boolean(company && !personal && !s.surname), // у печатки немає прізвища; у ключа директора ІПН може бути не вказано
    issuer: cert.issuer.commonName || cert.issuer.organizationName || '',
    serial: cert.serial.toString(16),
    from: ms(cert.valid.from),
    to: ms(cert.valid.to),
  };
}

export function createKep({ cas, post = async () => null }) {
  const query = (method, url, headers, payload, cb) => {
    const kind = /ocsp-request/.test(headers['Content-Type'] || '') ? 'ocsp' : /tsp-request/.test(headers['Content-Type'] || '') ? 'tsp' : 'cmp';
    const done = (body, status) => { try { cb(body, status); } catch { try { cb(null, 599); } catch { /* відповідь надавача не розібрано */ } } };
    post(kind, url, new Uint8Array(payload)).then((r) => (r ? done(buf(r), 200) : done(null, 599)), () => done(null, 599));
  };
  const casBuf = buf(cas);
  const newBox = (hash = GOST) => {
    const box = new Box({ algo: { ...algos(), hashes, hash: hashes[hash] }, defaultHash: hash, query });
    box.loadCAs(casBuf);
    return box;
  };
  const base = newBox();
  const lookupCA = base.lookupCA.bind(base);

  const chainOk = (cert, time, usage = 'sign') => {
    try { return Boolean(cert.verify({ time, usage }, hashes, lookupCA)); } catch { return false; }
  };
  // Стан сертифіката в надавача: good — чинний, revoked — скасований або заблокований, unknown — надавач не відповів.
  async function certStatus(cert) {
    norm(cert);
    if (!cert.extension.authorityInfoAccess?.link) return 'unknown';
    for (const h of new Set([hashOf(cert), GOST])) {
      const box = newBox(h);
      try {
        const r = await box.lookupOCSP(() => cert, { serialNumber: cert.serial, issuer: cert.ob.tbsCertificate.issuer }, { puattrs: { revocationValues: [] } });
        if (r.requestOk) return r.statusOk ? 'good' : 'revoked';
      } catch { /* інший алгоритм */ }
    }
    return 'unknown';
  }

  // Крок 1: відкрити файл ключа паролем і знайти сертифікат (у файлі, доданий окремо або в надавача).
  async function openKey({ key, password, certs = [], cmp = [] }) {
    if (!password) throw err('password', 'Введіть пароль ключа.');
    const box = newBox();
    try { box.load({ keyBuffers: [buf(key)], password }); }
    catch { throw err('password', 'Ключ не відкрився. Перевірте пароль і чи це файл ключа (Key-6.dat, .jks, .pfx, .pk8, .zs2).'); }
    if (!box.keys.length) throw err('password', 'У файлі немає ключа підпису.');
    for (const c of certs) {
      try { box.add({ cert: Certificate.from_pem(buf(c)) }); } catch { throw err('cert', 'Файл сертифіката не прочитано. Потрібен файл .cer або .crt.'); }
    }
    box._indexKeys();
    const missing = () => !box.keys.some((k) => k.cert);
    if (missing() && cmp.length) {
      for (const h of [GOST, KUPYNA]) {
        const b = new Box({ algo: { ...algos(), hashes, hash: hashes[h] }, query });
        for (const k of box.keys) b.add({ priv: k.priv });
        b._indexKeys();
        await Promise.all(cmp.map((u) => b.loadCertsCmp(u).catch(() => 0)));
        for (const c of Object.values(b.certsById)) box.add({ cert: c });
        box._indexKeys();
        if (!missing()) break;
      }
    }
    if (missing()) throw err('nocert', 'Ключ відкрито, але сертифікат до нього не знайдено. Додайте файл сертифіката (.cer), який видав надавач.');
    const now = Date.now();
    const pairs = box.keys.filter((k) => k.cert && k.cert.pubkeyAlgorithm === 'Dstu4145le' && k.cert.canUseFor('sign'));
    if (!pairs.length) throw err('nocert', 'У файлі лише ключ шифрування. Потрібен ключ підпису.');
    const live = pairs.filter((k) => k.cert.verifyTime(now));
    if (!live.length) throw err('expired', 'Строк дії сертифіката закінчився. Потрібен чинний ключ.');
    const good = live.filter((k) => chainOk(k.cert, now));
    if (!good.length) throw err('untrusted', 'Сертифікат видав надавач, якого немає в державному переліку. Таким ключем підписати не можна.');
    const list = await Promise.all(good.map(async (k) => ({ ...certInfo(k.cert), status: await certStatus(k.cert) })));
    return { list, sign: (i, data) => signWith(good[i], data) };
  }

  // Крок 2: підпис окремим файлом (CAdES-T: з позначкою часу надавача; якщо надавач не відповів — без неї).
  async function signWith(k, data) {
    const hash = hashOf(k.cert);
    const box = newBox(hash);
    box.add({ cert: k.cert, priv: k.priv });
    box._indexKeys();
    const pdf = buf(data);
    let msg = null;
    if (norm(k.cert).extension.subjectInfoAccess?.link) {
      try { msg = await box.sign(pdf, null, null, { detached: true, hash, tsp: 'signature' }); } catch { msg = null; }
      if (msg && !stampOf(msg)) msg = null;
    }
    msg = msg || await box.sign(pdf, null, null, { detached: true, hash });
    const p7s = new Uint8Array(msg.as_asn1());
    const [check] = (await verify({ data, p7s, online: false })).signs;
    if (!check?.ok) throw err('self', 'Підпис створено, але він не пройшов перевірку. Його не збережено.');
    return { p7s, info: check };
  }

  const stampOf = (msg) => {
    try { return msg.verifyTimestampToken(msg.puattrs.timeStampToken, hashes, base.lookupCert.bind(base, []), lookupCA, 'signature') ? ms(msg.tokenTime) : null; } catch { return null; }
  };

  // Перевірка: кожен підпис окремо — цілість документа, підпис, ланцюжок до державного центру, позначка часу, стан.
  // data — документ (для підпису окремим файлом); якщо документ усередині .p7s, повертаємо і його.
  async function verify({ data = null, p7s, online = true }) {
    let first;
    try { first = new Message(buf(p7s)); } catch { first = null; }
    if (first?.type !== 'signedData' || !first.info.signerInfos?.length) throw err('format', 'Це не файл підпису .p7s.');
    const inner = first.info.contentInfo.content;
    const content = inner || (data && buf(data));
    if (!content) throw err('nodata', 'Документа немає всередині підпису. Додайте ще й сам документ.');
    if (inner && data && !Buffer.from(inner).equals(buf(data))) throw err('other', 'Усередині підпису інший документ, ніж додано.');
    const all = first.info.certificate || [];
    const signs = [];
    for (let i = 0; i < first.info.signerInfos.length; i++) {
      const one = { ok: false, intact: false, trusted: false, signedAt: null, stampedAt: null, status: 'unknown', problem: '' };
      signs.push(one);
      try {
        const msg = new Message(buf(p7s));
        const si = msg.info.signerInfos[i];
        msg.info.signerInfos = [si];
        msg.info.digestAlgorithms = [si.digestAlgorithm];
        msg.info.contentInfo.content = content;
        msg.attrs = si.authenticatedAttributes;
        msg.uattrs = si.unauthenticatedAttributes;
        msg.parseAttrs();
        const rdn = msg.signerRDN && Certificate.formatRDN(msg.signerRDN.serialNumber, msg.signerRDN.issuer.value);
        const ob = all.find((c) => Certificate.formatRDN(c.tbsCertificate.serialNumber, c.tbsCertificate.issuer.value) === rdn);
        if (!ob) { one.problem = 'У підписі немає сертифіката підписувача.'; continue; }
        const cert = new Certificate(ob, true);
        Object.assign(one, certInfo(cert));
        if (cert.pubkeyAlgorithm !== 'Dstu4145le') { one.problem = 'Підпис за іншим стандартом (не ДСТУ 4145). Перевірте його на czo.gov.ua.'; continue; }
        cert.pubkey_unpack();
        msg.info.certificate = [ob];
        if (!msg.attrs) { one.problem = 'Спрощений підпис без атрибутів. Перевірте його на czo.gov.ua.'; continue; }
        one.intact = msg.verifyAttrDigest(msg.pattrs.messageDigest, hashes);
        if (!one.intact) { one.problem = 'Документ змінено після підписання або це інший документ.'; continue; }
        if (!cert.pubkey.verify(msg.mhash(hashes), msg.signature, 'le')) { one.problem = 'Підпис недійсний.'; continue; }
        one.signedAt = ms(msg.pattrs.signingTime);
        one.stampedAt = msg.puattrs.timeStampToken ? stampOf(msg) : null;
        const at = one.stampedAt || one.signedAt || Date.now();
        one.trusted = chainOk(cert, at);
        if (!one.trusted) { one.problem = cert.verifyTime(at) ? 'Сертифікат видав не надавач з державного переліку.' : 'На час підписання сертифікат не діяв.'; continue; }
        if (online) one.status = await certStatus(cert);
        if (one.status === 'revoked' && !one.stampedAt) { one.problem = 'Сертифікат скасовано або заблоковано.'; continue; }
        one.ok = true;
      } catch { one.problem = 'Підпис не вдалося розібрати. Перевірте його на czo.gov.ua.'; }
    }
    return { signs, inner: inner ? new Uint8Array(inner) : null };
  }

  // Один файл .p7s з документом і всіма підписами: такий приймають державний сервіс перевірки й «Вчасно».
  function pack({ data, p7s }) {
    const msgs = p7s.map((x) => new Message(buf(x)));
    const out = msgs[0];
    out.info.contentInfo.content = buf(data);
    for (const m of msgs.slice(1)) {
      out.info.signerInfos.push(...m.info.signerInfos);
      for (const d of m.info.digestAlgorithms) if (!out.info.digestAlgorithms.some((x) => x.algorithm === d.algorithm)) out.info.digestAlgorithms.push(d);
      const have = new Set(out.info.certificate.map((c) => new Certificate(c, true).rdnSerial()));
      for (const c of m.info.certificate) if (!have.has(new Certificate(c, true).rdnSerial())) out.info.certificate.push(c);
    }
    return new Uint8Array(out.as_asn1());
  }

  return { openKey, verify, pack };
}
// Для тестів: власний тестовий надавач і ключ (у роботі порталу не використовується).
export const testing = { Certificate, Message, Buffer, hashes, curve: () => std_curve('DSTU_PB_257'), keyAlgo: () => gost89.compat.algos() };
