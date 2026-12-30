// Works out which emails in the billing mailbox answer an invoice. Only looks: it never changes a mail.
// Kept free of Supabase and mail server details so it can be tested (tests/test-invoice-email.mjs).

// The id each sent email carries. A client's reply quotes it, which is how the two are matched.
export const idFor = (sendId, mailbox) => '<' + sendId + '@' + mailbox.split('@')[1] + '>';

const utf8 = (binary) => new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
// Turns "=?UTF-8?B?...?=" back into words.
const words = (s) => s.replace(/\?=\s+=\?/g, '?==?').replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (all, charset, how, text) => {
  try {
    const raw = how.toLowerCase() === 'b' ? atob(text) : text.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16)));
    return new TextDecoder(charset).decode(Uint8Array.from(raw, (c) => c.charCodeAt(0)));
  } catch (e) { return all; }
});

export function headers(text) {
  const out = {};
  for (const line of text.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}
const addressIn = (from = '') => ((from.match(/<([^<>\s]+@[^<>\s]+)>\s*$/) || from.match(/([^\s<>"(),;:]+@[^\s<>"(),;:]+)/) || [])[1] || '').toLowerCase();

const MACHINE = /^(mailer-daemon|postmaster|mail-daemon)@/;
export const isBounce = (h) => MACHINE.test(addressIn(h.from)) || /report-type="?delivery-status/i.test(h['content-type'] || '') || !!h['x-failed-recipients'];
// Out-of-office answers and mailing lists aren't the client writing back.
const isAutomatic = (h) => (h['auto-submitted'] && !/^no\b/i.test(h['auto-submitted'])) || h['x-autoreply'] || h['x-autorespond'] || /^(bulk|junk|list|auto_reply)/i.test(h.precedence || '') ||
  /^(automatic reply|auto(matic)?[- ]?(reply|response)|out of (the )?office)\b/i.test(words(h.subject || ''));

// Which of the app's emails (`sent`, each with its invoice number) does this mail answer? `m`: { at, head, body }, `body` only for bounces.
export function matchOf(sent, m, mailbox) {
  const quoted = (text) => sent.filter((e) => text.includes(idFor(e.id, mailbox))).pop();
  const h = headers(m.head), from = addressIn(h.from);
  if (isBounce(h)) {
    // "Delayed" notices look much the same, so the notice has to say that delivery failed.
    const email = (/^action:\s*failed/im.test(m.body || '') || h['x-failed-recipients']) && quoted(m.body || '');
    return email ? { email, bounce: true } : null;
  }
  if (!from || from === mailbox || isAutomatic(h)) return null;
  const email = quoted((h['in-reply-to'] || '') + ' ' + (h.references || '')) || byNumber(sent, words(utf8(h.subject || '')), from, m.at);
  return email ? { email, from } : null;
}
// `mail`: [{ at, head, body, spam, file }]. Returns { sendId: { replied_at, reply_from, reply_file, reply_spam } or { bounced_at } }, with only what is new.
export function findReplies(sent, mail, mailbox) {
  const patches = {}, set = (e, p) => { patches[e.id] = { ...patches[e.id], ...p }; };
  for (const m of [...mail].sort((a, b) => a.at.localeCompare(b.at))) {
    const hit = matchOf(sent, m, mailbox); if (!hit) continue;
    const e = hit.email, was = { ...e, ...patches[e.id] };
    if (hit.bounce) { if (!was.bounced_at) set(e, { bounced_at: m.at }); continue; }
    if (was.replied_at && Date.parse(was.replied_at) >= Date.parse(m.at)) continue; // already known
    set(e, { replied_at: m.at, reply_from: hit.from, reply_file: !!(was.reply_file || m.file), reply_spam: !!m.spam });
  }
  return patches;
}
// Some mail apps drop the id. Then the invoice number has to be in the subject, and the sender has to be who it was sent to.
// An invoice can have been renumbered since, so the number in the email that went out counts too.
function byNumber(sent, subject, from, at) {
  const has = (number) => {
    const i = subject.toUpperCase().indexOf(number.toUpperCase());
    return i >= 0 && !/[\w-]/.test(subject[i - 1] || ' ') && !/\w/.test(subject[i + number.length] || ' ');
  };
  return sent.filter((e) => {
    return [e.number, ...((e.subject || '').match(/\bINV-\d+(-\d+)*/g) || [])].some(has) &&
      e.to_email.toLowerCase() === from && Date.parse(e.created_at) <= Date.parse(at);
  }).sort((a, b) => a.created_at.localeCompare(b.created_at)).pop();
}

// What an answer to this mail needs: who it goes to, its subject, and the ids that keep it in the same conversation.
export function answerTo(head, from, ours, mailbox) {
  const h = headers(head), ids = (s) => (s || '').match(/<[\x21-\x3b\x3d\x3f-\x7e]+>/g) || [];
  const to = addressIn(h['reply-to']), subject = words(utf8(h.subject || '')).replace(/\s+/g, ' ').trim();
  const references = [...new Set([ours, ...ids(h.references), ...ids(h['in-reply-to']), ...ids(h['message-id']).slice(0, 1)])].filter((x) => x.length <= 900);
  return { to: to && to !== mailbox ? to : from, subject: (/^re:/i.test(subject) ? subject : 'Re: ' + (subject || 'your invoice')).slice(0, 200), references: [references[0], ...references.slice(1).slice(-19)] };
}

// Is there a file in the email? Small pictures don't count, as they are usually a signature's logo.
export function hasFile(part) {
  if (!Array.isArray(part)) return false;
  if (Array.isArray(part[0])) return part.some(hasFile);
  const type = (part[0] + '/' + part[1]).toLowerCase();
  if (/signature|pgp|pkcs7/.test(type)) return false;
  return type === 'application/pdf' || (type.startsWith('image/') && Number(part[6]) > 30000) || (!type.startsWith('image/') && part.some((x) => Array.isArray(x) && /^attachment$/i.test(x[0])));
}

// ---------- showing a reply ----------
const ENTITIES = { nbsp: ' ', lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
const fromHtml = (html) => html.replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<blockquote\b[\s\S]*$/i, '').replace(/\s+/g, ' ')
  .replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d)\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, '')
  .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(\w+));/gi, (all, d, x, name) => name ? ENTITIES[name.toLowerCase()] || all : String.fromCodePoint(Math.min(d ? Number(d) : parseInt(x, 16), 0x10ffff)));
// The words the person wrote, as plain text, without the copy of our own email underneath.
export function replyText({ text, html }) {
  const all = (text && text.trim() ? text : fromHtml(html || '')).replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const cut = all.search(/^(On\b[^\n]*(\n[^\n]*){0,2}\bwrote:|-{2,} ?Original Message|_{10,}\n|From:[^\n]*\n(Sent|Date|To):|>)/im);
  return (cut > 0 ? all.slice(0, cut).trim() : cut === 0 ? '' : all).slice(0, 10000);
}
// Only ordinary pictures and PDFs are shown. What a file is gets read from its first bytes, not from what the sender calls it.
export function fileType(bytes) {
  const s = String.fromCharCode(...bytes.subarray(0, 12));
  return s.startsWith('%PDF-') ? 'application/pdf' : s.startsWith('\x89PNG') ? 'image/png' : s.startsWith('\xff\xd8\xff') ? 'image/jpeg' : s.startsWith('GIF8') ? 'image/gif' : s.startsWith('RIFF') && s.endsWith('WEBP') ? 'image/webp' : null;
}
