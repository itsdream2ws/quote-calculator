// Supabase edge function: emails invoices, payment confirmations and answers from billing@horebtours.com, and looks there for replies.
// Secret (Supabase > Edge Functions > Secrets), typed by the owner: BILLING_EMAIL_PASSWORD
// Deployed with verify_jwt off; handler.js turns away anyone who isn't logged in to the invoice app.
// Supabase blocks ports 25 and 587, so this uses Hostinger's port 465.
import { createClient } from 'npm:@supabase/supabase-js@2';
import PostalMime from 'npm:postal-mime@4.2.1';
import { createHandler } from './handler.js';
import { encodeBase64 } from 'jsr:@std/encoding@1/base64';
import { mailer } from './mail.js';
import { readMail, saveToSent } from './imap.js';

const env = (k: string) => (Deno.env.get(k) || '').trim();
const secretKey = env('SUPABASE_SECRET_KEYS') ? JSON.parse(env('SUPABASE_SECRET_KEYS')).default : env('SUPABASE_SERVICE_ROLE_KEY');
const sb = createClient(env('SUPABASE_URL'), secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
const mailbox = 'billing@horebtours.com', pass = env('BILLING_EMAIL_PASSWORD');
const ready = !!pass && pass.toLowerCase() !== mailbox; // the address typed in place of the password doesn't count

// deno-lint-ignore no-explicit-any
const ok = ({ data, error }: any) => { if (error) throw new Error(error.message); return data; };
const emails = () => sb.from('invoice_emails');

const db = {
  invoice: async (id: string) => ok(await sb.from('invoices').select('id, invoice_number, data, billing, voided_at, bank_paid_at, updated_at').eq('id', id).maybeSingle()),
  email: async (id: string) => ok(await emails().select('*').eq('id', id).maybeSingle()),
  lastEmail: async (invoice: string, kind: string) => ok(await emails().select('*').eq('invoice_id', invoice).eq('kind', kind).in('status', ['sent', 'unknown']).order('created_at', { ascending: false }).limit(1).maybeSingle()),
  countSince: async (at: string) => { const { count, error } = await emails().select('id', { count: 'exact', head: true }).neq('status', 'failed').gte('created_at', at); if (error) throw new Error(error.message); return count || 0; },
  add: async (row: object) => { const { error } = await emails().insert(row); if (error && error.code !== '23505') throw new Error(error.message); return !error; },
  update: async (id: string, patch: object) => ok(await emails().update(patch).eq('id', id).select().single()),
  // A send that never reported back: nobody knows whether it went.
  expire: async (before: string) => ok(await emails().update({ status: 'unknown', error: 'No answer' }).eq('status', 'sending').lt('created_at', before)),
  // deno-lint-ignore no-explicit-any
  sentSince: async (at: string) => ok(await emails().select('id, invoice_id, kind, to_email, subject, created_at, replied_at, reply_file, bounced_at, invoices(invoice_number)').in('status', ['sent', 'unknown']).gte('created_at', at).order('created_at').limit(1000)).map((e: any) => ({ ...e, number: e.invoices.invoice_number })),
  // Takes the next turn to look in the mailbox, if one is due.
  claimCheck: async (now: string, next: string) => {
    const got = ok(await sb.from('invoice_mail_check').update({ next_at: next }).eq('id', 1).lte('next_at', now).select().maybeSingle());
    return { ...(got || ok(await sb.from('invoice_mail_check').select('*').eq('id', 1).single())), claimed: !!got };
  },
  lastCheck: async () => ok(await sb.from('invoice_mail_check').select('*').eq('id', 1).single()),
  checked: async (patch: object) => ok(await sb.from('invoice_mail_check').update(patch).eq('id', 1))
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
// deno-lint-ignore no-explicit-any
const inbox = (o: any) => readMail({ host: 'imap.hostinger.com', user: mailbox, pass, ...o });
const parse = async (raw: Uint8Array) => {
  const m = await PostalMime.parse(raw, { attachmentEncoding: 'arraybuffer' });
  // deno-lint-ignore no-explicit-any
  return { text: m.text, html: m.html, attachments: m.attachments.map((a: any) => { const bytes = new Uint8Array(a.content); return { name: a.filename, bytes, base64: encodeBase64(bytes) }; }) };
};
Deno.serve(createHandler({ db, readMail: inbox, parse, userOf, mailbox, ready, send, keepCopy: sentFolder, check, checkCopy: sentFolder }));
