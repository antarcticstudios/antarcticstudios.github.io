#!/usr/bin/env node
// Send a plain-text email over SMTP (implicit TLS, e.g. Gmail on port 465). Zero dependencies.
//
//   node mail.mjs <summary.json>             summary written by scrape.mjs: { subject, text }
//   node mail.mjs --subject "…" --text "…"
//
// Environment:
//   SMTP_USER, SMTP_PASS   required (for Gmail: your address and an app password)
//   GRANTS_EMAIL_TO        recipient (default: SMTP_USER, i.e. email yourself)
//   SMTP_HOST              default smtp.gmail.com
//   SMTP_PORT              default 465
//   SMTP_TLS               default 1; 0 only for local testing against a plain server
//   MAIL_FOOTER            extra text appended to the message (e.g. a link to the run)
// Without SMTP_USER/SMTP_PASS it prints a notice and exits 0, so a run never fails over email.

import fs from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import os from 'node:os';

export async function sendMail({ subject, text, to, from, user, pass, host = 'smtp.gmail.com', port = 465, secure = true }) {
  const socket = secure
    ? tls.connect({ host, port, servername: host })
    : net.connect({ host, port });
  socket.setEncoding('utf8');
  socket.setTimeout(30000, () => socket.destroy(new Error('SMTP timed out')));

  // Read one (possibly multi-line) reply: "250-…" lines continue, "250 …" ends it.
  let buf = '';
  const waiting = [];
  let failure = null;
  socket.on('data', d => { buf += d; pump(); });
  socket.on('error', e => { failure = e; while (waiting.length) waiting.shift().reject(e); });
  function pump() {
    while (waiting.length) {
      const m = /(^|\r\n)(\d{3}) [^\r\n]*\r\n/.exec(buf);
      if (!m) return;
      const end = m.index + m[0].length;
      const reply = buf.slice(0, end);
      buf = buf.slice(end);
      waiting.shift().resolve({ code: Number(m[2]), reply: reply.trim() });
    }
  }
  const read = () => new Promise((resolve, reject) => {
    if (failure) return reject(failure);
    waiting.push({ resolve, reject }); pump();
  });
  async function cmd(line, expect, shown) {
    if (line != null) socket.write(line + '\r\n');
    const r = await read();
    if (!expect.includes(r.code)) throw new Error(`SMTP ${shown || (line || 'greeting').split(' ')[0]} failed: ${r.reply}`);
    return r;
  }

  const enc = s => '=?UTF-8?B?' + Buffer.from(s, 'utf8').toString('base64') + '?=';
  const body = Buffer.from(text, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  const message = [
    `From: ${enc('Antarctic Studios site')} <${from}>`,
    `To: <${to}>`,
    `Subject: ${enc(subject)}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${Date.now()}.${Math.random().toString(36).slice(2)}@${from.split('@')[1] || 'localhost'}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
  ].join('\r\n');

  try {
    await cmd(null, [220]);
    await cmd('EHLO ' + (os.hostname() || 'localhost'), [250]);
    await cmd('AUTH PLAIN ' + Buffer.from(`\0${user}\0${pass}`).toString('base64'), [235], 'AUTH');
    await cmd(`MAIL FROM:<${from}>`, [250]);
    await cmd(`RCPT TO:<${to}>`, [250, 251]);
    await cmd('DATA', [354]);
    await cmd(message + '\r\n.', [250], 'sending'); // base64 body: no line can start with "."
    await cmd('QUIT', [221]).catch(() => {});
  } finally {
    socket.end();
  }
}

async function main() {
  const argv = process.argv.slice(2);
  let subject, text;
  if (argv[0] && !argv[0].startsWith('--')) {
    ({ subject, text } = JSON.parse(fs.readFileSync(argv[0], 'utf8')));
  } else {
    const get = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
    subject = get('--subject'); text = get('--text') || '';
  }
  if (!subject) throw new Error('nothing to send (no subject)');
  if (process.env.MAIL_FOOTER) text += '\n' + process.env.MAIL_FOOTER.replace(/\\n/g, '\n') + '\n';

  const user = process.env.SMTP_USER, pass = process.env.SMTP_PASS;
  if (!user || !pass) {
    console.log('Email not sent: SMTP_USER / SMTP_PASS are not set. The message would have been:\n\n' + subject + '\n\n' + text);
    return;
  }
  const to = process.env.GRANTS_EMAIL_TO || user;
  await sendMail({
    subject, text, to, from: user, user, pass,
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: Number(process.env.SMTP_PORT || 465),
    secure: process.env.SMTP_TLS !== '0',
  });
  console.log('Email sent.');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(e => { console.error('✖ ' + e.message); process.exit(1); });
}
