// Builds the email and hands it to the mail server.
import nodemailer from 'npm:nodemailer@10.6.11';
import SMTPConnection from 'npm:nodemailer@10.6.11/lib/smtp-connection/index.js';

export function mailer({ host, port = 465, user, pass, options = {} }) {
  const build = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' });

  // Signs in, then runs `work`. Until then nothing can have been sent, so those errors are marked `early`.
  function signedIn(work) {
    return new Promise((resolve, reject) => {
      const c = new SMTPConnection({ host, port, secure: true, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 45000, ...options });
      let early = true;
      const end = (err, value) => { err ? reject(Object.assign(err, { early })) : resolve(value); c.close(); };
      c.on('error', (err) => end(err));
      c.on('end', () => end(new Error('The mail server hung up')));
      c.connect((err) => err ? end(err) : c.login({ credentials: { user, pass } }, (err) => {
        if (err) return end(err);
        early = false;
        work(c, end);
      }));
    });
  }

  const check = () => signedIn((c, end) => end()); // sends nothing

  // Returns the exact message, for the Sent folder.
  async function send({ id, name, to, subject, text, file, base64, references = [] }) {
    const { message, envelope } = await build.sendMail({
      from: { name, address: user }, to: { name: '', address: to }, subject, text, messageId: id,
      ...(references.length ? { inReplyTo: references.at(-1), references } : {}),
      attachments: base64 ? [{ filename: file, content: base64, encoding: 'base64', contentType: 'application/pdf' }] : []
    }).catch((err) => { throw Object.assign(err, { early: true }); });
    await signedIn((c, end) => c.send(envelope, message, end));
    return message;
  }
  return { send, check };
}
