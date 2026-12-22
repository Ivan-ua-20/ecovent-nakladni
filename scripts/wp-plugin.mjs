// Пакує wp-plugin/ecovent-orders у public/files/ecovent-orders.zip (звідти його завантажують для встановлення на сайт).
// Після зміни плагіна: node scripts/wp-plugin.mjs. Однаковий вміст → однаковий файл (перевіряє tests/market-site.test.mjs).
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const NAME = 'ecovent-orders';
export function pluginZip() {
  const dir = new URL(`../wp-plugin/${NAME}/`, import.meta.url);
  const files = readdirSync(dir).sort().map((f) => ({ name: Buffer.from(`${NAME}/${f}`), data: Buffer.from(readFileSync(new URL(f, dir), 'utf8').replace(/\r\n/g, '\n')) }));
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of files) {
    const h = Buffer.alloc(26); // спільна частина заголовків: версія, прапорці, метод 0 (без стиснення), дата 01.01.2026
    h.writeUInt16LE(20, 0); h.writeUInt16LE(0x0800, 2); h.writeUInt16LE(0, 4); h.writeUInt16LE(0, 6); h.writeUInt16LE(((2026 - 1980) << 9) | (1 << 5) | 1, 8);
    h.writeUInt32LE(crc32(data), 10); h.writeUInt32LE(data.length, 14); h.writeUInt32LE(data.length, 18); h.writeUInt16LE(name.length, 22);
    parts.push(Buffer.from('PK\x03\x04', 'latin1'), h, name, data);
    const tail = Buffer.alloc(14); // коментар, диск, атрибути, зміщення
    tail.writeUInt32LE(offset, 10);
    central.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), h, tail, name);
    offset += 30 + name.length + data.length;
  }
  const dirBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1'); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dirBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dirBuf, end]);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(new URL('../public/files/ecovent-orders.zip', import.meta.url), pluginZip());
  console.log('public/files/ecovent-orders.zip готово');
}
