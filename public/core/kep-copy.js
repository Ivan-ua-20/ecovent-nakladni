// Примірник підписаного PDF для перегляду й друку: на кожній сторінці внизу — смуга з відмітками про підписи.
// Сторінку трохи зменшуємо, щоб відмітки не перекривали текст; формат аркуша лишається той самий.
// Сам підписаний файл не змінюється: оригінал — файл .p7s.

// Код підписувача: печатка й посадова особа — ЄДРПОУ, ФОП і людина — ІПН.
export const signCode = (s) => s.company || s.personal || '';

const W = 555; // ширина смуги, пунктів (аркуш A4 — 595)
const COLS = 3;
const D = 74; // відмітка — коло
const ROW = 80;
const NOTE = 11;
const PAD = 8;
const FONT = '"Segoe UI", Roboto, Arial, sans-serif';

// Розміщення сторінки (w×h, поворот rot) над смугою заввишки strip; чиста математика — для тестів.
export function placePage(w, h, rot, strip) {
  const r = ((rot % 360) + 360) % 360;
  const [pw, ph] = r % 180 ? [h, w] : [w, h]; // як аркуш видно людині
  const k = Math.min(1, (pw - 24) / W);
  const foot = strip * k + PAD * 2;
  const s = (ph - foot) / ph;
  const x0 = (pw - pw * s) / 2;
  const at = { 0: [x0, foot], 90: [x0, foot + w * s], 180: [x0 + w * s, foot + h * s], 270: [x0 + h * s, foot] }[r] || [x0, foot];
  return { pw, ph, k, s, x: at[0], y: at[1], turn: r === 90 ? -90 : r === 270 ? 90 : r, sx: (pw - W * k) / 2, sy: PAD };
}
export const stripHeight = (n) => Math.ceil(n / COLS) * ROW + NOTE;

// Рядки тексту, що вміщаються в ширину max; довге слово зменшуємо, зайве обрізаємо «…».
function lines(g, text, max, limit) {
  const out = [];
  for (const w of String(text || '').split(/\s+/).filter(Boolean)) {
    const last = out[out.length - 1];
    if (last && g.measureText(`${last} ${w}`).width <= max) out[out.length - 1] = `${last} ${w}`; else out.push(w);
  }
  if (out.length > limit) { out.length = limit; out[limit - 1] += '…'; }
  return out;
}
const fit = (g, text, x, y, max) => { const k = Math.min(1, max / g.measureText(text).width); g.save(); g.translate(x, y); g.scale(k, k); g.fillText(text, 0, 0); g.restore(); };

function mark(g, s, x, y) {
  const color = s.stamp ? '#c2620a' : '#1668b8';
  const cx = x + D / 2;
  const cy = y + D / 2;
  g.strokeStyle = g.fillStyle = color;
  g.lineWidth = 0.9;
  for (const r of [D / 2 - 0.6, D / 2 - 9]) { g.beginPath(); g.arc(cx, cy, r, 0, 7); g.stroke(); }
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `600 5.6px ${FONT}`;
  const ring = s.stamp ? 'ЕЛЕКТРОННА ПЕЧАТКА • ПЕРЕВІРЕНО • ' : 'ЕЛЕКТРОННИЙ ПІДПИС • ПЕРЕВІРЕНО • ';
  [...ring].forEach((ch, i) => { g.save(); g.translate(cx, cy); g.rotate((i / ring.length) * Math.PI * 2 - Math.PI * 0.62); g.fillText(ch, 0, -(D / 2 - 4.8)); g.restore(); });
  g.font = `600 6.6px ${FONT}`;
  const code = signCode(s);
  const inner = lines(g, s.stamp ? s.org || s.name : s.name, 46, 3);
  const all = [...inner, ...(code ? [code.length === 8 ? 'ЄДРПОУ' : 'ІПН', code] : [])];
  all.forEach((t, i) => fit(g, t, cx, cy + (i - (all.length - 1) / 2) * 7.8, Math.abs(i - (all.length - 1) / 2) > 1.5 ? 40 : 50));
  // Поруч — коли підписано, організація і хто видав сертифікат.
  g.textAlign = 'left';
  g.fillStyle = '#222';
  const tx = x + D + 6;
  const tw = W / COLS - D - 14;
  let ty = y + 10;
  const put = (text, font, limit) => { g.font = font; for (const t of lines(g, text, tw, limit)) { fit(g, t, tx, ty, tw); ty += 7.8; } };
  const when = new Date(s.stampedAt || s.signedAt || 0).toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  if (s.stampedAt || s.signedAt) put(`Підписано ${when}`, `600 6.4px ${FONT}`, 2);
  if (!s.stamp) put([s.title, s.org].filter(Boolean).join(', '), `6.4px ${FONT}`, 3);
  put(`Сертифікат: ${s.issuer}`, `6.4px ${FONT}`, 3);
}

function stripPng(signs) {
  const h = stripHeight(signs.length);
  const c = document.createElement('canvas');
  const q = 4; // ≈ 290 точок на дюйм — чітко на друці
  c.width = W * q;
  c.height = h * q;
  const g = c.getContext('2d');
  g.scale(q, q);
  signs.forEach((s, i) => mark(g, s, (i % COLS) * (W / COLS), Math.floor(i / COLS) * ROW + 2));
  g.textAlign = 'left';
  g.fillStyle = '#555';
  g.font = `6.2px ${FONT}`;
  g.fillText('Примірник для перегляду й друку. Оригінал — файл .p7s з електронними підписами.', 0, h - NOTE / 2);
  return Uint8Array.from(atob(c.toDataURL('image/png').split(',')[1]), (ch) => ch.charCodeAt(0)); // toBlob у фоновій вкладці може чекати
}

export async function signedCopy(pdf, signs, title = '', png = null) {
  const { PDFDocument, degrees } = await import('../vendor/pdf-lib.js');
  let src;
  try { src = await PDFDocument.load(pdf); } catch { throw new Error('Цей PDF захищено або пошкоджено, тому додати відмітки не вийшло. Відкрийте сам документ.'); }
  try { src.getForm().flatten(); } catch { /* без заповнених полів або з власним підписом усередині — лишаємо як є */ }
  const out = await PDFDocument.create();
  const img = await out.embedPng(png || stripPng(signs));
  for (const p of src.getPages()) {
    const b = p.getCropBox();
    const l = placePage(b.width, b.height, p.getRotation().angle, stripHeight(signs.length));
    const page = out.addPage([l.pw, l.ph]);
    if (p.node.Contents()) {
      const e = await out.embedPage(p, { left: b.x, bottom: b.y, right: b.x + b.width, top: b.y + b.height });
      page.drawPage(e, { x: l.x, y: l.y, xScale: l.s, yScale: l.s, rotate: degrees(l.turn) });
    }
    page.drawImage(img, { x: l.sx, y: l.sy, width: W * l.k, height: stripHeight(signs.length) * l.k });
  }
  out.setTitle(title || 'Документ', { showInWindowTitleBar: true });
  return out.save();
}
