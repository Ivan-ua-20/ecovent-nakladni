// Перезбирає public/vendor/kep.js (підпис КЕП у браузері) і public/vendor/kep-cas.p7b (сертифікати надавачів).
//   cd scripts/kep && npm install && node build.mjs [--cas]
// --cas: ще й оновити переліки з офіційного сайту Центрального засвідчувального органу (czo.gov.ua).
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
await build({
  entryPoints: [join(here, 'kep.js')],
  bundle: true,
  minify: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  inject: [join(here, 'shim.js')],
  define: { global: 'globalThis' },
  alias: { fs: join(here, 'empty.js'), 'node:crypto': join(here, 'random.js') },
  outfile: join(root, 'public/vendor/kep.js'),
  legalComments: 'none',
  banner: { js: '// ЗГЕНЕРОВАНО: scripts/kep/build.mjs. jkurwa, gost89, dstu7564, dstu7624, jksreader (BSD), asn1.js, bn.js, buffer, js-lzma (MIT).' },
});

if (process.argv.includes('--cas')) {
  const get = async (f) => { const r = await fetch(`https://czo.gov.ua/download/certificates/${f}`); if (!r.ok) throw new Error(`${f}: ${r.status}`); return Buffer.from(await r.arrayBuffer()); };
  const { filterCas } = await import('../../public/vendor/kep.js');
  const bytes = filterCas(await get('CACertificates.p7b'));
  writeFileSync(join(root, 'public/vendor/kep-cas.p7b'), bytes);
  const list = JSON.parse((await get('CAs.json')).toString('utf8').replace(/^\uFEFF/, ''));
  const url = (a) => { const u = String(a || '').trim(); return u && !u.includes('/') ? `${u}/services/cmp/` : u; };
  const cas = list.map((c) => ({ name: c.issuerCNs[0], host: c.address, cmp: url(c.cmpAddress), hosts: [...new Set([c.address, c.cmpAddress, c.tspAddress, c.ocspAccessPointAddress].filter(Boolean).map((x) => x.split('/')[0]))] }));
  writeFileSync(join(root, 'src/modules/edo/cas.js'), `// ЗГЕНЕРОВАНО: scripts/kep/build.mjs --cas (перелік надавачів з czo.gov.ua). Лише на ці адреси портал звертається по сертифікат, позначку часу й стан сертифіката.\nexport const CAS = [\n${cas.map((c) => `  ${JSON.stringify(c)},`).join('\n')}\n];\n`);
  console.log(`надавачів: ${cas.length}, сертифікати: ${Math.round(bytes.length / 1024)} КБ`);
}
