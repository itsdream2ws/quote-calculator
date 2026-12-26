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
const INVOICE = 'id, invoice_number, client_name, total, data, created_by, voided_at';

const db = {
  invoiceByToken: async (t: string) => ok(await sb.from('invoices').select(INVOICE).eq('pay_token', t).maybeSingle()),
  payments: async (id: string) => ok(await sb.from('invoice_payments').select('*').eq('invoice_id', id).order('created_at')),
  paymentByLink: async (l: string) => ok(await sb.from('invoice_payments').select('*').eq('link_id', l).maybeSingle()),
  invoicesWithOpenLinks: async () => [...new Set(ok(await sb.from('invoice_payments').select('invoice_id').eq('status', 'open').order('created_at', { ascending: false }).limit(30)).map((r: { invoice_id: string }) => r.invoice_id))],
  addPayment: async (row: object) => ok(await sb.from('invoice_payments').insert(row).select().single()),
  updatePayment: async (id: string, patch: object) => ok(await sb.from('invoice_payments').update(patch).eq('id', id).select().single()),
  methods: async () => ok(await sb.from('payment_methods').select('*').order('sort')),
  logo: async (userId: string | null) => {
    if (!userId) return '';
    const row = ok(await sb.from('agent_profiles').select('data').eq('user_id', userId).maybeSingle());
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
const rzp = { ready: !!(keyId && keySecret), testMode: !keyId.startsWith('rzp_live_'),
  get: (p: string) => call('GET', p), post: (p: string, b: object) => call('POST', p, b) };

async function isStaff(req: Request) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer /i, '');
  if (!token || token.startsWith('sb_')) return false;
  const { data, error } = await sb.auth.getUser(token);
  return !error && !!data.user && !data.user.is_anonymous;
}

Deno.serve(createHandler({ db, rzp, isStaff, webhookSecret: env('RAZORPAY_WEBHOOK_SECRET'),
  payPage: env('PAY_PAGE_URL') || 'https://itsdream2ws.github.io/quote-calculator/invoice/pay.html' }));
