// The page a client opens to pay: they see the invoice, press Pay, and choose how on Razorpay's window.
import { callServer, esc, money, fmtDate, isLogo } from './shared.js';

const CHECKOUT = 'https://checkout.razorpay.com/v1/checkout.js';
// On our own pay.html the page is ready-made. On another website, <div id="horeb-pay"> gets a sealed-off
// copy (a shadow root), so that site's styles and ours can't disturb each other. See README.
let box = document.getElementById('pay');
const host = document.getElementById('horeb-pay');
if (!box && host) {
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = '<link rel="stylesheet" href="' + new URL('styles.css', import.meta.url).href + '">' +
    '<div class="paypage embed"><main id="pay" aria-live="polite"><p class="muted center">Loading your invoice…</p></main></div>';
  box = root.getElementById('pay');
}
const token = new URLSearchParams(location.search).get('t');
let data = null, confirming = false;

let script = null;
const loadCheckout = () => script || (script = new Promise((done, fail) => {
  const s = document.createElement('script');
  s.src = CHECKOUT; s.onload = done;
  s.onerror = () => { script = null; s.remove(); fail(new Error('The payment window could not load. Check the internet, turn off any ad blocker, and try again.')); };
  document.head.append(s);
}));

function render(error, waiting) {
  const { invoice: v, company: c } = data;
  let h = '<div class="card"><div class="payhead">' + (isLogo(c.logo) ? '<img src="' + c.logo + '" alt="">' : '') + '<b>' + esc(c.name) + '</b></div>' +
    '<p class="muted">Invoice ' + esc(v.number) + ' for ' + esc(v.client) + ', ' + esc(fmtDate(v.date)) + '</p>' +
    '<ul class="lines">' + v.items.map((l) => '<li><span>' + esc(l.description) + (Number(l.qty) !== 1 ? ' × ' + esc(l.qty) : '') + '</span><span>' + money(l.amount, v.currency) + '</span></li>').join('') + '</ul>' +
    '<div class="big"><span>Total</span><b>' + money(v.total, v.currency) + '</b></div></div>';
  if (data.testMode) h = '<p class="note warn">Test mode: no real money is taken.</p>' + h;
  if (data.paid) {
    h += '<div class="card done"><h1>Paid</h1><p>We received ' + money(data.paid.total) + ' on ' + esc(fmtDate(data.paid.at)) + '. Thank you.</p>' +
      (data.paid.paymentId ? '<p class="muted">Payment reference ' + esc(data.paid.paymentId) + '</p>' : '') + '</div>';
  } else if (waiting) {
    h += '<div class="card"><h1>Confirming your payment</h1><p>This can take a minute. Please don\'t pay again.</p><button class="btn" type="button" id="again">Check again</button></div>';
  } else if (data.blocked || !data.ready) {
    h += '<p class="note warn">' + esc(data.blocked || 'Online payment is not switched on yet. Please contact us to pay.') + '</p>';
  } else {
    h += '<form class="card" id="form"><button class="btn primary wide">Pay ' + money(v.total) + '</button>' +
      '<p class="msg err" role="alert">' + esc(error || '') + '</p>' +
      '<p class="muted small">Choose UPI, card, net banking or wallet in Razorpay\'s secure window.' + (data.extra ? ' A payment fee may be added there. You see it before you pay.' : '') + '</p></form>';
    loadCheckout().catch(() => {}); // ready before they press Pay
  }
  box.innerHTML = h;
  const again = box.querySelector('#again'); if (again) again.onclick = confirmPaid;
}

box.addEventListener('submit', async (e) => {
  e.preventDefault();
  const b = box.querySelector('#form button'); b.disabled = true; b.textContent = 'Opening Razorpay…';
  try {
    const [order] = await Promise.all([callServer('pay', { token }), loadCheckout()]);
    if (order.paid) return load();
    new window.Razorpay({
      key: order.key, order_id: order.orderId, amount: order.amount, currency: 'INR',
      name: data.company.name, description: 'Invoice ' + data.invoice.number, prefill: order.prefill,
      ...(isLogo(data.company.logo) ? { image: data.company.logo } : {}),
      theme: { color: '#9d1d20' },
      handler: confirmPaid, // the server asks Razorpay itself, so nothing sent by this page is trusted
      modal: { ondismiss: () => { if (!confirming) load(); } }
    }).open();
  } catch (err) { render(err.message); }
});

// After paying: Razorpay can take a few seconds to show the payment.
async function confirmPaid() {
  confirming = true;
  render('', true);
  for (let i = 0; i < 6; i++) {
    try { data = await callServer('info', { token }); if (data.paid) break; } catch (err) { /* try again */ }
    await new Promise((r) => setTimeout(r, 2500));
  }
  confirming = false;
  render('', true); // shows Paid once it is
}
// A request that gets no answer is asked again after 8 seconds, so one lost connection doesn't leave the page waiting.
// Only looking up the invoice is repeated like this, never starting a payment.
async function look() {
  for (let left = 3; ; left--) {
    let timer;
    const late = new Promise((done, fail) => { timer = setTimeout(() => fail(Object.assign(new Error('This is taking too long. Check the internet and try again.'), { late: true })), 8000); });
    try { return await Promise.race([callServer('info', { token }), late]); }
    catch (err) {
      if (!(err.late || err.offline) || left === 1) throw err;
      const p = box.querySelector('p.center'); if (p) p.textContent = 'Still loading your invoice…';
    } finally { clearTimeout(timer); }
  }
}
async function load() {
  try {
    data = await look();
    document.title = 'Invoice ' + data.invoice.number;
    render();
  } catch (err) {
    box.innerHTML = '<div class="card"><p>' + esc(err.message) + '</p><button class="btn" type="button" id="again">Try again</button></div>';
    box.querySelector('#again').onclick = load;
  }
}
// Coming back with the browser's Back button: check again whether it was paid.
window.addEventListener('pageshow', (e) => { if (e.persisted) load(); });
load();
