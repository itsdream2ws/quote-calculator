// The few IMAP commands the app needs: put a copy in the Sent folder, and look for replies.
import { headers, isBounce, hasFile } from './replies.js';
const enc = new TextEncoder();
const binary = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return s; };

// Signs in, runs `work(command)`, and hangs up.
async function signedIn({ host, port = 993, user, pass, timeout = 20000, caCerts = undefined }, work) {
  let sock = null, late = false, n = 0, step = 'connect';
  const timer = setTimeout(() => { late = true; if (sock) sock.close(); }, timeout);
  const mark = 'a' + crypto.randomUUID().slice(0, 8) + 'x'; // so that no email's text can pass for the server's answer

  const write = async (bytes) => { for (let i = 0; i < bytes.length;) i += await sock.write(bytes.subarray(i)); };
  // Reads until the server's answer matches, and returns everything it said.
  const wait = async (until) => {
    const chunk = new Uint8Array(65536), parts = [];
    for (let end = ''; ; ) { // only the end is searched: a big email would be slow to go through again and again
      const m = end.match(until);
      if (m) return { text: parts.join(''), m };
      const got = await sock.read(chunk);
      if (got === null) throw new Error('the server hung up' + (end ? ' after "' + end.trim().slice(0, 120) + '"' : ''));
      const text = binary(chunk.subarray(0, got));
      parts.push(text); end = end.slice(-1000) + text;
    }
  };
  // Sends one command and waits for its answer. `more` is sent when the server says "+".
  const command = async (text, more) => {
    step = text.split(' ')[0];
    const tag = mark + (++n), answer = '^' + tag + ' (OK|NO|BAD)[^\\n]*\\n';
    await write(enc.encode(tag + ' ' + text + '\r\n'));
    if (more) {
      const r = await wait(new RegExp('^\\+[^\\n]*\\n|' + answer, 'm'));
      if (r.m[0][0] !== '+') throw new Error('refused: ' + r.m[0].trim());
      await write(more); await write(enc.encode('\r\n'));
    }
    const r = await wait(new RegExp(answer, 'm'));
    if (r.m[1] !== 'OK') throw new Error('refused: ' + r.m[0].trim());
    return r.text;
  };

  try {
    sock = await Deno.connectTls({ hostname: host, port, ...(caCerts ? { caCerts } : {}) });
    if (late) throw new Error('timed out');
    step = 'greeting'; await wait(/^\* OK[^\n]*\n/m);
    await command('AUTHENTICATE PLAIN', enc.encode(btoa(String.fromCharCode(...enc.encode('\0' + user + '\0' + pass)))));
    return await work(command);
  } catch (err) {
    throw Object.assign(new Error('IMAP ' + step + ': ' + (late ? 'timed out' : err.message)), { refused: step === 'AUTHENTICATE' && !late && /^refused/.test(err.message) });
  } finally {
    clearTimeout(timer);
    try { sock && sock.close(); } catch (e) { /* already closed */ }
  }
}
// The name of the folder with this job, such as Sent or Junk, as the server writes it.
const folderFor = (list, job) => (list.match(new RegExp('^\\* LIST \\([^)]*\\\\' + job + '\\b[^)]*\\) (?:"[^"]*"|NIL) (.+?)\\r?$', 'mi')) || [])[1];

// Without `raw` it only checks that the mailbox can be opened.
export const saveToSent = ({ raw, ...account }) => signedIn(account, async (command) => {
  if (!raw) return;
  const folder = folderFor(await command('LIST "" "*"'), 'Sent') || '"Sent"';
  await command('APPEND ' + folder + ' (\\Seen) {' + raw.length + '}', raw);
});

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WANTED = 'FROM REPLY-TO MESSAGE-ID SUBJECT IN-REPLY-TO REFERENCES CONTENT-TYPE AUTO-SUBMITTED PRECEDENCE X-AUTOREPLY X-AUTORESPOND X-FAILED-RECIPIENTS';
const MOST = 500; // emails looked at in each folder, newest first

// Reads who wrote to the mailbox since `since` (a Date), for replies.js. The inbox is opened read-only (EXAMINE)
// and mails are only peeked at, so nothing is moved, deleted or marked as read.
// `whole` also returns each reply itself (as `raw`), unless it is bigger than `whole` bytes.
export const readMail = ({ since, relevant, whole = 0, ...account }) => signedIn(account, async (command) => {
  const spam = folderFor(await command('LIST "" "*"'), 'Junk'), mail = [];
  const day = since.getUTCDate() + '-' + MONTHS[since.getUTCMonth()] + '-' + since.getUTCFullYear();
  for (const folder of ['INBOX', spam]) {
    if (!folder) continue;
    await command('EXAMINE ' + folder);
    const found = (await command('UID SEARCH SINCE ' + day)).match(/^\* SEARCH([\d ]*)/m);
    const uids = found ? found[1].trim().split(/\s+/).filter(Boolean).map(Number).sort((a, b) => a - b).slice(-MOST) : [];
    if (!uids.length) continue;
    const here = fetched(await command('UID FETCH ' + uids.join(',') + ' (UID INTERNALDATE BODY.PEEK[HEADER.FIELDS (' + WANTED + ')])'))
      .map((f) => ({ uid: Number(f.UID), at: when(f.INTERNALDATE), head: f.text || '', spam: folder === spam })).filter((m) => m.uid && m.at);
    // Only what could answer an invoice is looked at further: a failure notice's text, or whether a reply has a file.
    for (const m of here) {
      const bounce = isBounce(headers(m.head));
      if (bounce ? whole : !relevant(m)) continue;
      if (whole) {
        const [size = {}] = fetched(await command('UID FETCH ' + m.uid + ' (UID RFC822.SIZE)'));
        if (Number(size['RFC822.SIZE']) <= whole) { const [f = {}] = fetched(await command('UID FETCH ' + m.uid + ' (UID BODY.PEEK[])')); m.raw = f.text; }
        mail.push(m); continue;
      }
      const [f = {}] = fetched(await command('UID FETCH ' + m.uid + (bounce ? ' (UID BODY.PEEK[]<0.60000>)' : ' (UID BODYSTRUCTURE)')));
      if (bounce) m.body = f.text || ''; else m.file = hasFile(f.BODYSTRUCTURE);
      mail.push(m);
    }
  }
  return mail;
});

function when(s) {
  const m = /(\d{1,2})-(\w{3})-(\d{4}) (\d\d:\d\d:\d\d) ([+-]\d\d)(\d\d)/.exec(s || '');
  return m && MONTHS.includes(m[2]) ? new Date(m[3] + '-' + String(MONTHS.indexOf(m[2]) + 1).padStart(2, '0') + '-' + m[1].padStart(2, '0') + 'T' + m[4] + m[5] + ':' + m[6]).toISOString() : null;
}
// Reads the "* 12 FETCH (UID 5 BODY[...] {9}...)" answers. The BODY[...] part is returned as `text`.
export function fetched(s) {
  const out = []; let i = 0;
  const value = () => {
    while (/[ \r\n]/.test(s[i] || '')) i++;
    if (s[i] === '(') {
      const list = []; i++;
      for (;;) { while (/[ \r\n]/.test(s[i] || '')) i++; if (i >= s.length) return list; if (s[i] === ')') { i++; return list; } list.push(value()); }
    }
    if (s[i] === '"') { let t = ''; for (i++; i < s.length && s[i] !== '"'; i++) { if (s[i] === '\\') i++; t += s[i]; } i++; return t; }
    const size = s[i] === '{' && /^\{(\d+)\}\r\n/.exec(s.slice(i, i + 20));
    if (size) { i += size[0].length; const t = s.slice(i, i + Number(size[1])); i += Number(size[1]); return t; }
    let t = '';
    while (i < s.length && !/[ ()\r\n]/.test(s[i])) { if (s[i] === '[') { const end = s.indexOf(']', i); if (end < 0) { i = s.length; break; } t += s.slice(i, end + 1); i = end + 1; } else t += s[i++]; }
    if (!t) i++; // a stray character, such as an unexpected ")"
    return t.toUpperCase() === 'NIL' ? null : t;
  };
  while (i < s.length) {
    const head = /^\* \d+ FETCH /.exec(s.slice(i, i + 40));
    if (!head) { const next = s.indexOf('\n', i); if (next < 0) break; i = next + 1; continue; }
    i += head[0].length;
    const list = value(), f = {};
    for (let k = 0; k + 1 < list.length; k += 2) f[String(list[k]).startsWith('BODY[') ? 'text' : String(list[k]).toUpperCase()] = list[k + 1];
    out.push(f);
  }
  return out;
}
