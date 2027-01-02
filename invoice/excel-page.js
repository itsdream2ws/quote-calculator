// The invoice as an Excel sheet that prints like the PDF and that can be added to. Sizes are the PDF's, in pixels (styles.css, .doc). The
// column widths and line breaks come from the PDF's own layout (measure in document.js). Every line of text is a row of its own, because Excel
// has no line spacing, and each page of the PDF ends with a page break. Amounts and totals are formulas.
import { money, fmtDate, isLogo } from './shared.js?v=46';
import { offText, bankRows, transferText, TOP, BOTTOM } from './document.js?v=46';
import { toPaise } from '../supabase/functions/invoice-pay/fees.js?v=46';

const FULL = 690, SIDE = 52, EDGE = 30, PAGE = 1123, SUMS = 330, SPARE = 7; // the text's width, the space beside and above it, the printer's top margin, a page's height, the width of the total, ready rows for more items (Excel folds 7 deep)

// How wide each letter from space to ~ is in Arial, in thousandths of the text size.
const ARIAL = '278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584'.split(' ').map(Number);
const wide = (s, size) => [...s].reduce((sum, c) => sum + (ARIAL[c.codePointAt(0) - 32] || (c.codePointAt(0) > 0x2E7F ? 1000 : 600)), 0) * size / 1000;

// Where a text breaks into lines, when the PDF's layout isn't there to ask (tests).
export function wrap(text, width, size = 14) {
  const out = [], room = width;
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

// style: gives the number of a cell style. Gives rows { h, cells: [[first column, last column, value, style]] }, where a value is a text, a
// number, or { f, v }: a formula and what it comes to.
function layout(v, { payUrl, paid, bank, logo, cols, label, left: leftWidth, lines = wrap }, style, tight) {
  const d = v.data, inr = d.currency === 'INR', unit = inr ? '₹' : d.currency + ' ', open = !paid && !v.voided_at, rows = [{ h: SIDE - EDGE, cells: [] }], pad = tight ? 7 : 10;
  // Every edge that something lines up with is the side of a column: the bank details, the total, and the table's own columns.
  const table = [0, cols[0], cols[0] + cols[1], cols[0] + cols[1] + cols[2], FULL], edges = [...new Set([...table, label, FULL - SUMS].map(Math.round))].sort((a, b) => a - b).filter((x, i, all) => !i || x - all[i - 1] > 2);
  const near = (x) => edges.reduce((best, e, i) => Math.abs(e - x) < Math.abs(edges[best] - x) ? i : best, 0), end = edges.length - 2;
  const cell = (from, to, value, o) => [near(from), near(to) - 1, value, style(o)], letter = (x) => String.fromCharCode(65 + near(x));
  // Rupees are grouped as 1,23,456. A minus amount gets its own format, because Excel allows only two conditions. _0 is a little space at the right.
  const lakh = inr ? '[>=10000000]"₹"##\\,##\\,##\\,##0.00_0;[>=100000]"₹"##\\,##\\,##0.00_0;"₹"#,##0.00_0' : '"' + unit + '"#,##0.00_0';
  const minus = (n) => '"' + unit + '"#,##0.00_0;"−' + unit + '"' + (!inr || n < 1e5 ? '#,##0.00_0' : n < 1e7 ? '##\\,##\\,##0.00_0' : '##\\,##\\,##\\,##0.00_0');
  const red = { bold: 1, color: RED }, add = (h, ...cells) => rows.push({ h, cells }), at = () => rows.length + 1; // at: the number of the next row
  const text = (t, o = {}, h = 21) => lines(t, FULL, 14, o.bold).map((x) => ({ h, cells: [cell(0, FULL, x, { ...o, shrink: 1 })] }));

  // Top: logo, name and address on the left, number and date on the right. Each has its own heights, so a text can take several rows.
  const put = (list, y, h, t, o) => { list.push({ y, h, t, o }); return y + h; }, left = [], right = [];
  let y = logo ? logo.h + 10 : 0; for (const t of lines(d.company.name, leftWidth, 21, 1)) y = put(left, y, 31.5, t, { size: 21, bold: 1 });
  y += 2; for (const t of lines(d.company.details, leftWidth)) y = put(left, y, 21, t, {});
  let z = put(right, 0, 36, d.title || 'INVOICE', { size: 24, ...red }) + 2; z = put(right, z, 21, v.invoice_number, {}); z = put(right, z, 21, fmtDate(d.date), {});
  if (d.dueDate && !paid) z = put(right, z, 21, 'Due ' + fmtDate(d.dueDate), { bold: 1 });
  if (v.voided_at) z = put(right, z + 8, 24, 'CANCELLED', { size: 16, bold: 1, color: '#B42318' });
  else if (paid) { z = put(right, z + 8, 24, 'PAID', { size: 16, bold: 1, color: '#176B3A' }) + 2; z = put(right, z, 21, money(paid.amount, d.currency), {}); z = put(right, z, 21, 'on ' + fmtDate(paid.at), {}); }
  const cuts = [...new Set([0, Math.max(y, z), ...[...left, ...right].flatMap((t) => [t.y, t.y + t.h])].map(Math.round))].sort((a, b) => a - b), joined = [];
  cuts.slice(1).forEach((c, i) => add(c - cuts[i]));
  for (const [list, from, to, h] of [[left, 0, FULL - SUMS, 'left'], [right, FULL - SUMS, FULL, 'right']]) for (const t of list) {
    const a = cuts.indexOf(Math.round(t.y)), b = cuts.indexOf(Math.round(t.y + t.h)), c = cell(from, to, t.t, { ...t.o, h, shrink: 1 });
    rows[a + 1].cells.push(c); joined.push([c[0], a + 2, c[1], b + 1]);
  }
  add(22, cell(0, FULL, '', { bottom: '#000000', thick: 1 })); rows[rows.length - 1].cells[0].apart = 1; add(20);
  const contact = [d.billTo.details, d.billTo.phone, d.billTo.email].filter(Boolean).join('\n');
  rows.push(...text('Bill to', red)); add(2); rows.push(...text(v.client_name, { bold: 1 }), ...(contact ? text(contact) : [])); add(18);

  // From here on, blocks that the PDF keeps on one page.
  const th = () => ({ h: 39, cells: ['Description', 'Qty', 'Price', 'Amount'].map((t, c) => cell(table[c], table[c + 1], c ? t + '\u00a0\u00a0' : t, { bold: 1, color: '#FFFFFF', fill: DARK, ...(c ? { h: 'right' } : { indent: 1 }) })) });
  const D = letter(table[1]), E = letter(table[2]), F = letter(table[3]), blocks = [];
  // No quantity counts as 1. less: what comes off for the item's own discount.
  const sumUp = (less) => (n) => 'IF(' + E + n + '="","",ROUND(IF(' + D + n + '="",1,' + D + n + ')*' + E + n + less + ',2))';
  d.items.forEach((l, i) => {
    const full = Number(l.qty) * l.unitPrice, off = Math.round((full - l.amount) * 100) / 100, pct = l.discountPercent, width = cols[0] - 21;
    const less = !off ? '' : pct && Math.abs(Math.round(full * (100 - pct)) / 100 - l.amount) < 0.001 ? '*(1-' + Number(pct) + '%)' : '-' + off;
    const small = { size: 13, color: '#555555' }, source = (l.note || '').split('\n'), parts = [];
    while (source.length) parts.push(source.splice(0, source.length > 12 || parts.length ? 3 : 12).join('\n')); // as itemRows in document.js
    parts.forEach((note, k) => {
      const last = k === parts.length - 1, name = k ? [] : lines(l.description, width), under = [note, last && l.discount ? offText(l, d.currency) : ''].filter(Boolean).join('\n');
      // The name takes a row per line, with the numbers in the first one. Everything under it is one cell, to be changed as one text. Excel
      // spreads that cell's lines evenly over its height, so the height sets the PDF's line spacing. lift: where its first line starts.
      const lift = under && !k ? (note ? 7 : 4) : 0, one = name.length === 1, list = name.map((t, n) => {
        const top = !n, end = n === name.length - 1, o = { v: one ? 'center' : top ? 'bottom' : under || !end ? 'center' : 'top', h: 'right' };
        return { h: 21 + (top ? pad : 0) + (end ? under ? lift : pad + 1 : 0), cells: [cell(0, table[1], t, { indent: 1, v: o.v, shrink: 1 }), cell(table[1], table[2], top ? Number(l.qty) : '', { ...o, num: 'General_0' }),
          cell(table[2], table[3], top ? Number(l.unitPrice) || 0 : '', { ...o, num: lakh, shrink: 1 }), cell(table[3], FULL, top ? { f: sumUp(less), v: Number(l.amount) || 0 } : '', { ...o, num: lakh, shrink: 1 })] };
      });
      if (under) list.push({ h: lines(under, width, 13).length * 19.5 + (note ? 3 : 0) - lift + (last ? pad : 0) + 1, more: k, cells: [cell(0, table[1], { t: under, end: last }, { ...small, indent: 1, v: 'justify', wrap: 1 }), ...[1, 2, 3].map((c) => cell(table[c], table[c + 1] || FULL, '', {}))] });
      blocks.push({ table: 1, first: !i && !k, rows: list });
    });
    if (i === d.items.length - 1 && parts.length === 1) blocks[blocks.length - 1].last = 1;
  });

  // Empty rows for more items, folded under the last one, each under the one before it: the + at the left in Excel opens the next. Folded rows
  // don't print, so until then the sheet is the same as the PDF.
  const spare = (n) => ({ h: 22 + 2 * pad, fold: n, folds: n < SPARE, cells: [cell(0, table[1], '', { indent: 1, shrink: 1 }), cell(table[1], table[2], '', { h: 'right', num: 'General_0' }),
    cell(table[2], table[3], '', { h: 'right', num: lakh, shrink: 1 }), cell(table[3], FULL, { f: sumUp(''), v: '' }, { h: 'right', num: lakh, shrink: 1 })] });

  const from = FULL - SUMS, mid = edges.find((e) => e >= from + 90 && e < FULL - 60) || table[3], refs = [], sums = [], where = {};
  const sum = (key, k, n, num = lakh, o = {}, h = 31) => sums.push({ h, key, cells: [cell(from, mid, k, { indent: 1, shrink: 1, ...o }), cell(mid, FULL, n, { num, h: 'right', shrink: 1, ...o })] });
  const V = letter(mid), all = () => 'SUM(' + F + where.head + ':' + F + where.gap + ')', total = () => refs.length ? refs.map((k) => V + where[k]).join('+') : all(); // the gap row counts too, so that a row added at the very end is in it
  if (d.discount || d.tax) {
    sum('sub', 'Subtotal', { f: all, v: d.subtotal }); refs.push('sub');
    if (d.discount) { sum('off', 'Discount', -d.discount, minus(d.discount)); refs.push('off'); }
    if (d.tax) { const before = [...refs]; sum('tax', (d.taxLabel || 'GST') + ' ' + d.taxRate + '%', { f: () => 'ROUND((' + before.map((k) => V + where[k]).join('+') + ')*' + Number(d.taxRate) + '%,2)', v: d.tax }); refs.push('tax'); }
  }
  sum('total', 'Total', { f: total, v: d.total }, lakh, { size: 17, bold: 1, color: '#FFFFFF', fill: RED }, 47.5);
  blocks.push({ lead: 14, sums: 1, rows: sums });

  let lead = tight ? 18 : 28; const below = (rows) => { blocks.push({ lead, rows }); lead = 18; };
  if (open && payUrl) below([...text('Pay by card or online', red), { h: 2, cells: [] }, ...text(payUrl, { color: RED }), ...(d.fee && d.fee.cover ? [] : text('A payment fee may be added. You see it before you pay.'))]);
  const account = open && bank ? bankRows(v, bank) : [];
  if (account.length) below([...text((payUrl ? 'Or pay' : 'Pay') + ' by bank transfer', red), { h: 4, cells: [] },
    ...account.flatMap(([k, t]) => { const all = lines(t, FULL - label - 22); return all.map((x, i) => ({ h: 21 + (i ? 0 : 1) + (i === all.length - 1 ? 1 : 0), cells: [...(i ? [] : [cell(0, label, k, { shrink: 1 })]), cell(label, FULL, x, { shrink: 1 })] })); }), { h: 10, cells: [] }, ...text(transferText(v))]);
  for (const [t, s] of [['Payment details', open ? d.payment : ''], ['Notes', d.notes], ['Terms', d.terms]]) if (s) below([...text(t, red), { h: 2, cells: [] }, ...text(s)]);
  if (!v.voided_at) blocks.push({ lead: tight ? 18 : 28, rows: text('Thank you for booking with us.', { bold: 1 }) });

  // Put them on pages, by the PDF's rules: TOP and BOTTOM are kept free, and the headings are there again where the table goes on.
  const newPage = () => { // starts with the PDF's small header
    breaks.push(rows.length); add(34 - EDGE); add(17, cell(0, FULL - SUMS, d.company.name, { size: 12, shrink: 1 }), cell(FULL - SUMS, FULL, v.invoice_number, { size: 12, h: 'right', shrink: 1 }));
    add(8, cell(0, FULL, '', { bottom: GREY })); rows[rows.length - 1].cells[0].apart = 1; add(TOP - 59); y = TOP;
  };
  const height = (list) => list.reduce((s, r) => s + r.h, 0), breaks = [], parts = []; y = EDGE + height(rows); let part = null;
  blocks.forEach((b, i) => {
    let h = height(b.rows) + (b.first ? 39 : 0); const gap = b.lead || 0;
    if (b.last) h += blocks[i + 1].lead + height(blocks[i + 1].rows); // the last item stays with the total
    if (y + gap + h > PAGE - BOTTOM && y > TOP && h < PAGE - TOP - BOTTOM) {
      if (b.sums) where.gap = at();
      newPage(); if (b.table && !b.first) { rows.push(th()); y += 39.1; } part = null;
    } else if (gap) { if (b.sums) where.gap = at(); add(gap); y += gap; }
    if (b.first) { where.head = at(); rows.push(th()); y += 39; }
    if (b.table) { if (!part) parts.push(part = [at(), 0]); }
    for (const r of b.rows) {
      if (r.key) where[r.key] = at();
      const above = rows[rows.length - 1]; y += r.h;
      // The rest of a long note goes on in the same cell, up to a new page or the highest row that Excel allows (409 points).
      if (r.more && part[0] < at() && above.h + r.h < 540) { above.h += r.h; const a = above.cells[0][2], m = r.cells[0][2]; a.t += '\n' + m.t; a.end = m.end; } else rows.push(r);
      // Terms longer than a page go on over the next ones.
      if (b !== blocks[i] || height(b.rows) < PAGE - TOP - BOTTOM) continue;
      if (y + 21 > PAGE - BOTTOM) newPage();
    }
    if (b.table) part[1] = rows.length;
    if (b.table && !blocks[i + 1].table) { rows[rows.length - 1].folds = 1; for (let n = 1; n <= SPARE; n++) rows.push(spare(n)); part[1] = rows.length; }
  });
  rows.forEach((r, i) => { for (const c of r.cells) if (c[2] && c[2].f) c[2] = { f: c[2].f(i + 1), v: c[2].v }; });
  // Whole points, which Excel on a Mac rounds to, without the rounding adding up.
  let sumH = 0, done = 0; for (const r of rows) { if (r.fold) { r.pt = Math.round(r.h * 0.75); continue; } sumH += r.h * 0.75; r.pt = Math.round(sumH) - done; done += r.pt; }
  return { rows, breaks, joined, parts, widths: edges.slice(1).map((e, i) => e - edges[i]), price: E, last: end };
}

export function invoicePage(v, opts, style) {
  const logo = picture(opts.logo), o = { cols: [420, 60, 100, 110], label: 181, left: 540, ...opts, logo }, normal = layout(v, o, style), tight = normal.breaks.length ? layout(v, o, style, 1) : normal; // slightly closer rows, if that saves a page
  return { ...(tight.breaks.length < normal.breaks.length ? tight : normal), logo };
}
