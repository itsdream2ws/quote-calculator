// The invoice as a page: PDF or PNG. On a phone it opens the share sheet, otherwise it downloads.
import { esc, br, money, fmtDate, isLogo } from './shared.js';
import { toPaise } from '../supabase/functions/invoice-pay/fees.js';

function html(v, { logo, payUrl, paid }) {
  const d = v.data, m = (n) => money(toPaise(n), d.currency), block = (t, s) => s ? '<div class="d-block keep"><b>' + t + '</b><p>' + br(s) + '</p></div>' : '';
  const sum = (k, val, c) => '<tr class="' + (c || '') + '"><td>' + k + '</td><td>' + val + '</td></tr>';
  const contact = [d.billTo.details, d.billTo.phone, d.billTo.email].filter(Boolean).join('\n');
  return '<div class="d-top"><div>' + (isLogo(logo) ? '<img src="' + logo + '" alt="">' : '') + '<h1>' + esc(d.company.name) + '</h1><p>' + br(d.company.details) + '</p></div>' +
    '<div class="d-meta"><h2>' + esc(d.title || 'INVOICE') + '</h2><p>' + esc(v.invoice_number) + '<br>' + esc(fmtDate(d.date)) + '</p>' + (v.voided_at ? '<strong>CANCELLED</strong>' : paid ? '<strong class="ok">PAID</strong>' : '') + '</div></div>' +
    '<div class="d-block"><b>Bill to</b><p><strong>' + esc(v.client_name) + '</strong>' + (contact ? '<br>' + br(contact) : '') + '</p></div>' +
    '<table class="d-items"><thead><tr><th>Description</th><th>Qty</th><th>Price</th><th>Amount</th></tr></thead><tbody>' +
    d.items.map((l) => '<tr class="keep"><td>' + br(l.description) + '</td><td>' + esc(l.qty) + '</td><td>' + m(l.unitPrice) + '</td><td>' + m(l.amount) + '</td></tr>').join('') + '</tbody></table>' +
    '<table class="d-sums keep">' + (d.discount || d.tax ? sum('Subtotal', m(d.subtotal)) : '') + (d.discount ? sum('Discount', '−' + m(d.discount)) : '') +
    (d.tax ? sum(esc(d.taxLabel || 'GST') + ' ' + esc(d.taxRate) + '%', m(d.tax)) : '') + sum('Total', m(d.total), 'grand') +
    (paid && paid.fee_paise ? sum('Payment fee', money(paid.fee_paise)) + sum('Amount paid', money(paid.total_paise)) : '') + '</table>' +
    (payUrl ? '<div class="d-block keep"><b>Pay online</b><p><a data-pay>' + esc(payUrl) + '</a><br>UPI and debit cards have no added fee. For credit cards, net banking and wallets, a payment fee is shown before you pay.</p></div>' : '') +
    block('Bank details', d.payment) + block('Notes', d.notes) + block('Terms', d.terms);
}

export async function exportInvoice(v, kind, opts) {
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
      blob = pdf.output('blob');
    }
    const file = new File([blob], name + '.' + kind, { type: blob.type });
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return; } catch (err) { if (err.name === 'AbortError') return; }
    }
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  } finally { el.remove(); }
}
