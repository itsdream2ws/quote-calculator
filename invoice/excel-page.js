// The invoice as an Excel sheet that looks like the PDF and prints on A4. Excel has no "keep these together", no line spacing, and doesn't
// make merged cells taller by itself, so every line of text is a row of its own and the page breaks are placed here.
import { money, fmtDate, isLogo } from './shared.js?v=41';
import { offText, bankRows, transferText } from './document.js?v=41';
import { toPaise } from '../supabase/functions/invoice-pay/fees.js?v=41';

// Columns A to F in pixels: A and B are the left half, C to F the right half (the width of the total). An item's text runs over A to C.
export const WIDTHS = [165, 165, 34, 50, 122, 124];
const HALF = 330, TEXT = 364, FULL = 660, LINE = 21, SMALL = 19.5; // the last two are the height of a line of text, also in pixels
const PAGE = 973, NEXT = 18; // what fits on a page, with a little to spare, and the extra space at the top from page 2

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
// style: gives the number of a cell style. A row is { h, cells: [[column, value, style, last column if merged]] }.
function blocks(v, { payUrl, paid, bank, logo }, style, pad) {
  const d = v.data, inr = d.currency === 'INR', unit = inr ? '₹' : d.currency + ' ', open = !paid && !v.voided_at, list = [];
  const grey = '#C9CFCE', red = '#9D1D20', dark = '#0F1F1F';
  // Rupees are grouped as 1,23,456. A minus amount gets its own format, because Excel allows only two conditions.
  const lakh = inr ? '[>=10000000]"₹"##\\,##\\,##\\,##0.00;[>=100000]"₹"##\\,##\\,##0.00;"₹"#,##0.00' : '"' + unit + '"#,##0.00';
  const inset = lakh.split(';').map((f) => f + '_0').join(';'); // space at the right, as an indent isn't shown for these everywhere
  const minus = (n) => '"' + unit + '"#,##0.00;"−' + unit + '"' + (!inr || n < 1e5 ? '#,##0.00' : n < 1e7 ? '##\\,##\\,##0.00' : '##\\,##\\,##\\,##0.00');
  const lines = (text, o = {}) => wrap(text, FULL).map((t) => ({ h: LINE, cells: [[0, t, style(o), 5]] }));
  // A long amount gets smaller letters, or Excel shows #### instead of it.
  const fit = (n, width, size = 14) => Math.floor(Math.min(size, size * (width - 20) / wide(money(toPaise(n), d.currency), size * (size > 14 ? 1.08 : 1))) * 2) / 2;

  // Top: logo, name and address on the left, number and date on the right.
  const right = [[d.title || 'INVOICE', { size: 24, bold: 1, color: red }, 36], [v.invoice_number, {}, LINE], [fmtDate(d.date), {}, LINE]], left = [];
  if (d.dueDate && !paid) right.push(['Due ' + fmtDate(d.dueDate), { bold: 1 }, LINE]);
  if (v.voided_at) right.push(['CANCELLED', { size: 16, bold: 1, color: '#B42318' }, 32]);
  else if (paid) right.push(['PAID', { size: 16, bold: 1, color: '#176B3A' }, 32], [money(paid.amount, d.currency), {}, LINE], ['on ' + fmtDate(paid.at), {}, LINE]);
  const top = [];
  if (logo) { let h = 0; while (h < logo.h + 10) { const r = right.shift(), x = r ? r[2] : logo.h + 10 - h; top.push({ h: x, cells: r ? [[2, r[0], style({ h: 'right', shrink: 1, ...r[1] }), 5]] : [] }); h += x; } }
  for (const l of wrap(d.company.name, HALF, 21 * 1.08)) left.push([l, { size: 21, bold: 1 }, 32]);
  for (const l of wrap(d.company.details, HALF)) left.push([l, {}, LINE]);
  while (left.length || right.length) {
    const a = left.shift(), b = right.shift();
    top.push({ h: Math.max(a ? a[2] : 0, b ? b[2] : 0), cells: [...(a ? [[0, a[0], style({ ...a[1] }), 1]] : []), ...(b ? [[2, b[0], style({ h: 'right', shrink: 1, ...b[1] }), 5]] : [])] });
  }
  top.push({ h: 20, cells: [[0, '', style({ bottom: '#000000', thick: 1 }), -5]] });
  list.push({ rows: top });
  const contact = [d.billTo.details, d.billTo.phone, d.billTo.email].filter(Boolean).join('\n');
  list.push({ lead: 20, rows: [...lines('Bill to', { bold: 1, color: red }), ...lines(v.client_name, { bold: 1 }), ...(contact ? lines(contact) : [])] });

  // The items. Up to 12 lines of a note stay with the item, and the rest can continue on the next page.
  const th = (c, t, h) => [c, t, style({ bold: 1, color: '#FFFFFF', fill: dark, h, indent: 1 }), c ? undefined : 2];
  const heading = { h: 39, cells: [th(0, 'Description'), th(3, 'Qty', 'right'), th(4, 'Price', 'right'), th(5, 'Amount', 'right')] };
  d.items.forEach((l, i) => {
    const o = { fill: i % 2 ? '#F4F5F4' : '', edge: grey, indent: 1 }, note = l.note ? wrap(l.note, TEXT - 8, 13) : [], name = wrap(l.description, TEXT - 8);
    if (l.discount) note.push(offText(l, d.currency));
    const text = [...name.map((t) => [t, LINE, {}]), ...note.map((t) => [t, SMALL, { size: 13, color: '#555555' }])];
    text.forEach(([t, h, look], k) => {
      const first = !k, last = k === text.length - 1, v = first ? (last ? 'center' : 'bottom') : last ? 'top' : 'center';
      const nums = [[l.qty, 'General'], [l.unitPrice, inset, fit(l.unitPrice, WIDTHS[4])], [l.amount, inset, fit(l.amount, WIDTHS[5])]];
      const cells = (bottom) => [[0, t, style({ ...o, ...look, v, bottom, left: 1 }), 2], ...nums.map(([n, num, size], c) => [3 + c, first ? Number(n) || 0 : '', style({ ...o, v, bottom, h: 'right', indent: c ? 0 : 1, right: c === 2, ...(first ? { num, size } : {}) })])];
      const row = { h: h + (first ? pad : 0) + (last ? pad : 0), cells: cells(last ? '#ECEEED' : ''), cut: cells(grey) }, part = k - name.length - 12;
      if (first || (part >= 0 && part % 3 === 0)) list.push({ rows: [row], table: 1, heading, start: first && !i, lead: first && !i ? 18 : 0 });
      else list[list.length - 1].rows.push(row);
    });
  });

  const sums = [], sum = (k, n, num = lakh) => sums.push({ h: 31, cells: [[2, k, style({ indent: 1 }), 3], [4, n, style({ num, h: 'right', indent: 1, size: fit(n, 246) }), 5]] });
  if (d.discount || d.tax) sum('Subtotal', d.subtotal);
  if (d.discount) sum('Discount', -d.discount, minus(d.discount));
  if (d.tax) sum((d.taxLabel || 'GST') + ' ' + d.taxRate + '%', d.tax);
  const grand = { size: 17, bold: 1, color: '#FFFFFF', fill: red, indent: 1 };
  sums.push({ h: 48, cells: [[2, 'Total', style(grand), 3], [4, d.total, style({ ...grand, num: lakh, h: 'right', size: fit(d.total, 246, 17) }), 5]] });
  const last = list[list.length - 1]; // the last item stays with the total
  const end = last.rows[last.rows.length - 1]; end.cells = end.cut;
  last.rows.push({ h: 14, cells: [] }, ...sums);

  const block = (title, text, lead = 18) => text && list.push({ lead, rows: [...lines(title, { bold: 1, color: red }), ...lines(text)] });
  let lead = 28;
  if (open && payUrl) { block('Pay by card or online', payUrl + (d.fee && d.fee.cover ? '' : '\nA payment fee may be added. You see it before you pay.'), lead); lead = 18; }
  const rows = open && bank ? bankRows(v, bank) : [];
  if (rows.length) {
    list.push({ lead, rows: [...lines((payUrl ? 'Or pay' : 'Pay') + ' by bank transfer', { bold: 1, color: red }), ...rows.flatMap(([k, t]) => wrap(t, FULL - 165).map((x, i) => ({ h: LINE + 2, cells: [...(i ? [] : [[0, k, style({})]]), [1, x, style({}), 5]] }))), { h: 8, cells: [] }, ...lines(transferText(v))] });
    lead = 18;
  }
  for (const [t, s] of [['Payment details', open ? d.payment : ''], ['Notes', d.notes], ['Terms', d.terms]]) if (s) {
    const all = lines(s);
    list.push({ lead, rows: [...lines(t, { bold: 1, color: red }), ...all.splice(0, 20)] }); lead = 18; // long terms can continue on the next page too
    while (all.length) list.push({ rows: all.splice(0, 5) });
  }
  if (!v.voided_at) list.push({ lead: 28, rows: lines('Thank you for booking with us.', { bold: 1 }) });
  return list;
}

// Puts the blocks on pages. Gives the rows, and after which row each page ends.
function pages(list) {
  const rows = [], breaks = []; let y = 0;
  for (const b of list) {
    const lead = b.lead || 0, h = b.rows.reduce((s, r) => s + r.h, 0) + (b.start ? b.heading.h : 0);
    if (y && y + lead + h > PAGE) {
      const end = rows[rows.length - 1]; if (end.cut) end.cells = end.cut; // close the table at the bottom of the page
      breaks.push(rows.length); rows.push({ h: NEXT, cells: [] }); y = NEXT;
      if (b.table) { rows.push(b.heading); y += b.heading.h; }
    } else { if (lead) rows.push({ h: lead, cells: [] }); if (b.start) rows.push(b.heading); y += lead + (b.start ? b.heading.h : 0); }
    for (const r of b.rows) { rows.push(r); y += r.h; }
  }
  return { rows, breaks };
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

export function invoicePage(v, opts, style) {
  const logo = picture(opts.logo), make = (pad) => pages(blocks(v, { ...opts, logo }, style, pad)), normal = make(10);
  const tight = normal.breaks.length ? make(7) : normal; // slightly closer rows, if that saves a page
  return { ...(tight.breaks.length < normal.breaks.length ? tight : normal), logo };
}
