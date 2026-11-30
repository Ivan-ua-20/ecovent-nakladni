// .zip у браузері без бібліотек: файли без стиснення (PDF уже стиснені), імена UTF-8.
// files — [{ name, bytes: Uint8Array, date?: Date }] → Blob.
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const dosTime = (d) => ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xffff;
const dosDate = (d) => (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff;

export function makeZip(files) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let off = 0;
  const used = new Set();
  for (const f of files) {
    let name = String(f.name || 'file').replace(/[\\:*?"<>|]+/g, '_');
    for (let i = 2; used.has(name.toLowerCase()); i++) name = String(f.name).replace(/(\.[^.]+)?$/, ` (${i})$1`);
    used.add(name.toLowerCase());
    const nb = enc.encode(name);
    const data = f.bytes;
    const crc = crc32(data);
    const d = f.date || new Date();
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true); head.setUint16(4, 20, true); head.setUint16(6, 0x0800, true); head.setUint16(8, 0, true);
    head.setUint16(10, dosTime(d), true); head.setUint16(12, dosDate(d), true); head.setUint32(14, crc, true);
    head.setUint32(18, data.length, true); head.setUint32(22, data.length, true); head.setUint16(26, nb.length, true); head.setUint16(28, 0, true);
    parts.push(head, nb, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
    c.setUint16(12, dosTime(d), true); c.setUint16(14, dosDate(d), true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, nb.length, true); c.setUint32(42, off, true);
    central.push(c, nb);
    off += 30 + nb.length + data.length;
  }
  const size = central.reduce((t, x) => t + x.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, off, true);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}
