// All the payment rules, kept free of Supabase and Razorpay details so they can be tested
// (tests/test-invoice-pay.mjs). index.ts supplies `db`, `rzp` and `isStaff`.
import { toPaise } from './fees.js';

export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export function createHandler({ db, rzp, isStaff, webhookSecret, now = () => Date.now(), log = console.error }) {
  const testMode = () => rzp.testMode;

  // ---------- keeping our records in step with Razorpay ----------
  // Always asks Razorpay; never trusts an amount or "paid" flag sent by a browser or webhook body.
  // `again` also looks at a payment that was closed here: Razorpay can't cancel an order, so a client
  // who left the payment window open could still pay it.
  async function settle(p, again) {
    if (!(p.status === 'open' || (again && p.status === 'cancelled')) || !p.order_id) return p;
    if (!rzp.ready || p.test_mode !== testMode()) return p; // made with the other set of keys
    const tries = (await rzp.get('/orders/' + p.order_id + '/payments')).items || [];
    let pay = tries.find((x) => x.status === 'captured' || x.status === 'refunded');
    if (!pay && p.status === 'open') {
      // Approved by the bank but not collected yet. Razorpay normally does this by itself.
      const held = tries.find((x) => x.status === 'authorized');
      if (held) {
        const capture = (amount) => rzp.post('/payments/' + held.id + '/capture', { amount, currency: 'INR' }).catch(() => null);
        pay = await capture(held.amount);
        if (!pay && held.amount !== p.total_paise) pay = await capture(p.total_paise); // with the client's fee left out
      }
    }
    if (!pay) {
      // For the function's log, so a payment that keeps failing can be explained. Nothing about the client is included.
      const why = tries.map((x) => ({ id: x.id, status: x.status, method: x.method, international: x.international, amount: x.amount, fee: x.fee, tax: x.tax, fee_bearer: x.fee_bearer,
        error: [x.error_code, x.error_reason, x.error_step, x.error_source, x.error_description].filter(Boolean).join(' | ') }));
      log('not paid ' + p.order_id + ' for ' + p.total_paise + ', tries: ' + JSON.stringify(why));
      return p;
    }
    pay = await rzp.get('/payments/' + pay.id); // the full record, with the card details and Razorpay's fee
    const card = pay.card || {};
    // With Razorpay's Customer Fee Bearer the client pays the invoice plus the fee, so what they paid can be
    // more than the order. Paid or not is decided by the payment's status, never by comparing amounts.
    const feeOnTop = pay.fee_bearer === 'customer' && pay.amount === p.total_paise ? pay.fee || 0 : 0;
    return db.updatePayment(p.id, {
      status: 'paid', payment_id: pay.id, paid_method: pay.method || null,
      card_type: card.type || null, card_network: card.network || null,
      international: pay.international == null ? null : !!pay.international,
      paid_paise: pay.amount == null ? null : pay.amount + feeOnTop,
      razorpay_fee_paise: pay.fee == null ? null : pay.fee,
      paid_at: new Date(pay.created_at ? pay.created_at * 1000 : now()).toISOString()
    });
  }

  // Stops offering an order. If it turns out to be paid, that is recorded instead.
  async function close(p) {
    const after = await settle(p);
    return after.status === 'open' ? db.updatePayment(p.id, { status: 'cancelled' }) : after;
  }

  const counts = (p) => p.status === 'paid' && (!p.test_mode || testMode());

  // Checks every open order. Once one is paid, the others are closed so nobody pays twice.
  async function settleAll(invoiceId, orderId) {
    let list = [];
    for (const p of await db.payments(invoiceId)) list.push(await settle(p, p.order_id === orderId));
    if (list.some(counts)) {
      const out = [];
      for (const p of list) out.push(p.status === 'open' ? await close(p) : p);
      list = out;
    }
    return list;
  }

  // ---------- the client's payment page ----------
  async function load(token) {
    if (!/^[0-9a-f-]{36}$/i.test(String(token || ''))) throw new UserError('This payment link is not valid.', 404);
    const inv = await db.invoiceByToken(token);
    if (!inv) throw new UserError('This payment link is not valid.', 404);
    return inv;
  }
  const blocked = (inv) => inv.voided_at ? 'This invoice has been cancelled.'
    : inv.data.currency !== 'INR' ? 'This invoice is not in rupees, so it cannot be paid online here.'
    : !(toPaise(inv.total) >= 100) ? 'There is nothing to pay on this invoice.' : '';

  // Paid online, or staff saw the bank transfer arrive.
  const paidView = (p, inv) => p ? { total: p.total_paise, at: p.paid_at, paymentId: p.payment_id, test: p.test_mode }
    : inv.bank_paid_at ? { total: toPaise(inv.total), at: inv.bank_paid_at, paymentId: null, test: false } : null;

  async function info({ token }) {
    const inv = await load(token), d = inv.data;
    const list = await settleAll(inv.id);
    const base = toPaise(inv.total);
    return {
      invoice: { number: inv.invoice_number, date: d.date, client: inv.client_name, currency: d.currency, total: base,
        items: (d.items || []).map((l) => ({ description: l.description, qty: l.qty, amount: toPaise(l.amount) })) },
      company: { name: (d.company && d.company.name) || '', logo: await db.logo(inv) },
      paid: paidView(list.find(counts), inv), blocked: blocked(inv), ready: rzp.ready, testMode: rzp.ready && testMode(),
      extra: !(d.fee && d.fee.cover) // Razorpay may add its charge on top at checkout
    };
  }

  async function pay({ token }) {
    const inv = await load(token);
    const why = blocked(inv); if (why) throw new UserError(why);
    if (!rzp.ready) throw new UserError('Online payment is not switched on yet. Please contact us to pay.', 503);
    const total = toPaise(inv.total);

    const list = await settleAll(inv.id);
    if (list.some(counts) || inv.bank_paid_at) return { paid: true };
    // An order can only be paid once, so opening the page again must reuse it. One with an old amount is closed.
    let order = null;
    for (const p of list.filter((x) => x.status === 'open')) {
      if (!order && p.order_id && p.total_paise === total && p.test_mode === testMode()) { order = p; continue; }
      if (counts(await close(p))) return { paid: true };
    }
    if (!order) {
      const row = await db.addPayment({ invoice_id: inv.id, base_paise: total, fee_paise: 0, total_paise: total, test_mode: testMode() });
      let made;
      try {
        made = await rzp.post('/orders', {
          amount: total, currency: 'INR', receipt: row.id, notes: { invoice: inv.invoice_number },
          payment: { capture: 'automatic', capture_options: { automatic_expiry_period: 12, manual_expiry_period: 7200, refund_speed: 'normal' } }
        });
      } catch (err) {
        await db.updatePayment(row.id, { status: 'failed' });
        throw err;
      }
      order = await db.updatePayment(row.id, { status: 'open', order_id: made.id });
    }
    const bill = inv.data.billTo || {}, prefill = { name: String(inv.client_name).slice(0, 100) };
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(bill.email || '')) prefill.email = bill.email;
    const phone = String(bill.phone || '').replace(/[\s()-]/g, '');
    if (/^\+\d{8,13}$/.test(phone)) prefill.contact = phone;
    return { key: rzp.keyId, orderId: order.order_id, amount: total, prefill }; // the key id is public; the secret never leaves here
  }

  // ---------- the app (logged in) ----------
  async function refresh({ invoiceId }) {
    const ids = invoiceId ? [invoiceId] : await db.invoicesWithOpenOrders();
    for (const id of ids) await settleAll(id);
    return { checked: ids.length };
  }
  // Before an invoice is changed or voided: stop offering the old amount.
  async function closeOrders({ invoiceId }) {
    let paid = false;
    for (const p of await settleAll(invoiceId)) if (counts(p.status === 'open' ? await close(p) : p)) paid = true;
    return { paid };
  }
  const status = () => ({ ready: rzp.ready, testMode: rzp.ready && testMode(), webhook: !!webhookSecret });

  // ---------- Razorpay telling us about a payment ----------
  async function webhook(raw, signature) {
    if (!webhookSecret || !(await validSignature(raw, signature, webhookSecret))) throw new UserError('Bad signature', 401);
    const body = JSON.parse(raw);
    const part = (name) => (body.payload && body.payload[name] && body.payload[name].entity) || {};
    const orderId = part('order').id || part('payment').order_id;
    const p = orderId && await db.paymentByOrder(orderId);
    if (p) await settleAll(p.invoice_id, orderId); // looks it up at Razorpay, so a repeated message is harmless
    return { ok: true };
  }

  const PUBLIC = { info, pay }, STAFF = { refresh, closeOrders, status };
  return async function handle(req) {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
      'Access-Control-Allow-Methods': 'POST, OPTIONS' };
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'POST') return reply({ error: 'Use POST.' }, 405);
    try {
      const raw = await req.text();
      const signature = req.headers.get('x-razorpay-signature');
      if (signature) return reply(await webhook(raw, signature));
      let body; try { body = JSON.parse(raw); } catch (e) { throw new UserError('Bad request.'); }
      const name = String((body && body.action) || '');
      if (Object.hasOwn(PUBLIC, name)) return reply(await PUBLIC[name](body));
      if (Object.hasOwn(STAFF, name)) {
        if (!(await isStaff(req))) throw new UserError('Log in first.', 401);
        return reply(await STAFF[name](body));
      }
      throw new UserError('Unknown action.');
    } catch (err) {
      if (err instanceof UserError) return reply({ error: err.message }, err.status);
      log(err);
      return reply({ error: err.razorpay ? 'Razorpay said: ' + err.message : 'Something went wrong. Please try again.' }, 502);
    }
  };
}

export async function validSignature(raw, signature, secret) {
  if (!/^[0-9a-f]{64}$/i.test(signature || '')) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const bytes = Uint8Array.from(signature.match(/../g), (h) => parseInt(h, 16));
  return crypto.subtle.verify('HMAC', key, bytes, enc.encode(raw)); // constant-time compare
}
