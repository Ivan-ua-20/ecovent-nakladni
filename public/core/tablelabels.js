// Підписи клітинок для телефону (таблиця → картки): по одному на колонку. Заголовок може мати кілька рядків з colspan / rowspan —
// беремо найнижчий непорожній; якщо однакові назви є в різних групах («Витрати» за період і за весь час), дописуємо групу.
// rows: рядки заголовка — [{ text, col, row }] (col, row — colspan і rowspan).
export function columnLabels(rows) {
  const grid = rows.map(() => []);
  rows.forEach((cells, y) => {
    let x = 0;
    for (const c of cells) {
      while (grid[y][x]) x += 1;
      for (let j = y; j < Math.min(rows.length, y + (c.row || 1)); j++) for (let i = x; i < x + (c.col || 1); i++) grid[j][i] = c;
      x += c.col || 1;
    }
  });
  const n = Math.max(0, ...grid.map((r) => r.length));
  const cols = Array.from({ length: n }, (_, x) => {
    const st = grid.map((r) => r[x]).filter((c, i, a) => c && a.indexOf(c) === i); // згори донизу, без повторів
    const low = st[st.length - 1];
    if (!low) return { label: '', group: '' };
    if (low.text) return { label: low.text, group: st.slice(0, -1).map((c) => c.text).filter(Boolean).pop() || '' };
    const up = st.slice(0, -1).reverse().find((c) => c.text && (c.col || 1) === 1); // порожній низ: назва — в клітинці над ним
    return { label: up ? up.text : '', group: '' };
  });
  const cnt = new Map();
  for (const c of cols) cnt.set(c.label, (cnt.get(c.label) || 0) + 1);
  return cols.map((c) => (c.group && cnt.get(c.label) > 1 ? `${c.label} — ${c.group}` : c.label));
}

const textOf = (el) => (el.innerHTML?.includes('<br') ? el.innerHTML.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&') : el.textContent)
  .replace(/\s+/g, ' ').trim().replace(/\s*[↕↑↓▲▼]\s*$/, '');
export const tableLabels = (table) => columnLabels([...table.querySelectorAll(':scope > thead > tr')].map((tr) => [...tr.children].map((th) => ({ text: textOf(th), col: th.colSpan, row: th.rowSpan }))));
