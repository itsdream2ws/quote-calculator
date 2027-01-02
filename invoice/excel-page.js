// The invoice as an Excel sheet that prints like the PDF and that can be added to. The items are a real Excel table with one blank row at the
// end: type in it, or press Tab after the last amount for another row, and the amounts and totals follow. Excel has no line spacing, so each
// line of a note is a row of its own. The bank details are a single tall row, because a page can't end inside a row: they move down as items
// are added, and go to the next page in one piece.
import { money, fmtDate, isLogo } from './shared.js?v=43';
import { offText, bankRows, transferText } from './document.js?v=43';
import { toPaise } from '../supabase/functions/invoice-pay/fees.js?v=43';

// Columns in pixels: description, quantity, price and amount.
export const WIDTHS = [372, 44, 118, 126];
const FULL = 660, LINE = 21, SMALL = 19.5, SPACE = 18; // the height of a line of text, of a note, and the space above the table
const PAGE = 984; // what fits on a page, with a little to spare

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

// The bank details as one row: every line in one cell. The values line up by spaces of just the right size, and a slightly bigger space at
// the end of each line gives the lines the PDF's height.
function bankBlock(title, account, after, thanks, style) {
  const rich = [], room = 22 + Math.max(...account.map(([k]) => wide(k, 14))); let h = 4;
  const line = (height, ...pieces) => { h += height; rich.push(...pieces, [' \n', { size: height / 1.15 }]); };
  line(LINE, [title, { bold: 1, color: RED }]);
  for (const [k, value] of account) wrap(value, FULL - room).forEach((t, i) => {
    const label = i ? '' : k, gap = room - wide(label, 14); let best = [1, 14, 1e9];
    for (let size = 8; size <= 17.34; size += 2 / 3) { const n = Math.max(1, Math.round(gap / wide(' ', size))), off = Math.abs(n * wide(' ', size) - gap); if (off < best[2]) best = [n, size, off]; }
    line(LINE + 2, ...(label ? [[label, {}]] : []), [' '.repeat(best[0]), { size: best[1] }], [t, {}]);
  });
  line(8, [' ', { size: 6 }]);
  for (const t of wrap(after, FULL)) line(LINE, [t, {}]);
  if (thanks) { line(28, [' ', { size: 6 }]); line(LINE, [thanks, { bold: 1 }]); }
  rich[rich.length - 1][0] = ' ';
  return [h, [0, { rich }, style({ v: 'top', wrap: 1 }), 3]];
}

// style: gives the number of a cell style. A row is { h, cells: [[column, value, style, last column if merged]] }, where a value is a text,
// a number, { f, v }: a formula and what it comes to, or { rich }: pieces of text with a look each.
function layout(v, { payUrl, paid, bank, logo }, style, { pad, blank, gap: above }) {
  const d = v.data, inr = d.currency === 'INR', unit = inr ? '₹' : d.currency + ' ', open = !paid && !v.voided_at, rows = [];
  // Rupees are grouped as 1,23,456. A minus amount gets its own format, because Excel allows only two conditions. _0 is a little space at the right.
  const lakh = inr ? '[>=10000000]"₹"##\\,##\\,##\\,##0.00_0;[>=100000]"₹"##\\,##\\,##0.00_0;"₹"#,##0.00_0' : '"' + unit + '"#,##0.00_0';
  const minus = (n) => '"' + unit + '"#,##0.00_0;"−' + unit + '"' + (!inr || n < 1e5 ? '#,##0.00_0' : n < 1e7 ? '##\\,##\\,##0.00_0' : '##\\,##\\,##\\,##0.00_0');
  const red = { bold: 1, color: RED }, lines = (text, o = {}) => wrap(text, FULL).map((t) => [0, t, style(o)]);
  const add = (h, ...cells) => rows.push({ h, cells }), at = () => rows.length + 1; // at: the number of the next row

  // Top: logo, name and address on the left, number and date on the right.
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
  add(20, [0, '', style({ bottom: '#000000', thick: 1 }), -3]); add(20);
  const contact = [d.billTo.details, d.billTo.phone, d.billTo.email].filter(Boolean).join('\n');
  for (const c of [...lines('Bill to', red), ...lines(v.client_name, { bold: 1 }), ...(contact ? lines(contact) : [])]) add(LINE, c);

  // The table. The empty row above its headings is repeated on every page, as space under the small header.
  add(SPACE); const head = at();
  add(39, ...['Description', 'Qty', 'Price', 'Amount'].map((t, c) => [c, t, style({ bold: 1, color: '#FFFFFF', fill: DARK, indent: 1, h: c ? 'right' : 'left' })]));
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
      row(t, look, h + (k ? 0 : pad) + (last ? pad : 0), k ? (last ? 'top' : 'center') : last ? 'center' : 'bottom', k ? null : { ...l, less });
      blocks[blocks.length - 1][1] = rows.length;
    });
  });
  row('', { wrap: 1 }, blank, 'center'); const end = rows.length; // the blank row for a new item

  add(above); // part of what is added up, so that a row added at the very end counts too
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
  const sections = []; // what comes below the total: the space above it, then its rows
  const below = (...list) => { const gap = sections.length ? 18 : 28; add(gap); list.forEach((x) => add(...x)); sections.push(rows.length); };
  if (open && payUrl) below(...[...lines('Pay by card or online', red), ...lines(payUrl + (d.fee && d.fee.cover ? '' : '\nA payment fee may be added. You see it before you pay.'))].map((c) => [LINE, c]));
  const account = open && bank ? bankRows(v, bank) : [];
  const thanks = v.voided_at ? '' : 'Thank you for booking with us.', inBank = account.length && !d.payment && !d.notes && !d.terms; // no page with only the thanks
  if (account.length) below(bankBlock((payUrl ? 'Or pay' : 'Pay') + ' by bank transfer', account, transferText(v), inBank && thanks, style));
  for (const [t, s] of [['Payment details', open ? d.payment : ''], ['Notes', d.notes], ['Terms', d.terms]]) if (s) below(...[...lines(t, red), ...lines(s)].map((c) => [LINE, c]));
  if (thanks && !inBank) { add(28); add(LINE, ...lines(thanks, { bold: 1 })); }

  // Excel ends a page between any two rows. Only where that would cut through an item, the page is ended earlier.
  const height = (from, to) => rows.slice(from - 1, to).reduce((s, r) => s + r.h, 0), breaks = [], top = blocks.length; let y = height(1, head), pages = 1, tablePages = 1;
  for (let k = blocks[top - 1][1] + 1; k <= rows.length; k++) blocks.push([k, k]);
  blocks.forEach(([from, to], i) => {
    const h = height(from, to);
    if (y + h > PAGE) { if (to > from) breaks.push(from - 1); pages++; if (i < top) tablePages = pages; y = SPACE + (i < top ? 39 : 0); }
    y += h;
  });
  // The headings repeat on every page or on none. If only the bank details are left for the last page, the last item goes with them, so that
  // the headings there have something under them.
  const [start] = blocks[top - 1];
  if (tablePages > 1 && pages > tablePages && top > 1 && SPACE + 39 + height(start, rows.length) <= PAGE && !breaks.includes(start - 1)) breaks.push(start - 1);
  return { rows, breaks, joined, head, end, pages, repeat: tablePages > 1, newRow: sumUp('Items[[#This Row],[Qty]]', 'Items[[#This Row],[Price]]') };
}

// The blank row for a new item takes space that the PDF doesn't need. Where that would add a page, all rows are slightly closer (the PDF does
// the same to save a page), and after that only the blank row gets smaller.
export function invoicePage(v, opts, style) {
  const logo = picture(opts.logo); let best;
  for (const [pad, blank, gap] of [[10, 41, 14], [7, 35, 14], [7, 35, 4], [7, 26, 4], [7, 21, 2]]) { const p = layout(v, { ...opts, logo }, style, { pad, blank, gap }); if (!best || p.pages < best.pages) best = p; }
  return { ...best, logo };
}
