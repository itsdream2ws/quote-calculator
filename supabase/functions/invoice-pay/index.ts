// Supabase edge function: the only place that knows the Razorpay secret key.
// Secrets (Supabase > Edge Functions > Secrets):
//   RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET
// Deployed with verify_jwt off, because clients and Razorpay call it without logging in.
// handler.js checks each caller itself: staff login, invoice token, or Razorpay signature.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { createHandler } from './handler.js';

const env = (k: string) => (Deno.env.get(k) || '').trim();
const url = env('SUPABASE_URL');
const secretKey = env('SUPABASE_SECRET_KEYS') ? JSON.parse(env('SUPABASE_SECRET_KEYS')).default : env('SUPABASE_SERVICE_ROLE_KEY');
const sb = createClient(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });

// deno-lint-ignore no-explicit-any
const ok = ({ data, error }: any) => { if (error) throw new Error(error.message); return data; };
const INVOICE = 'id, invoice_number, client_name, total, data, created_by, voided_at, bank_paid_at';

const db = {
  invoiceByToken: async (t: string) => ok(await sb.from('invoices').select(INVOICE).eq('pay_token', t).maybeSingle()),
  payments: async (id: string) => ok(await sb.from('invoice_payments').select('*').eq('invoice_id', id).order('created_at')),
  paymentByOrder: async (o: string) => ok(await sb.from('invoice_payments').select('*').eq('order_id', o).maybeSingle()),
  invoicesWithOpenOrders: async () => [...new Set(ok(await sb.from('invoice_payments').select('invoice_id').eq('status', 'open').order('created_at', { ascending: false }).limit(30)).map((r: { invoice_id: string }) => r.invoice_id))],
  addPayment: async (row: object) => ok(await sb.from('invoice_payments').insert(row).select().single()),
  updatePayment: async (id: string, patch: object) => ok(await sb.from('invoice_payments').update(patch).eq('id', id).select().single()),
  // Invoices made in the invoice app use its settings; the quote site's use the logo of the agent who made them.
  // deno-lint-ignore no-explicit-any
  logo: async (inv: any) => {
    if (!inv.data.fee && !inv.created_by) return '';
    const row = ok(await (inv.data.fee ? sb.from('invoice_settings').select('data').eq('id', 1) : sb.from('agent_profiles').select('data').eq('user_id', inv.created_by)).maybeSingle());
    return (row && row.data && row.data.logo) || '';
  }
};

const keyId = env('RAZORPAY_KEY_ID'), keySecret = env('RAZORPAY_KEY_SECRET');
async function call(method: string, path: string, body?: object) {
  const r = await fetch('https://api.razorpay.com/v1' + path, {
    method, headers: { Authorization: 'Basic ' + btoa(keyId + ':' + keySecret), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000)
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error((out.error && out.error.description) || 'error ' + r.status), { razorpay: true });
  return out;
}
const rzp = { ready: !!(keyId && keySecret), keyId, testMode: !keyId.startsWith('rzp_live_'),
  get: (p: string) => call('GET', p), post: (p: string, b: object) => call('POST', p, b) };

async function isStaff(req: Request) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer /i, '');
  if (!token || token.startsWith('sb_')) return false;
  const { data, error } = await sb.auth.getUser(token);
  if (error || !data.user) return false;
  return !!ok(await sb.from('invoice_users').select('role').eq('user_id', data.user.id).maybeSingle()); // the invoice app's own logins only
}

Deno.serve(createHandler({ db, rzp, isStaff, webhookSecret: env('RAZORPAY_WEBHOOK_SECRET') }));
