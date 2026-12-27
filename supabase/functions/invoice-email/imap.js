// Puts a copy of a sent email in the mailbox's Sent folder. Just the IMAP commands that takes.
// Without `raw` it only checks that the mailbox can be opened.
const enc = new TextEncoder(), dec = new TextDecoder('latin1');

export async function saveToSent({ host, port = 993, user, pass, raw, timeout = 20000, caCerts = undefined }) {
  let sock = null, late = false, buf = '', n = 0, step = 'connect';
  const timer = setTimeout(() => { late = true; if (sock) sock.close(); }, timeout);

  const write = async (bytes) => { for (let i = 0; i < bytes.length;) i += await sock.write(bytes.subarray(i)); };
  // Reads until the server's answer matches, and returns everything it said.
  const wait = async (until) => {
    const chunk = new Uint8Array(16384);
    for (;;) {
      const m = buf.match(until);
      if (m) { const text = buf; buf = ''; return { text, m }; }
      const got = await sock.read(chunk);
      if (got === null) throw new Error('the server hung up' + (buf ? ' after "' + buf.trim().slice(0, 120) + '"' : ''));
      buf += dec.decode(chunk.subarray(0, got));
    }
  };
  // Sends one command and waits for its answer. `more` is sent when the server says "+".
  const command = async (text, more) => {
    step = text.split(' ')[0];
    const tag = 'a' + (++n), answer = '^' + tag + ' (OK|NO|BAD)[^\\n]*\\n';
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
    if (!raw) return;
    const list = await command('LIST "" "*"');
    const folder = (list.match(/^\* LIST \([^)]*\\Sent\b[^)]*\) (?:"[^"]*"|NIL) (.+?)\r?$/mi) || [])[1] || '"Sent"';
    await command('APPEND ' + folder + ' (\\Seen) {' + raw.length + '}', raw);
  } catch (err) {
    throw new Error('IMAP ' + step + ': ' + (late ? 'timed out' : err.message));
  } finally {
    clearTimeout(timer);
    try { sock && sock.close(); } catch (e) { /* already closed */ }
  }
}
