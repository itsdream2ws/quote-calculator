// The invoice as a page: PDF or PNG.
import { esc, br, money, fmtDate, isLogo } from './shared.js?v=14';
import { toPaise } from '../supabase/functions/invoice-pay/fees.js?v=14';

function html(v, { logo, payUrl, paid, bank }) {
  const d = v.data, m = (n) => money(toPaise(n), d.currency), block = (t, s) => s ? '<div class="d-block keep"><b>' + t + '</b><p>' + br(s) + '</p></div>' : '';
  const sum = (k, val, c) => '<tr class="' + (c || '') + '"><td>' + k + '</td><td>' + val + '</td></tr>';
  const open = !paid && !v.voided_at;
  const rows = open && bank ? [['Account name', bank.bankHolder], ['Bank', bank.bankName], ['Account number', bank.bankAccount], ['IFSC (from India)', bank.bankIfsc], ['SWIFT/BIC (from abroad)', bank.bankSwift], ['Reference', v.invoice_number]].filter((r) => r[1]) : [];
  const contact = [d.billTo.details, d.billTo.phone, d.billTo.email].filter(Boolean).join('\n');
  return '<div class="d-top"><div>' + (isLogo(logo) ? '<img src="' + logo + '" alt="">' : '') + '<h1>' + esc(d.company.name) + '</h1><p>' + br(d.company.details) + '</p></div>' +
    '<div class="d-meta"><h2>' + esc(d.title || 'INVOICE') + '</h2><p>' + esc(v.invoice_number) + '<br>' + esc(fmtDate(d.date)) + (d.dueDate ? '<br><b>Due ' + esc(fmtDate(d.dueDate)) + '</b>' : '') + '</p>' + (v.voided_at ? '<strong>CANCELLED</strong>' : paid ? '<strong class="ok">PAID</strong>' : '') + '</div></div>' +
    '<div class="d-block"><b>Bill to</b><p><strong>' + esc(v.client_name) + '</strong>' + (contact ? '<br>' + br(contact) : '') + '</p></div>' +
    '<table class="d-items"><thead><tr><th>Description</th><th>Qty</th><th>Price</th><th>Amount</th></tr></thead><tbody>' +
    d.items.map((l) => '<tr class="keep"><td>' + br(l.description) + '</td><td>' + esc(l.qty) + '</td><td>' + m(l.unitPrice) + '</td><td>' + m(l.amount) + '</td></tr>').join('') + '</tbody></table>' +
    '<table class="d-sums keep">' + (d.discount || d.tax ? sum('Subtotal', m(d.subtotal)) : '') + (d.discount ? sum('Discount', '−' + m(d.discount)) : '') +
    (d.tax ? sum(esc(d.taxLabel || 'GST') + ' ' + esc(d.taxRate) + '%', m(d.tax)) : '') + sum('Total', m(d.total), 'grand') + '</table>' +
    (open && payUrl ? '<div class="d-block keep"><b>Pay by card or online</b><p><a data-pay>' + esc(payUrl) + '</a>' + (d.fee && d.fee.cover ? '' : '<br>A payment fee may be added. You see it before you pay.') + '</p></div>' : '') +
    (rows.length ? '<div class="d-block keep"><b>' + (payUrl ? 'Or pay' : 'Pay') + ' by bank transfer</b><p>Please send the total to the account below.</p><table class="d-bank">' + rows.map((r) => '<tr><td>' + r[0] + '</td><td data-copy>' + esc(r[1]) + '</td></tr>').join('') + '</table><p>Use ' + esc(v.invoice_number) + ' as the payment reference. After you pay, please send a screenshot of your transfer confirmation as a reply to our email.</p></div>' : '') +
    block('Payment details', d.payment) + block('Notes', d.notes) + block('Terms', d.terms);
}

// The two PDF libraries are big, so they load after the first screen is up (app.js), or when first needed.
const LIBS = { html2canvas: '../vendor/html2canvas.min.js', jspdf: '../vendor/jspdf.umd.min.js' }, loading = {};
const load = (name) => window[name] ? null : loading[name] || (loading[name] = new Promise((done, no) => {
  const s = document.createElement('script'); s.src = LIBS[name]; s.onload = done;
  s.onerror = () => { s.remove(); delete loading[name]; no(new Error('No connection. Check the internet and try again.')); };
  document.head.append(s);
}));
export const loadPdf = () => Promise.all(Object.keys(LIBS).map(load));

// Returns the finished file.
export async function makeInvoice(v, kind, opts) {
  await loadPdf();
  const el = document.createElement('div');
  el.className = 'doc'; el.innerHTML = html(v, opts);
  document.body.appendChild(el);
  try {
    await Promise.all([...el.querySelectorAll('img')].map((i) => i.decode().catch(() => {})));
    const W = el.offsetWidth, pageH = W * 297 / 210, margin = 40, top = () => el.getBoundingClientRect().top;
    if (kind === 'pdf') { // push a row that would be cut in half onto the next page
      for (const k of el.querySelectorAll('.keep')) {
        const r = k.getBoundingClientRect(), y = r.top - top(), page = Math.floor(y / pageH);
        if (y + r.height > (page + 1) * pageH - margin && r.height < pageH - 2 * margin) {
          const gap = (page + 1) * pageH + margin - y;
          if (k.tagName === 'TR') { const s = document.createElement('tr'); s.innerHTML = '<td colspan="4" style="border:0;padding:0;height:' + gap + 'px"></td>'; k.before(s); } else k.style.marginTop = gap + (parseFloat(getComputedStyle(k).marginTop) || 0) + 'px';
        }
      }
    }
    const link = el.querySelector('[data-pay]'), lr = link && link.getBoundingClientRect(), ly = link && lr.top - top(), lx = link && lr.left - el.getBoundingClientRect().left;
    const copy = [...el.querySelectorAll('[data-copy]')].map((c) => { const r = c.getBoundingClientRect(), b = el.getBoundingClientRect(); return { text: c.textContent, x: r.left - b.left, y: r.top - b.top, h: r.height }; });
    const canvas = await window.html2canvas(el, { scale: 2, backgroundColor: '#ffffff', logging: false });
    const name = (v.invoice_number + '_' + v.client_name).replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 60);
    let blob;
    if (kind === 'png') blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
    else {
      const pdf = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' }), mm = 210 / W, slice = Math.floor(canvas.width * 297 / 210);
      const pages = Math.max(1, Math.ceil((canvas.height - 2) / slice));
      for (let i = 0; i < pages; i++) {
        const c = document.createElement('canvas'), h = Math.min(slice, canvas.height - i * slice); c.width = canvas.width; c.height = h;
        c.getContext('2d').drawImage(canvas, 0, -i * slice);
        if (i) pdf.addPage();
        pdf.addImage(c.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, 210, h * 210 / canvas.width);
      }
      if (link) { const p = Math.floor(ly / pageH); pdf.setPage(p + 1); pdf.link(lx * mm, (ly - p * pageH) * mm, lr.width * mm, lr.height * mm, { url: opts.payUrl }); }
      // The page is a picture, so lay invisible text over the bank details: the client can then copy the numbers.
      for (const c of copy) { const p = Math.floor(c.y / pageH); pdf.setPage(p + 1); pdf.setFontSize(10); pdf.text(c.text, c.x * mm, (c.y + c.h * 0.7 - p * pageH) * mm, { renderingMode: 'invisible' }); }
      blob = pdf.output('blob');
    }
    return new File([blob], name + '.' + kind, { type: blob.type });
  } finally { el.remove(); }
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
