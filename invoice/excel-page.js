// The invoice as an Excel sheet that prints like the PDF and that can be added to. The items are a real Excel table with one blank row at the
// end: type in it, or press Tab after the last amount for another row, and the amounts and totals follow. Excel has no line spacing, so each
// line of a note is a row of its own. The bank details sit to the right and print as the last page, where new items can't cut through them.
import { money, fmtDate, isLogo } from './shared.js?v=42';
import { offText, bankRows, transferText } from './document.js?v=42';
import { toPaise } from '../supabase/functions/invoice-pay/fees.js?v=42';

// Columns in pixels: A to D are the invoice (description, quantity, price, amount), E a gap, F and G the page with the bank details.
export const WIDTHS = [372, 44, 118, 126, 24, 165, 495];
const FULL = 660, LINE = 21, SMALL = 19.5, PAD = 10; // the height of a line of text, of a note, and the space above and below an item
const PAGE = 973; // what fits on a page, with a little to spare

// How wide each letter from space to ~ is in Arial, in thousandths of the text size.
const ARIAL = '278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584'.split(' ').map(Number);
const wide = (s, size) => [...s].reduce((sum, c) => sum + (ARIAL[c.codePointAt(0) - 32] || (c.codePointAt(0) > 0x2E7F ? 1000 : 600)), 0) * size / 1000;

// The lines a text takes in a cell. A little narrower than the cell, as Excel doesn't measure exactly the same everywhere.
export function wrap(text, width, size = 14) {
  const out = [], room = (width - 12) * 0.96;
  for (const para of String(text || '').split('\n')) {
    let line = '';
    for (let word of para.split(' ')) {
      if (line && wide(line + ' ' + word, size) > room) { out.push(line); line = ''; } else if (line) word = ' ' + word;
      for (const c of word) { if (line && wide(line + c, size) > room) { out.push(line); line = ''; } line += c; }
    }
    out.push(line);
  }
  return out;
}
// A saved logo is a PNG or a JPG. Its size in pixels is read from the file itself.
function picture(url) {
  const m = isLogo(url) && /^data:image\/(png|jpeg);base64,(.+)$/i.exec(url); if (!m) return null;
  const b = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0)), at = new DataView(b.buffer); let w = 0, h = 0;
  if (m[1].toLowerCase() === 'png') { w = at.getUint32(16); h = at.getUint32(20); }
  else for (let i = 2; i + 9 < b.length; i += 2 + at.getUint16(i + 2)) if (b[i + 1] >= 0xC0 && b[i + 1] <= 0xC3) { h = at.getUint16(i + 5); w = at.getUint16(i + 7); break; }
  if (!w || !h) return null;
  const k = Math.min(1, 240 / w, 84 / h); return { bytes: b, type: m[1].toLowerCase(), w: Math.round(w * k), h: Math.round(h * k) };
}

const GREY = '#C9CFCE', RED = '#9D1D20', DARK = '#0F1F1F';

// style: gives the number of a cell style. A row is { h, cells: [[column, value, style, last column if merged]] }, where a value is a text,
// a number, or { f, v }: a formula and what it comes to.
export function invoicePage(v, { payUrl, paid, bank, logo: saved }, style) {
  const d = v.data, inr = d.currency === 'INR', unit = inr ? '₹' : d.currency + ' ', open = !paid && !v.voided_at, logo = picture(saved), rows = [];
  // Rupees are grouped as 1,23,456. A minus amount gets its own format, because Excel allows only two conditions. _0 is a little space at the right.
  const lakh = inr ? '[>=10000000]"₹"##\\,##\\,##\\,##0.00_0;[>=100000]"₹"##\\,##\\,##0.00_0;"₹"#,##0.00_0' : '"' + unit + '"#,##0.00_0';
  const minus = (n) => '"' + unit + '"#,##0.00_0;"−' + unit + '"' + (!inr || n < 1e5 ? '#,##0.00_0' : n < 1e7 ? '##\\,##\\,##0.00_0' : '##\\,##\\,##\\,##0.00_0');
  const red = { bold: 1, color: RED }, lines = (text, o = {}, width = FULL, col = 0) => wrap(text, width).map((t) => [col, t, style(o)]);
  const add = (h, ...cells) => rows.push({ h, cells }), at = () => rows.length + 1; // at: the number of the next row

  // Above the table every row is one line high, so that the bank details can use the same rows further to the right.
  const right = [[d.title || 'INVOICE', { size: 24, ...red, v: 'top' }, 1], [v.invoice_number], [fmtDate(d.date)]], left = logo ? [[], [], [], []] : [];
  if (d.dueDate && !paid) right.push(['Due ' + fmtDate(d.dueDate), { bold: 1 }]);
  if (v.voided_at) right.push(['CANCELLED', { size: 16, bold: 1, color: '#B42318' }]);
  else if (paid) right.push(['PAID', { size: 16, bold: 1, color: '#176B3A' }], [money(paid.amount, d.currency)], ['on ' + fmtDate(paid.at)]);
  for (const t of wrap(d.company.name, 350, 21 * 1.08)) left.push([t, { size: 21, bold: 1, v: 'bottom' }, 1]);
  for (const t of wrap(d.company.details, 350)) left.push([t]);
  const spread = (list) => list.flatMap((x) => x[2] ? [x, []] : [x]), a = spread(left), b = spread(right), joined = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) add(LINE, ...[[0, a[i], 0], [1, b[i], 3]].filter(([, x]) => x && x[0]).map(([c, [t, o, tall], to]) => {
    if (tall || c) joined.push([c, i + 1, to, i + (tall ? 2 : 1)]);
    return [c, t, style({ ...(c ? { h: 'right', shrink: 1 } : {}), ...o })];
  }));
  add(LINE, [0, '', style({ bottom: '#000000', thick: 1 }), -3]); add(LINE);
  const contact = [d.billTo.details, d.billTo.phone, d.billTo.email].filter(Boolean).join('\n');
  for (const c of [...lines('Bill to', red), ...lines(v.client_name, { bold: 1 }), ...(contact ? lines(contact) : [])]) add(LINE, c);

  const thanks = v.voided_at ? [] : [[], [[5, 'Thank you for booking with us.', style({ bold: 1 })]]], side = [];
  if (open && payUrl) side.push([], ...lines('Pay by card or online', red, FULL, 5).map((c) => [c]), ...lines(payUrl + (d.fee && d.fee.cover ? '' : '\nA payment fee may be added. You see it before you pay.'), {}, FULL, 5).map((c) => [c]));
  const account = open && bank ? bankRows(v, bank) : [];
  if (account.length) side.push([], [[5, (payUrl ? 'Or pay' : 'Pay') + ' by bank transfer', style(red)]], ...account.flatMap(([k, t]) => wrap(t, 495).map((x, i) => [...(i ? [] : [[5, k, style({})]]), [6, x, style({})]])), [], ...lines(transferText(v), {}, FULL, 5).map((c) => [c]));
  if (side.length) { side.push(...thanks); while (rows.length + 2 < side.length) add(LINE); }

  // The table. The empty row above its headings is repeated with them on every page, as space under the small header.
  add(LINE); const head = at();
  add(39, ...['Description', 'Qty', 'Price', 'Amount'].map((t, c) => [c, t, style({ bold: 1, color: '#FFFFFF', fill: DARK, indent: 1, h: c ? 'right' : 'left' })]));
  side.forEach((cells, i) => rows[i].cells.push(...cells));
  // No quantity counts as 1, and a row without a price is a line of a note. less: what comes off for the item's own discount.
  const sumUp = (qty, price, less = '') => 'IF(' + price + '="","",ROUND(IF(' + qty + '="",1,' + qty + ')*' + price + less + ',2))';
  const row = (t, look, h, v, l) => add(h, [0, t, style({ indent: 1, v, ...look })], [1, l ? Number(l.qty) : '', style({ v, h: 'right', indent: 1 })], [2, l ? Number(l.unitPrice) || 0 : '', style({ v, h: 'right', num: lakh, shrink: 1 })],
    [3, { f: sumUp('B' + at(), 'C' + at(), l ? l.less : ''), v: l ? Number(l.amount) || 0 : '' }, style({ v, h: 'right', num: lakh, shrink: 1 })]);
  const blocks = []; // rows that belong on one page: from, to
  d.items.forEach((l) => {
    const full = Number(l.qty) * l.unitPrice, off = Math.round((full - l.amount) * 100) / 100, pct = l.discountPercent, note = l.note ? wrap(l.note, 368, 13) : [], name = wrap(l.description, 364), from = at();
    const less = !off ? '' : pct && Math.abs(Math.round(full * (100 - pct)) / 100 - l.amount) < 0.001 ? '*(1-' + Number(pct) + '%)' : '-' + off;
    if (l.discount) note.push(offText(l, d.currency));
    [...name.map((t) => [t, LINE, {}]), ...note.map((t) => [t, SMALL, { size: 13, color: '#555555' }])].forEach(([t, h, look], k, all) => {
      const last = k === all.length - 1, part = k - name.length - 12;
      if (k && part >= 0 && part % 3 === 0) blocks.push([at(), 0]); else if (!k) blocks.push([from, 0]);
      row(t, look, h + (k ? 0 : PAD) + (last ? PAD : 0), k ? (last ? 'top' : 'center') : last ? 'center' : 'bottom', k ? null : { ...l, less });
      blocks[blocks.length - 1][1] = rows.length;
    });
  });
  row('', { wrap: 1 }, LINE + 2 * PAD, 'center'); const end = rows.length; // the blank row for a new item

  add(14); // part of what is added up, so that a row added at the very end counts too
  const sum = (k, n, num = lakh, o = {}, h = 31) => { add(h, [1, k, style({ indent: 1, ...o })], [2, '', style(o)], [3, n, style({ num, h: 'right', shrink: 1, ...o })]); return 'D' + rows.length; };
  const all = 'SUM(D' + (head + 1) + ':D' + rows.length + ')', parts = []; let total = all;
  if (d.discount || d.tax) {
    parts.push(sum('Subtotal', { f: all, v: d.subtotal }));
    if (d.discount) parts.push(sum('Discount', -d.discount, minus(d.discount)));
    if (d.tax) parts.push(sum((d.taxLabel || 'GST') + ' ' + d.taxRate + '%', { f: 'ROUND((' + parts.join('+') + ')*' + Number(d.taxRate) + '%,2)', v: d.tax }));
    total = parts.join('+');
  }
  sum('Total', { f: total, v: d.total }, lakh, { size: 17, bold: 1, color: '#FFFFFF', fill: RED }, 48);
  blocks[blocks.length - 1][1] = rows.length; // the last item stays with the total
  let gap = 28;
  for (const [t, s] of [['Payment details', open ? d.payment : ''], ['Notes', d.notes], ['Terms', d.terms]]) if (s) { add(gap); gap = 18; for (const c of [...lines(t, red), ...lines(s)]) add(LINE, c); }
  if (!side.length && thanks.length) { add(28); add(LINE, ...lines('Thank you for booking with us.', { bold: 1 })); }

  // Excel ends a page between any two rows. Only where that would cut through an item, the page is ended earlier.
  const height = (from, to) => rows.slice(from - 1, to).reduce((s, r) => s + r.h, 0), breaks = []; let y = height(1, head);
  for (const [from, to] of blocks) {
    const h = height(from, to);
    if (y + h > PAGE) { if (to > from) breaks.push(from - 1); y = LINE + 39; }
    y += h;
  }
  return { rows, breaks, logo, joined, head, end, side: side.length, newRow: sumUp('Items[[#This Row],[Qty]]', 'Items[[#This Row],[Price]]') };
}
