// The page a client opens to pay: they pick how to pay, see the exact total, and go to Razorpay.
import { callServer, esc, money, fmtDate, isLogo } from './shared.js';

const box = document.getElementById('pay');
const token = new URLSearchParams(location.search).get('t');
let data = null, chosen = null;

function row(m) {
  return '<label class="opt"><input type="radio" name="m" value="' + esc(m.id) + '"' + (chosen === m.id ? ' checked' : '') + '>' +
    '<span><b>' + esc(m.label) + '</b><small>' + esc(m.hint) + '</small></span>' +
    '<span class="amt">' + money(m.total) + '<small>' + (m.fee ? 'includes ' + money(m.fee) + ' fee' : 'no fee') + '</small></span></label>';
}
function render(error) {
  const { invoice: v, company: c } = data;
  const m = data.methods.find((x) => x.id === chosen);
  let h = '<div class="card"><div class="payhead">' + (isLogo(c.logo) ? '<img src="' + c.logo + '" alt="">' : '') + '<b>' + esc(c.name) + '</b></div>' +
    '<p class="muted">Invoice ' + esc(v.number) + ' for ' + esc(v.client) + ', ' + esc(fmtDate(v.date)) + '</p>' +
    '<ul class="lines">' + v.items.map((l) => '<li><span>' + esc(l.description) + (Number(l.qty) !== 1 ? ' × ' + esc(l.qty) : '') + '</span><span>' + money(l.amount, v.currency) + '</span></li>').join('') + '</ul>' +
    '<div class="big"><span>Invoice total</span><b>' + money(v.total, v.currency) + '</b></div></div>';
  if (data.testMode) h = '<p class="note warn">Test mode: no real money is taken.</p>' + h;
  if (data.paid) {
    h += '<div class="card done"><h1>Paid</h1><p>We received ' + money(data.paid.total) + ' on ' + esc(fmtDate(data.paid.at)) + '. Thank you.</p>' +
      (data.paid.paymentId ? '<p class="muted">Payment reference ' + esc(data.paid.paymentId) + '</p>' : '') + '</div>';
  } else if (data.blocked || !data.ready) {
    h += '<p class="note warn">' + esc(data.blocked || 'Online payment is not switched on yet. Please contact us to pay.') + '</p>';
  } else {
    h += '<form class="card" id="form"><h1>How would you like to pay?</h1><div class="opts">' + data.methods.map(row).join('') + '</div>' +
      '<button class="btn primary wide"' + (m ? '' : ' disabled') + '>' + (m ? 'Pay ' + money(m.total) : 'Choose a way to pay') + '</button>' +
      '<p class="msg err" role="alert">' + esc(error || '') + '</p>' +
      '<p class="muted small">You will finish on Razorpay\'s secure page. Please pay with the type you choose here, because the amount depends on it.</p></form>';
  }
  box.innerHTML = h;
}
box.addEventListener('change', (e) => { if (e.target.name === 'm') { chosen = e.target.value; render(); box.querySelector('input[value="' + chosen + '"]').focus(); } });
box.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!chosen) return;
  const b = box.querySelector('button'); b.disabled = true; b.textContent = 'Opening Razorpay…';
  try {
    const r = await callServer('pay', { token, method: chosen });
    if (r.url) { location.href = r.url; return; }
    await load();
  } catch (err) { render(err.message); }
});
async function load() {
  try {
    data = await callServer('info', { token });
    document.title = 'Invoice ' + data.invoice.number;
    render();
  } catch (err) {
    box.innerHTML = '<div class="card"><p>' + esc(err.message) + '</p><button class="btn" type="button" id="again">Try again</button></div>';
    document.getElementById('again').onclick = load;
  }
}
// Coming back with the browser's Back button: check again whether it was paid.
window.addEventListener('pageshow', (e) => { if (e.persisted) load(); });
load();
