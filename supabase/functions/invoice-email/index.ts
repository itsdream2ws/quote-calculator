// Supabase edge function: emails an invoice from billing@horebtours.com, with the PDF attached.
// Secret (Supabase > Edge Functions > Secrets), typed by the owner: BILLING_EMAIL_PASSWORD
// Deployed with verify_jwt off; handler.js turns away anyone who isn't logged in to the invoice app.
// Supabase blocks ports 25 and 587, so this uses Hostinger's port 465.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { createHandler } from './handler.js';
import { mailer } from './mail.js';
import { saveToSent } from './imap.js';

const env = (k: string) => (Deno.env.get(k) || '').trim();
const secretKey = env('SUPABASE_SECRET_KEYS') ? JSON.parse(env('SUPABASE_SECRET_KEYS')).default : env('SUPABASE_SERVICE_ROLE_KEY');
const sb = createClient(env('SUPABASE_URL'), secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
const mailbox = 'billing@horebtours.com', pass = env('BILLING_EMAIL_PASSWORD');
const ready = !!pass && pass.toLowerCase() !== mailbox; // the address typed in place of the password doesn't count

// deno-lint-ignore no-explicit-any
const ok = ({ data, error }: any) => { if (error) throw new Error(error.message); return data; };
const emails = () => sb.from('invoice_emails');

const db = {
  invoice: async (id: string) => ok(await sb.from('invoices').select('id, invoice_number, data, billing, voided_at, updated_at').eq('id', id).maybeSingle()),
  email: async (id: string) => ok(await emails().select('*').eq('id', id).maybeSingle()),
  lastEmail: async (invoice: string) => ok(await emails().select('*').eq('invoice_id', invoice).in('status', ['sent', 'unknown']).order('created_at', { ascending: false }).limit(1).maybeSingle()),
  countSince: async (at: string) => { const { count, error } = await emails().select('id', { count: 'exact', head: true }).neq('status', 'failed').gte('created_at', at); if (error) throw new Error(error.message); return count || 0; },
  add: async (row: object) => { const { error } = await emails().insert(row); if (error && error.code !== '23505') throw new Error(error.message); return !error; },
  update: async (id: string, patch: object) => ok(await emails().update(patch).eq('id', id).select().single()),
  // A send that never reported back: nobody knows whether it went.
  expire: async (before: string) => ok(await emails().update({ status: 'unknown', error: 'No answer' }).eq('status', 'sending').lt('created_at', before))
};

async function userOf(req: Request) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer /i, '');
  if (!token || token.startsWith('sb_')) return null;
  const { data, error } = await sb.auth.getUser(token);
  if (error || !data.user) return null;
  return ok(await sb.from('invoice_users').select('role').eq('user_id', data.user.id).maybeSingle()) ? data.user : null;
}

const { send, check } = mailer({ host: 'smtp.hostinger.com', user: mailbox, pass });
const sentFolder = (raw?: Uint8Array) => saveToSent({ host: 'imap.hostinger.com', user: mailbox, pass, raw });
Deno.serve(createHandler({ db, userOf, mailbox, ready, send, keepCopy: sentFolder, check, checkCopy: sentFolder }));
