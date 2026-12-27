// Run: node tests/test-invoice-pay.mjs   (fees and payment rules, with a pretend Razorpay)
import assert from 'node:assert';
import { createHmac } from 'node:crypto';
import { quote, addedPercent, NO_FEE, costRate, priceWithFee, received } from '../supabase/functions/invoice-pay/fees.js';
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


// ---------- the fee built into the price ----------
const RATE = costRate({ fee_percent: 3, gst_percent: 18 }); // 3.54%
assert.strictEqual(priceWithFee(1000000, RATE), 1036700); // Rs 10,000 -> Rs 10,367
assert.strictEqual(received(1036700, RATE), 1000001);
assert.strictEqual(priceWithFee(1000000, 0), 1000000); assert.strictEqual(priceWithFee(0, RATE), 0);
assert.strictEqual(priceWithFee(9646, RATE), 10000); // exactly Rs 100, not pushed up to Rs 101
for (let b = 1; b < 90000000; b = Math.ceil(b * 1.013) + 1) for (const r of [RATE, 0.0236, 0.0118]) {
  const p = priceWithFee(b, r); assert(p % 100 === 0 && received(p, r) >= b && received(p - 100, r) <= b, b + ' at ' + r); // never short, and never a rupee too much
}

// The rates kept for later match the database rule.
const sql = readFileSync(new URL('../supabase/invoice-payments.sql', import.meta.url), 'utf8');
assert.strictEqual([...sql.matchAll(/^  \('(\w+)',.*?,\s+([\d.]+),\s+(true|false),\s+(true|false),\s+\d+\)/gm)].length, 12);
assert.deepStrictEqual(sql.match(/id in \((.*?)\)/)[1].replace(/'/g, '').split(', '), NO_FEE);

// ---------- payments ----------
const T = '11111111-1111-4111-8111-111111111111';
function world(over = {}) {
  const w = { pays: {}, tries: {}, rows: [], calls: [], n: 0, now: Date.parse('2026-12-27T00:00:00Z') };
  w.inv = Object.assign({ id: 'i1', invoice_number: 'INV-1', client_name: 'Asha', total: '10367.00', created_by: null, voided_at: null,
    data: { currency: 'INR', date: '2026-12-27', items: [{ description: 'Trip', qty: 1, unitPrice: 10367, amount: 10367 }], company: { name: 'Co' },
      fee: { want: 10000, prices: [10000] }, billTo: { phone: '+91 98765 43210', email: 'x' } } }, over);
  const db = {
    invoiceByToken: async (t) => (t === T ? w.inv : null), payments: async () => w.rows.map((r) => ({ ...r })), logo: async () => '',
    paymentByOrder: async (o) => w.rows.find((r) => r.order_id === o) || null, invoicesWithOpenOrders: async () => ['i1'],
    addPayment: async (r) => { const row = { id: 'p' + ++w.n, status: 'creating', ...r }; w.rows.push(row); return { ...row }; },
    updatePayment: async (id, p) => ({ ...Object.assign(w.rows.find((r) => r.id === id), p) })
  };
  w.rzp = { ready: true, testMode: false, keyId: 'rzp_live_x',
    get: async (p) => { const [, kind, id, more] = p.split('/'); return more === 'payments' ? { items: w.tries[id].map((x) => ({ id: x.id, status: x.status, amount: x.amount })) } : kind === 'payments' ? w.pays[id] : null; },
    post: async (p, b) => {
      if (w.fail) throw Object.assign(new Error(w.fail), { razorpay: true });
      w.calls.push([p, b]);
      if (p.endsWith('/capture') && w.onlyCapture && b.amount !== w.onlyCapture) throw Object.assign(new Error('amount'), { razorpay: true });
      if (p.endsWith('/capture')) { const x = w.pays[p.split('/')[2]]; x.status = 'captured'; return x; }
      const id = 'order_' + ++w.n; w.tries[id] = []; return { id, status: 'created' };
    } };
  w.pay = (order, pay = {}) => { const x = { id: 'pay_' + ++w.n, status: 'captured', amount: 1036700, method: 'upi', fee: 24466, created_at: w.now / 1000, ...pay }; w.pays[x.id] = x; w.tries[order].push(x); return x; };
  w.staff = false;
  const h = createHandler({ db, rzp: w.rzp, isStaff: async () => w.staff, webhookSecret: 'whsec', now: () => w.now, log: () => {} });
  w.raw = (body, headers = {}) => h(new Request('https://f', { method: 'POST', body, headers }));
  w.do = async (action, args = {}) => { const r = await w.raw(JSON.stringify({ action, token: T, ...args })); return { code: r.status, ...(await r.json()) }; };
  w.hook = async (order, event = 'order.paid') => { const msg = JSON.stringify({ event, payload: event === 'order.paid' ? { order: { entity: { id: order } } } : { payment: { entity: { order_id: order } } } });
    return (await w.raw(msg, { 'x-razorpay-signature': createHmac('sha256', 'whsec').update(msg).digest('hex') })).status; };
  return w;
}

// The server works out the amount; one sent by the browser is ignored. The client never learns about the fee.
let w = world();
let r = await w.do('pay', { amount: 1, total: 1 });
assert.deepStrictEqual(r, { code: 200, key: 'rzp_live_x', orderId: 'order_2', amount: 1036700, prefill: { name: 'Asha', contact: '+919876543210' } });
assert.strictEqual(w.calls[0][0], '/orders'); assert.strictEqual(w.calls[0][1].amount, 1036700); assert.strictEqual(w.calls[0][1].payment.capture, 'automatic');
assert(!/fee|want|1000000|"prices"/i.test(JSON.stringify(await w.do('info'))));
// Opening the page again reuses the order, so it can only be paid once. A failed try changes nothing.
assert.strictEqual((await w.do('pay')).orderId, 'order_2'); w.pay('order_2', { status: 'failed' });
assert.strictEqual((await w.do('info')).paid, null); assert.strictEqual((await w.do('pay')).orderId, 'order_2'); assert.strictEqual(w.rows.length, 1);
// Paid: recorded from what Razorpay says, and no second payment is offered.
w.pay('order_2', { method: 'card', card: { type: 'debit', network: 'Visa' }, international: true, fee: 36700 });
r = await w.do('info'); assert.strictEqual(r.paid.total, 1036700);
assert.deepStrictEqual([w.rows[0].card_type, w.rows[0].card_network, w.rows[0].international, w.rows[0].razorpay_fee_paise], ['debit', 'Visa', true, 36700]);
assert.deepStrictEqual(await w.do('pay'), { code: 200, paid: true });

// Customer Fee Bearer: the client pays the invoice plus a fee. Still paid, whichever way Razorpay reports the amount.
for (const pay of [{ amount: 1061100, fee: 24400 }, { amount: 1036700, fee: 24400, fee_bearer: 'customer' }]) {
  w = world(); await w.do('pay'); w.pay('order_2', pay); assert.strictEqual(await w.hook('order_2'), 200);
  assert.deepStrictEqual([w.rows[0].status, w.rows[0].total_paise, w.rows[0].paid_paise], ['paid', 1036700, 1061100]);
}
// Not collected yet, and Razorpay wants the amount without the fee.
w = world(); await w.do('pay'); w.pay('order_2', { status: 'authorized', amount: 1061100 }); w.onlyCapture = 1036700;
assert((await w.do('info')).paid); assert.strictEqual(w.calls.at(-1)[1].amount, 1036700);
// Marked as paid by bank transfer: shown as paid and never offered for payment. Undone, it can be paid again.
w = world(); w.inv.bank_paid_at = '2026-12-28T00:00:00Z';
assert.deepStrictEqual((await w.do('info')).paid, { total: 1036700, at: '2026-12-28T00:00:00Z', paymentId: null, test: false });
assert.deepStrictEqual(await w.do('pay'), { code: 200, paid: true }); assert.strictEqual(w.calls.length, 0);
w.inv.bank_paid_at = null; assert.strictEqual((await w.do('pay')).orderId, 'order_2');
// The payment page only warns about a fee when the prices don't already include it.
assert.strictEqual((await world().do('info')).extra, true);
w = world(); w.inv.data.fee.cover = true; assert.strictEqual((await w.do('info')).extra, false);

// Approved but not collected: the server collects it. If that fails, it stays unpaid and is tried again.
w = world(); await w.do('pay'); w.pay('order_2', { status: 'authorized' }); w.fail = 'busy';
assert.strictEqual((await w.do('info')).paid, null); w.fail = ''; assert((await w.do('info')).paid); assert.match(w.calls.at(-1)[0], /capture$/);

// Invoice changed: the old order is closed and a new one has the new amount.
w = world(); await w.do('pay'); w.inv.total = '500.00'; r = await w.do('pay');
assert.strictEqual(r.amount, 50000); assert.deepStrictEqual(w.rows.map((x) => x.status), ['cancelled', 'open']);
// The client still had the old window open and paid there: recorded, and the new order is closed.
w.pay('order_2'); assert.strictEqual(await w.hook('order_2'), 200);
assert.deepStrictEqual(w.rows.map((x) => x.status), ['paid', 'cancelled']); assert.deepStrictEqual(await w.do('pay'), { code: 200, paid: true });
// Money only approved on a closed order is not collected; Razorpay returns it.
w = world(); await w.do('pay'); w.staff = true; await w.do('closeOrders', { invoiceId: 'i1' }); w.pay('order_2', { status: 'authorized' });
await w.hook('order_2', 'payment.authorized'); assert.strictEqual(w.rows[0].status, 'cancelled'); assert.strictEqual(w.calls.length, 1);
// Paid a moment before the invoice was changed: staff are told.
w = world(); await w.do('pay'); w.staff = true; w.pay('order_2'); assert.strictEqual((await w.do('closeOrders', { invoiceId: 'i1' })).paid, true); assert.strictEqual(w.rows[0].status, 'paid');

// Webhook: only a correct signature is accepted; repeats and unknown orders do nothing.
w = world(); await w.do('pay'); w.pay('order_2');
const msg = JSON.stringify({ event: 'order.paid', payload: { order: { entity: { id: 'order_2' } } } }), sig = createHmac('sha256', 'whsec').update(msg).digest('hex');
assert.strictEqual((await w.raw(msg, { 'x-razorpay-signature': 'a'.repeat(64) })).status, 401);
assert.strictEqual((await w.raw(msg + ' ', { 'x-razorpay-signature': sig })).status, 401); assert.strictEqual(w.rows[0].status, 'open');
assert.strictEqual(await w.hook('order_other'), 200); assert.strictEqual(w.rows[0].status, 'open');
for (let i = 0; i < 2; i++) assert.strictEqual(await w.hook('order_2'), 200);
assert.strictEqual(w.rows[0].status, 'paid');

// Staff-only actions, bad tokens, voided and foreign currency invoices, Razorpay off or failing.
w = world(); for (const a of ['refresh', 'closeOrders', 'status']) assert.strictEqual((await w.do(a, { invoiceId: 'i1' })).code, 401);
assert.strictEqual((await w.do('constructor')).code, 400);
await w.do('pay'); w.staff = true;
assert.strictEqual((await w.do('closeOrders', { invoiceId: 'i1' })).paid, false); assert.strictEqual(w.rows[0].status, 'cancelled');
assert.strictEqual((await w.do('info', { token: T.replace('1', '2') })).code, 404); assert.strictEqual((await w.do('info', { token: 'x' })).code, 404);
assert.strictEqual((await world({ voided_at: 'x' }).do('pay')).code, 400);
assert.strictEqual((await world({ data: { currency: 'SGD' } }).do('pay')).code, 400);
w = world(); w.rzp.ready = false; assert.strictEqual((await w.do('pay')).code, 503); assert.strictEqual((await w.do('info')).ready, false);
w = world(); w.fail = 'amount exceeds maximum'; r = await w.do('pay'); assert.strictEqual(r.code, 502); assert.match(r.error, /exceeds/); assert.strictEqual(w.rows[0].status, 'failed');
// A test payment does not count once the live keys are in.
w = world(); w.rzp.testMode = true; await w.do('pay'); w.pay('order_2'); assert((await w.do('info')).paid);
w.rzp.testMode = false; assert.strictEqual((await w.do('info')).paid, null);
console.log('invoice payment tests ok');
