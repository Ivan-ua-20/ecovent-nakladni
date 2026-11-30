// Акт звірки взаємних розрахунків у Word (.docx), як в 1С: ліва половина — «за даними» Ековенту (дата, документ,
// дебет, кредит), права — порожня, для партнера; сальдо на початок і кінець, обороти, висновок з сумою прописом, підписи.
// Бібліотека docx — vendor/docx.js (window.docx), як у docx-export.js.
import { amountInWords } from './words.js';

const D = () => window.docx;
const FONT = 'Arial';
const nf = new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (v) => (v ? nf.format(v).replace(/ /g, ' ') : '');
const day = (d) => (d ? d.split('-').reverse().join('.') : '');

const run = (text, o = {}) => new (D().TextRun)({ text: String(text ?? ''), font: FONT, size: o.size || 16, bold: o.bold });
const para = (text, o = {}) => new (D().Paragraph)({ children: Array.isArray(text) ? text : [run(text, o)], alignment: o.align, spacing: { after: o.after ?? 40, before: o.before ?? 0 } });

function cell(text, o = {}) {
  const { TableCell, WidthType, ShadingType, VerticalAlign } = D();
  return new TableCell({
    children: [para(text, { bold: o.bold, align: o.align, after: 0, size: o.size })],
    width: o.w ? { size: o.w, type: WidthType.DXA } : undefined,
    columnSpan: o.span,
    shading: o.fill ? { type: ShadingType.CLEAR, color: 'auto', fill: o.fill } : undefined,
    verticalAlign: VerticalAlign.CENTER,
    margins: { top: 30, bottom: 30, left: 60, right: 60 },
  });
}

// d — відповідь /statement; our / their — { name, code } сторін.
export async function exportActDocx(d, our, their) {
  const { Document, Packer, Table, TableRow, WidthType, AlignmentType, PageOrientation } = D();
  const R = AlignmentType.RIGHT;
  const C = AlignmentType.CENTER;
  const W = [1000, 2900, 1150, 1150]; // половина: дата, документ, дебет, кредит
  const ourName = our.name || 'Ековент';
  const theirName = their.name || d.partner;
  const blank = () => [cell('', { w: W[0] }), cell('', { w: W[1] }), cell('', { w: W[2] }), cell('', { w: W[3] })];
  const row = (left, right = blank()) => new TableRow({ children: [...left, ...right] });
  const head = [
    new TableRow({ tableHeader: true, children: [cell(`За даними ${ourName}, грн`, { span: 4, bold: true, align: C, fill: 'EEEEEE' }), cell(`За даними ${theirName}, грн`, { span: 4, bold: true, align: C, fill: 'EEEEEE' })] }),
    new TableRow({ tableHeader: true, children: [0, 1].flatMap(() => ['Дата', 'Документ', 'Дебет', 'Кредит'].map((t, i) => cell(t, { w: W[i], bold: true, align: C, fill: 'F6F6F6' }))) }),
  ];
  const op = d.opening;
  const rows = [
    row([cell(`Сальдо на ${day(d.from)}`, { span: 2, bold: true }), cell(op > 0 ? money(op) : '', { w: W[2], align: R, bold: true }), cell(op < 0 ? money(-op) : '', { w: W[3], align: R, bold: true })],
      [cell(`Сальдо на ${day(d.from)}`, { span: 2, bold: true }), cell('', { w: W[2] }), cell('', { w: W[3] })]),
    ...d.rows.map((r) => row([cell(day(r.date), { w: W[0] }), cell(`${r.doc}${r.kind === 'waybill' || r.kind === 'invoice' ? ` (${r.number})` : ''}`, { w: W[1] }),
      cell(money(r.debit), { w: W[2], align: R }), cell(money(r.credit), { w: W[3], align: R })])),
    row([cell('Обороти за період', { span: 2, bold: true }), cell(money(d.debit) || '0,00', { w: W[2], align: R, bold: true }), cell(money(d.credit) || '0,00', { w: W[3], align: R, bold: true })],
      [cell('Обороти за період', { span: 2, bold: true }), cell('', { w: W[2] }), cell('', { w: W[3] })]),
    row([cell(`Сальдо на ${day(d.to)}`, { span: 2, bold: true }), cell(d.closing > 0 ? money(d.closing) : '', { w: W[2], align: R, bold: true }), cell(d.closing < 0 ? money(-d.closing) : '', { w: W[3], align: R, bold: true })],
      [cell(`Сальдо на ${day(d.to)}`, { span: 2, bold: true }), cell('', { w: W[2] }), cell('', { w: W[3] })]),
  ];
  const cl = d.closing;
  const verdict = Math.abs(cl) < 0.005
    ? `За даними ${ourName} на ${day(d.to)} заборгованість відсутня.`
    : `За даними ${ourName} на ${day(d.to)} заборгованість на користь ${cl > 0 ? ourName : theirName} складає ${money(Math.abs(cl))} грн (${amountInWords(Math.abs(cl))}).`;
  const sign = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: Object.fromEntries(['top', 'bottom', 'left', 'right', 'insideHorizontal', 'insideVertical'].map((k) => [k, { style: D().BorderStyle.NONE, size: 0, color: 'FFFFFF' }])),
    rows: [new TableRow({ children: [ourName, theirName].map((n) => new (D().TableCell)({ children: [para(`Від ${n}`, { bold: true }), para(''), para('________________________ / ____________________ /'), para('М.П.')] })) })],
  });
  const doc = new Document({
    sections: [{
      properties: { page: { size: { orientation: PageOrientation.LANDSCAPE }, margin: { top: 700, bottom: 700, left: 700, right: 700 } } },
      children: [
        para('Акт звірки взаємних розрахунків', { bold: true, size: 26, align: C, after: 60 }),
        para(`за період з ${day(d.from)} по ${day(d.to)}`, { align: C, size: 18 }),
        para(`між ${ourName}${our.code ? ` (код ${our.code})` : ''} та ${theirName}${their.code ? ` (код ${their.code})` : ''}`, { align: C, size: 18, after: 160 }),
        para(`Ми, що нижче підписалися, представник ${ourName}, з одного боку, і представник ${theirName}, з іншого боку, склали цей акт звірки про те, що стан взаємних розрахунків за даними обліку такий:`, { size: 17, after: 120 }),
        new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [...head, ...rows] }),
        para(verdict, { size: 18, before: 160, after: 240 }),
        sign,
      ],
    }],
  });
  return Packer.toBlob(doc);
}
