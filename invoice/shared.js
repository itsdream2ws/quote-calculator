// Small helpers used by both the app and the payment page.
const cfg = window.QC_CONFIG;
// Run next to the database (Tokyo): these functions ask it several things in a row.
const NEAR = '?forceFunctionRegion=ap-northeast-1';
export const FN_URL = cfg.supabaseUrl + '/functions/v1/invoice-pay' + NEAR;

export const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const br = (s) => esc(s).replace(/\n/g, '<br>');
// 1234567.5 -> "12,34,567.50" for rupees; other currencies use the usual grouping.
export function money(paise, currency = 'INR') {
  const n = (paise / 100).toLocaleString(currency === 'INR' ? 'en-IN' : 'en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency === 'INR' ? '₹' + n : currency + ' ' + n;
}
export const fmtDate = (iso) => iso ? new Date(iso.length === 10 ? iso + 'T00:00:00' : iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
export const isLogo = (s) => /^data:image\/(png|jpeg|webp|gif);base64,[a-z0-9+/=]+$/i.test(s || '');

export const EMAIL_URL = cfg.supabaseUrl + '/functions/v1/invoice-email' + NEAR;
// Text pasted from a PDF or a bank's site can carry invisible characters. The database refuses some of them, and
// others make a correct code look wrong. Line breaks, tabs and the joiners Indian scripts and emoji need are kept.
export const clean = (s) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF\uFFFE\uFFFF]/g, '')
  .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '$1');
export const cleanAll = (v) => JSON.parse(JSON.stringify(v, (k, x) => typeof x === 'string' ? clean(x) : x));

export async function callServer(action, args, accessToken, url = FN_URL) {
  let r;
  // Without a login (the payment page) it is sent as plain text with no extra headers: the browser then skips its
  // permission request first, which could cost seconds when the function has to start up.
  try {
    r = await fetch(url, { method: 'POST', body: JSON.stringify({ action, ...args }),
      headers: accessToken ? { 'Content-Type': 'application/json', apikey: cfg.supabaseKey, Authorization: 'Bearer ' + accessToken } : { 'Content-Type': 'text/plain' } });
  } catch (e) { throw Object.assign(new Error('No connection. Check the internet and try again.'), { offline: true }); }
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(out.error || 'Something went wrong. Please try again.'), out);
  return out;
}
