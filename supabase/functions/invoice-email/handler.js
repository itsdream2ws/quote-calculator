// The rules for emailing an invoice, kept free of Supabase and mail server details so they can be tested
// (tests/test-invoice-email.mjs). index.ts supplies `db`, `send`, `keepCopy` and `userOf`.

import { answerTo, fileType, findReplies, idFor, matchOf, replyText } from './replies.js';

export class UserError extends Error {
  constructor(message, status = 400, extra = {}) { super(message); this.status = status; this.extra = extra; }
}

const DAY_LIMIT = 100; // the smallest daily limit Hostinger lists for a mailbox
const MAX_PDF = 8e6;   // bytes
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ADDRESS = /^[^\s@,;:<>()"\\[\]]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

// Did the mail server certainly not take the message? If the line dropped after the message was handed over, nobody knows.
// `early` is set by mail.js for anything that goes wrong before the message is offered.
export const notSent = (err) => !!err && (err.early === true || err.responseCode >= 400);

export function reason(err, mailbox) {
  if (err.code === 'EAUTH' || err.responseCode === 535) return mailbox + ' refused the password. The admin needs to check BILLING_EMAIL_PASSWORD in Supabase.';
  if (err.code === 'EENVELOPE') return 'The mail server refused the client\'s address. Check it for typing mistakes.';
  if (err.responseCode) return 'The mail server refused the email (code ' + err.responseCode + ').';
  return 'The mail server could not be reached. Try again in a minute.';
}

const MAX_REPLY = 5e6; // bytes, as the function gets 2 seconds of computing time; a bigger reply has to be read in the mailbox
const WATCH = 60 * 86400000; // look for replies to emails sent in the last 60 days

export function createHandler({ db, send, readMail, parse, keepCopy, check, checkCopy, userOf, ready, mailbox, now = () => Date.now(), log = console.error }) {
  const done = (row, copied) => ({ status: 'sent', to: row.to_email, at: row.sent_at, copied });
  const UNSURE = 'The connection dropped while sending, so the email may or may not have gone. Look in the Sent folder of ' + mailbox + ' or ask the client before sending it again.';

  // `kind` is what the email is: the invoice, the news that it's paid with the paid invoice, or an answer to what the client wrote.
  async function sendEmail(b, user) {
    const kind = b.kind === undefined ? 'invoice' : b.kind;
    if (!['invoice', 'paid', 'reply'].includes(kind)) throw new UserError('Bad request.');
    if (!ready) throw new UserError('Sending is not switched on yet. The mailbox password has not been added.', 503);
    if (!UUID.test(b.sendId || '')) throw new UserError('Bad request.');
    // The same tap arriving twice, or a retry after a lost connection: say what happened the first time.
    await db.expire(new Date(now() - 180000).toISOString());
    const replay = (row) => {
      if (row.invoice_id !== b.invoiceId) throw new UserError('Bad request.');
      if (row.status === 'sent') return done(row, null);
      if (row.status === 'sending') throw new UserError('This email is still being sent. Wait a moment, then try again.', 409, { wait: true });
      if (row.status === 'unknown') throw new UserError(UNSURE, 409, { unsure: true });
      throw new UserError('That email was not sent. ' + (row.error || ''), 502, { failed: true });
    };
    const first = await db.email(b.sendId);
    if (first) return replay(first);

    const to = String(b.to || '').trim(), subject = String(b.subject || '').replace(/\s+/g, ' ').trim(), text = String(b.text || '').trim();
    if (to.length > 254 || !ADDRESS.test(to)) throw new UserError('Check the client\'s email address.');
    if (to.toLowerCase() === mailbox) throw new UserError('That is your own billing address. Enter the client\'s.');
    if (!subject || subject.length > 200) throw new UserError('Enter a subject of up to 200 characters.');
    if (!text || text.length > 10000) throw new UserError('Enter a message of up to 10,000 characters.');
    const base64 = kind === 'reply' ? '' : String(b.pdf || '');
    if (kind !== 'reply' && (!base64.startsWith('JVBERi') || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64))) throw new UserError('The PDF is missing. Close this and try again.');
    if (base64.length * 0.75 > MAX_PDF) throw new UserError('The PDF is too big to email.');

    // The ids of the emails being answered, oldest first, so that mail apps show the answer in the same conversation.
    const references = kind === 'reply' ? b.references : [];
    if (!Array.isArray(references) || references.length > 30 || (kind === 'reply' && !references.length) || !references.every((x) => typeof x === 'string' && x.length <= 900 && /^<[\x21-\x3b\x3d\x3f-\x7e]+>$/.test(x))) throw new UserError('Bad request.');

    const inv = await db.invoice(String(b.invoiceId || ''));
    if (!inv || !inv.billing) throw new UserError('That invoice was not found.', 404);
    if (inv.voided_at && kind !== 'reply') throw new UserError('This invoice has been cancelled.');
    if (kind === 'paid' && !inv.bank_paid_at) throw new UserError('This invoice isn\'t marked as paid.');
    if (kind !== 'reply' && Date.parse(inv.updated_at) !== Date.parse(b.updatedAt)) throw new UserError('This invoice has changed since you opened it. Reload the page, then send it.', 409);
    const before = kind === 'reply' ? null : await db.lastEmail(inv.id, kind);
    if (before && !b.again) throw new UserError(kind === 'paid' ? 'The payment email was already sent.' : 'This invoice was already emailed.', 409, { already: { to: before.to_email, at: before.sent_at || before.created_at, unsure: before.status === 'unknown' } });
    if (await db.countSince(new Date(now() - 86400000).toISOString()) >= DAY_LIMIT) throw new UserError('The limit of ' + DAY_LIMIT + ' emails a day is reached. Try again tomorrow.', 429);

    // Written down before sending. The database lets only one email per invoice be on its way at a time.
    const added = await db.add({ id: b.sendId, invoice_id: inv.id, to_email: to, subject, kind, sent_by: user.id });
    if (!added) {
      const row = await db.email(b.sendId);
      if (row) return replay(row);
      throw new UserError('Another email for this invoice is being sent. Wait a moment, then try again.', 409, { wait: true });
    }
    const name = String((inv.data.company && inv.data.company.name) || '').replace(/[\r\n"<>]/g, ' ').trim();
    let raw;
    try {
      raw = await send({ id: idFor(b.sendId, mailbox), name, to, subject, text, references,
        file: base64 ? inv.invoice_number.replace(/[^\w-]/g, '-') + (kind === 'paid' ? '-PAID' : '') + '.pdf' : null, base64 });
    } catch (err) {
      log(err);
      if (!notSent(err)) { await db.update(b.sendId, { status: 'unknown', error: 'Connection dropped' }); throw new UserError(UNSURE, 502, { unsure: true }); }
      const why = reason(err, mailbox);
      await db.update(b.sendId, { status: 'failed', error: why });
      throw new UserError('Not sent. ' + why, 502, { failed: true });
    }
    // It has gone. Nothing after this point may make it look as if it failed.
    let row = { to_email: to, sent_at: new Date(now()).toISOString() };
    try { row = await db.update(b.sendId, { status: 'sent', sent_at: row.sent_at }); } catch (err) { log(err); }
    let copied = true;
    try { await keepCopy(raw); } catch (err) { copied = false; log(err); }
    return done(row, copied);
  }

  // Signs in to the mailbox without sending anything.
  async function checkMailbox() {
    if (!ready) return { sending: false, copies: false, why: 'The mailbox password has not been added.' };
    // One failed sign-in is enough: more could lock the mailbox.
    try { await check(); } catch (err) { log(err); return { sending: false, copies: false, why: reason(err, mailbox) }; }
    try { await checkCopy(); } catch (err) { log(err); return { sending: true, copies: false }; }
    return { sending: true, copies: true };
  }

  const rest = (err) => err.refused ? { next_at: new Date(now() + 3600000).toISOString() } : {};

  // The replies to one invoice, read from the mailbox when someone opens it. Nothing of them is stored.
  async function showReplies(invoiceId) {
    const CANT = 'The reply could not be opened just now. It is in the inbox of ' + mailbox + '.';
    if (!ready || Date.parse((await db.lastCheck()).next_at) > now() + 120000) throw new UserError(CANT, 503); // resting after a refused password
    const sent = (await db.sentSince(new Date(now() - WATCH).toISOString())).filter((e) => e.invoice_id === invoiceId);
    if (!sent.length) return { replies: [] };
    const invoices = sent.filter((e) => e.kind !== 'reply'), seen = [], since = new Date(Date.parse(sent[0].created_at) - 86400000);
    let mail;
    try { mail = await readMail({ since, whole: MAX_REPLY, relevant: (m) => !!matchOf(sent, m, mailbox) }); }
    catch (err) { log(err); if (err.refused) await db.checked({ failed: true, ...rest(err) }); throw new UserError(CANT, 502); }
    let room = MAX_REPLY;
    for (const m of mail.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 10)) {
      const { email, from } = matchOf(sent, m, mailbox), sentTo = (invoices.find((e) => e.to_email.toLowerCase() === from) || invoices.at(-1) || email).to_email;
      const r = { from, sentTo, answer: answerTo(m.head, from, idFor(email.id, mailbox), mailbox), at: m.at, spam: !!m.spam, text: '', files: [], others: [], tooBig: false };
      seen.push(r);
      if (!m.raw || m.raw.length > room) { r.tooBig = true; continue; }
      room -= m.raw.length;
      const got = await parse(Uint8Array.from(m.raw, (c) => c.charCodeAt(0)));
      r.text = replyText(got);
      for (const f of got.attachments) {
        const type = fileType(f.bytes), name = String(f.name || '').replace(/[\u0000-\u001f\u007f/\\\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 100) || 'file';
        if (type) r.files.push({ name, type, base64: f.base64 }); else r.others.push(name);
      }
    }
    return { replies: seen };
  }

  // Looks in the mailbox for replies to invoices, and for emails that bounced. Never touches the mails or an invoice's paid mark.
  async function checkReplies(pressed) {
    if (!ready) return { checkedAt: null };
    // At most every 15 seconds however many people have the app open, or 3 seconds when someone presses Refresh.
    // A refused password isn't tried again for an hour. `skipped` says that nobody looked just now.
    const start = now(), last = await db.claimCheck(new Date(start + (pressed ? 12000 : 0)).toISOString(), new Date(start + 15000).toISOString());
    if (!last.claimed) return { checkedAt: last.checked_at, failed: last.failed, skipped: true };
    try {
      const sent = await db.sentSince(new Date(now() - WATCH).toISOString());
      if (sent.length) {
        const since = new Date(Math.min(...sent.map((e) => Date.parse(e.created_at))) - 86400000);
        const mail = await readMail({ since, relevant: (m) => Object.keys(findReplies(sent, [m], mailbox)).length > 0 });
        for (const [id, patch] of Object.entries(findReplies(sent, mail, mailbox))) await db.update(id, patch);
      }
      const at = new Date(start).toISOString(); // an email that came in while looking may have been missed
      await db.checked({ checked_at: at, failed: false });
      return { checkedAt: at, failed: false };
    } catch (err) {
      log(err);
      await db.checked({ failed: true, ...rest(err) });
      return { checkedAt: last.checked_at, failed: true };
    }
  }

  return async function handle(req) {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'POST') return reply({ error: 'Use POST.' }, 405);
    try {
      const user = await userOf(req); // before anything else is read: only the invoice app's own logins
      if (!user) throw new UserError('Log in first.', 401);
      if (Number(req.headers.get('content-length')) > MAX_PDF * 1.5) throw new UserError('The PDF is too big to email.', 413);
      let body; try { body = JSON.parse(await req.text()); } catch (e) { throw new UserError('Bad request.'); }
      if (body && body.action === 'status') return reply({ ready, mailbox });
      if (body && body.action === 'check') return reply(await checkMailbox());
      if (body && body.action === 'replies') return reply(await checkReplies(body.now === true));
      if (body && body.action === 'reply') return reply(await showReplies(String(body.invoiceId || '')));
      if (body && body.action === 'send') return reply(await sendEmail(body, user));
      throw new UserError('Unknown action.');
    } catch (err) {
      if (err instanceof UserError) return reply({ error: err.message, ...err.extra }, err.status);
      log(err);
      return reply({ error: 'Something went wrong. Please try again.' }, 500);
    }
  };
}
