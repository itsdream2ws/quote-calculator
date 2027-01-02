// Run: node tests/test-invoice-email.mjs   (the rules for emailing an invoice, with a pretend mail server)
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { answerTo, fileType, findReplies, hasFile, idFor, replyText } from '../supabase/functions/invoice-email/replies.js';
globalThis.window = { QC_CONFIG: {} };
const { makeExcel } = await import('../invoice/excel.js');
import { createHandler, notSent } from '../supabase/functions/invoice-email/handler.js';

const ID = (n) => '11111111-1111-4111-8111-' + String(n).padStart(12, '0'), PDF = Buffer.from('%PDF-1.7 test').toString('base64');
function world() {
  const w = { rows: [], sent: [], copies: 0, now: Date.parse('2026-12-28T05:00:00Z'), fail: null, copyFails: false, user: { id: 'u1' }, ready: true };
  w.inv = { id: 'i1', invoice_number: 'INV-1', billing: true, voided_at: null, updated_at: '2026-12-28T04:00:00.123456+00:00', data: { company: { name: 'Horeb Tours' } } };
  const at = () => new Date(w.now).toISOString();
  const db = {
    invoice: async (i) => (i === w.inv.id ? w.inv : null), email: async (i) => w.rows.find((r) => r.id === i) || null,
    lastEmail: async (i, kind) => w.rows.filter((r) => r.invoice_id === i && r.kind === kind && ['sent', 'unknown'].includes(r.status)).pop() || null,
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
w = world(); w.rows.push({ id: ID(9), invoice_id: 'i1', kind: 'invoice', to_email: 'a@example.com', status: 'sending', created_at: new Date(w.now - 60000).toISOString() });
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
// the payment email: only for a paid invoice, with the PDF, and once
const paid = (o) => w.mail({ kind: 'paid', sendId: ID(3), ...o });
w = world(); await w.mail(); assert((await paid()).code === 400 && w.sent.length === 1); w.inv.bank_paid_at = '2026-12-28T04:30:00Z';
assert((await paid({ pdf: '' })).code === 400); r = await paid(); assert(r.status === 'sent' && w.sent[1].file === 'INV-1-PAID.pdf' && !w.sent[1].references.length && w.rows[1].kind === 'paid');
r = await paid({ sendId: ID(4) }); assert(r.already && w.sent.length === 2); assert.strictEqual((await paid({ sendId: ID(4), again: true })).status, 'sent');
// an answer to the client: no PDF, in the same conversation, as often as needed, also for a cancelled or changed invoice
const answer = (o) => w.mail({ kind: 'reply', sendId: ID(5), pdf: undefined, updatedAt: undefined, references: ['<a@b>', '<c@d>'], ...o });
w = world(); w.inv.voided_at = 'x'; r = await answer(); assert(r.status === 'sent' && w.sent[0].base64 === '' && w.sent[0].file === null && w.sent[0].references[1] === '<c@d>'); assert((await answer()).status === 'sent' && w.sent.length === 1);
assert((await answer({ sendId: ID(6) })).status === 'sent' && w.sent.length === 2); w.inv.voided_at = null; assert.strictEqual((await w.mail()).status, 'sent'); // answering doesn't count as emailing the invoice
for (const o of [{ references: [] }, { references: undefined }, { references: 'x' }, { references: ['<a@b>\r\nBcc: x@y.z'] }, { references: [1] }, { kind: 'other' }, { to: 'Billing@example.com' }]) { w = world(); assert((await answer(o)).code === 400 && !w.sent.length, JSON.stringify(o)); }
w = world(); w.user = null; assert.strictEqual((await answer()).code, 401);
{
  const own = idFor(ID(1), 'billing@example.com'), H = (s) => s.replace(/\n/g, '\r\n'), to = (h) => answerTo(H(h), 'guest@example.com', own, 'billing@example.com');
  assert.deepStrictEqual(to('Subject: Re: Invoice\nMessage-ID: <m1@x>\nIn-Reply-To: ' + own + '\nReferences: ' + own + '\n'), { to: 'guest@example.com', subject: 'Re: Invoice', references: [own, '<m1@x>'] });
  assert.deepStrictEqual(to('Reply-To: Work <work@example.com>\nSubject: Paid\n'), { to: 'work@example.com', subject: 'Re: Paid', references: [own] });
  assert.strictEqual(to('Reply-To: billing@example.com\n').to, 'guest@example.com'); const long = to('References: ' + Array.from({ length: 60 }, (x, i) => '<r' + i + '@x>').join(' ') + '\nMessage-ID: <last@x>\n').references; assert(long.length === 20 && long[0] === own && long.at(-1) === '<last@x>');
}
// replies: which mails count, and for which invoice
const ME = 'billing@example.com', E = (n, o = {}) => ({ id: ID(n), invoice_id: 'i' + n, number: 'INV-20261228-00' + n, to_email: 'Guest@example.com', created_at: '2026-12-28T05:00:00Z', ...o });
const M = (head, o = {}) => ({ at: '2026-12-28T06:00:00.000Z', head: head.replace(/\n/g, '\r\n'), ...o }), both = [E(1), E(2)];
const found = (m, sent = both) => findReplies(sent, [].concat(m), ME), re = (n) => 'In-Reply-To: ' + idFor(ID(n), ME) + '\n';
assert.deepStrictEqual(found(M('From: "A, <x@y.com> B" <Guest@Example.com>\nSubject: ok\n' + re(2), { file: true })), { [ID(2)]: { replied_at: '2026-12-28T06:00:00.000Z', reply_from: 'guest@example.com', reply_file: true, reply_spam: false } });
assert.strictEqual(found(M('From: wife@example.com\nReferences: <a@b>\n ' + idFor(ID(1), ME) + ' <c@d>\n'))[ID(1)].reply_from, 'wife@example.com');
const subj = (s, from = 'guest@example.com', o) => Object.keys(found(M('From: ' + from + '\nSubject: ' + s + '\n', o)));
assert.deepStrictEqual(subj('Re: Invoice INV-20261228-001 from Horeb Tours'), [ID(1)]);
assert.deepStrictEqual(subj('=?UTF-8?B?' + Buffer.from('ഉത്തരം: INV-20261228-002').toString('base64') + '?='), [ID(2)]);
assert.deepStrictEqual(subj('INV-20261228-0012'), []); assert.deepStrictEqual(subj('XINV-20261228-001'), []); assert.deepStrictEqual(subj('hello'), []);
const short = [E(1, { number: 'INV-713' }), E(2, { number: 'INV-7130' })], sub = (t) => Object.keys(found(M('From: guest@example.com\nSubject: ' + t + '\n'), short));
assert.deepStrictEqual([sub('Re: Invoice INV-713 from Horeb Tours'), sub('Re: INV-7130'), sub('INV-71'), sub('INV-20261228-713')], [[ID(1)], [ID(2)], [], []]);
const moved = [E(1, { number: 'INV-714', subject: 'Invoice INV-20261229-001 from Horeb Tours' })], old = (t) => Object.keys(found(M('From: guest@example.com\nSubject: ' + t + '\n'), moved)); // renumbered after it was emailed
assert.deepStrictEqual([old('Re: Invoice INV-20261229-001 from Horeb Tours'), old('Re: INV-714'), old('Re: INV-20261229-0011'), old('INV-20261229')], [[ID(1)], [ID(1)], [], []]);
assert.deepStrictEqual(subj('Re: INV-20261228-001', 'other@example.com'), []); assert.deepStrictEqual(subj('Re: INV-20261228-001', 'guest@example.com', { at: '2026-12-28T04:00:00.000Z' }), []);
for (const h of ['Auto-Submitted: auto-replied\n', 'X-Autoreply: yes\n', 'Precedence: bulk\n', 'Subject: Automatic reply: INV-20261228-001\n', 'Subject: Out of Office\n']) assert.deepStrictEqual(found(M('From: guest@example.com\n' + h + re(1))), {}, h);
assert.deepStrictEqual(found(M('From: ' + ME + '\n' + re(1))), {}); assert.ok(found(M('From: guest@example.com\nAuto-Submitted: no\n' + re(1)))[ID(1)]);
const dsn = 'From: Mail Delivery System <MAILER-DAEMON@mx.example.com>\nAuto-Submitted: auto-replied\nContent-Type: multipart/report; report-type=delivery-status\n';
assert.deepStrictEqual(found(M(dsn, { body: 'Action: failed\r\nMessage-ID: ' + idFor(ID(1), ME) })), { [ID(1)]: { bounced_at: '2026-12-28T06:00:00.000Z' } });
assert.deepStrictEqual(found(M(dsn, { body: 'Action: delayed\r\nMessage-ID: ' + idFor(ID(1), ME) })), {}); assert.deepStrictEqual(found(M(dsn, { body: 'Action: failed' })), {});
// the latest reply wins, an old one changes nothing, and a file in either is remembered
const later = M('From: guest@example.com\n' + re(1), { at: '2026-12-28T07:00:00.000Z' }), first = M('From: guest@example.com\n' + re(1), { file: true });
let p = found([later, first])[ID(1)]; assert(p.replied_at === later.at && p.reply_file); assert.deepStrictEqual(found([later, first], [E(1, p)]), {});
// what is shown of a reply
assert.strictEqual(replyText({ text: 'Paid!\r\n\r\nOn Mon, 28 Dec 2026 at 10:00, Horeb Tours <billing@example.com>\r\nwrote:\r\n> Dear guest' }), 'Paid!');
assert.strictEqual(replyText({ text: 'Done\n\n________________________________\nFrom: Horeb Tours\nSent: Monday' }), 'Done'); assert.strictEqual(replyText({ text: 'On Monday I paid.\nThanks' }), 'On Monday I paid.\nThanks');
assert.strictEqual(replyText({ html: '<style>p{}</style><p>Hi &amp; <b>thanks</b> &#8377;5 &lt;script&gt;</p><div>Bye</div><blockquote>Dear guest</blockquote>' }), 'Hi & thanks ₹5 <script>\nBye'); assert.strictEqual(replyText({ text: '> Dear guest' }), '');
assert.strictEqual(fileType(Buffer.from('%PDF-1.7')), 'application/pdf'); assert.strictEqual(fileType(Uint8Array.from([255, 216, 255, 224])), 'image/jpeg'); assert.strictEqual(fileType(Buffer.from('<svg onload=x>')), null); assert.strictEqual(fileType(Buffer.from('<html>')), null);
const leaf = (t, s, size, d) => [t, s, null, null, null, 'BASE64', String(size), null, d ? [d, null] : null];
assert(hasFile([leaf('TEXT', 'PLAIN', 9), leaf('IMAGE', 'JPEG', 90000, 'inline'), 'MIXED']) && hasFile([leaf('application', 'pdf', 9)]) && !hasFile([leaf('TEXT', 'PLAIN', 9), leaf('IMAGE', 'PNG', 4000, 'inline'), 'RELATED']));
// checking: once a minute, never touching sending, and resting after a refused password
{
  const row = { next_at: '2026-12-28T00:00:00Z', checked_at: null, failed: false }, rows = [E(1)]; let reads = 0, fail = null, mail = [first], user = { id: 'u' }, now = Date.parse('2026-12-28T08:00:00Z');
  const db = { claimCheck: async (n, next) => { const claimed = Date.parse(row.next_at) <= Date.parse(n); if (claimed) row.next_at = next; return { ...row, claimed }; }, checked: async (x) => Object.assign(row, x), lastCheck: async () => row, sentSince: async () => rows, update: async (i, x) => Object.assign(rows.find((r) => r.id === i), x) };
  const h = createHandler({ db, mailbox: ME, ready: true, now: () => now, log: () => {}, userOf: async () => user, readMail: async (o) => { reads++; if (fail) throw fail; return mail.filter(o.relevant).map((m) => (o.whole ? { ...m, raw: 'raw' } : m)); },
    parse: async () => ({ text: 'Paid', attachments: [{ name: '../a\u202e.png', bytes: Uint8Array.from([137, 80, 78, 71]), base64: 'iVBORw==' }, { name: 'x.html', bytes: Buffer.from('<html>'), base64: 'x' }] }) });
  const ask = async (action, o = {}) => { const r = await h(new Request('http://x', { method: 'POST', body: JSON.stringify({ action, ...o }) })); return { code: r.status, ...(await r.json()) }; };
  let r = await ask('replies'); assert(r.failed === false && rows[0].replied_at === first.at && !('paid' in rows[0])); assert((await ask('replies')).skipped); assert.strictEqual(reads, 1);
  // Refresh looks again 3 seconds after the last look, and says so when it didn't look
  assert((await ask('replies', { now: true })).skipped); now += 4000; assert((await ask('replies')).skipped); assert(!(await ask('replies', { now: true })).skipped); assert.strictEqual(reads, 2);
  r = await ask('reply', { invoiceId: 'i1' }); assert.deepStrictEqual([r.replies[0].text, r.replies[0].files, r.replies[0].others, r.replies[0].sentTo], ['Paid', [{ name: '..a.png', type: 'image/png', base64: 'iVBORw==' }], ['x.html'], 'Guest@example.com']);
  assert.deepStrictEqual((await ask('reply', { invoiceId: 'nope' })).replies, []);
  now += 61000; fail = Object.assign(new Error('IMAP'), { refused: true }); r = await ask('replies'); assert(r.failed && r.checkedAt); const n = reads;
  now += 1800000; r = await ask('replies'); assert(r.failed && reads === n); assert.strictEqual((await ask('reply', { invoiceId: 'i1' })).code, 503); assert.strictEqual(reads, n); now += 1900000; fail = null; r = await ask('replies'); assert(r.failed === false);
  user = null; for (const a of ['replies', 'reply']) assert.strictEqual((await ask(a, { invoiceId: 'i1' })).code, 401);
}
// the app's version is the same in every place it's written, or open pages would never update
const file = (f) => readFileSync(new URL('../invoice/' + f, import.meta.url), 'utf8'), V = JSON.parse(file('version.json')).version;
assert(file('sw.js').includes("'invoices-v" + V + "'"));
for (const [f, n] of [['index.html', 6], ['app.js', 4], ['document.js', 2], ['excel.js', 1], ['excel-page.js', 3]]) assert.deepStrictEqual([...file(f).matchAll(/\?v=(\d+)['"]/g)].map((m) => Number(m[1])), Array(n).fill(V), f);
assert(!/from '[^']+\.js'/.test(['app.js', 'document.js', 'excel.js', 'excel-page.js'].map(file).join('')));
// The Excel file: one sheet that prints like the PDF, with text that can't turn into a formula.
const sheet = { invoice_number: 'INV-1', client_name: 'A & B', data: { date: '2027-01-02', company: { name: 'Sample & Co' }, billTo: {}, currency: 'INR', subtotal: 110, discount: 10, total: 100, items: [{ description: '=1+1', note: 'n', qty: 2, unitPrice: 50, discount: 10, discountPercent: 10, amount: 90 }, { description: 'Visa', qty: 1, unitPrice: 20, amount: 20 }] } };
const book = await makeExcel(sheet).text(); assert(book.startsWith('PK') && book.includes('>=1+1</t>') && book.includes('A &amp; B') && !/<f>[^<]*1\+1/.test(book));
// Excel refuses a file with overlapping merged cells or cells out of order.
const long = { ...sheet, data: { ...sheet.data, discount: 10, tax: 9.5, taxRate: 5, items: [...sheet.data.items, ...Array.from({ length: 40 }, (_, i) => ({ description: 'Item ' + i, note: i % 3 ? '' : 'a\nb\nc', qty: 1, unitPrice: 5, amount: 5 })), { description: 'Off', qty: 3, unitPrice: 5, discount: 2, amount: 13 }] } };
const print = await makeExcel(long, { bank: { bankHolder: 'SAMPLE', bankAccount: '000011112222' } }).text(), page = print.slice(print.indexOf('showGridLines'), print.indexOf('</worksheet>'));
for (const [, row] of page.matchAll(/<row [^>]*>(.*?)<\/row>/g)) { const cols = [...row.matchAll(/<c r="([A-Z])/g)].map((m) => m[1]); assert.deepStrictEqual(cols, [...new Set(cols)].sort()); }
const merged = [...page.matchAll(/mergeCell ref="([A-Z])(\d+):([A-Z])(\d+)"/g)].map((m) => [m[1], +m[2], m[3], +m[4]]);
assert(merged.length && merged.every((m, i) => merged.every((n, k) => k === i || n[1] > m[3] || n[3] < m[1] || n[0] > m[2] || n[2] < m[0])));
const formulas = [...page.matchAll(/<c r="([A-Z])(\d+)"[^>]*><f>(.*?)<\/f><v>(.*?)<\/v>/g)];
assert.equal(formulas.length, long.data.items.length + 7 + 3); // an amount for each item and each ready row, then subtotal, GST and total
assert(formulas[0][3].includes('*(1-10%)') && formulas[0][4] === '90' && formulas.at(-11)[3].includes('-2,2)') && formulas.at(-4)[4] === '' && /^SUM\([A-Z]\d+:[A-Z]\d+\)$/.test(formulas.at(-3)[3]) && formulas.at(-2)[3].endsWith('*5%,2)') && /^[A-Z]\d+\+[A-Z]\d+\+[A-Z]\d+$/.test(formulas.at(-1)[3]));
const [from, to] = formulas.at(-3)[3].match(/\d+/g).map(Number), rows = formulas.slice(0, -3).map((f) => +f[2]); assert(from < rows[0] && to > rows.at(-1)); // also counts an item added at the very end
assert(page.includes('>a\nb\nc\n</t>')); // an item's notes are one cell
assert(page.includes('>000011112222</t>') && !formulas.some((f) => f[3].includes('1+1')) && !print.includes('Item list'));
// Each page fits on A4 between its margins, in the whole points that Excel on a Mac rounds to, and the columns leave room for a wider drawing.
const points = [...page.matchAll(/<row [^>]*ht="([\d.]+)" customHeight="1"( hidden)?/g)].map((m) => m[2] ? 0 : +m[1]), cuts = [0, ...[...page.matchAll(/<brk id="(\d+)"/g)].map((m) => +m[1]), points.length], margin = (k) => +page.match(new RegExp(' ' + k + '="([\\d.]+)"'))[1] * 72;
assert(cuts.length > 2 && points.every(Number.isInteger) && cuts.slice(1).every((c, i) => points.slice(cuts[i], c).reduce((a, h) => a + h, 0) < 841 - margin('top') - margin('bottom') - 8));
assert([...page.matchAll(/<col [^>]*width="([\d.]+)"/g)].reduce((a, m) => a + m[1] * 6, 0) * 1.06 < 595 - margin('left') - margin('right'));
for (const [, t] of page.matchAll(/<oddFooter>(.*?)<\//g)) assert(t.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#10;/g, '\n').length <= 255);

console.log('invoice email tests ok');
