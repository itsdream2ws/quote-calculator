// The invoice as a page: PDF or PNG.
import { esc, br, money, fmtDate, isLogo } from './shared.js?v=44';
import { toPaise } from '../supabase/functions/invoice-pay/fees.js?v=44';

// Under an item that has its own discount. The item's amount already has it taken off.
export const offText = (l, currency) => 'Discount' + (l.discountPercent ? ' ' + l.discountPercent + '%' : '') + ': −' + money(toPaise(l.discount), currency);

// Also used by the Excel invoice.
export const bankRows = (v, bank) => [['Account name', bank.bankHolder], ['Bank', bank.bankName], ['Account number', bank.bankAccount], ['IFSC (from India)', bank.bankIfsc], ['SWIFT/BIC (from abroad)', bank.bankSwift], ['Reference', v.invoice_number]].filter((r) => r[1]);
export const transferText = (v) => 'Please add ' + v.invoice_number + ' as the reference so we know it\'s from you. Once you\'ve made the transfer, ' + (v.data.billTo.email ? 'just reply to our email with a screenshot' : 'please send us a screenshot') + '.';

// A long note is several rows, a few lines each, so that it can continue on the next page.
function itemRows(l, even, currency) {
  const m = (n) => money(toPaise(n), currency), lines = (l.note || '').split('\n'), parts = [];
  while (lines.length) parts.push(lines.splice(0, lines.length > 12 || parts.length ? 3 : 12).join('\n'));
  return parts.map((note, i) => '<tr class="keep' + (even ? ' even' : '') + (i ? ' more' : '') + (i < parts.length - 1 ? ' on' : '') + '"><td>' + (i ? '' : br(l.description)) +
    (note ? '<div class="d-off d-note">' + br(note) + '</div>' : '') + (l.discount && i === parts.length - 1 ? '<div class="d-off">' + esc(offText(l, currency)) + '</div>' : '') + '</td>' +
    (i ? '<td></td><td></td><td></td>' : '<td>' + esc(l.qty) + '</td><td>' + m(l.unitPrice) + '</td><td>' + m(l.amount) + '</td>') + '</tr>').join('');
}

function html(v, { logo, payUrl, paid, bank }) {
  const d = v.data, m = (n) => money(toPaise(n), d.currency), block = (t, s) => s ? '<div class="d-block keep"><b>' + t + '</b><p>' + br(s) + '</p></div>' : '';
  const sum = (k, val, c) => '<tr class="' + (c || '') + '"><td>' + k + '</td><td>' + val + '</td></tr>';
  const open = !paid && !v.voided_at;
  const rows = open && bank ? bankRows(v, bank) : [];
  const contact = [d.billTo.details, d.billTo.phone, d.billTo.email].filter(Boolean).join('\n');
  return '<div class="d-top"><div>' + (isLogo(logo) ? '<img src="' + logo + '" alt="">' : '') + '<h1>' + esc(d.company.name) + '</h1><p>' + br(d.company.details) + '</p></div>' +
    '<div class="d-meta"><h2>' + esc(d.title || 'INVOICE') + '</h2><p>' + esc(v.invoice_number) + '<br>' + esc(fmtDate(d.date)) + (d.dueDate && !paid ? '<br><b>Due ' + esc(fmtDate(d.dueDate)) + '</b>' : '') + '</p>' + (v.voided_at ? '<strong>CANCELLED</strong>' : paid ? '<strong class="ok">PAID</strong><p>' + money(paid.amount, d.currency) + '<br>on ' + esc(fmtDate(paid.at)) + '</p>' : '') + '</div></div>' +
    '<div class="d-block"><b>Bill to</b><p><strong>' + esc(v.client_name) + '</strong>' + (contact ? '<br>' + br(contact) : '') + '</p></div>' +
    '<table class="d-items"><thead><tr><th>Description</th><th>Qty</th><th>Price</th><th>Amount</th></tr></thead><tbody>' +
    d.items.map((l, i) => itemRows(l, i % 2, d.currency)).join('') + '</tbody></table>' +
    '<table class="d-sums keep">' + (d.discount || d.tax ? sum('Subtotal', m(d.subtotal)) : '') + (d.discount ? sum('Discount', '−' + m(d.discount)) : '') +
    (d.tax ? sum(esc(d.taxLabel || 'GST') + ' ' + esc(d.taxRate) + '%', m(d.tax)) : '') + sum('Total', m(d.total), 'grand') + '</table>' +
    (open && payUrl ? '<div class="d-block keep"><b>Pay by card or online</b><p><a data-pay>' + esc(payUrl) + '</a>' + (d.fee && d.fee.cover ? '' : '<br>A payment fee may be added. You see it before you pay.') + '</p></div>' : '') +
    (rows.length ? '<div class="d-block keep"><b>' + (payUrl ? 'Or pay' : 'Pay') + ' by bank transfer</b><table class="d-bank">' + rows.map((r) => '<tr><td>' + r[0] + '</td><td>' + esc(r[1]) + '</td></tr>').join('') + '</table><p class="d-after">' + esc(transferText(v)) + '</p></div>' : '') +
    (open ? block('Payment details', d.payment) : '') + block('Notes', d.notes) + block('Terms', d.terms) +
    (v.voided_at ? '' : '<p class="d-end keep">Thank you for booking with us.</p>');
}

// The PDF library and the invoice's font are big, so they load after the first screen is up (app.js), or when first needed.
const V = new URL(import.meta.url).search;
let ready = null;
export const loadPdf = () => ready || (ready = (async () => {
  const script = new Promise((done, no) => { const s = document.createElement('script'); s.src = '../vendor/jspdf.umd.min.js'; s.onload = done; s.onerror = no; document.head.append(s); });
  const fonts = await Promise.all([['regular', 400], ['bold', 700]].map(async ([name, weight]) => {
    const r = await fetch('../vendor/invoice-' + name + '.ttf' + V); if (!r.ok) throw new Error('font');
    const bytes = await r.arrayBuffer(), face = new FontFace('Invoice', bytes, { weight: String(weight) });
    document.fonts.add(await face.load());
    let text = ''; const b = new Uint8Array(bytes); for (let i = 0; i < b.length; i += 8192) text += String.fromCharCode(...b.subarray(i, i + 8192));
    return { name, weight, text };
  }));
  await script; return fonts;
})().catch(() => { ready = null; throw new Error('No connection. Check the internet and try again.'); }));

const FAMILY = 'Invoice, system-ui, sans-serif'; // the others only for letters the invoice font doesn't have
export const TOP = 84, BOTTOM = 76;                     // space kept free on each page for the small header (from page 2) and footer

// Reads the laid-out page as a list of things to draw: boxes, pictures and lines of text, in page pixels.
function read(el) {
  const base = el.getBoundingClientRect(), out = [], pen = document.createElement('canvas').getContext('2d');
  const place = (r) => ({ x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height });
  for (const e of el.querySelectorAll('*')) {
    const s = getComputedStyle(e), r = place(e.getBoundingClientRect());
    if (s.backgroundColor !== 'rgba(0, 0, 0, 0)' && s.backgroundColor !== 'transparent') out.push({ kind: 'box', ...r, color: s.backgroundColor });
    for (const side of ['Left', 'Right', 'Top', 'Bottom']) {
      const line = parseFloat(s['border' + side + 'Width']), flat = side === 'Top' || side === 'Bottom';
      if (line && s['border' + side + 'Style'] !== 'none' && s['border' + side + 'Color'] !== 'rgba(0, 0, 0, 0)') out.push({ kind: 'box', x: side === 'Right' ? r.x + r.w - line : r.x, y: side === 'Bottom' ? r.y + r.h - line : r.y, w: flat ? r.w : line, h: flat ? line : r.h, color: s['border' + side + 'Color'] });
    }
    if (e.tagName === 'IMG' && e.naturalWidth && r.w) out.push({ kind: 'image', ...r, img: e });
  }
  // Cells side by side in one colour become one box, or a hairline can show between them.
  for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) {
    const p = out[i], q = out[j];
    if (p.kind === 'box' && q.kind === 'box' && p.color === q.color && Math.abs(p.y - q.y) < 0.1 && Math.abs(p.h - q.h) < 0.1 && Math.abs(p.x + p.w - q.x) < 0.1) { p.w = q.x + q.w - p.x; out.splice(j--, 1); }
  }
  const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), range = document.createRange();
  while (texts.nextNode()) {
    const node = texts.currentNode, s = getComputedStyle(node.parentElement), size = parseFloat(s.fontSize), weight = Number(s.fontWeight) >= 600 ? 700 : 400, right = /right|end/.test(s.textAlign);
    pen.font = weight + ' ' + size + 'px ' + FAMILY;
    const lines = []; let at = 0;
    for (const ch of node.data) { // where the browser put each letter tells where its lines break
      range.setStart(node, at); range.setEnd(node, at += ch.length);
      const r = range.getBoundingClientRect(), last = lines[lines.length - 1];
      if (!r.width && !last && /\s/.test(ch)) continue; // Safari gives the first half of some Indian letters no width
      const p = place(r);
      if (last && (!r.width || Math.abs(p.y - last.y) < size / 2)) { last.text += ch; if (r.width) { const end = Math.max(last.x + last.w, p.x + p.w); last.x = Math.min(last.x, p.x); last.w = end - last.x; } }
      else lines.push({ kind: 'text', ...p, text: ch, size, weight, right, color: s.color });
    }
    const m = pen.measureText('x'), up = m.fontBoundingBoxAscent / (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent);
    for (const l of lines) { l.text = l.text.replace(/\s+/g, ' ').trimEnd(); if (l.text) out.push({ ...l, base: l.y + l.h * up }); }
  }
  return out;
}

// Where something has to start instead, if at y it would reach into the space kept free at the top or bottom of a page.
function nextStart(y, h, pageH) {
  const page = Math.floor(y / pageH);
  return y + h > (page + 1) * pageH - BOTTOM ? (page + 1) * pageH + TOP : page && y < page * pageH + TOP - 1 ? page * pageH + TOP : 0;
}

// Moves each row or block that would be cut by the end of a page to the next page.
function paginate(el, pageH) {
  const at = (k) => k.getBoundingClientRect().top - el.getBoundingClientRect().top;
  for (const k of el.querySelectorAll('.keep')) {
    const last = k.matches('.d-items tr:last-child:not(.more)') && el.querySelector('.d-sums'); // the last item stays with the total
    const y = at(k), h = last ? at(last) + last.offsetHeight - y : k.offsetHeight, to = h < pageH - TOP - BOTTOM && nextStart(y, h, pageH);
    if (!to) continue;
    if (k.tagName === 'TR' && k.previousElementSibling) { // the column headings again, at the top of the new page
      const s = document.createElement('tr'); s.innerHTML = '<td colspan="4" style="border:0;padding:0;height:' + (to - y) + 'px"></td>';
      k.previousElementSibling.classList.add('cut'); k.before(s, k.closest('table').tHead.rows[0].cloneNode(true)); continue;
    }
    const box = k.tagName === 'TR' ? k.closest('table') : k, goal = box === k ? to : to - y + at(box); // no headings alone at the bottom of a page
    for (let i = 0; i < 2; i++) box.style.marginTop = (parseFloat(getComputedStyle(box).marginTop) || 0) + goal - at(box) + 'px'; // twice, as the first bit of a margin can disappear into the one above it
  }
}

// The small header from page 2 on, and the page number on every page.
function pageMarks(items, W, pageH, v) {
  const pages = Math.floor((Math.max(...items.map((i) => i.y + i.h)) - 1) / pageH) + 1, pen = document.createElement('canvas').getContext('2d'), side = 52;
  const text = (t, base, right) => { pen.font = '400 12px ' + FAMILY; const w = pen.measureText(t).width; items.push({ kind: 'text', text: t, x: right ? W - side - w : side, y: base - 12, w, h: 16, base, size: 12, weight: 400, right, color: 'rgb(0, 0, 0)' }); };
  const line = (y) => items.push({ kind: 'box', x: side, y, w: W - 2 * side, h: 1, color: 'rgb(201, 207, 206)' });
  for (let n = 0; n < pages; n++) {
    if (n) { text(v.data.company.name, n * pageH + 46); text(v.invoice_number, n * pageH + 46, true); line(n * pageH + 58); }
    line((n + 1) * pageH - 54); text('Page ' + (n + 1) + ' of ' + pages, (n + 1) * pageH - 34, true);
  }
}

// A row or a block that is longer than a page is split between two of its lines.
function splitLong(items, pageH) {
  const moves = []; let shift = 0;
  for (const l of items.filter((i) => i.kind === 'text').sort((a, b) => a.y - b.y)) {
    const y = l.y + shift, to = nextStart(y, l.h - 1, pageH);
    if (to) { shift += to - y; moves.push({ from: l.y - 1, shift }); }
  }
  // A side line or a shaded background that runs past such a break is cut there, so it continues on the next page.
  for (const m of moves) for (const i of [...items]) if (i.kind === 'box' && i.y < m.from && i.y + i.h > m.from + 1) { items.splice(items.indexOf(i) + 1, 0, { ...i, y: m.from, h: i.y + i.h - m.from }); i.h = m.from - i.y; }
  if (moves.length) for (const i of items) { const m = moves.filter((k) => k.from <= i.y).pop(); if (m) { i.y += m.shift; if (i.base) i.base += m.shift; } }
}

function drawPicture(items, W, H) {
  const c = document.createElement('canvas'), scale = Math.min(3, Math.sqrt(16e6 / (W * H))); // iPhones can't make bigger pictures
  c.width = Math.round(W * scale); c.height = Math.round(H * scale);
  const p = c.getContext('2d'); p.scale(scale, scale); p.fillStyle = '#fff'; p.fillRect(0, 0, W, H); p.imageSmoothingQuality = 'high';
  for (const i of items) {
    p.fillStyle = i.color || '#000';
    if (i.kind === 'box') p.fillRect(i.x, i.y, i.w, i.h);
    else if (i.kind === 'image') p.drawImage(i.img, i.x, i.y, i.w, i.h);
    else writeLine(p, i, i.x, i.base);
  }
  return new Promise((r) => c.toBlob(r, 'image/png'));
}
function writeLine(p, i, x, y) {
  p.font = i.weight + ' ' + i.size + 'px ' + FAMILY; if ('fontKerning' in p) p.fontKerning = 'none';
  p.fillStyle = i.color; p.fillText(i.text, i.right ? x + i.w - p.measureText(i.text).width : x, y); // by its right edge, as browsers round letter widths differently
}

function drawPdf(items, fonts, W, pageH, { title, payUrl }) {
  const pdf = new window.jspdf.jsPDF({ unit: 'px', hotfixes: ['px_scaling'], format: [W, pageH], compress: true, putOnlyUsedFonts: true });
  for (const f of fonts) { pdf.addFileToVFS(f.name + '.ttf', f.text); pdf.addFont(f.name + '.ttf', 'Invoice' + f.weight, 'normal'); }
  pdf.setProperties({ title });
  const pages = Math.floor((Math.max(...items.map((i) => i.y + i.h)) - 1) / pageH) + 1;
  for (let n = 1; n < pages; n++) pdf.addPage([W, pageH]);
  const rgb = (c) => c.match(/[\d.]+/g).slice(0, 3).map(Number);
  for (const i of items) {
    const n = Math.max(0, Math.floor((i.y + 0.5) / pageH)), y = i.y - n * pageH;
    pdf.setPage(n + 1);
    if (i.kind === 'box') { pdf.setFillColor(...rgb(i.color)); pdf.rect(i.x, y, i.w, i.h, 'F'); continue; }
    if (i.kind === 'image') { pdf.addImage(picture(i.img.naturalWidth, i.img.naturalHeight, (p, w, h) => { p.fillStyle = '#fff'; p.fillRect(0, 0, w, h); p.drawImage(i.img, 0, 0, w, h); }, 1200), 'PNG', i.x, y, i.w, i.h, undefined, 'FAST'); continue; }
    pdf.setFont('Invoice' + i.weight, 'normal');
    const known = pdf.internal.getFont().metadata;
    if ([...i.text].every((ch) => known.characterToGlyph(ch.codePointAt(0)) > 0)) {
      pdf.setFontSize(i.size * 0.75); pdf.setTextColor(...rgb(i.color)); pdf.text(i.text, i.right ? i.x + i.w - pdf.getTextWidth(i.text) : i.x, i.base - n * pageH);
    } else { // a language the font doesn't have, such as Hindi or Malayalam: the device draws this one line as a sharp picture
      const pad = 4, w = i.w + 2 * pad, h = i.h + 2 * pad;
      pdf.addImage(picture(w * 5, h * 5, (p) => { p.scale(5, 5); writeLine(p, i, pad, i.base - i.y + pad); }), 'PNG', i.x - pad, y - pad, w, h, undefined, 'FAST');
    }
    if (i.pay) pdf.link(i.x, y, i.w, i.h, { url: payUrl });
  }
  return pdf.output('blob');
}
function picture(w, h, draw, most = Infinity) {
  const c = document.createElement('canvas'), k = Math.min(1, most / w); c.width = Math.ceil(w * k); c.height = Math.ceil(h * k);
  draw(c.getContext('2d'), c.width, c.height); return c.toDataURL('image/png');
}

export const fileName = (v, kind) => (v.invoice_number + '_' + v.client_name).replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '_').slice(0, 60) + '.' + kind;

// Returns the finished file. The browser lays the page out; then the same drawing becomes a PDF with real text, or a picture.
export async function makeInvoice(v, kind, opts) {
  const fonts = await loadPdf();
  const el = document.createElement('div');
  el.className = 'doc'; el.innerHTML = html(v, opts);
  document.body.appendChild(el);
  try {
    await Promise.all([...el.querySelectorAll('img')].map((i) => i.decode().catch(() => {})));
    const W = el.offsetWidth, pageH = W * 297 / 210, top = () => el.getBoundingClientRect().top;
    if (kind === 'pdf') {
      const plain = el.innerHTML, pages = () => { paginate(el, pageH); const all = [...el.querySelectorAll('.keep')].pop() || el.lastElementChild; return Math.ceil((all.getBoundingClientRect().bottom - top()) / pageH); };
      const normal = pages();
      if (normal > 1) { // slightly closer rows, if that saves a page
        el.innerHTML = plain; el.classList.add('tight');
        if (pages() >= normal) { el.classList.remove('tight'); el.innerHTML = plain; pages(); }
      }
    }
    const items = read(el), link = el.querySelector('[data-pay]');
    if (link) { const top = link.getBoundingClientRect().top - el.getBoundingClientRect().top, h = link.getBoundingClientRect().height; for (const i of items) i.pay = i.kind === 'text' && i.y >= top - 2 && i.y < top + h && opts.payUrl.includes(i.text); }
    if (kind === 'pdf') { splitLong(items, pageH); pageMarks(items, W, pageH, v); }
    const blob = kind === 'png' ? await drawPicture(items, W, el.offsetHeight) : drawPdf(items, fonts, W, pageH, { title: 'Invoice ' + v.invoice_number, payUrl: opts.payUrl });
    return new File([blob], fileName(v, kind), { type: blob.type });
  } finally { el.remove(); }
}

// What the Excel invoice copies from the PDF's layout: the widths of the table's columns, and where each text breaks into lines.
export async function measure(v, opts) {
  await loadPdf();
  const el = document.createElement('div'); el.className = 'doc'; el.innerHTML = html(v, opts); document.body.appendChild(el);
  const width = (q) => { const e = el.querySelector(q); return e ? e.getBoundingClientRect().width : 0; };
  const found = { cols: [1, 2, 3, 4].map((n) => width('.d-items th:nth-child(' + n + ')')), label: width('.d-bank td') || 181, left: 660 - width('.d-meta') }; el.remove();
  const lines = (text, room, size = 14, bold) => {
    const box = document.createElement('div'), range = document.createRange(), out = [];
    box.className = 'doc'; box.style.cssText = 'padding:0;min-height:0;overflow-wrap:anywhere;width:' + room + 'px;font-size:' + size + 'px;font-weight:' + (bold ? 700 : 400); document.body.appendChild(box);
    for (const para of String(text || '').split('\n')) {
      box.textContent = para; let line = '', y = null;
      for (let i = 0; i < para.length; i++) {
        range.setStart(box.firstChild, i); range.setEnd(box.firstChild, i + 1); const r = range.getClientRects()[0];
        if (r && r.width && y !== null && r.top > y + 3) { out.push(line.trimEnd()); line = ''; }
        if (r && r.width) y = r.top;
        line += para[i];
      }
      out.push(line.trimEnd());
    }
    box.remove(); return out;
  };
  return { ...found, lines };
}

export const canShare = (file) => matchMedia('(pointer: coarse)').matches && !!navigator.canShare && navigator.canShare({ files: [file] });
export function download(file) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
// On a phone this opens the share sheet, otherwise it downloads.
export async function deliver(file, extra) {
  if (canShare(file)) {
    try { await navigator.share({ files: [file], ...extra }); return true; } catch (err) { if (err.name === 'AbortError') return false; }
  }
  download(file); return true;
}
