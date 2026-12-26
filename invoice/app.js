// The invoice app: make an invoice, see what each way of paying costs, save, share, look back.
// Data lives in Supabase (tables invoices, agent_profiles, payment_methods, invoice_payments).
import { quote, toPaise, addedPercent, NO_FEE } from '../supabase/functions/invoice-pay/fees.js';
import { callServer, esc, money, fmtDate, isLogo } from './shared.js';
import { exportInvoice } from './document.js';

const $ = (id) => document.getElementById(id);
const cfg = window.QC_CONFIG;
const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, { auth: { storageKey: 'inv.auth', detectSessionInUrl: false } });
const DRAFT = 'inv.draft';

let user = null, invoices = [], payments = [], methods = [], profile = {}, server = null;
let draft = null, saving = false;

// ---------- small things ----------
const num = (v) => { const n = Number(String(v == null ? '' : v).trim()); return Number.isFinite(n) ? n : NaN; };
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const say = (id, text, kind) => { const m = $(id); m.textContent = text || ''; m.className = 'msg ' + (kind || ''); };
let toastTimer;
function toast(t) { $('toast').textContent = t; $('toast').classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('show'), 3500); }
function explain(err) {
  const m = (err && err.message) || String(err);
  if (/fetch|network|load failed/i.test(m)) return 'No connection. Check the internet and try again.';
  if (/jwt|permission denied|row-level/i.test(m)) return 'You have been logged out. Reload the page and log in again.';
  return m;
}
const ok = ({ data, error }) => { if (error) throw error; return data; };
const run = async (action, args) => {
  const { data } = await sb.auth.getSession();
  return callServer(action, args, data.session && data.session.access_token);
};
async function fetchAll(table, order) { // Supabase sends at most 1,000 rows at a time
  const out = [];
  for (;;) { const rows = ok(await sb.from(table).select('*').order(order).range(out.length, out.length + 999)); out.push(...rows); if (rows.length < 1000) return out; }
}

// ---------- sums (paise) ----------
const lineAmount = (l) => { const a = num(l.qty) * num(l.rate); return Number.isFinite(a) ? toPaise(a) : 0; };
function sums(d) {
  const subtotal = d.items.reduce((s, l) => s + lineAmount(l), 0);
  const discount = Math.max(0, toPaise(num(d.discount) || 0));
  const tax = Math.round((subtotal - discount) * (num(d.taxRate) || 0) / 100);
  return { subtotal, discount, tax, total: subtotal - discount + tax };
}

// ---------- invoice form ----------
const FIELDS = { fClient: 'client', fPhone: 'phone', fEmail: 'email', fDetails: 'details', fDate: 'date', fDiscount: 'discount', fTax: 'taxRate', fNotes: 'notes' };
const blankItem = () => ({ description: '', qty: '1', rate: '' });
const blank = () => ({ id: null, client: '', phone: '', email: '', details: '', date: today(), discount: '', taxRate: String((profile.gstin && profile.taxRate) || 0), notes: '', items: [blankItem()] });
const hasContent = (d) => !!(d.client || d.notes || d.items.some((l) => l.description || l.rate));
const keepDraft = () => { try { localStorage.setItem(DRAFT, JSON.stringify(draft)); } catch (e) { /* private window */ } };

function renderForm() {
  $('editTitle').textContent = draft.id ? 'Edit ' + draft.number : 'New invoice';
  $('saveBtn').textContent = draft.id ? 'Save changes' : 'Save invoice';
  for (const [id, f] of Object.entries(FIELDS)) $(id).value = draft[f] == null ? '' : draft[f];
  $('taxField').hidden = !profile.gstin;
  if (!profile.gstin) draft.taxRate = '0'; // only a GST registered business may charge GST
  renderItems(); renderSums(); clearErrors(); say('saveMsg', '');
}
function renderItems() {
  $('items').innerHTML = draft.items.map((l, i) => '<div class="item" data-i="' + i + '">' +
    '<label class="desc">Description<input data-f="description" value="' + esc(l.description) + '"></label>' +
    '<label>Qty<input data-f="qty" type="number" inputmode="decimal" min="0" step="any" value="' + esc(l.qty) + '"></label>' +
    '<label>Price (₹)<input data-f="rate" type="number" inputmode="decimal" min="0" step="0.01" value="' + esc(l.rate) + '"></label>' +
    '<output>' + money(lineAmount(l)) + '</output>' +
    '<button class="x" data-del aria-label="Remove item ' + (i + 1) + '"' + (draft.items.length === 1 ? ' disabled' : '') + '>×</button></div>').join('');
}
function renderSums() {
  say('saveMsg', '');
  const s = sums(draft), r = (k, v, c) => '<div' + (c ? ' class="' + c + '"' : '') + '><dt>' + k + '</dt><dd>' + v + '</dd></div>';
  $('sums').innerHTML = (s.discount || s.tax ? r('Subtotal', money(s.subtotal)) : '') + (s.discount ? r('Discount', '−' + money(s.discount)) : '') +
    (s.tax ? r('GST ' + esc(draft.taxRate) + '%', money(s.tax)) : '') + r('Total', money(s.total), 'grand');
  $('feeTable').innerHTML = s.total > 0 ? feeTable(s.total) : '<p class="muted">Add a price to see the total for each way of paying.</p>';
}
function feeTable(paise) {
  return '<table class="fees"><thead><tr><th>Paid by</th><th>Client pays</th><th>You get</th></tr></thead><tbody>' +
    methods.map((m) => { const q = quote(paise, m);
      return '<tr><td>' + esc(m.label) + '<small>' + (q.fee ? '+' + addedPercent(m).toFixed(2) + '%' : 'no added fee') + (m.enabled ? '' : ', not offered') + '</small></td><td>' + money(q.total) + '</td><td>' + money(q.youGet) + '</td></tr>'; }).join('') +
    '</tbody></table>';
}
for (const [id, f] of Object.entries(FIELDS)) $(id).addEventListener('input', () => { draft[f] = $(id).value; $(id).classList.remove('bad'); keepDraft(); renderSums(); });
$('items').addEventListener('input', (e) => {
  const box = e.target.closest('.item'), l = draft.items[box.dataset.i];
  l[e.target.dataset.f] = e.target.value; e.target.classList.remove('bad');
  box.querySelector('output').textContent = money(lineAmount(l)); keepDraft(); renderSums();
});
$('items').addEventListener('click', (e) => {
  if (!e.target.closest('[data-del]')) return;
  draft.items.splice(e.target.closest('.item').dataset.i, 1); keepDraft(); renderItems(); renderSums();
});
$('addItem').addEventListener('click', () => { draft.items.push(blankItem()); keepDraft(); renderItems(); $('items').lastChild.querySelector('input').focus(); });
$('clearBtn').addEventListener('click', () => {
  if (hasContent(draft) && !confirm('Clear this form and start a new invoice?')) return;
  draft = blank(); keepDraft(); renderForm();
});

const clearErrors = () => document.querySelectorAll('.bad').forEach((e) => e.classList.remove('bad'));
function validate(d) {
  const errs = [], bad = (el, msg) => { el.classList.add('bad'); errs.push([el, msg]); };
  if (!d.client.trim()) bad($('fClient'), 'Enter the client\'s name.');
  const phone = d.phone.replace(/[\s()-]/g, '');
  if (phone && !/^\+\d{8,13}$/.test(phone)) bad($('fPhone'), 'Start the phone number with the country code, like +91 98765 43210.');
  if (d.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email.trim())) bad($('fEmail'), 'Check the email address.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) bad($('fDate'), 'Choose the invoice date.');
  d.items.forEach((l, i) => {
    const f = (n) => $('items').children[i].querySelector('[data-f="' + n + '"]');
    if (!l.description.trim()) bad(f('description'), 'Item ' + (i + 1) + ' needs a description.');
    if (!(num(l.qty) > 0)) bad(f('qty'), 'Item ' + (i + 1) + ' needs a quantity above 0.');
    if (String(l.rate).trim() === '' || !(num(l.rate) >= 0)) bad(f('rate'), 'Item ' + (i + 1) + ' needs a price.');
  });
  const s = sums(d);
  if (d.discount !== '' && !(num(d.discount) >= 0)) bad($('fDiscount'), 'The discount must be 0 or more.');
  else if (s.discount > s.subtotal) bad($('fDiscount'), 'The discount is more than the subtotal.');
  if (d.taxRate !== '' && !(num(d.taxRate) >= 0 && num(d.taxRate) <= 100)) bad($('fTax'), 'GST must be between 0 and 100.');
  if (!errs.length && s.total < 100) bad($('items').querySelector('[data-f="rate"]'), 'The total must be at least ₹1.');
  if (!errs.length && s.total >= 1e12) bad($('items').querySelector('[data-f="rate"]'), 'The total is too large.');
  return errs;
}
function nextNumber(date) {
  const prefix = 'INV-' + date.replace(/-/g, '') + '-';
  const max = invoices.reduce((m, v) => v.invoice_number.startsWith(prefix) ? Math.max(m, parseInt(v.invoice_number.slice(prefix.length), 10) || 0) : m, 0);
  return prefix + String(max + 1).padStart(3, '0');
}

$('saveBtn').addEventListener('click', async () => {
  if (saving) return;
  clearErrors();
  if (!profile.companyName) { show('settings'); say('bizMsg', 'Add your business name first. It goes on every invoice.', 'err'); $('sName').focus(); return; }
  const errs = validate(draft);
  if (errs.length) { say('saveMsg', errs[0][1], 'err'); errs[0][0].focus(); return; }
  saving = true; $('saveBtn').disabled = true; say('saveMsg', 'Saving…');
  try {
    const s = sums(draft), old = draft.id && invoices.find((v) => v.id === draft.id), rs = (p) => p / 100, stamp = new Date().toISOString();
    const by = (user.email || '').split('@')[0].toUpperCase();
    // Same shape as the proforma invoices on the quote site, so both can show them.
    const data = { title: 'INVOICE', date: draft.date, validUntil: '', reference: '',
      company: { name: profile.companyName, details: [profile.companyDetails, profile.gstin && 'GSTIN ' + profile.gstin].filter(Boolean).join('\n') },
      billTo: { name: draft.client.trim(), details: draft.details.trim(), phone: draft.phone.trim(), email: draft.email.trim() },
      currency: 'INR', items: draft.items.map((l) => ({ description: l.description.trim(), qty: num(l.qty), unitPrice: num(l.rate), amount: rs(lineAmount(l)) })),
      subtotal: rs(s.subtotal), discount: rs(s.discount), taxLabel: 'GST', taxRate: num(draft.taxRate) || 0, tax: rs(s.tax), total: rs(s.total),
      notes: draft.notes.trim(), payment: profile.payment || '', terms: profile.terms || '', itemised: true,
      createdAt: old ? old.data.createdAt : stamp, createdBy: old ? old.data.createdBy : by, updatedAt: stamp, updatedBy: by };
    const write = (number) => {
      const row = { invoice_number: number, invoice_date: draft.date, client_name: data.billTo.name, total: data.total, data: { ...data, invoiceNumber: number } };
      return old ? sb.from('invoices').update(row).eq('id', old.id).select().single()
        : sb.from('invoices').insert({ id: crypto.randomUUID(), ...row, data: { ...row.data } }).select().single();
    };
    let row;
    if (old) {
      // The old amount must not stay payable after a change.
      if (openLinks(old).length && (await run('closeLinks', { invoiceId: old.id })).paid) { await reload(); throw new Error('This invoice was just paid, so it can\'t be changed.'); }
      row = ok(await write(old.invoice_number));
    } else {
      for (let i = 0; ; i++) {
        const r = await write(nextNumber(draft.date));
        if (r.error && r.error.code === '23505' && i < 3) { invoices = await fetchAll('invoices', 'id'); continue; } // someone else took that number
        row = ok(r); break;
      }
    }
    invoices = invoices.filter((v) => v.id !== row.id).concat(row);
    draft = blank(); keepDraft(); renderForm(); renderList(); openDetail(row.id);
    toast('Saved as ' + row.invoice_number);
  } catch (err) { say('saveMsg', 'Not saved. ' + explain(err), 'err'); } finally { saving = false; $('saveBtn').disabled = false; }
});

// ---------- history ----------
const paysOf = (v) => payments.filter((p) => p.invoice_id === v.id);
const openLinks = (v) => paysOf(v).filter((p) => p.status === 'open');
const paidOf = (v) => paysOf(v).filter((p) => p.status === 'paid' && (!p.test_mode || !server || server.testMode));
const statusOf = (v) => paidOf(v).length ? 'Paid' : v.voided_at ? 'Cancelled' : 'Unpaid';
const payUrl = (v) => new URL('pay.html?t=' + v.pay_token, location.href).href;
const needsRefund = (v) => paidOf(v).reduce((s, p) => s + Number(p.refund_due_paise), 0);

function renderList() {
  const q = $('hSearch').value.trim().toLowerCase(), st = $('hStatus').value;
  const rows = invoices.filter((v) => (!q || (v.client_name + ' ' + v.invoice_number).toLowerCase().includes(q)) && (!st || statusOf(v) === st))
    .sort((a, b) => (b.invoice_date + b.created_at).localeCompare(a.invoice_date + a.created_at));
  $('list').innerHTML = rows.map((v) => { const s = statusOf(v);
    return '<li><button data-id="' + esc(v.id) + '"><span class="who"><b>' + esc(v.client_name) + '</b><small>' + esc(v.invoice_number) + ', ' + esc(fmtDate(v.invoice_date)) + '</small></span>' +
      '<span class="amt">' + money(toPaise(v.total), v.data.currency) + '<small><i class="tag ' + s.toLowerCase() + '">' + s + '</i></small></span></button></li>'; }).join('') ||
    '<li class="muted empty">' + (invoices.length ? 'No invoices match.' : 'No invoices yet. The ones you save appear here.') + '</li>';
}
$('hSearch').addEventListener('input', renderList); $('hStatus').addEventListener('change', renderList);
$('list').addEventListener('click', (e) => { const b = e.target.closest('[data-id]'); if (b) openDetail(b.dataset.id); });
async function reload() {
  [invoices, payments] = await Promise.all([fetchAll('invoices', 'id'), fetchAll('invoice_payments', 'id')]);
  renderList();
}
async function checkPayments(loud) {
  try {
    if (server && server.ready && payments.some((p) => p.status === 'open')) await run('refresh', {});
    await reload(); if (loud) say('hMsg', 'Up to date.', 'good');
  } catch (err) { if (loud) say('hMsg', explain(err), 'err'); }
}
$('refreshBtn').addEventListener('click', () => { say('hMsg', 'Checking…'); checkPayments(true); });

// ---------- one invoice ----------
const dlg = $('detail');
const NAMES = { upi: 'UPI', netbanking: 'net banking', wallet: 'wallet' };
function paidLine(p) {
  const how = p.paid_method === 'card' ? [p.international ? 'international' : '', p.card_network || '', p.card_type || '', 'card'].filter(Boolean).join(' ') : NAMES[p.paid_method] || p.paid_method || 'Razorpay';
  return '<div class="note good"><b>Paid ' + money(p.total_paise) + '</b> by ' + esc(how) + ' on ' + esc(fmtDate(p.paid_at)) + (p.test_mode ? ' (test payment)' : '') +
    (p.razorpay_fee_paise != null ? '<br>Razorpay kept ' + money(p.razorpay_fee_paise) + ', so you get ' + money(p.total_paise - p.razorpay_fee_paise) + '.' : '') +
    (p.payment_id ? '<br><small>' + esc(p.payment_id) + '</small>' : '') + '</div>';
}
function openDetail(id) {
  const v = invoices.find((x) => x.id === id); if (!v) return;
  const d = v.data, s = statusOf(v), inr = d.currency === 'INR', paid = paidOf(v), refund = needsRefund(v), canPay = s === 'Unpaid' && inr;
  const phone = ((d.billTo && d.billTo.phone) || '').replace(/\D/g, '');
  const text = 'Hello ' + v.client_name + ', here is the payment link for invoice ' + v.invoice_number + ' (' + money(toPaise(v.total), d.currency) + '): ' + payUrl(v);
  dlg.innerHTML = '<div class="dhead"><h2 id="dTitle">' + esc(v.invoice_number) + '</h2><i class="tag ' + s.toLowerCase() + '">' + s + '</i><button class="x" data-act="close" aria-label="Close">×</button></div>' +
    '<p><b>' + esc(v.client_name) + '</b><br><span class="muted">' + esc(fmtDate(v.invoice_date)) + '</span></p>' +
    '<ul class="lines">' + (d.items || []).map((l) => '<li><span>' + esc(l.description) + (Number(l.qty) !== 1 ? ' × ' + esc(l.qty) : '') + '</span><span>' + money(toPaise(l.amount), d.currency) + '</span></li>').join('') + '</ul>' +
    '<div class="big"><span>Total</span><b>' + money(toPaise(v.total), d.currency) + '</b></div>' +
    paid.map(paidLine).join('') +
    (refund ? '<p class="note warn">Give back ' + money(refund) + ' of this payment in Razorpay. The client paid by UPI or debit card, and the fee can\'t be charged for those.</p>' : '') +
    (paid.length > 1 ? '<p class="note warn">This invoice was paid more than once. Refund the extra payment in Razorpay.</p>' : '') +
    (canPay ? (server && !server.ready ? '<p class="note warn">Razorpay is not connected yet, so clients can\'t pay with the link. Everything else works.</p>' : '') +
      '<div class="acts"><button class="btn primary" data-act="share">Share payment link</button>' +
      '<a class="btn" target="_blank" rel="noopener" href="https://wa.me/' + phone + '?text=' + encodeURIComponent(text) + '">Send on WhatsApp</a>' +
      '<a class="btn" target="_blank" rel="noopener" href="' + esc(payUrl(v)) + '">See what the client sees</a></div>' : '') +
    '<div class="acts"><button class="btn" data-act="pdf">PDF</button><button class="btn" data-act="png">Image (PNG)</button><button class="btn" data-act="copy">Copy as new</button>' +
    (s === 'Unpaid' && inr ? '<button class="btn" data-act="edit">Edit</button>' : '') +
    (s === 'Unpaid' ? '<button class="btn danger" data-act="void">Cancel invoice</button>' : '') + '</div><p class="msg" id="dMsg" role="status"></p>';
  dlg.dataset.id = id; dlg.dataset.text = text;
  if (!dlg.open) dlg.showModal();
}
const toDraft = (v) => ({ client: v.client_name, phone: v.data.billTo.phone || '', email: v.data.billTo.email || '', details: v.data.billTo.details || '', date: v.data.date,
  discount: v.data.discount ? String(v.data.discount) : '', taxRate: String(v.data.taxRate || 0), notes: v.data.notes || '',
  items: v.data.items.map((l) => ({ description: l.description, qty: String(l.qty), rate: String(l.unitPrice) })) });
function startFrom(d) {
  if (hasContent(draft) && !confirm('Replace the invoice you were typing?')) return;
  draft = d; keepDraft(); dlg.close(); show('edit'); renderForm();
}
dlg.addEventListener('click', async (e) => {
  if (e.target === dlg) return dlg.close();
  const b = e.target.closest('[data-act]'); if (!b) return;
  const v = invoices.find((x) => x.id === dlg.dataset.id), act = b.dataset.act;
  if (act === 'close') return dlg.close();
  if (act === 'edit') return startFrom({ id: v.id, number: v.invoice_number, ...toDraft(v) });
  if (act === 'copy') return startFrom({ id: null, ...toDraft(v), date: today() });
  if (act === 'share') {
    if (navigator.share && matchMedia('(pointer: coarse)').matches) { try { await navigator.share({ text: dlg.dataset.text }); return; } catch (err) { if (err.name === 'AbortError') return; } }
    try { await navigator.clipboard.writeText(payUrl(v)); say('dMsg', 'Payment link copied. Paste it into an email or message.', 'good'); } catch (err) { prompt('Copy this payment link:', payUrl(v)); }
    return;
  }
  b.disabled = true;
  try {
    if (act === 'pdf' || act === 'png') {
      say('dMsg', 'Making the file…');
      const paid = paidOf(v)[0];
      await exportInvoice(v, act, { logo: await logoFor(v), payUrl: statusOf(v) === 'Unpaid' && v.data.currency === 'INR' && server && server.ready ? payUrl(v) : '', paid });
      say('dMsg', '');
    }
    if (act === 'void') {
      if (!confirm('Cancel ' + v.invoice_number + '? It stays in your history, but the client can no longer pay it.')) return;
      if (openLinks(v).length && (await run('closeLinks', { invoiceId: v.id })).paid) { await reload(); openDetail(v.id); return say('dMsg', 'This invoice was just paid, so it was not cancelled.', 'err'); }
      Object.assign(v, ok(await sb.from('invoices').update({ voided_at: new Date().toISOString() }).eq('id', v.id).select().single()));
      renderList(); openDetail(v.id);
    }
  } catch (err) { say('dMsg', explain(err), 'err'); } finally { b.disabled = false; }
});
async function logoFor(v) {
  if (!v.created_by || v.created_by === user.id) return profile.logo;
  const r = ok(await sb.from('agent_profiles').select('data').eq('user_id', v.created_by).maybeSingle());
  return r && r.data.logo;
}

// ---------- settings ----------
const BIZ = { sName: 'companyName', sDetails: 'companyDetails', sGstin: 'gstin', sTax: 'taxRate', sPayment: 'payment', sTerms: 'terms' };
function renderSettings() {
  for (const [id, f] of Object.entries(BIZ)) $(id).value = profile[f] == null ? '' : profile[f];
  renderLogo();
  $('rzpStatus').className = 'note ' + (server && server.ready && !server.testMode ? 'good' : 'warn');
  $('rzpStatus').textContent = !server ? 'Could not check the Razorpay connection.' : !server.ready ? 'Razorpay is not connected yet. Clients can\'t pay online until the keys are added.'
    : server.testMode ? 'Razorpay is connected in test mode. No real money moves.' : 'Razorpay is connected and taking real payments.';
  $('methods').innerHTML = methods.map((m) => { const locked = NO_FEE.includes(m.id);
    return '<fieldset data-m="' + m.id + '"><legend>' + esc(m.label) + '</legend>' +
      '<label>Razorpay fee (%)<input data-f="fee_percent" type="number" inputmode="decimal" min="0" max="20" step="0.01" value="' + Number(m.fee_percent) + '"></label>' +
      '<label>GST on the fee (%)<input data-f="gst_percent" type="number" inputmode="decimal" min="0" max="50" step="0.01" value="' + Number(m.gst_percent) + '"></label>' +
      (locked ? '<span class="check muted">You pay this fee</span>' : '<label class="check"><input data-f="pass_on" type="checkbox"' + (m.pass_on ? ' checked' : '') + '>Add to the client\'s total</label>') +
      '<label class="check"><input data-f="enabled" type="checkbox"' + (m.enabled ? ' checked' : '') + '>Offer to clients</label></fieldset>'; }).join('');
}
const renderLogo = () => { $('logoBox').innerHTML = isLogo(profile.logo) ? '<img src="' + profile.logo + '" alt="Your logo">' : '<span class="muted">No logo</span>'; $('logoRemove').hidden = !isLogo(profile.logo); };
async function saveProfile(patch, okText) {
  const next = { ...profile, ...patch };
  say('bizMsg', 'Saving…');
  try { ok(await sb.from('agent_profiles').upsert({ user_id: user.id, data: next }, { onConflict: 'user_id' })); profile = next; renderLogo(); say('bizMsg', okText, 'good'); }
  catch (err) { say('bizMsg', 'Not saved. ' + explain(err), 'err'); }
}
$('bizSave').addEventListener('click', () => {
  const p = Object.fromEntries(Object.entries(BIZ).map(([id, f]) => [f, $(id).value.trim()]));
  if (!p.companyName) { say('bizMsg', 'Enter your business name.', 'err'); return $('sName').focus(); }
  p.gstin = p.gstin.toUpperCase().replace(/\s/g, '');
  if (p.gstin && !/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(p.gstin)) { say('bizMsg', 'Check the GSTIN. It has 15 letters and numbers.', 'err'); return $('sGstin').focus(); }
  p.taxRate = p.taxRate === '' ? 0 : num(p.taxRate);
  if (!(p.taxRate >= 0 && p.taxRate <= 100)) { say('bizMsg', 'GST must be between 0 and 100.', 'err'); return $('sTax').focus(); }
  saveProfile(p, 'Saved. New invoices use these details.').then(() => { if (!hasContent(draft)) draft = blank(); renderForm(); });
});
$('logoRemove').addEventListener('click', () => saveProfile({ logo: '' }, 'Logo removed.'));
$('logoFile').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const url = URL.createObjectURL(f), img = new Image(); img.src = url;
    try { await img.decode(); } catch (err) { throw new Error('That picture could not be opened. Try a PNG or JPG.'); }
    const k = Math.min(1, 600 / img.naturalWidth, 240 / img.naturalHeight), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const g = c.getContext('2d'); g.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
    let out = c.toDataURL('image/png');
    if (out.length > 300000) { g.globalCompositeOperation = 'destination-over'; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); out = c.toDataURL('image/jpeg', 0.9); }
    await saveProfile({ logo: out }, 'Logo saved.');
  } catch (err) { say('bizMsg', explain(err), 'err'); }
});
$('feeSave').addEventListener('click', async () => {
  const next = [];
  for (const fs of $('methods').children) {
    const g = (f) => fs.querySelector('[data-f="' + f + '"]'), fee = g('fee_percent'), gst = g('gst_percent');
    if (fee.value === '' || !(num(fee.value) >= 0 && num(fee.value) <= 20)) { say('feeMsg', 'Fees must be between 0 and 20%.', 'err'); return fee.focus(); }
    if (gst.value === '' || !(num(gst.value) >= 0 && num(gst.value) <= 50)) { say('feeMsg', 'GST must be between 0 and 50%.', 'err'); return gst.focus(); }
    next.push([fs.dataset.m, { fee_percent: num(fee.value), gst_percent: num(gst.value), pass_on: !!g('pass_on') && g('pass_on').checked, enabled: g('enabled').checked }]);
  }
  if (!next.some(([, p]) => p.enabled)) return say('feeMsg', 'Keep at least one way to pay.', 'err');
  say('feeMsg', 'Saving…');
  try {
    for (const [id, p] of next) ok(await sb.from('payment_methods').update(p).eq('id', id).select().single());
    methods = await fetchAll('payment_methods', 'sort'); renderSums(); say('feeMsg', 'Saved.', 'good');
  } catch (err) { say('feeMsg', 'Not saved. ' + explain(err), 'err'); }
});
$('pwSave').addEventListener('click', async () => {
  if ($('newPw').value.length < 10) return say('pwMsg', 'Use at least 10 characters.', 'err');
  try { ok(await sb.auth.updateUser({ password: $('newPw').value })); $('newPw').value = ''; say('pwMsg', 'Password changed.', 'good'); } catch (err) { say('pwMsg', explain(err), 'err'); }
});
$('logout').addEventListener('click', async () => { await sb.auth.signOut({ scope: 'local' }); localStorage.removeItem(DRAFT); location.reload(); });

// ---------- pages, login, start ----------
function show(view) {
  document.querySelectorAll('.view').forEach((s) => s.classList.toggle('hidden', s.id !== 'view-' + view));
  document.querySelectorAll('.tabs button').forEach((b) => b.dataset.view === view ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if (view === 'settings') renderSettings();
  if (view === 'history') { say('hMsg', ''); renderList(); checkPayments(false); }
  scrollTo(0, 0);
}
document.querySelector('.tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b) show(b.dataset.view); });

async function start(u) {
  user = u;
  const [m, p] = await Promise.all([fetchAll('payment_methods', 'sort'), sb.from('agent_profiles').select('data').eq('user_id', u.id).maybeSingle().then(ok), reload()]);
  methods = m; profile = (p && p.data) || {};
  server = await run('status', {}).catch(() => null);
  try { draft = JSON.parse(localStorage.getItem(DRAFT)); } catch (e) { draft = null; }
  if (!draft || !Array.isArray(draft.items) || !draft.items.length) draft = blank();
  $('login').classList.add('hidden'); $('app').classList.remove('hidden');
  renderForm(); show('edit');
}
$('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, name = f.username.value.trim().toLowerCase(), b = f.querySelector('button');
  if (!name || !f.password.value) return say('loginMsg', 'Enter the username and password.', 'err');
  b.disabled = true; say('loginMsg', 'Logging in…');
  try {
    const r = ok(await sb.auth.signInWithPassword({ email: name.includes('@') ? name : name + '@' + cfg.agentEmailDomain, password: f.password.value }));
    f.password.value = ''; await start(r.user); say('loginMsg', '');
  } catch (err) { say('loginMsg', /invalid login/i.test(err.message) ? 'Wrong username or password.' : explain(err), 'err'); } finally { b.disabled = false; }
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
(async () => {
  const { data } = await sb.auth.getSession();
  if (data.session) { try { return await start(data.session.user); } catch (err) { say('loginMsg', explain(err), 'err'); } }
  $('login').classList.remove('hidden');
})();
