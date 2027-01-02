// The invoice app: make an invoice with Razorpay's fee built into the prices, save, share, look back.
// Data lives in Supabase (tables invoices, invoice_settings, invoice_payments).
// Two kinds of login: the admin does everything; staff make and email invoices. Hiding buttons here is only
// for tidiness: the database refuses the rest (supabase/invoice-payments.sql).
import { toPaise, costRate, priceWithFee, received } from '../supabase/functions/invoice-pay/fees.js?v=46';
import { callServer, esc, br, money, fmtDate, isLogo, EMAIL_URL, clean, cleanAll } from './shared.js?v=46';
import { makeExcel } from './excel.js?v=46';
import { makeInvoice, measure, fileName, offText, loadPdf, deliver, download, canShare } from './document.js?v=46';

const $ = (id) => document.getElementById(id);
const cfg = window.QC_CONFIG;
const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, { auth: { storageKey: 'inv.auth', detectSessionInUrl: false } });
const DRAFT = 'inv.draft';
const CARDS = cfg.cardPayments === true; // Razorpay: off in config.js means bank transfer only

let user = null, admin = false, invoices = [], payments = [], emails = [], paidLog = [], profile = {}, server = null, post = null;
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
  if (/row-level/i.test(m)) return 'Only the admin login can do this.';
  if (/jwt|permission denied/i.test(m)) return 'You have been logged out. Reload the page and log in again.';
  return m;
}
const ok = ({ data, error }) => { if (error) throw error; return data; };
// Cleans whatever is typed or pasted, before anything else looks at it.
document.addEventListener('input', (e) => {
  const t = e.target; if (typeof t.value !== 'string' || t.type === 'password' || t.type === 'file' || e.isComposing) return;
  const c = clean(t.value); if (c === t.value) return;
  const at = t.selectionStart == null ? null : clean(t.value.slice(0, t.selectionStart)).length;
  t.value = c; if (at != null) t.setSelectionRange(at, at);
}, true);
const run = async (action, args, url) => {
  const { data } = await sb.auth.getSession();
  return callServer(action, args, data.session && data.session.access_token, url);
};
async function fetchAll(table, order) { // Supabase sends at most 1,000 rows at a time
  const out = [];
  for (;;) { const rows = ok(await sb.from(table).select('*').order(order).range(out.length, out.length + 999)); out.push(...rows); if (rows.length < 1000) return out; }
}

// ---------- sums (paise) ----------
// Normally the client sees the prices you type, and Razorpay adds its fee at checkout (Customer Fee Bearer).
// An invoice can cover the fee instead: the client then sees slightly higher prices and no fee.
// A saved invoice keeps the rate it was made with, so editing it later doesn't move its prices.
const FEE = { fee_percent: 3, gst_percent: 18 }; // until someone changes it in Settings
const feeOf = (d) => d.fee || { fee_percent: profile.feePercent == null ? FEE.fee_percent : profile.feePercent, gst_percent: profile.feeGst == null ? FEE.gst_percent : profile.feeGst };
const feeText = (f) => Number(f.fee_percent) + '%' + (Number(f.gst_percent) ? ' + ' + Number(f.gst_percent) + '% GST' : '');
const unitPrice = (l, d) => { const p = toPaise(num(l.rate)); return Number.isFinite(p) ? (d.cover ? priceWithFee(p, costRate(feeOf(d))) : p) : 0; };
const lineFull = (l, d) => { const a = Math.round(num(l.qty) * unitPrice(l, d)); return Number.isFinite(a) ? a : 0; };
// An item's own discount, off the whole line: an amount, or a percentage of it. `off` is null when the item has none.
const lineOff = (l, d) => { const o = num(l.off); return o > 0 ? (l.offIn === 'pct' ? Math.round(lineFull(l, d) * o / 100) : toPaise(o)) : 0; };
const lineAmount = (l, d) => lineFull(l, d) - lineOff(l, d);
function sums(d) {
  const add = (x) => {
    const subtotal = d.items.reduce((s, l) => s + lineAmount(l, x), 0), discount = Math.max(0, toPaise(num(d.discount) || 0));
    const tax = Math.round((subtotal - discount) * (num(d.taxRate) || 0) / 100);
    return { subtotal, discount, tax, total: subtotal - discount + tax };
  };
  const s = add(d);
  return { ...s, want: add({ ...d, cover: false }).total, get: received(s.total, costRate(feeOf(d))) };
}

// ---------- invoice form ----------
const FIELDS = { fClient: 'client', fPhone: 'phone', fEmail: 'email', fDetails: 'details', fDate: 'date', fDue: 'due', fDiscount: 'discount', fTax: 'taxRate', fNotes: 'notes' };
const blankItem = () => ({ description: '', qty: '1', rate: '', note: null, off: null, offIn: 'inr' });
const blank = () => ({ id: null, client: '', phone: '', email: '', details: '', date: today(), due: '', discount: '', taxRate: String((profile.gstin && profile.taxRate) || 0), notes: '', cover: false, fee: null, items: [blankItem()] });
const hasContent = (d) => !!(d.client || d.notes || d.items.some((l) => l.description || l.rate));
const keepDraft = () => { try { localStorage.setItem(DRAFT, JSON.stringify(draft)); } catch (e) { /* private window */ } };

function renderForm() {
  $('editTitle').textContent = draft.id ? 'Edit ' + draft.number : 'New invoice';
  $('saveBtn').textContent = draft.id ? 'Save changes' : 'Save invoice';
  for (const [id, f] of Object.entries(FIELDS)) $(id).value = draft[f] == null ? '' : draft[f];
  $('fCover').checked = draft.cover;
  $('taxField').hidden = !profile.gstin;
  if (!profile.gstin) draft.taxRate = '0'; // only a GST registered business may charge GST
  renderItems(); renderSums(); clearErrors(); say('saveMsg', '');
}
function renderItems() {
  $('items').innerHTML = draft.items.map((l, i) => '<div class="item" data-i="' + i + '">' +
    '<label class="desc">Description<input data-f="description" value="' + esc(l.description) + '"></label>' +
    '<label>Qty<input data-f="qty" type="number" inputmode="decimal" min="0" step="any" value="' + esc(l.qty) + '"></label>' +
    '<label>Your price (₹)<input data-f="rate" type="number" inputmode="decimal" min="0" step="0.01" value="' + esc(l.rate) + '"></label>' +
    '<output>' + money(lineAmount(l, draft)) + '</output>' +
    '<button class="x" data-del aria-label="Remove item ' + (i + 1) + '"' + (draft.items.length === 1 ? ' disabled' : '') + '>×</button>' +
    (l.note == null ? '' : '<div class="off"><label class="note-in">Note under this item<textarea data-f="note" rows="2">' + esc(l.note) + '</textarea></label><button class="link" data-note="remove">Remove note</button></div>') +
    '<div class="off">' + (l.note == null ? '<button class="link" data-note="add">Add a note</button>' : '') + (l.off == null ? '<button class="link" data-off="add">Add a discount</button>' :
      '<label>Discount on this item<input data-f="off" type="number" inputmode="decimal" min="0" step="any" value="' + esc(l.off) + '"></label>' +
      '<select aria-label="Discount in rupees or percent" data-f="offIn"><option value="inr">₹</option><option value="pct"' + (l.offIn === 'pct' ? ' selected' : '') + '>%</option></select>' +
      '<button class="link" data-off="remove">Remove discount</button>') +
      (draft.items.length > 1 ? '<span class="move">' + [[-1, '↑', 'up'], [1, '↓', 'down']].map(([by, arrow, way]) => '<button data-move="' + by + '" aria-label="Move item ' + (i + 1) + ' ' + way + '"' + (draft.items[i + by] ? '' : ' disabled') + '>' + arrow + '</button>').join('') + '</span>' : '') +
      '</div></div>').join('');
}
function renderSums() {
  say('saveMsg', '');
  const s = sums(draft), r = (k, v, c) => '<div' + (c ? ' class="' + c + '"' : '') + '><dt>' + k + '</dt><dd>' + v + '</dd></div>';
  $('sums').innerHTML = (s.discount || s.tax ? r('Subtotal', money(s.subtotal)) : '') + (s.discount ? r('Discount', '−' + money(s.discount)) : '') +
    (s.tax ? r('GST ' + esc(draft.taxRate) + '%', money(s.tax)) : '') + r('Client pays', money(s.total), 'grand') +
    (s.total > 0 && draft.cover ? r('Your prices', money(s.want)) + r('You receive', money(s.get), 'enough') : '');
  $('coverText').textContent = draft.cover ? 'Razorpay fee: ' + feeText(feeOf(draft)) + '. The prices above include it. Don\'t use this once Razorpay adds the fee at checkout, or the client pays it twice.'
    : 'Your prices are used as they are. Razorpay adds its fee at checkout once Customer Fee Bearer is on. Until then it would take about ' + money(s.total - s.get) + ' out of an online payment.';
}
for (const [id, f] of Object.entries(FIELDS)) $(id).addEventListener('input', () => { draft[f] = $(id).value; $(id).classList.remove('bad'); keepDraft(); renderSums(); });
$('items').addEventListener('input', (e) => {
  const box = e.target.closest('.item'), l = draft.items[box.dataset.i];
  l[e.target.dataset.f] = e.target.value; e.target.classList.remove('bad');
  box.querySelector('output').textContent = money(lineAmount(l, draft)); keepDraft(); renderSums();
});
$('items').addEventListener('click', (e) => {
  const mv = e.target.closest('[data-move]');
  if (mv) {
    const i = Number(mv.closest('.item').dataset.i), to = i + Number(mv.dataset.move), list = draft.items;
    [list[i], list[to]] = [list[to], list[i]]; keepDraft(); renderItems(); renderSums(); clearErrors();
    const box = $('items').children[to]; // stay on the item that moved, so it can be pressed again
    return (box.querySelector('[data-move="' + mv.dataset.move + '"]:not([disabled])') || box.querySelector('[data-move]:not([disabled])')).focus();
  }
  const o = e.target.closest('[data-off], [data-note]');
  if (o) {
    const i = o.closest('.item').dataset.i, what = o.dataset.off ? 'off' : 'note', add = o.dataset[what] === 'add';
    draft.items[i][what] = add ? '' : null; if (what === 'off') draft.items[i].offIn = 'inr';
    keepDraft(); renderItems(); renderSums();
    return $('items').children[i].querySelector('[data-' + (add ? 'f="' + what + '"' : what) + ']').focus();
  }
  if (!e.target.closest('[data-del]')) return;
  draft.items.splice(e.target.closest('.item').dataset.i, 1); keepDraft(); renderItems(); renderSums();
});
$('fCover').addEventListener('change', () => { draft.cover = $('fCover').checked; keepDraft(); renderItems(); renderSums(); });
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
  if (d.due && d.due < d.date) bad($('fDue'), 'The due date is before the invoice date.');
  d.items.forEach((l, i) => {
    const f = (n) => $('items').children[i].querySelector('[data-f="' + n + '"]');
    if (!l.description.trim()) bad(f('description'), 'Item ' + (i + 1) + ' needs a description.');
    if (!(num(l.qty) > 0)) bad(f('qty'), 'Item ' + (i + 1) + ' needs a quantity above 0.');
    if (String(l.rate).trim() === '' || !(num(l.rate) >= 0)) bad(f('rate'), 'Item ' + (i + 1) + ' needs a price.');
    if (l.off != null && l.off !== '' && !(num(l.off) >= 0)) bad(f('off'), 'The discount on item ' + (i + 1) + ' must be 0 or more.');
    else if (lineAmount(l, d) < 0) bad(f('off'), 'The discount on item ' + (i + 1) + ' is more than its price.');
  });
  const s = sums(d);
  if (d.discount !== '' && !(num(d.discount) >= 0)) bad($('fDiscount'), 'The discount must be 0 or more.');
  else if (s.discount > s.subtotal) bad($('fDiscount'), 'The discount is more than the subtotal.');
  if (d.taxRate !== '' && !(num(d.taxRate) >= 0 && num(d.taxRate) <= 100)) bad($('fTax'), 'GST must be between 0 and 100.');
  if (!errs.length && s.total < 100) bad($('items').querySelector('[data-f="rate"]'), 'The total must be at least ₹1.');
  if (!errs.length && s.total >= 1e12) bad($('items').querySelector('[data-f="rate"]'), 'The total is too large.');
  return errs;
}
// INV-20261230-713, INV-20261230-714 and so on. Each invoice date starts at 713 again.
const FIRST_NUMBER = 713;
function nextNumber(date) {
  const prefix = 'INV-' + date.replace(/-/g, '') + '-';
  return prefix + invoices.reduce((next, v) => v.invoice_number.startsWith(prefix) ? Math.max(next, (parseInt(v.invoice_number.slice(prefix.length), 10) || 0) + 1) : next, FIRST_NUMBER);
}

$('saveBtn').addEventListener('click', async () => {
  if (saving) return;
  clearErrors();
  if (!isFresh) {
    say('saveMsg', 'One moment…'); $('saveBtn').disabled = true;
    try { await fresh(); say('saveMsg', ''); } catch (err) { return say('saveMsg', 'Not saved. ' + explain(err), 'err'); } finally { $('saveBtn').disabled = false; }
  }
  if (!profile.companyName && !admin) return say('saveMsg', 'Ask the admin to add the business details in Settings first.', 'err');
  if (!profile.companyName) { show('settings'); say('bizMsg', 'Add your business name first. It goes on every invoice.', 'err'); $('sName').focus(); return; }
  const errs = validate(draft);
  if (errs.length) { say('saveMsg', errs[0][1], 'err'); errs[0][0].focus(); return; }
  saving = true; $('saveBtn').disabled = true; say('saveMsg', 'Saving…');
  try {
    const s = sums(draft), old = draft.id && invoices.find((v) => v.id === draft.id), rs = (p) => p / 100, stamp = new Date().toISOString();
    const by = (user.email || '').split('@')[0].toUpperCase();
    // Same shape as the proforma invoices on the quote site, so both can show them.
    const data = cleanAll({ title: 'INVOICE', date: draft.date, dueDate: draft.due || '', validUntil: '', reference: '',
      company: { name: profile.companyName, details: [profile.companyDetails, profile.gstin && 'GSTIN ' + profile.gstin].filter(Boolean).join('\n') },
      billTo: { name: draft.client.trim(), details: draft.details.trim(), phone: draft.phone.trim(), email: draft.email.trim() },
      currency: 'INR', items: draft.items.map((l) => ({ description: l.description.trim(), qty: num(l.qty), unitPrice: rs(unitPrice(l, draft)), amount: rs(lineAmount(l, draft)),
        ...((l.note || '').trim() ? { note: l.note.trim() } : {}),
        ...(lineOff(l, draft) ? { discount: rs(lineOff(l, draft)), ...(l.offIn === 'pct' ? { discountPercent: num(l.off) } : {}) } : {}) })),
      subtotal: rs(s.subtotal), discount: rs(s.discount), taxLabel: 'GST', taxRate: num(draft.taxRate) || 0, tax: rs(s.tax), total: rs(s.total),
      notes: draft.notes.trim(), payment: profile.payment || '', terms: profile.terms || '', itemised: true,
      // For staff only. The payment page and the PDF never use this.
      fee: { ...feeOf(draft), cover: draft.cover, prices: draft.items.map((l) => num(l.rate)), want: rs(s.want) },
      createdAt: old ? old.data.createdAt : stamp, createdBy: old ? old.data.createdBy : by, updatedAt: stamp, updatedBy: by });
    const write = (number) => {
      const row = { invoice_number: number, invoice_date: draft.date, client_name: data.billTo.name, total: data.total, data: { ...data, invoiceNumber: number } }; // `data` is cleaned above
      return old ? sb.from('invoices').update(row).eq('id', old.id).select().single()
        : sb.from('invoices').insert({ id: crypto.randomUUID(), ...row, data: { ...row.data } }).select().single();
    };
    let row;
    if (old) {
      // The old amount must not stay payable after a change.
      if (server && server.ready && (await run('closeOrders', { invoiceId: old.id })).paid) { await reload(); throw new Error('This invoice was just paid, so it can\'t be changed.'); }
      row = ok(await write(old.invoice_number));
    } else {
      for (let i = 0; ; i++) {
        const r = await write(nextNumber(draft.date));
        if (r.error && r.error.code === '23505' && i < 3) { invoices = await fetchAll('invoices', 'id'); continue; } // someone else took that number
        row = ok(r); break;
      }
    }
    invoices = invoices.filter((v) => v.id !== row.id).concat(row);
    draft = blank(); keepDraft(); renderForm(); renderList(); remember(); openDetail(row.id);
    toast('Saved as ' + row.invoice_number);
  } catch (err) { say('saveMsg', 'Not saved. ' + explain(err), 'err'); } finally { saving = false; $('saveBtn').disabled = false; }
});

// ---------- history ----------
const paysOf = (v) => payments.filter((p) => p.invoice_id === v.id);
const paidOf = (v) => paysOf(v).filter((p) => p.status === 'paid' && (!p.test_mode || !server || server.testMode));
const statusOf = (v) => paidOf(v).length || v.bank_paid_at ? 'Paid' : v.voided_at ? 'Cancelled' : 'Unpaid';
// Live payments only work on a website registered with Razorpay, so the page can live elsewhere (config.js).
function payUrl(v) {
  const u = new URL(window.QC_CONFIG.payPageUrl || 'pay.html', location.href);
  u.searchParams.set('t', v.pay_token);
  return u.href;
}

// A client must never get a link that only takes pretend money.
const linkWorks = () => !!(server && server.ready && !server.testMode);
const wantsLink = () => linkWorks() && !!profile.payLink;
const bankReady = (p) => !!(p.bankHolder && p.bankName && p.bankAccount && p.bankSwift);

function renderList() {
  const q = $('hSearch').value.trim().toLowerCase(), st = $('hStatus').value;
  const rows = invoices.filter((v) => (!q || (v.client_name + ' ' + v.invoice_number + ' ' + oldNumber(v)).toLowerCase().includes(q)) && (!st || statusOf(v) === st))
    .sort((a, b) => (b.invoice_date + b.created_at).localeCompare(a.invoice_date + a.created_at));
  $('list').innerHTML = rows.map((v) => { const s = statusOf(v);
    return '<li><button data-id="' + esc(v.id) + '"><span class="who"><b>' + esc(v.client_name) + '</b><small>' + esc(v.invoice_number) + ', ' + esc(fmtDate(v.invoice_date)) + '</small>' + mailMark(v) + '</span>' +
      '<span class="amt">' + money(toPaise(v.total), v.data.currency) + '<small><i class="tag ' + s.toLowerCase() + '">' + s + '</i></small></span></button></li>'; }).join('') ||
    '<li class="muted empty">' + (invoices.length ? 'No invoices match.' : 'No invoices yet. The ones you save appear here.') + '</li>';
  renderAttention();
}

// ---------- invoices that are stuck ----------
// Shown to both logins, never to a client. Any email to the client starts the wait again.
const DAY = 86400000, QUIET_DAYS = 3, UNPAID_DAYS = 2;
function stuck(v, now = Date.now()) {
  if (statusOf(v) !== 'Unpaid') return null;
  const m = emails.filter((x) => x.invoice_id === v.id && (x.status === 'sent' || x.status === 'unknown')).sort((a, b) => a.created_at.localeCompare(b.created_at)).pop();
  if (!m) return null; // not emailed yet
  if (m.bounced_at) return { since: Date.parse(m.bounced_at), text: 'Email to ' + m.to_email + ' was not delivered' };
  if (m.status === 'unknown') return { since: Date.parse(m.created_at), text: 'Email may not have gone, check the Sent folder' };
  const r = lastReply(v.id), sent = Date.parse(m.created_at), replied = r ? Date.parse(r.replied_at) : 0, since = Math.max(sent, replied), days = Math.floor((now - since) / DAY);
  if (days < (r ? UNPAID_DAYS : QUIET_DAYS)) return null;
  return { since, text: !r ? 'No reply for ' + days + ' days' : replied > sent ? 'Replied ' + days + ' days ago, not marked as paid' : 'You wrote ' + days + ' days ago, still not marked as paid' };
}
function renderAttention() {
  const rows = invoices.map((v) => ({ v, s: stuck(v) })).filter((x) => x.s).sort((a, b) => a.s.since - b.s.since);
  $('attention').hidden = !rows.length;
  $('attentionCount').textContent = rows.length === 1 ? '1 invoice needs attention' : rows.length + ' invoices need attention';
  $('attentionList').innerHTML = rows.map(({ v, s }) => '<li><button data-id="' + esc(v.id) + '"><span class="who"><b>' + esc(v.client_name) + '</b><small>' + esc(v.invoice_number) + '</small><small class="mark unsure">' + esc(s.text) + '</small></span><span class="amt">' + money(toPaise(v.total), v.data.currency) + '</span></button></li>').join('');
}
$('attentionList').addEventListener('click', (e) => { const b = e.target.closest('[data-id]'); if (b) openDetail(b.dataset.id); });
$('hSearch').addEventListener('input', renderList); $('hStatus').addEventListener('change', renderList);
$('list').addEventListener('click', (e) => { const b = e.target.closest('[data-id]'); if (b) openDetail(b.dataset.id); });
async function reload() {
  [invoices, payments, emails, paidLog] = await Promise.all([fetchAll('invoices', 'id'), fetchAll('invoice_payments', 'id'), fetchAll('invoice_emails', 'id'), fetchAll('invoice_paid_log', 'id')]);
  renderList(); remember();
}
async function checkPayments(loud) {
  try {
    if (server && server.ready && payments.some((p) => p.status === 'open')) await run('refresh', {});
    await (isFresh ? reload() : fresh()); const looked = await askReplies(loud); if (loud) say('hMsg', looked ? 'Up to date.' : '', 'good');
  } catch (err) { if (loud || !isFresh) say('hMsg', (isFresh ? '' : 'Showing what was saved on this device. ') + explain(err), 'err'); }
}
$('refreshBtn').addEventListener('click', () => { say('hMsg', 'Checking…'); checkPayments(true); });

// ---------- one invoice ----------
const dlg = $('detail');
const NAMES = { upi: 'UPI', netbanking: 'net banking', wallet: 'wallet' };
function paidLine(p, v) {
  const want = v.data.fee ? toPaise(v.data.fee.want) : null, sent = p.paid_paise || p.total_paise, got = sent - p.razorpay_fee_paise;
  const how = p.paid_method === 'card' ? [p.international ? 'international' : '', p.card_network || '', p.card_type || '', 'card'].filter(Boolean).join(' ') : NAMES[p.paid_method] || p.paid_method || 'Razorpay';
  return '<div class="note good"><b>Paid ' + money(p.total_paise) + '</b> by ' + esc(how) + ' on ' + esc(fmtDate(p.paid_at)) + (p.test_mode ? ' (test payment)' : '') +
    (admin && p.razorpay_fee_paise != null ? '<br>Razorpay kept ' + money(p.razorpay_fee_paise) + ', so you get ' + money(got) + '.' + (sent > p.total_paise ? ' The client paid ' + money(sent) + ' with the fee.' : '') + (want && v.data.fee.cover ? ' Your prices came to ' + money(want) + '.' : '') : '') +
    (p.total_paise !== toPaise(v.total) ? '<br><b>The invoice is now ' + money(toPaise(v.total)) + '.</b> The client paid an earlier amount.' : '') +
    (p.payment_id ? '<br><small>' + esc(p.payment_id) + '</small>' : '') + '</div>';
}
function openDetail(id) {
  const v = invoices.find((x) => x.id === id); if (!v) return;
  const d = v.data, s = statusOf(v), inr = d.currency === 'INR', paid = paidOf(v), canPay = s === 'Unpaid' && inr;
  const phone = ((d.billTo && d.billTo.phone) || '').replace(/\D/g, '');
  const text = 'Dear guest, here is the payment link for invoice ' + v.invoice_number + ' (' + money(toPaise(v.total), d.currency) + '): ' + payUrl(v);
  const mailable = !!paidTo(v); // no email address: the PDF is downloaded instead
  mail = null;
  dlg.innerHTML = '<div class="dhead"><h2 id="dTitle">' + esc(v.invoice_number) + '</h2><i class="tag ' + s.toLowerCase() + '">' + s + '</i><button class="x" data-act="close" aria-label="Close">×</button></div>' +
    '<p><b>' + esc(v.client_name) + '</b><br><span class="muted">' + esc(fmtDate(v.invoice_date)) + '</span></p>' +
    '<ul class="lines">' + (d.items || []).map((l) => '<li><span>' + esc(l.description) + (Number(l.qty) !== 1 ? ' × ' + esc(l.qty) : '') + (l.note ? '<small class="muted">' + br(l.note) + '</small>' : '') + (l.discount ? '<small class="muted">' + esc(offText(l, d.currency)) + '</small>' : '') + '</span><span>' + money(toPaise(l.amount), d.currency) + '</span></li>').join('') + '</ul>' +
    '<div class="big"><span>Total</span><b>' + money(toPaise(v.total), d.currency) + '</b></div>' +
    (admin && !paid.length && inr && d.fee && d.fee.cover ? '<p class="muted small">Only you see this: your prices come to ' + money(toPaise(d.fee.want)) + ', and you receive about ' + money(received(toPaise(v.total), costRate(d.fee))) + ' if the client pays online (Razorpay fee ' + esc(feeText(d.fee)) + ').</p>' : '') +
    paid.map((p) => paidLine(p, v)).join('') +
    emailedLine(v) +
    (lastReply(v.id) ? '<div id="reply"><p class="muted small">Opening the reply…</p></div>' + (s === 'Unpaid' ? '<p class="muted small">A reply isn\'t proof of payment. Check that the money is in your bank account.</p>' : '') : '') + answerLine(v) +
    (v.bank_paid_at ? '<div class="note good"><b>Paid by bank transfer.</b> Marked on ' + esc(fmtDate(v.bank_paid_at)) + '.</div>' : '') + paidEmailLine(v) + paidRecord(v) +
    (paid.length + (v.bank_paid_at ? 1 : 0) > 1 ? '<p class="note warn">This invoice was paid more than once. Refund the extra payment.</p>' : '') +
    (canPay ? (server && !server.ready ? '<p class="note warn">Razorpay is not connected yet, so clients can\'t pay with the link. Everything else works.</p>' : '') +
      (server && server.testMode ? '<p class="muted small">Card payment is in test mode, so the invoice asks for a bank transfer.</p>' : '') +
      (noWayToPay(v, wantsLink()) ? '<p class="note warn">' + noWayText() + '</p>' : '') +
      (mailable ? '' : '<p class="muted small">This invoice has no email address, so download the PDF. To send it by email, press Edit and add one.</p>') +
      '<div class="acts">' + (mailable ? '<button class="btn primary" data-act="mail">Email invoice</button>' : '<button class="btn primary" data-act="pdf">Download PDF</button>') + (linkWorks() ? '<button class="btn" data-act="share">Share payment link</button>' +
      '<a class="btn" target="_blank" rel="noopener" href="https://wa.me/' + phone + '?text=' + encodeURIComponent(text) + '">Send on WhatsApp</a>' : '') +
      (CARDS ? '<a class="btn" target="_blank" rel="noopener" href="' + esc(payUrl(v)) + '">See what the client sees</a>' : '') + '</div>' : '') +
    '<div class="acts">' + (canPay && !mailable ? '' : '<button class="btn" data-act="pdf">PDF</button>') + '<button class="btn" data-act="png">Image (PNG)</button><button class="btn" data-act="xlsx">Excel</button><button class="btn" data-act="copy">Copy as new</button>' +
    (s === 'Unpaid' ? '<button class="btn" data-act="bankpaid">Mark as paid</button>' : v.bank_paid_at ? (mailable ? '<button class="btn" data-act="paidmail">' + (lastEmail(v.id, 'paid') ? 'Send payment email again' : 'Send payment email') + '</button>' : '') + (admin ? '<button class="btn danger" data-act="bankundo">Undo paid</button>' : '') : '') +
    (s === 'Unpaid' && inr ? '<button class="btn" data-act="edit">Edit</button>' : '') +
    (admin && s === 'Unpaid' ? '<button class="btn danger" data-act="void">Cancel invoice</button>' : '') + (lastEmail(v.id) && !lastEmail(v.id).bounced_at && !lastReply(v.id) ? '<button class="btn" data-act="write">Write to client</button>' : '') + '</div><p class="msg" id="dMsg" role="status"></p>';
  dlg.dataset.id = id; dlg.dataset.text = text;
  if (!dlg.open) dlg.showModal();
  showReply(v);
}

// ---------- emailing an invoice ----------
// The app writes the email and makes the PDF, then the server sends it from the billing mailbox.
// Until that is set up, or if it fails, the person can send it from their own mail app instead.
let mail = null;
const canPost = () => !!(post && post.ready);
// Can the server send from the billing mailbox? Remembers the answer, and asks again if there wasn't one.
let asking = null;
const askPost = () => asking || (asking = run('status', {}, EMAIL_URL).catch(() => null).then((r) => { post = r; asking = null; remember(); }));
const lastEmail = (id, kind = 'invoice') => emails.filter((m) => m.invoice_id === id && (m.kind || 'invoice') === kind && (m.status === 'sent' || m.status === 'unknown')).sort((a, b) => a.created_at.localeCompare(b.created_at)).pop();
const lastReply = (id) => emails.filter((m) => m.invoice_id === id && m.replied_at).sort((a, b) => a.replied_at.localeCompare(b.replied_at)).pop();
const when = (iso) => new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
// The number an invoice had when it was emailed, if it was changed afterwards: the client may use it as the payment reference.
const oldNumber = (v) => { const m = lastEmail(v.id), n = m && /\bINV-\d+(-\d+)*/.exec(m.subject || ''); return n && n[0] !== v.invoice_number ? n[0] : ''; };
const emailedLine = (v) => { const m = lastEmail(v.id), was = oldNumber(v);
  return !m ? '' : m.bounced_at ? '<p class="note warn">The email to ' + esc(m.to_email) + ' was not delivered. Check the address, then send it again.</p>' : m.status === 'sent' ? '<p class="muted small">Emailed to ' + esc(m.to_email) + ' on ' + esc(when(m.sent_at || m.created_at)) + '.' + (was ? ' It went out with the old number, ' + esc(was) + ', so the client may use that as the reference.' : '') + '</p>'
    : '<p class="note warn">An email to ' + esc(m.to_email) + ' on ' + esc(when(m.created_at)) + ' may not have gone. Check the Sent folder.</p>'; };
const paidEmailLine = (v) => { const m = lastEmail(v.id, 'paid');
  return !m ? '' : m.bounced_at ? '<p class="note warn">The payment email to ' + esc(m.to_email) + ' was not delivered.</p>' : m.status === 'sent' ? '<p class="muted small">Payment email sent to ' + esc(m.to_email) + ' on ' + esc(when(m.sent_at || m.created_at)) + '.</p>'
    : '<p class="note warn">The payment email to ' + esc(m.to_email) + ' may not have gone. Check the Sent folder.</p>'; };
// Every time this invoice was marked as paid or that was undone. The database writes this, so nobody can change it here.
const paidRecord = (v) => { const all = paidLog.filter((x) => x.invoice_id === v.id);
  return all.length ? '<p class="muted small">' + all.map((x) => (x.action === 'paid' ? 'Marked as paid' : 'Paid mark undone') + ' by ' + esc(x.by_name) + ' on ' + esc(when(x.at)) + '.').join('<br>') + '</p>' : ''; };
// Has someone written back since the client's last reply?
const lastAnswer = (v) => { const m = lastEmail(v.id, 'reply'), r = lastReply(v.id); return m && r && m.created_at > r.replied_at ? m : null; };
const answerLine = (v) => { const m = lastEmail(v.id, 'reply');
  return !m ? '' : m.bounced_at ? '<p class="note warn">Your reply to ' + esc(m.to_email) + ' was not delivered.</p>' : m.status === 'sent' ? '<p class="muted small">You last replied to ' + esc(m.to_email) + ' on ' + esc(when(m.sent_at || m.created_at)) + '.</p>'
    : '<p class="note warn">Your reply to ' + esc(m.to_email) + ' may not have gone. Check the Sent folder.</p>'; };
// The same news in one line for the History list, so nobody emails a client twice.
const mailMark = (v) => { const m = lastEmail(v.id), r = lastReply(v.id), a = lastAnswer(v);
  return a && a.status === 'sent' && !a.bounced_at ? '<small class="mark sent">✓ You replied ' + esc(when(a.sent_at || a.created_at)) + '</small>' : r ? '<small class="mark sent">↩ Replied ' + esc(when(r.replied_at)) + (r.reply_file ? ', with a file' : '') + '</small>' : m && m.bounced_at ? '<small class="mark unsure">Not delivered. Check the email address</small>' : !m ? (statusOf(v) === 'Cancelled' ? '' : '<small class="mark">Not emailed yet</small>') : m.status === 'sent' ? '<small class="mark sent">✓ Emailed ' + esc(when(m.sent_at || m.created_at)) + '</small>'
    : '<small class="mark unsure">Email may not have gone, check the Sent folder</small>'; };
const againText = (m, kind) => (m.unsure ? 'An email to ' + m.to + ' may already have gone on ' : (kind === 'paid' ? 'The payment email was already sent to ' : 'This invoice was already emailed to ') + m.to + ' on ') + when(m.at) + '. Send it again?';
const sendLabel = (m) => m.kind === 'reply' ? (m.replied ? 'Send reply' : 'Send') : lastEmail(m.v.id, m.kind) ? 'Send again' : m.kind === 'paid' ? 'Send email' : 'Send invoice';
const linkPart = (v) => 'You can also pay by card here:\n' + payUrl(v);
// Until the payment link is switched on in Settings, bank transfer is the only way to pay.
const noWayToPay = (v, link) => statusOf(v) === 'Unpaid' && !link && !bankReady(profile) && !v.data.payment;
const noWayText = () => 'This invoice doesn\'t tell the client how to pay. ' + (admin ? 'Add your bank transfer details in Settings first.' : 'Ask the admin to add the bank transfer details in Settings.');
const longDate = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const bodyFor = (v, link) => { const bank = bankReady(profile), due = v.data.dueDate ? ', due by ' + longDate(v.data.dueDate) : '', name = v.data.company.name;
  return ['Dear guest,',
    'Thank you for choosing ' + name + '! Your invoice is attached below.',
    'The total is ' + money(toPaise(v.total), v.data.currency) + due + '.' + (bank ? ' You can pay by bank transfer, and you\'ll find our bank details on the invoice. Please add ' + v.invoice_number + ' as the reference so we know it\'s from you.' : ''),
    link ? linkPart(v) : '',
    bank ? 'Once it\'s done, just reply with a screenshot of the transfer and we\'ll take care of the rest.' : '',
    'If you have any questions, we\'re always happy to help.',
    'Warm regards,\n' + name].filter(Boolean).join('\n\n'); };

// ---------- replies ----------
// The server looks in the billing mailbox. A reply is never proof of payment, so nothing here marks an invoice as paid.
let checking = null, askedAt = 0;
const opened = new Map(); // replies already read, so opening the invoice again is quick
function askReplies(loud) {
  if (!user || (document.hidden && !loud)) return null;
  if (checking) return loud ? checking.then(() => askReplies(true)) : checking; // someone who presses Refresh gets a look that starts after the press
  if (!loud && Date.now() - askedAt < 15000) return null;
  askedAt = Date.now(); say('hReplies', 'Checking for replies…');
  return checking = (async () => {
    let looked = false;
    try {
      let r = await run('replies', { now: !!loud }, EMAIL_URL);
      for (let i = 0; loud && r.skipped && i < 3; i++) { await new Promise((done) => setTimeout(done, 3000)); r = await run('replies', { now: true }, EMAIL_URL); }
      const had = new Map(emails.map((m) => [m.id, m.replied_at]));
      emails = await fetchAll('invoice_emails', 'id'); renderList(); remember();
      const news = emails.filter((m) => m.replied_at && had.has(m.id) && had.get(m.id) !== m.replied_at).map((m) => invoices.find((v) => v.id === m.invoice_id)).filter(Boolean);
      if (news.length) {
        toast('New reply from ' + news.map((v) => v.client_name).join(', '));
        if (dlg.open && !mail && news.some((v) => v.id === dlg.dataset.id)) openDetail(dlg.dataset.id);
      }
      say('hReplies', r.failed ? 'Replies can\'t be checked right now' + (r.checkedAt ? '. Last checked ' + when(r.checkedAt) : '') + '. Look in the billing inbox.' : r.checkedAt ? 'Replies last checked ' + when(r.checkedAt) + '.' : '', r.failed ? 'err' : '');
      looked = !r.failed && !r.skipped;
    } catch (err) { say('hReplies', 'Replies can\'t be checked right now. Look in the billing inbox.', 'err'); }
    checking = null; return looked;
  })();
}
async function showReply(v) {
  const r = lastReply(v.id), box = $('reply'); if (!r || !box) return;
  const key = v.id + r.replied_at, here = () => box.isConnected;
  try {
    if (!opened.has(key)) opened.set(key, run('reply', { invoiceId: v.id }, EMAIL_URL).then((x) => x.replies.map((p) => ({ ...p, files: p.files.map(({ name, type, base64 }) =>
      ({ name, type, url: URL.createObjectURL(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type })) })) }))));
    const all = await opened.get(key); if (!here()) return;
    box.innerHTML = all.map((p, n) => replyCard(p, n)).join('') || '<p class="note">The reply is no longer in the billing inbox. It may have been moved or deleted.</p>';
  } catch (err) { opened.delete(key); if (here()) box.innerHTML = '<p class="note warn">' + esc(explain(err)) + '</p>'; }
}
// What the client wrote is shown as plain text. Their files are only ever pictures or PDFs, checked by the server.
const replyCard = (p, n) => '<div class="reply"><p><b>Reply from ' + esc(p.from) + '</b><br><span class="muted small">' + esc(when(p.at)) + (p.spam ? ', found in the Spam folder' : '') + '</span></p>' +
  (p.from !== p.sentTo.toLowerCase() ? '<p class="note warn">This came from a different address. You sent the invoice to ' + esc(p.sentTo) + '. Make sure it is really your client.</p>' : '') +
  (p.tooBig ? '<p class="muted">This reply is too big to show here. Open it in the billing inbox.</p>' : p.text ? '<p class="words">' + esc(p.text) + '</p>' : p.files.length || p.others.length ? '' : '<p class="muted">No message.</p>') +
  p.files.map((f) => '<a href="' + f.url + '" target="_blank" rel="noopener">' + (f.type === 'application/pdf' ? 'Open ' + esc(f.name) : '<img src="' + f.url + '" alt="' + esc(f.name) + '">') + '</a>').join('') +
  (p.others.length ? '<p class="muted small">Also attached, open in the billing inbox: ' + esc(p.others.join(', ')) + '</p>' : '') +
  '<div class="acts"><button class="btn" data-act="answer" data-n="' + n + '">Reply</button></div></div>';

async function openMail(v) {
  // Sending may only have been unreachable when the app started, so ask again before falling back.
  if (!canPost()) { say('dMsg', 'One moment…'); await askPost(); if (!dlg.open || dlg.dataset.id !== v.id) return; }
  const link = wantsLink();
  mail = { kind: 'invoice', v, link, file: null, id: crypto.randomUUID() };
  dlg.innerHTML = '<div class="dhead"><h2 id="dTitle">Email ' + esc(v.invoice_number) + '</h2><button class="x" data-act="close" aria-label="Close">×</button></div>' +
    (canPost() ? '<p class="muted small">From ' + esc(post.mailbox) + ', with the PDF attached. Replies go there too.</p>' : '<p class="note warn">The app can\'t reach the billing mailbox right now, so nothing can be sent from it. Check the internet, then press Try again.</p>') + emailedLine(v) +
    '<label>To<input id="mTo" type="email" inputmode="email" autocomplete="off" value="' + esc(v.data.billTo.email || '') + '"></label>' +
    '<label>Subject<input id="mSubject" value="' + esc('Invoice ' + v.invoice_number + ' from ' + v.data.company.name) + '"></label>' +
    '<label>Message<textarea id="mBody" rows="11">' + esc(bodyFor(v, link)) + '</textarea></label>' +
    (linkWorks() ? '<label class="check"><input id="mLink" type="checkbox"' + (link ? ' checked' : '') + '>Include the payment link</label>'
      : '') + (noWayToPay(v, link) ? '<p class="note warn" id="mWarn">' + noWayText() + '</p>' : '') +
    '<div class="acts">' + (canPost() ? '<button class="btn primary" data-act="post" disabled>Making the PDF…</button>' : '<button class="btn primary" data-act="mail">Try again</button>') + '<button class="btn" data-act="send" disabled>Use my own email app</button><button class="btn" data-act="copytext">Copy message</button><button class="btn" data-act="back">Back</button></div>' +
    '<p class="msg" id="dMsg" role="status"></p>';
  dlg.scrollTop = 0;
  if ($('mLink')) $('mLink').onchange = () => {
    const was = bodyFor(v, mail.link), on = $('mLink').checked, text = $('mBody').value, part = linkPart(v);
    // Keep a message the person has changed: only the link is put in or taken out.
    $('mBody').value = text === was ? bodyFor(v, on) : on ? text + '\n\n' + part : text.replace(part, '').replace(/\n{3,}/g, '\n\n').trim();
    if ($('mWarn')) $('mWarn').hidden = on;
    mail.link = on; prepareMail();
  };
  prepareMail();
}
// Made ahead of the tap: phones only open the share sheet straight after a tap.
async function prepareMail() {
  const m = mail, link = m.link, own = dlg.querySelector('[data-act=send]'), b = dlg.querySelector('[data-act=post]');
  if (own) own.disabled = true; if (b) { b.disabled = true; b.textContent = 'Making the PDF…'; } m.file = null;
  try {
    const file = await makePdf(m.v, 'pdf', link);
    if (mail !== m || m.link !== link || !(own || b).isConnected) return; // closed or changed meanwhile
    m.file = file; const stop = noWayToPay(m.v, link); if (own) own.disabled = stop; if (b) { b.disabled = stop; b.textContent = sendLabel(m); }
  } catch (err) { if (mail === m) say('dMsg', explain(err), 'err'); }
}
const toBase64 = (file) => new Promise((done, no) => { const f = new FileReader(); f.onload = () => done(f.result.split(',')[1]); f.onerror = () => no(new Error('The PDF could not be read.')); f.readAsDataURL(file); });
const isAddress = (to) => /^[^\s@,?&]+@[^\s@,?&]+\.[^\s@,?&]+$/.test(to);
async function postMail(again) {
  const m = mail, b = dlg.querySelector('[data-act=post]'), to = m.to || $('mTo').value.trim();
  if (m.busy) return;
  if (!m.to && !isAddress(to)) { say('dMsg', 'Enter the client\'s email address.', 'err'); return $('mTo').focus(); }
  if (!$('mBody').value.trim()) { say('dMsg', 'Write a message first.', 'err'); return $('mBody').focus(); }
  const all = [...dlg.querySelectorAll('.acts button, input, textarea')], here = () => mail === m && b.isConnected;
  m.busy = true; all.forEach((x) => { x.disabled = true; }); b.textContent = 'Sending…'; say('dMsg', 'Sending. Keep this open.');
  let ask = null;
  try {
    // The same id on every try, so a retry after a lost connection can't send it twice.
    const r = await run('send', { kind: m.kind, sendId: m.id, invoiceId: m.v.id, updatedAt: m.v.updated_at, to, subject: m.subject || $('mSubject').value, text: $('mBody').value, references: m.references, pdf: m.file ? await toBase64(m.file) : undefined, again }, EMAIL_URL);
    if (m.key) answers.delete(m.key);
    emails = await fetchAll('invoice_emails', 'id').catch(() => [...emails, { kind: m.kind, invoice_id: m.v.id, to_email: r.to, status: 'sent', sent_at: r.at, created_at: r.at }]);
    renderList();
    remember(); toast('Sent to ' + r.to);
    if (here()) { openDetail(m.v.id); say('dMsg', 'Sent to ' + r.to + '.' + (r.copied === false ? ' A copy could not be saved in the Sent folder.' : ''), 'good'); }
    return;
  } catch (err) {
    if (err.failed || err.unsure) m.id = crypto.randomUUID(); // that try is over; the next one is a new email
    if (err.already) ask = err.already;
    else if (here()) say('dMsg', err.offline ? 'The connection was lost. Press Send again: it won\'t be sent twice.' : explain(err), 'err');
    else toast(m.v.invoice_number + ': ' + explain(err));
  } finally {
    m.busy = false;
    if (here()) { all.forEach((x) => { x.disabled = false; }); b.textContent = sendLabel(m); }
  }
  if (ask && here()) {
    say('dMsg', '');
    if (confirm(againText(ask, m.kind))) return postMail(true);
  }
}
async function sendMail() {
  const to = $('mTo').value.trim(), subject = $('mSubject').value.trim(), text = $('mBody').value;
  if (!isAddress(to)) { say('dMsg', 'Enter the client\'s email address.', 'err'); return $('mTo').focus(); }
  const before = lastEmail(mail.v.id);
  if (before && !before.bounced_at && !confirm(againText({ to: before.to_email, at: before.sent_at || before.created_at, unsure: before.status === 'unknown' }))) return;
  if (canShare(mail.file)) {
    navigator.clipboard && navigator.clipboard.writeText(to).catch(() => {}); // a share sheet can't fill in "To"
    if (await deliver(mail.file, { title: subject, text })) say('dMsg', 'Choose your email app, then paste ' + to + ' into To. The address is copied.', 'good');
    return;
  }
  download(mail.file);
  location.href = 'mailto:' + encodeURIComponent(to).replace('%40', '@') + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(text.replace(/\n/g, '\r\n'));
  say('dMsg', 'Attach ' + mail.file.name + ' from your Downloads, then press send. If no email opened, use Copy message and paste it into your webmail.', 'good');
}
// ---------- an invoice is paid ----------
const paidTo = (v) => { const m = lastEmail(v.id); return m && !m.bounced_at ? m.to_email : (v.data.billTo && v.data.billTo.email) || ''; };
const paidBody = (v) => ['Dear guest,', 'We\'ve received your payment of ' + money(toPaise(v.total), v.data.currency) + ' for invoice ' + v.invoice_number + '. Thank you! Your paid invoice is attached.',
  'If you need anything, just reply to this email and we\'ll be happy to help.', 'Warm regards,\n' + v.data.company.name].join('\n\n');
const paidFields = (v) => '<label>To<input id="mTo" type="email" inputmode="email" autocomplete="off" value="' + esc(paidTo(v)) + '"></label><label>Message<textarea id="mBody" rows="9">' + esc(paidBody(v)) + '</textarea></label>';
// "85000", "85,000", "Rs 85,000.00" and "₹85,000" are all the same amount.
const typedPaise = (s) => { const t = String(s).replace(/^\s*(₹|rs\.?|inr)/i, '').replace(/[,\s]/g, ''); return /^\d+(\.\d{1,2})?$/.test(t) ? toPaise(t) : NaN; };
// Only the admin can undo it, so the amount has to be typed first.
function openPaid(v) {
  mail = { kind: 'mark', v };
  const m = lastEmail(v.id, 'paid'), told = !!m && !m.bounced_at; // marked before, then undone
  dlg.innerHTML = '<div class="dhead"><h2 id="dTitle">Mark ' + esc(v.invoice_number) + ' as paid</h2><button class="x" data-act="close" aria-label="Close">×</button></div>' +
    '<p><b>' + esc(v.client_name) + '</b><br>' + money(toPaise(v.total), v.data.currency) + '</p>' +
    '<p class="note warn"><b>Check that the money is in the bank account first.</b> ' + (admin ? 'Every paid mark and undo is recorded.' : 'Only the admin can undo this.') + '</p>' +
    '<label>Type the amount you received<input id="pAmount" inputmode="decimal" autocomplete="off"></label>' +
    '<label class="check"' + (paidTo(v) ? '' : ' hidden') + '><input id="pEmail" type="checkbox"' + (paidTo(v) && !told ? ' checked' : '') + '' + (told ? '>Email the client again' : '>Email the client that you\'ve received it') + '</label>' + paidEmailLine(v) + '<div id="pMail">' + paidFields(v) + '<p class="muted small">An email can\'t be taken back once it\'s sent.</p></div>' +
    '<div class="acts"><button class="btn primary" data-act="paidyes" disabled></button><button class="btn" data-act="back">Back</button></div><p class="msg" id="dMsg" role="status"></p>';
  dlg.scrollTop = 0;
  const b = dlg.querySelector('[data-act=paidyes]'), look = () => { $('pMail').hidden = !$('pEmail').checked; b.textContent = $('pEmail').checked ? 'Mark as paid and email' : 'Mark as paid'; b.disabled = !$('pAmount').value.trim(); };
  $('pEmail').onchange = look; $('pAmount').oninput = () => { say('dMsg', ''); look(); }; look(); $('pAmount').focus();
}
async function markPaid(v) {
  const m = mail, total = money(toPaise(v.total), v.data.currency), wants = $('pEmail').checked, to = $('mTo').value.trim(), text = $('mBody').value;
  if (m.busy) return;
  if (typedPaise($('pAmount').value) !== toPaise(v.total)) { say('dMsg', 'That isn\'t the amount on this invoice, which is ' + total + '. Check that you opened the right one. If bank charges made it arrive a little short and you accept it as paid in full, type ' + total + '.', 'err'); return $('pAmount').focus(); }
  if (wants && !isAddress(to)) { say('dMsg', 'Enter the client\'s email address, or untick the email.', 'err'); return $('mTo').focus(); }
  if (wants && !text.trim()) { say('dMsg', 'Write a message, or untick the email.', 'err'); return $('mBody').focus(); }
  const all = [...dlg.querySelectorAll('.acts button, input, textarea')], here = () => mail === m && dlg.open;
  m.busy = true; all.forEach((x) => { x.disabled = true; }); say('dMsg', 'Marking as paid…');
  try {
    // Stop the card link first, so the client can't pay again.
    if (server && server.ready && (await run('closeOrders', { invoiceId: v.id })).paid) { await reload(); if (here()) { openDetail(v.id); say('dMsg', 'This invoice was already paid online, so nothing was changed.', 'err'); } return; }
    // Only if it is still the invoice on the screen: someone may have changed its amount on another device.
    const row = ok(await sb.from('invoices').update({ bank_paid_at: new Date().toISOString() }).eq('id', v.id).eq('updated_at', v.updated_at).select().maybeSingle());
    if (!row) { await reload(); if (here()) { openDetail(v.id); say('dMsg', 'This invoice was changed on another device, so nothing was marked. Check it, then try again.', 'err'); } return; }
    Object.assign(v, row); renderList(); toast('Marked as paid');
    paidLog = await fetchAll('invoice_paid_log', 'id').catch(() => paidLog); remember();
  } catch (err) {
    m.busy = false; if (here()) { all.forEach((x) => { x.disabled = false; }); say('dMsg', explain(err), 'err'); } else toast(v.invoice_number + ': ' + explain(err));
    return;
  }
  if (!here()) { if (wants) toast(v.invoice_number + ' is paid. The email was not sent because you closed it.'); return; }
  if (!wants) return openDetail(v.id);
  // The box was ticked with any earlier payment email in view, so there is nothing more to ask.
  await openPaidMail(v, to, text); if (mail && mail.kind === 'paid' && mail.v === v && mail.file && dlg.open) return postMail(true);
}
function openPaidMail(v, to, text) {
  mail = { kind: 'paid', v, link: false, file: null, id: crypto.randomUUID(), subject: 'Payment received for invoice ' + v.invoice_number };
  dlg.innerHTML = '<div class="dhead"><h2 id="dTitle">Payment email</h2><button class="x" data-act="close" aria-label="Close">×</button></div>' +
    '<p class="note good"><b>' + esc(v.invoice_number) + ' is marked as paid.</b></p>' + paidEmailLine(v) + paidFields(v) +
    '<div class="acts"><button class="btn primary" data-act="post" disabled>Making the PDF…</button><button class="btn" data-act="back">Back</button></div><p class="msg" id="dMsg" role="status"></p>';
  if (to !== undefined) { $('mTo').value = to; $('mBody').value = text; }
  dlg.scrollTop = 0;
  return prepareMail();
}

// ---------- writing to a client ----------
const answers = new Map(); // what was typed but not sent, so that closing the invoice doesn't lose it
const signed = (v, ...parts) => ['Dear guest,', ...parts, 'Warm regards,\n' + v.data.company.name].join('\n\n');
const lateBody = (v, replied) => signed(v, (replied ? 'Thank you so much for sending this! ' : '') + 'Your payment is still on its way to us, which is completely normal, as bank transfers can take a few days.',
  'There\'s nothing you need to do for now. We\'ll email you as soon as it arrives.', 'If you have any questions, we\'re always happy to help.');
async function openAnswer(v, n) {
  const p = ((await opened.get(v.id + lastReply(v.id).replied_at)) || [])[n];
  if (p) openWrite(v, { ...p.answer, sentTo: p.sentTo, text: p.text, replied: true });
}
// Nothing has come back yet: write in the conversation that the invoice email started.
async function openFirst(v) {
  const m = lastEmail(v.id); if (!m) return;
  if (!canPost()) { say('dMsg', 'One moment…'); await askPost(); if (!dlg.open || dlg.dataset.id !== v.id) return; }
  if (!canPost()) return say('dMsg', 'The app can\'t reach the billing mailbox right now. Try again in a minute.', 'err');
  openWrite(v, { to: m.to_email, sentTo: m.to_email, subject: 'Re: ' + m.subject, references: ['<' + m.id + '@' + post.mailbox.split('@')[1] + '>'], text: '' });
}
function openWrite(v, a) {
  const key = a.references.at(-1), empty = signed(v, ''), late = lateBody(v, a.replied);
  mail = { kind: 'reply', v, id: crypto.randomUUID(), to: a.to, subject: a.subject, references: a.references, key, replied: a.replied };
  dlg.innerHTML = '<div class="dhead"><h2 id="dTitle">' + (a.replied ? 'Reply to the client' : 'Write to the client') + '</h2><button class="x" data-act="close" aria-label="Close">×</button></div>' +
    '<p>To <b class="addr">' + esc(a.to) + '</b><br><span class="muted small">About ' + esc(v.invoice_number) + ', ' + esc(v.client_name) + '. It goes from the billing address, in the same email conversation.</span></p>' +
    (a.to.toLowerCase() !== a.sentTo.toLowerCase() ? '<p class="note warn"><b>This isn\'t the address you sent the invoice to</b>, which was ' + esc(a.sentTo) + '. Make sure it is really your client.</p>' : '') +
    (a.text ? '<div class="reply"><p class="words">' + esc(a.text.length > 600 ? a.text.slice(0, 600) + '…' : a.text) + '</p></div>' : '') +
    (statusOf(v) === 'Unpaid' ? '<div class="acts"><button class="btn" data-act="late">Use the "payment hasn\'t arrived" text</button></div>' : '') +
    '<label>Your message<textarea id="mBody" rows="10">' + esc(answers.has(key) ? answers.get(key) : empty) + '</textarea></label>' +
    '<div class="acts"><button class="btn primary" data-act="post">' + sendLabel(mail) + '</button><button class="btn" data-act="back">Back</button></div><p class="msg" id="dMsg" role="status"></p>';
  const box = $('mBody'), fill = (text) => { box.value = text; answers.set(key, text); }; box.oninput = () => answers.set(key, box.value);
  if (statusOf(v) === 'Unpaid') dlg.querySelector('[data-act=late]').onclick = () => { if (box.value.trim() === empty.trim() || box.value === late || confirm('Replace what you typed?')) fill(late); };
  dlg.scrollTop = 0; if (!answers.has(key)) { box.focus(); box.setSelectionRange(13, 13); }
}

// What a paid invoice says: how much, and when.
const paidFor = (v) => { const p = paidOf(v)[0];
  return p ? { amount: p.total_paise, at: p.paid_at } : v.bank_paid_at ? { amount: toPaise(v.total), at: v.bank_paid_at } : null; };
const extras = async (v, link) => ({ logo: (await ownerOf(v)).logo, payUrl: link && statusOf(v) === 'Unpaid' && v.data.currency === 'INR' ? payUrl(v) : '', paid: paidFor(v), bank: bankReady(profile) ? profile : null });
const makePdf = async (v, kind, link) => makeInvoice(v, kind, await extras(v, link));

// The prices typed by staff, if the invoice still matches them. Otherwise the prices on the invoice, as they are.
function typedPrices(v) {
  const f = v.data.fee, items = v.data.items, d = f && { cover: f.cover, fee: f };
  return f && f.prices && f.prices.length === items.length && items.every((l, i) => unitPrice({ rate: f.prices[i] }, d) === toPaise(l.unitPrice)) ? f : null;
}
const toDraft = (v, f = typedPrices(v)) => ({ cover: !!f && f.cover, fee: f && { fee_percent: f.fee_percent, gst_percent: f.gst_percent }, client: v.client_name, phone: v.data.billTo.phone || '', email: v.data.billTo.email || '', details: v.data.billTo.details || '', date: v.data.date, due: v.data.dueDate || '',
  discount: v.data.discount ? String(v.data.discount) : '', taxRate: String(v.data.taxRate || 0), notes: v.data.notes || '',
  items: v.data.items.map((l, i) => ({ description: l.description, qty: String(l.qty), rate: String(f ? f.prices[i] : l.unitPrice),
    note: l.note || null, off: l.discount ? String(l.discountPercent || l.discount) : null, offIn: l.discountPercent ? 'pct' : 'inr' })) });
function startFrom(d) {
  if (hasContent(draft) && !confirm('Replace the invoice you were typing?')) return;
  draft = d; keepDraft(); dlg.close(); show('edit'); renderForm();
}
dlg.addEventListener('click', async (e) => {
  if (e.target === dlg) return dlg.close();
  const b = e.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act, id = dlg.dataset.id;
  if (act === 'close') return dlg.close();
  if (!isFresh) {
    b.disabled = true; say('dMsg', 'One moment…');
    try { await fresh(); say('dMsg', ''); } catch (err) { return say('dMsg', explain(err), 'err'); } finally { b.disabled = false; }
    if (!dlg.open || dlg.dataset.id !== id) return;
  }
  const v = invoices.find((x) => x.id === id);
  if (act === 'edit') return startFrom({ id: v.id, number: v.invoice_number, ...toDraft(v) });
  if (act === 'copy') return startFrom({ id: null, ...toDraft(v), fee: null, date: today(), due: '' });
  if (act === 'mail') return openMail(v);
  if (act === 'bankpaid') return openPaid(v);
  if (act === 'paidyes') return markPaid(v);
  if (act === 'paidmail') return openPaidMail(v);
  if (act === 'answer') return openAnswer(v, Number(b.dataset.n));
  if (act === 'write') return openFirst(v);
  if (act === 'back') return openDetail(v.id);
  if (act === 'send') return sendMail();
  if (act === 'post') return postMail(!!(lastEmail(v.id, mail.kind) || {}).bounced_at); // it never arrived, so there is nothing to warn about
  if (act === 'copytext') {
    try { await navigator.clipboard.writeText($('mBody').value); say('dMsg', 'Message copied.', 'good'); } catch (err) { $('mBody').select(); say('dMsg', 'Press copy on your keyboard.'); }
    return;
  }
  if (act === 'share') {
    if (navigator.share && matchMedia('(pointer: coarse)').matches) { try { await navigator.share({ text: dlg.dataset.text }); return; } catch (err) { if (err.name === 'AbortError') return; } }
    try { await navigator.clipboard.writeText(payUrl(v)); say('dMsg', 'Payment link copied. Paste it into an email or message.', 'good'); } catch (err) { prompt('Copy this payment link:', payUrl(v)); }
    return;
  }
  b.disabled = true;
  try {
    if (act === 'pdf' || act === 'png') {
      say('dMsg', 'Making the file…');
      await deliver(await makePdf(v, act, wantsLink()));
      say('dMsg', '');
    }
    if (act === 'xlsx') { say('dMsg', 'Making the file…'); const o = await extras(v, wantsLink()), x = makeExcel(v, { ...o, ...await measure(v, o) }); await deliver(new File([x], fileName(v, act), { type: x.type })); say('dMsg', ''); }
    if (act === 'bankundo') {
      const m = lastEmail(v.id, 'paid');
      if (!confirm('Undo the paid mark on ' + v.invoice_number + '? It goes back to unpaid, and the undo is recorded.' + (m && !m.bounced_at ? ' The payment email sent to ' + m.to_email + ' can\'t be taken back.' : ''))) return;
      Object.assign(v, ok(await sb.from('invoices').update({ bank_paid_at: null }).eq('id', v.id).select().single()));
      paidLog = await fetchAll('invoice_paid_log', 'id').catch(() => paidLog);
      renderList(); remember(); openDetail(v.id); toast('Back to unpaid');
    }
    if (act === 'void') {
      if (!confirm('Cancel ' + v.invoice_number + '? It stays in your history, but the client can no longer pay it.')) return;
      if (server && server.ready && (await run('closeOrders', { invoiceId: v.id })).paid) { await reload(); openDetail(v.id); return say('dMsg', 'This invoice was just paid, so it was not cancelled.', 'err'); }
      Object.assign(v, ok(await sb.from('invoices').update({ voided_at: new Date().toISOString() }).eq('id', v.id).select().single()));
      renderList(); remember(); openDetail(v.id);
    }
  } catch (err) { say('dMsg', explain(err), 'err'); } finally { b.disabled = false; }
});
async function ownerOf(v) {
  if (v.data.fee || !v.created_by) return profile; // made here, not on the quote site
  const r = ok(await sb.from('agent_profiles').select('data').eq('user_id', v.created_by).maybeSingle());
  return (r && r.data) || {};
}

// ---------- settings ----------
const BANK = { sHolder: 'bankHolder', sBank: 'bankName', sAccount: 'bankAccount', sSwift: 'bankSwift', sIfsc: 'bankIfsc' };
const BIZ = { sName: 'companyName', sDetails: 'companyDetails', sGstin: 'gstin', sTax: 'taxRate', sPayment: 'payment', sTerms: 'terms' };
function renderSettings() {
  for (const [id, f] of Object.entries({ ...BIZ, ...BANK })) $(id).value = profile[f] == null ? '' : profile[f];
  renderLogo();
  $('rzpStatus').className = 'note ' + (server && server.ready && !server.testMode ? 'good' : 'warn');
  $('rzpStatus').textContent = !server ? 'Could not check the Razorpay connection.' : !server.ready ? 'Razorpay is not connected yet. Clients can\'t pay online until the keys are added.'
    : server.testMode ? 'Razorpay is connected in test mode. No real money moves.' : 'Razorpay is connected and taking real payments.';
  $('sPayLink').checked = !!profile.payLink;
  const f = feeOf({}); $('sFee').value = f.fee_percent; $('sFeeGst').value = f.gst_percent; renderFeeText();
}
const renderFeeText = () => {
  const rate = costRate({ fee_percent: num($('sFee').value), gst_percent: num($('sFeeGst').value) });
  $('feeText').textContent = rate >= 0 && rate < 0.5 ? 'For a price of ₹10,000, the client sees ' + money(priceWithFee(1000000, rate)) + '.' : '';
};
const renderLogo = () => { $('logoBox').innerHTML = isLogo(profile.logo) ? '<img src="' + profile.logo + '" alt="Your logo">' : '<span class="muted">No logo</span>'; $('logoRemove').hidden = !isLogo(profile.logo); };
async function saveProfile(patch, okText, msg = 'bizMsg') {
  const next = cleanAll({ ...profile, ...patch });
  say(msg, 'Saving…');
  try { ok(await sb.from('invoice_settings').upsert({ id: 1, data: next }, { onConflict: 'id' })); profile = next; remember(); renderLogo(); say(msg, okText, 'good'); return true; }
  catch (err) { say(msg, 'Not saved. ' + explain(err), 'err'); }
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
$('bankSave').addEventListener('click', () => {
  const p = Object.fromEntries(Object.entries(BANK).map(([id, f]) => [f, $(id).value.trim()]));
  for (const f of ['bankHolder', 'bankName']) p[f] = p[f].replace(/\s+/g, ' ');
  for (const f of ['bankAccount', 'bankSwift', 'bankIfsc']) p[f] = p[f].toUpperCase().replace(/\s/g, '');
  const any = Object.values(p).some(Boolean), stop = (id, t) => { say('bankMsg', t, 'err'); $(id).focus(); };
  if (any) {
    for (const [id, t] of [['sHolder', 'account name'], ['sBank', 'bank'], ['sAccount', 'account number'], ['sIfsc', 'IFSC'], ['sSwift', 'SWIFT code']]) if (!p[BANK[id]]) return stop(id, 'Enter the ' + t + '.');
    if (!/^[A-Z0-9]{6,34}$/.test(p.bankAccount)) return stop('sAccount', 'Check the account number.');
    if (!/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(p.bankSwift)) return stop('sSwift', 'Check the SWIFT code. It has 8 or 11 letters and numbers.');
    if (p.bankIfsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(p.bankIfsc)) return stop('sIfsc', 'Check the IFSC. It has 11 letters and numbers, and the fifth is a zero.');
  }
  saveProfile(p, any ? 'Saved. Unpaid invoices now show these details.' : 'Bank details removed from invoices.', 'bankMsg');
});
$('sPayLink').addEventListener('change', async () => { if (!(await saveProfile({ payLink: $('sPayLink').checked }, 'Saved.', 'linkMsg'))) $('sPayLink').checked = !!profile.payLink; });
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
for (const id of ['sFee', 'sFeeGst']) $(id).addEventListener('input', renderFeeText);
$('feeSave').addEventListener('click', async () => {
  const fee = num($('sFee').value), gst = num($('sFeeGst').value);
  if ($('sFee').value === '' || !(fee >= 0 && fee <= 20)) { say('feeMsg', 'The fee must be between 0 and 20%.', 'err'); return $('sFee').focus(); }
  if ($('sFeeGst').value === '' || !(gst >= 0 && gst <= 50)) { say('feeMsg', 'GST must be between 0 and 50%.', 'err'); return $('sFeeGst').focus(); }
  if (await saveProfile({ feePercent: fee, feeGst: gst }, 'Saved. New invoices use this. Saved invoices keep their prices.', 'feeMsg')) renderForm();
});
// Show or hide a password being typed.
const peek = (id, on) => {
  const b = document.querySelector('[data-peek=' + id + ']');
  $(id).type = on ? 'text' : 'password'; b.textContent = on ? 'Hide' : 'Show'; b.setAttribute('aria-label', on ? 'Hide password' : 'Show password');
};
for (const b of document.querySelectorAll('[data-peek]')) b.addEventListener('click', () => { peek(b.dataset.peek, $(b.dataset.peek).type === 'password'); $(b.dataset.peek).focus(); });
$('pwSave').addEventListener('click', async () => {
  const pw = $('newPw').value.trim();
  if (pw.length < 10) return say('pwMsg', 'Use at least 10 characters.', 'err');
  try { ok(await sb.auth.updateUser({ password: pw })); $('newPw').value = ''; peek('newPw', false); say('pwMsg', 'Password changed.', 'good'); } catch (err) { say('pwMsg', explain(err), 'err'); }
});
const logOut = async () => { user = null; forget(); await sb.auth.signOut({ scope: 'local' }); localStorage.removeItem(DRAFT); location.reload(); };
$('logout').addEventListener('click', logOut);
$('staffOut').addEventListener('click', () => { if (confirm('Log out?')) logOut(); });

// ---------- pages, login, start ----------
function show(view) {
  document.querySelectorAll('.view').forEach((s) => s.classList.toggle('hidden', s.id !== 'view-' + view));
  document.querySelectorAll('.tabs button').forEach((b) => b.dataset.view === view ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  $('attention').classList.toggle('hidden', view === 'settings'); $('attention').open = view === 'history'; // folded while typing an invoice
  if (view === 'settings') {
    renderSettings();
    if (!isFresh) { // never edit old settings
      const page = $('view-settings'); page.inert = true; say('bizMsg', 'One moment…');
      fresh().then(() => { renderSettings(); page.inert = false; say('bizMsg', ''); }, (err) => say('bizMsg', explain(err) + ' Then open Settings again.', 'err'));
    } else $('view-settings').inert = false;
  }
  if (view === 'history') { say('hMsg', ''); renderList(); checkPayments(false); }
  scrollTo(0, 0);
}
document.querySelector('.tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b) show(b.dataset.view); });

// What Settings starts with. Only fills in what was never saved, so a change or a removed logo stays as it is.
const DEFAULTS = { companyName: 'Horeb Tours',
  companyDetails: 'Narikkal, Kazhakoottam – Kilimanoor Rd\nKattaikonam, Thiruvananthapuram\nKerala 695584, India' };
async function withDefaults(saved) {
  const p = { ...DEFAULTS, ...saved };
  if (p.logo == null) {
    try {
      const r = await fetch('logo.png'); if (!r.ok) throw new Error('No logo file');
      const b = await r.blob();
      p.logo = await new Promise((done, no) => { const f = new FileReader(); f.onload = () => done(f.result); f.onerror = no; f.readAsDataURL(b); });
    } catch (e) { delete p.logo; } // tried again next time
  }
  // Saved once by the admin, so staff and the payment page use the same details.
  if (admin && Object.keys(p).some((k) => !(k in saved))) ok(await sb.from('invoice_settings').upsert({ id: 1, data: p }, { onConflict: 'id' }));
  return p;
}
// The last known data is kept on this device, so the app opens at once and then brings itself up to date.
// It belongs to one login, and is deleted on logout. Anything that saves, sends or makes a PDF waits for the current data.
const COPY = 'inv.copy';
const forget = () => localStorage.removeItem(COPY);
function remember() {
  if (!user || !isFresh) return;
  try { localStorage.setItem(COPY, JSON.stringify({ of: user.id, admin, profile, invoices, payments, emails, paidLog, post })); } catch (e) { forget(); } // no room: open the slower way
}
function lastKnown(id) {
  try { const c = JSON.parse(localStorage.getItem(COPY)); return c && c.of === id && Array.isArray(c.invoices) && Array.isArray(c.emails) && Array.isArray(c.payments) && Array.isArray(c.paidLog) && c.profile ? c : null; } catch (e) { return null; }
}
let isFresh = false, freshening = null;
// Resolves once the data on screen is current. Tries again if the last try failed.
const fresh = () => isFresh ? Promise.resolve() : freshening || (freshening = refresh().finally(() => { freshening = null; }));
async function refresh() {
  const { data, error } = await sb.auth.getSession();
  if (!data.session) throw error && error.name === 'AuthRetryableFetchError' ? new Error('No connection. Check the internet and try again.') : Object.assign(new Error('You have been logged out. Log in again.'), { out: true });
  const [p, role] = await Promise.all([sb.from('invoice_settings').select('data').eq('id', 1).maybeSingle().then(ok), sb.rpc('invoice_role').then(ok), reload()]);
  if (!role) { forget(); await sb.auth.signOut({ scope: 'local' }); throw Object.assign(new Error('This login isn\'t for the invoice app.'), { out: true }); }
  admin = role === 'admin';
  profile = await withDefaults((p && p.data) || {});
  isFresh = true; remember();
}
function forRole() {
  document.querySelectorAll('.admin').forEach((e) => { e.hidden = !admin; }); $('staffOut').hidden = admin;
  if (!CARDS) document.querySelectorAll('.rzp').forEach((e) => { e.hidden = true; });
}
function toLogin(text) {
  $('splash').hidden = true; $('app').classList.add('hidden'); if (dlg.open) dlg.close();
  invoices = payments = emails = paidLog = []; answers.clear(); opened.clear(); profile = {}; user = null; $('list').innerHTML = ''; // nothing of the last person stays on screen
  $('login').classList.remove('hidden'); say('loginMsg', text || '', 'err');
}
function open() {
  forRole();
  try { draft = JSON.parse(localStorage.getItem(DRAFT)); } catch (e) { draft = null; }
  if (!draft || !Array.isArray(draft.items) || !draft.items.length || typeof draft.cover !== 'boolean') draft = blank();
  $('splash').hidden = true; $('login').classList.add('hidden'); $('app').classList.remove('hidden');
  if (!admin || !CARDS) draft.cover = false;
  renderForm(); show('edit');
  setTimeout(() => loadPdf().catch(() => {}), 1500); // ready by the time an invoice is
}
async function start(u) {
  user = u; isFresh = false;
  const was = lastKnown(u.id);
  if (was) {
    ({ admin, profile, invoices, payments, emails, paidLog, post } = was); renderList(); open();
    const untouched = JSON.stringify(blank());
    try { await fresh(); } catch (err) {
      if (err.out) { forget(); return toLogin(err.message); }
      return say('hMsg', 'Showing what was saved on this device. ' + explain(err), 'err');
    }
    forRole(); renderList();
    if (JSON.stringify(draft) === untouched && !$('view-edit').contains(document.activeElement)) { draft = blank(); renderForm(); } else renderSums();
  } else { await fresh(); if (CARDS) server = await run('status', {}).catch(() => null); open(); }
  if (was && CARDS) server = await run('status', {}).catch(() => null);
  askReplies(); askPost(); // not waited for: the first screen doesn't need it
}
$('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, name = f.username.value.trim().toLowerCase(), b = f.querySelector('button.primary'), pw = f.password.value.trim(); // a copied password can bring a space with it
  if (!name || !pw) return say('loginMsg', 'Enter the username and password.', 'err');
  b.disabled = true; say('loginMsg', 'Logging in…');
  try {
    const r = ok(await sb.auth.signInWithPassword({ email: name.includes('@') ? name : name + '@invoices.local', password: pw }));
    f.password.value = ''; peek('loginPw', false); await start(r.user); say('loginMsg', '');
  } catch (err) { say('loginMsg', /invalid login/i.test(err.message) ? 'Wrong username or password.' : explain(err), 'err'); } finally { b.disabled = false; }
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

// ---------- updates ----------
// A page left open keeps running the version it started with. So look for a newer one when the person comes back
// to it, and every few minutes. The invoice being typed is kept, so reloading is safe there; anywhere else, ask.
const VERSION = Number(new URL(import.meta.url).searchParams.get('v'));
async function checkVersion() {
  let v; try { v = (await (await fetch('version.json', { cache: 'no-store' })).json()).version; } catch (e) { return; }
  if (!(v > VERSION)) return;
  const typing = dlg.open || saving || !$('view-settings').classList.contains('hidden') || !$('login').classList.contains('hidden') || (document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName));
  if (!typing && sessionStorage.getItem('inv.updated') !== String(v)) { sessionStorage.setItem('inv.updated', v); location.reload(); return; } // once, so it can't loop
  $('update').hidden = false;
}
$('updateBtn').addEventListener('click', () => location.reload());
document.addEventListener('visibilitychange', () => { if (!document.hidden) { checkVersion(); askReplies(); } });
window.addEventListener('focus', () => { checkVersion(); askReplies(); });
setInterval(checkVersion, 5 * 60000);
setInterval(() => askReplies(), 60000);
(async () => {
  let u = null; try { u = JSON.parse(localStorage.getItem('inv.auth')).user; } catch (e) { /* not logged in */ }
  if (u && lastKnown(u.id)) return start(u); // checks the login while the app is already open
  const { data } = await sb.auth.getSession();
  if (!data.session) { forget(); return toLogin(); }
  try { await start(data.session.user); } catch (err) { toLogin(explain(err)); }
})();
