// Зв'язок сторінки з потоком підпису КЕП (kep-worker.js). close() закриває потік: ключ і пароль зникають з пам'яті.
import { api } from './ui.js';

export const toB64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
export const fromB64 = (s) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
export const sha256 = async (bytes) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((x) => x.toString(16).padStart(2, '0')).join('');

export function openKep() {
  const w = new Worker('/core/kep-worker.js', { type: 'module' });
  const waits = new Map();
  let n = 0;
  const failAll = (text) => { for (const x of waits.values()) x.reject(new Error(text)); waits.clear(); };
  w.onerror = () => failAll('Модуль підпису не запустився. Оновіть сторінку (Ctrl+F5) або відкрийте портал в іншому браузері.');
  w.onmessage = async ({ data: m }) => {
    if (m.net) {
      const res = await api('POST', '/api/edo/ca', { kind: m.kind, urls: m.urls, data: toB64(m.data) }).then((r) => r.results.map((x) => (x ? fromB64(x) : null)), () => null);
      w.postMessage({ net: m.net, res });
      return;
    }
    const x = waits.get(m.id);
    waits.delete(m.id);
    if (m.err) x?.reject(Object.assign(new Error(m.err), { code: m.code })); else x?.resolve(m.res);
  };
  const call = (op, args) => new Promise((resolve, reject) => { waits.set(++n, { resolve, reject }); w.postMessage({ id: n, op, args }); });
  return {
    open: (args) => call('open', args),
    sign: (i, data) => call('sign', { i, data }),
    verify: (args) => call('verify', args),
    pack: (args) => call('pack', args),
    close: () => { w.terminate(); failAll('Скасовано.'); },
  };
}
