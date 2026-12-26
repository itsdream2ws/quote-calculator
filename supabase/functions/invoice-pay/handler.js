// All the payment rules, kept free of Supabase and Razorpay details so they can be tested
// (tests/test-invoice-pay.mjs). index.ts supplies `db`, `rzp` and `isStaff`.
import { quote, toPaise } from './fees.js';

const LINK_HOURS = 24; // a payment link stops working after this; the payment page makes a new one
const MIN = 60 * 1000;

export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// Which options Razorpay's checkout shows for each choice, so the client pays the way they picked.
const INSTRUMENT = {
  upi: { method: 'upi' },
  debit: { method: 'card', types: ['debit'] },
  intl_debit: { method: 'card', types: ['debit'] },
  credit: { method: 'card', types: ['credit'] },
  corp_credit: { method: 'card', types: ['credit'] },
  intl_credit: { method: 'card', types: ['credit'] },
  netbanking: { method: 'netbanking' },
  wallet: { method: 'wallet' },
  emi_credit: { method: 'emi', types: ['credit'] },
  emi_debit: { method: 'emi', types: ['debit'] },
  cardless_emi: { method: 'cardless_emi' },
  paylater: { method: 'paylater' }
};

export function createHandler({ db, rzp, isStaff, webhookSecret, payPage, now = () => Date.now(), log = console.error }) {
  const testMode = () => rzp.testMode;

  // ---------- keeping our records in step with Razorpay ----------
  // Always asks Razorpay; never trusts an amount or "paid" flag sent by a browser or webhook body.
  async function settle(p) {
    if (p.status !== 'open' || !p.link_id) return p;
    if (!rzp.ready || p.test_mode !== testMode()) return p; // made with the other set of keys
    const link = await rzp.get('/payment_links/' + p.link_id);
    if (link.status === 'paid') {
      const paidId = (link.payments || []).map((x) => x.payment_id).filter(Boolean).pop();
      const pay = paidId ? await rzp.get('/payments/' + paidId) : {};
      const card = pay.card || {};
      // Safety net: UPI and debit card payers must not be charged the fee.
      const noFeeAllowed = pay.method === 'upi' || (['card', 'emi'].includes(pay.method) && card.type === 'debit');
      return db.updatePayment(p.id, {
        status: 'paid', payment_id: paidId || null, paid_method: pay.method || null,
        card_type: card.type || null, card_network: card.network || null,
        international: pay.international == null ? null : !!pay.international,
        razorpay_fee_paise: pay.fee == null ? null : pay.fee,
        refund_due_paise: noFeeAllowed ? p.fee_paise : 0,
        paid_at: new Date(pay.created_at ? pay.created_at * 1000 : now()).toISOString()
      });
    }
    if (link.status === 'cancelled' || link.status === 'expired') return db.updatePayment(p.id, { status: link.status });
    return p;
  }

  async function cancel(p) {
    if (p.status !== 'open') return p;
    if (!rzp.ready || p.test_mode !== testMode()) return db.updatePayment(p.id, { status: 'cancelled' });
    try {
      await rzp.post('/payment_links/' + p.link_id + '/cancel', {});
      return db.updatePayment(p.id, { status: 'cancelled' });
    } catch (err) {
      const after = await settle(p); // it can't be cancelled if it was paid a moment ago
      if (after.status === 'open') throw err;
      return after;
    }
  }

  const counts = (p) => p.status === 'paid' && (!p.test_mode || testMode());

  // Checks every open link. Once one is paid, the others are closed so nobody pays twice.
  async function settleAll(invoiceId) {
    let list = [];
    for (const p of await db.payments(invoiceId)) list.push(await settle(p));
    if (list.some(counts)) {
      const out = [];
      for (const p of list) out.push(await cancel(p));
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

  const paidView = (p) => p ? { total: p.total_paise, fee: p.fee_paise, at: p.paid_at, paymentId: p.payment_id, test: p.test_mode } : null;

  async function info({ token }) {
    const inv = await load(token), d = inv.data;
    const list = await settleAll(inv.id);
    const base = toPaise(inv.total);
    const methods = (await db.methods()).filter((m) => m.enabled)
      .map((m) => Object.assign({ id: m.id, label: m.label, hint: m.hint }, (({ fee, total }) => ({ fee, total }))(quote(base, m))));
    return {
      invoice: { number: inv.invoice_number, date: d.date, client: inv.client_name, currency: d.currency, total: base,
        items: (d.items || []).map((l) => ({ description: l.description, qty: l.qty, amount: toPaise(l.amount) })) },
      company: { name: (d.company && d.company.name) || '', logo: await db.logo(inv.created_by) },
      methods, paid: paidView(list.find(counts)), blocked: blocked(inv), ready: rzp.ready, testMode: rzp.ready && testMode()
    };
  }

  async function pay({ token, method }) {
    const inv = await load(token);
    const why = blocked(inv); if (why) throw new UserError(why);
    if (!rzp.ready) throw new UserError('Online payment is not switched on yet. Please contact us to pay.', 503);
    const m = (await db.methods()).find((x) => x.id === method && x.enabled);
    if (!m || !INSTRUMENT[method]) throw new UserError('Choose how you want to pay.');
    const q = quote(toPaise(inv.total), m);

    const list = await settleAll(inv.id);
    if (list.some(counts)) return { paid: true };
    // Coming back to the same choice reuses the link. Anything else still open is closed first.
    let reuse = null;
    for (const p of list.filter((x) => x.status === 'open')) {
      const same = p.method === method && p.total_paise === q.total && p.base_paise === q.base &&
        p.test_mode === testMode() && Date.parse(p.expires_at) - now() > 30 * MIN;
      if (same && !reuse) { reuse = p; continue; }
      if (counts(await cancel(p))) return { paid: true };
    }
    if (reuse) return { url: reuse.link_url };

    const expires = now() + LINK_HOURS * 60 * MIN;
    const row = await db.addPayment({ invoice_id: inv.id, method, base_paise: q.base, fee_paise: q.fee, total_paise: q.total,
      test_mode: testMode(), expires_at: new Date(expires).toISOString() });
    const bill = inv.data.billTo || {};
    const customer = { name: String(inv.client_name).slice(0, 100) };
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(bill.email || '')) customer.email = bill.email;
    const phone = String(bill.phone || '').replace(/[\s()-]/g, '');
    if (/^\+\d{8,13}$/.test(phone)) customer.contact = phone;
    let link;
    try {
      link = await rzp.post('/payment_links', {
        amount: q.total, currency: 'INR', accept_partial: false, reference_id: row.id,
        description: 'Invoice ' + inv.invoice_number + (q.fee ? ' (includes payment fee)' : ''),
        customer, notify: { sms: false, email: false }, reminder_enable: false,
        expire_by: Math.floor(expires / 1000), notes: { invoice: inv.invoice_number, method },
        callback_url: payPage + '?t=' + token, callback_method: 'get',
        options: { checkout: { config: { display: {
          blocks: { chosen: { name: 'Pay by ' + m.label, instruments: [INSTRUMENT[method]] } },
          sequence: ['block.chosen'], preferences: { show_default_blocks: false } } } } }
      });
    } catch (err) {
      await db.updatePayment(row.id, { status: 'failed' });
      throw err;
    }
    await db.updatePayment(row.id, { status: 'open', link_id: link.id, link_url: link.short_url });
    return { url: link.short_url };
  }

  // ---------- the app (logged in) ----------
  async function refresh({ invoiceId }) {
    const ids = invoiceId ? [invoiceId] : await db.invoicesWithOpenLinks();
    for (const id of ids) await settleAll(id);
    return { checked: ids.length };
  }
  // Before an invoice is changed or voided: close its links so the old amount can't be paid.
  async function closeLinks({ invoiceId }) {
    let paid = false;
    for (const p of await settleAll(invoiceId)) if (counts(await cancel(p))) paid = true;
    return { paid };
  }
  const status = () => ({ ready: rzp.ready, testMode: rzp.ready && testMode(), webhook: !!webhookSecret });

  // ---------- Razorpay telling us about a payment ----------
  async function webhook(raw, signature) {
    if (!webhookSecret || !(await validSignature(raw, signature, webhookSecret))) throw new UserError('Bad signature', 401);
    const body = JSON.parse(raw);
    const link = body.payload && body.payload.payment_link && body.payload.payment_link.entity;
    const p = link && await db.paymentByLink(link.id);
    if (p) await settleAll(p.invoice_id); // looks it up at Razorpay, so a repeated message is harmless
    return { ok: true };
  }

  const PUBLIC = { info, pay }, STAFF = { refresh, closeLinks, status };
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
