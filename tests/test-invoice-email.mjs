// Run: node tests/test-invoice-email.mjs   (the rules for emailing an invoice, with a pretend mail server)
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { createHandler, notSent } from '../supabase/functions/invoice-email/handler.js';

const ID = (n) => '11111111-1111-4111-8111-' + String(n).padStart(12, '0'), PDF = Buffer.from('%PDF-1.7 test').toString('base64');
function world() {
  const w = { rows: [], sent: [], copies: 0, now: Date.parse('2026-12-28T05:00:00Z'), fail: null, copyFails: false, user: { id: 'u1' }, ready: true };
  w.inv = { id: 'i1', invoice_number: 'INV-1', billing: true, voided_at: null, updated_at: '2026-12-28T04:00:00.123456+00:00', data: { company: { name: 'Horeb Tours' } } };
  const at = () => new Date(w.now).toISOString();
  const db = {
    invoice: async (i) => (i === w.inv.id ? w.inv : null), email: async (i) => w.rows.find((r) => r.id === i) || null,
    lastEmail: async (i) => w.rows.filter((r) => r.invoice_id === i && ['sent', 'unknown'].includes(r.status)).pop() || null,
    countSince: async () => w.rows.filter((r) => r.status !== 'failed').length,
    add: async (r) => { if (w.rows.some((x) => x.id === r.id || (x.invoice_id === r.invoice_id && x.status === 'sending'))) return false; w.rows.push({ status: 'sending', created_at: at(), ...r }); return true; },
    update: async (i, p) => { if (w.updateFails) throw new Error('db'); return Object.assign(w.rows.find((r) => r.id === i), p); },
    expire: async (t) => w.rows.forEach((r) => { if (r.status === 'sending' && r.created_at < t) r.status = 'unknown'; })
  };
  const handle = (over) => createHandler({ db, mailbox: 'billing@example.com', ready: w.ready, now: () => w.now, log: () => {}, userOf: async () => w.user,
    send: async (m) => { await new Promise((r) => setTimeout(r, 5)); if (w.fail) throw w.fail; w.sent.push(m); return Buffer.from('raw'); },
    keepCopy: async () => { if (w.copyFails) throw new Error('imap'); w.copies++; } })(over);
  w.post = async (b) => { const r = await handle(new Request('http://x', { method: 'POST', body: JSON.stringify(b) })); return { code: r.status, ...(await r.json()) }; };
  w.mail = (o = {}) => w.post({ action: 'send', sendId: ID(1), invoiceId: 'i1', updatedAt: w.inv.updated_at, to: 'guest@example.com', subject: 'Invoice', text: 'Dear guest', pdf: PDF, ...o });
  return w;
}
let w = world(), r = await w.mail();
assert.deepStrictEqual([r.code, r.status, r.to, r.copied, w.sent.length, w.copies, w.sent[0].file, w.sent[0].name], [200, 'sent', 'guest@example.com', true, 1, 1, 'INV-1.pdf', 'Horeb Tours']);
r = await w.mail(); assert(r.status === 'sent' && w.sent.length === 1); // the same tap again
r = await w.mail({ sendId: ID(2) }); assert(r.code === 409 && r.already.to === 'guest@example.com' && w.sent.length === 1);
r = await w.mail({ sendId: ID(2), again: true }); assert(r.status === 'sent' && w.sent.length === 2);
// two taps or two devices at once
w = world(); let two = await Promise.all([w.mail(), w.mail()]); assert(w.sent.length === 1 && two.some((x) => x.wait));
w = world(); two = await Promise.all([w.mail(), w.mail({ sendId: ID(2) })]); assert(w.sent.length === 1 && two.some((x) => x.wait));
// nobody else can send
w = world(); w.user = null; for (const a of ['send', 'status']) assert.strictEqual((await w.mail({ action: a })).code, 401); assert(!w.sent.length && !w.rows.length);
w = world(); w.ready = false; assert.strictEqual((await w.mail()).code, 503); assert.strictEqual((await w.post({ action: 'status' })).ready, false);
// a send that failed never looks sent, and can be tried again
w = world(); w.fail = Object.assign(new Error('x'), { code: 'EAUTH', responseCode: 535, command: 'AUTH PLAIN' }); r = await w.mail();
assert(r.code === 502 && r.failed && /password/.test(r.error) && w.rows[0].status === 'failed'); w.fail = null; assert((await w.mail()).failed); assert.strictEqual((await w.mail({ sendId: ID(2) })).status, 'sent');
// the line dropped halfway: say so, and don't send again without asking
w = world(); w.fail = Object.assign(new Error('x'), { code: 'ETIMEDOUT', command: 'DATA' }); r = await w.mail(); assert(r.unsure && w.rows[0].status === 'unknown'); w.fail = null;
r = await w.mail({ sendId: ID(2) }); assert(r.already.unsure && !w.sent.length);
w = world(); w.rows.push({ id: ID(9), invoice_id: 'i1', to_email: 'a@example.com', status: 'sending', created_at: new Date(w.now - 60000).toISOString() });
assert((await w.mail()).wait); w.now += 180000; assert((await w.mail()).already.unsure);
// it went, whatever happens afterwards
w = world(); w.copyFails = true; r = await w.mail(); assert(r.status === 'sent' && r.copied === false);
w = world(); w.updateFails = true; r = await w.mail(); assert.strictEqual(r.status, 'sent');
// what is refused
for (const o of [{ to: 'x' }, { to: 'a@example.com, b@example.com' }, { to: 'a@example.com\r\nBcc: b@example.com' }, { to: '"a>"@example.com' }, { to: 'A <a@example.com>' }, { subject: '' }, { text: '' }, { pdf: '' }, { pdf: 'PGh0bWw+' },
  { pdf: 'JVBERi' + 'A'.repeat(12e6) }, { sendId: 'x' }, { invoiceId: 'nope' }, { updatedAt: '2026-12-28T03:00:00Z' }]) { w = world(); r = await w.mail(o); assert(r.code >= 400 && !w.sent.length, JSON.stringify(o).slice(0, 80)); }
w = world(); w.inv.billing = false; assert.strictEqual((await w.mail()).code, 404); w = world(); w.inv.voided_at = 'x'; assert.strictEqual((await w.mail()).code, 400);
w = world(); await w.mail({ subject: 'A\r\nBcc: b@example.com' }); assert.strictEqual(w.sent[0].subject, 'A Bcc: b@example.com');
w = world(); for (let i = 0; i < 100; i++) w.rows.push({ id: ID(100 + i), invoice_id: 'other', status: 'sent' }); assert.strictEqual((await w.mail()).code, 429);
for (const [e, v] of [[{ code: 'ECONNECTION', early: true }, true], [{ code: 'EENVELOPE', responseCode: 550 }, true], [{ responseCode: 554 }, true], [{ code: 'ETIMEDOUT', command: 'CONN', early: false }, false], [{}, false]]) assert.strictEqual(notSent(e), v);
// the app's version is the same in every place it's written, or open pages would never update
const file = (f) => readFileSync(new URL('../invoice/' + f, import.meta.url), 'utf8'), V = JSON.parse(file('version.json')).version;
assert(file('sw.js').includes("'invoices-v" + V + "'"));
for (const [f, n] of [['index.html', 6], ['app.js', 3], ['document.js', 2]]) assert.deepStrictEqual([...file(f).matchAll(/\?v=(\d+)['"]/g)].map((m) => Number(m[1])), Array(n).fill(V), f);
assert(!/from '[^']+\.js'/.test(file('app.js') + file('document.js')));
console.log('invoice email tests ok');
