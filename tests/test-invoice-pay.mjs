// Run: node tests/test-invoice-pay.mjs   (fees and payment rules, with a pretend Razorpay)
import assert from 'node:assert';
import { createHmac } from 'node:crypto';
import { quote, addedPercent, NO_FEE } from '../supabase/functions/invoice-pay/fees.js';
import { readFileSync } from 'node:fs';
import { createHandler } from '../supabase/functions/invoice-pay/handler.js';

const M = [['upi', 2, false], ['debit', 2, false], ['credit', 2, true], ['intl_credit', 3, true]]
  .map(([id, fee_percent, pass_on]) => ({ id, label: id, hint: '', fee_percent, gst_percent: 18, pass_on, enabled: true }));
const by = (id) => M.find((m) => m.id === id);

// Rs 10,000 by Indian credit card: 10000 / (1 - 0.0236) = 10241.70
assert.deepStrictEqual(quote(1000000, by('credit')), { base: 1000000, fee: 24170, total: 1024170, cost: 24170, youGet: 1000000 });
assert.deepStrictEqual(quote(1000000, by('intl_credit')), { base: 1000000, fee: 36699, total: 1036699, cost: 36699, youGet: 1000000 });
assert.deepStrictEqual(quote(1000000, by('upi')), { base: 1000000, fee: 0, total: 1000000, cost: 23600, youGet: 976400 });
assert.strictEqual(addedPercent(by('credit')).toFixed(2), '2.42');
for (let b = 100; b < 90000000; b = Math.ceil(b * 1.013) + 1) for (const m of M) { // you never end up short by more than a paisa
  const q = quote(b, m); assert(Number.isInteger(q.total)); if (m.pass_on) assert(Math.abs(q.youGet - b) <= 1, b + ' ' + m.id);
}

const T = '11111111-1111-4111-8111-111111111111';
function world(over = {}) {
  const w = { links: {}, pays: {}, rows: [], calls: [], n: 0, now: Date.parse('2026-12-27T00:00:00Z') };
  w.inv = Object.assign({ id: 'i1', invoice_number: 'INV-1', client_name: 'Asha', total: '10000.00', created_by: null, voided_at: null,
    data: { currency: 'INR', date: '2026-12-27', items: [], company: { name: 'Co' }, billTo: { phone: '+91 98765 43210', email: 'x' } } }, over);
  const db = {
    invoiceByToken: async (t) => (t === T ? w.inv : null), payments: async () => w.rows.map((r) => ({ ...r })), logo: async () => '', methods: async () => M,
    paymentByLink: async (l) => w.rows.find((r) => r.link_id === l) || null, invoicesWithOpenLinks: async () => ['i1'],
    addPayment: async (r) => { const row = { id: 'p' + ++w.n, status: 'creating', ...r }; w.rows.push(row); return { ...row }; },
    updatePayment: async (id, p) => ({ ...Object.assign(w.rows.find((r) => r.id === id), p) })
  };
  const rzp = { ready: true, testMode: false,
    get: async (p) => { const [, kind, id] = p.split('/'); return kind === 'payments' ? w.pays[id] : w.links[id]; },
    post: async (p, b) => {
      w.calls.push([p, b]);
      if (p.endsWith('/cancel')) { const l = w.links[p.split('/')[2]]; if (l.status !== 'created') throw Object.assign(new Error('already ' + l.status), { razorpay: true }); l.status = 'cancelled'; return l; }
      if (w.fail) throw Object.assign(new Error(w.fail), { razorpay: true });
      const id = 'plink_' + ++w.n; return (w.links[id] = { id, status: 'created', short_url: 'https://rzp.io/' + id, amount: b.amount, payments: null });
    } };
  w.payLink = (id, pay) => { w.links[id].status = 'paid'; w.links[id].payments = [{ payment_id: 'pay_' + id }]; w.pays['pay_' + id] = { fee: 24170, created_at: w.now / 1000, ...pay }; };
  w.rzp = rzp; w.staff = false;
  const h = createHandler({ db, rzp, isStaff: async () => w.staff, webhookSecret: 'whsec', payPage: 'https://pay', now: () => w.now, log: () => {} });
  w.raw = (body, headers = {}) => h(new Request('https://f', { method: 'POST', body, headers }));
  w.do = async (action, args = {}) => { const r = await w.raw(JSON.stringify({ action, token: T, ...args })); return { code: r.status, ...(await r.json()) }; };
  return w;
}

// Every option in the database can be paid, and the no-fee list matches the database rule.
const sql = readFileSync(new URL('../supabase/invoice-payments.sql', import.meta.url), 'utf8');
const seeded = [...sql.matchAll(/^  \('(\w+)',.*?,\s+([\d.]+),\s+(true|false),\s+(true|false),\s+\d+\)/gm)];
assert.strictEqual(seeded.length, 12);
assert.deepStrictEqual(sql.match(/id in \((.*?)\)/)[1].replace(/'/g, '').split(', '), NO_FEE);
M.splice(0, M.length, ...seeded.map(([, id, fee, pass]) => ({ id, label: id, hint: '', fee_percent: +fee, gst_percent: 18, pass_on: pass === 'true', enabled: true })));
for (const m of M) { const x = world(); assert((await x.do('pay', { method: m.id })).url, m.id); if (NO_FEE.includes(m.id)) assert.strictEqual(x.calls[0][1].amount, 1000000); }

// While Razorpay charges nothing, a 0% rate means the client pays exactly the invoice and no fee is mentioned.
{
  const m = by('credit'), was = m.fee_percent; m.fee_percent = 0;
  const x = world(); await x.do('pay', { method: 'credit' });
  assert.strictEqual(x.calls[0][1].amount, 1000000); assert.strictEqual(x.calls[0][1].description, 'Invoice INV-1');
  assert.strictEqual(x.rows[0].fee_paise, 0); assert.strictEqual(addedPercent(m), 0);
  assert.strictEqual((await x.do('info')).methods.find((o) => o.id === 'credit').fee, 0);
  m.fee_percent = was;
}

// The server works out the amount; an amount sent by the browser is ignored.
let w = world();
let r = await w.do('pay', { method: 'credit', amount: 1, total: 1 });
assert.strictEqual(r.url, 'https://rzp.io/plink_2');
let sent = w.calls[0][1];
assert.strictEqual(sent.amount, 1024170); assert.strictEqual(sent.customer.contact, '+919876543210'); assert(!('email' in sent.customer));
assert.deepStrictEqual(sent.options.checkout.config.display.blocks.chosen.instruments, [{ method: 'card', types: ['credit'] }]);
// Same choice again: same link. Another choice: the first link is closed.
assert.strictEqual((await w.do('pay', { method: 'credit' })).url, r.url);
r = await w.do('pay', { method: 'upi' });
assert.strictEqual(w.links.plink_2.status, 'cancelled');
assert.strictEqual(w.calls.at(-1)[1].amount, 1000000);
// Paid: recorded from what Razorpay says, and no second payment is offered.
w.payLink('plink_4', { method: 'upi' });
r = await w.do('info'); assert.strictEqual(r.paid.total, 1000000); assert.strictEqual(w.rows[1].refund_due_paise, 0);
assert.deepStrictEqual(await w.do('pay', { method: 'credit' }), { code: 200, paid: true });

// Invoice changed after a link was made: a new link with the new amount.
w = world(); await w.do('pay', { method: 'upi' }); w.inv.total = '500.00'; await w.do('pay', { method: 'upi' });
assert.strictEqual(w.links.plink_2.status, 'cancelled'); assert.strictEqual(w.calls.at(-1)[1].amount, 50000);
// A link about to expire is replaced.
w = world(); await w.do('pay', { method: 'upi' }); w.now += 23.8 * 3600e3; await w.do('pay', { method: 'upi' }); assert.strictEqual(w.rows.length, 2);

// Paid a moment before the switch: Razorpay refuses the cancel, and the payment is recorded.
w = world(); await w.do('pay', { method: 'credit' });
const realGet = w.rzp.get; let first = true;
w.rzp.get = async (p) => { const v = structuredClone(await realGet(p)); if (first) { first = false; w.payLink('plink_2', { method: 'card', card: { type: 'credit', network: 'Visa' }, international: false }); } return v; };
assert.strictEqual((await w.do('pay', { method: 'upi' })).paid, true);
assert.strictEqual(w.rows.length, 1); assert.strictEqual(w.rows[0].status, 'paid');

// A debit card used on a credit link: the fee is flagged to give back.
w = world(); await w.do('pay', { method: 'credit' }); w.payLink('plink_2', { method: 'card', card: { type: 'debit' }, international: false });
await w.do('info'); assert.strictEqual(w.rows[0].refund_due_paise, 24170);

// Same for a debit card used on an EMI link.
w = world(); await w.do('pay', { method: 'credit' }); w.payLink('plink_2', { method: 'emi', card: { type: 'debit' } });
await w.do('info'); assert.strictEqual(w.rows[0].refund_due_paise, 24170);

// Webhook: only a correct signature is accepted; repeats do nothing.
w = world(); await w.do('pay', { method: 'credit' }); w.payLink('plink_2', { method: 'card', card: { type: 'credit' }, international: true });
const msg = JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: 'plink_2' } } } });
const sig = createHmac('sha256', 'whsec').update(msg).digest('hex');
assert.strictEqual((await w.raw(msg, { 'x-razorpay-signature': 'a'.repeat(64) })).status, 401);
assert.strictEqual((await w.raw(msg + ' ', { 'x-razorpay-signature': sig })).status, 401);
assert.strictEqual(w.rows[0].status, 'open');
for (let i = 0; i < 2; i++) assert.strictEqual((await w.raw(msg, { 'x-razorpay-signature': sig })).status, 200);
assert.strictEqual(w.rows[0].status, 'paid'); assert.strictEqual(w.rows[0].international, true);

// Staff-only actions, bad tokens, voided and foreign currency invoices, Razorpay off or failing.
w = world(); for (const a of ['refresh', 'closeLinks', 'status']) assert.strictEqual((await w.do(a, { invoiceId: 'i1' })).code, 401);
assert.strictEqual((await w.do('constructor')).code, 400);
await w.do('pay', { method: 'credit' }); w.staff = true;
assert.strictEqual((await w.do('closeLinks', { invoiceId: 'i1' })).paid, false); assert.strictEqual(w.rows[0].status, 'cancelled');
assert.strictEqual((await w.do('info', { token: T.replace('1', '2') })).code, 404); assert.strictEqual((await w.do('info', { token: 'x' })).code, 404);
assert.strictEqual((await world({ voided_at: 'x' }).do('pay', { method: 'upi' })).code, 400);
assert.strictEqual((await world({ data: { currency: 'SGD' } }).do('pay', { method: 'upi' })).code, 400);
w = world(); w.rzp.ready = false; assert.strictEqual((await w.do('pay', { method: 'upi' })).code, 503); assert.strictEqual((await w.do('info')).ready, false);
w = world(); w.fail = 'amount exceeds maximum'; r = await w.do('pay', { method: 'upi' }); assert.strictEqual(r.code, 502); assert.match(r.error, /exceeds/); assert.strictEqual(w.rows[0].status, 'failed');
// A test payment does not count once the live keys are in.
w = world(); w.rzp.testMode = true; await w.do('pay', { method: 'upi' }); w.payLink('plink_2', { method: 'upi' }); assert((await w.do('info')).paid);
w.rzp.testMode = false; assert.strictEqual((await w.do('info')).paid, null);
console.log('invoice payment tests ok');
