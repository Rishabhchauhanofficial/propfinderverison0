import nodemailer from 'nodemailer';

/*
 * Outgoing email. Set either
 *   GMAIL_USER + GMAIL_APP_PASSWORD           (a Gmail address and a 16-character app password), or
 *   SMTP_HOST + SMTP_PORT + SMTP_USER + SMTP_PASS (any provider: Resend, Brevo, SendGrid, Zoho…)
 * MAIL_FROM sets the sender ("nookdoor <hello@yourdomain>"); it defaults to the login address.
 * With neither set, mailReady() is false and callers fall back to showing codes on screen outside
 * production. MAIL_TRANSPORT=memory keeps messages in memory (tests read them with sentMail()).
 */
let transport = null;
let transportKey = '';
const outbox = [];

function config() {
  const env = process.env;
  if (env.MAIL_TRANSPORT === 'memory') return { kind: 'memory', from: env.MAIL_FROM || 'nookdoor <test@nookdoor.local>' };
  if (env.GMAIL_USER && env.GMAIL_APP_PASSWORD) {
    return {
      kind: 'gmail',
      from: env.MAIL_FROM || `nookdoor <${env.GMAIL_USER}>`,
      options: { host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: env.GMAIL_USER, pass: env.GMAIL_APP_PASSWORD.replace(/\s+/g, '') } },
    };
  }
  if (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS) {
    const port = Number(env.SMTP_PORT) || 587;
    return {
      kind: 'smtp',
      from: env.MAIL_FROM || `nookdoor <${env.SMTP_USER}>`,
      options: { host: env.SMTP_HOST, port, secure: port === 465, auth: { user: env.SMTP_USER, pass: env.SMTP_PASS } },
    };
  }
  return null;
}

export const mailReady = () => Boolean(config());
export const mailProvider = () => config()?.kind || 'none';

/** Sends one email. Throws when sending fails or no transport is set. */
export async function sendMail({ to, subject, text, html }) {
  const c = config();
  if (!c) throw new Error('Email is not set up (GMAIL_USER / GMAIL_APP_PASSWORD or SMTP_* in server/.env).');
  if (c.kind === 'memory') {
    outbox.push({ to, subject, text, html, from: c.from, at: new Date() });
    return { messageId: `memory-${outbox.length}` };
  }
  const key = JSON.stringify(c.options);
  if (!transport || key !== transportKey) {
    transport = nodemailer.createTransport({ ...c.options, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000 });
    transportKey = key;
  }
  return transport.sendMail({ from: c.from, to, subject, text, html });
}

/** Test helper: messages sent with MAIL_TRANSPORT=memory, newest last. */
export const sentMail = () => outbox.slice();

const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

/** Plain branded layout shared by every email. */
export function layout(title, bodyHtml) {
  return `<!doctype html><html><body style="margin:0;background:#f4f6fb;font-family:Arial,Helvetica,sans-serif;color:#0b1e4f">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:12px;padding:28px">
<tr><td style="font-size:22px;font-weight:800;letter-spacing:-0.5px"><span style="color:#2b5bd7">nook</span>door<span style="color:#e63946">.</span></td></tr>
<tr><td style="padding-top:18px"><h1 style="font-size:18px;margin:0 0 12px">${esc(title)}</h1>${bodyHtml}</td></tr>
<tr><td style="padding-top:24px;font-size:12px;color:#64748b">If you didn't ask for this, you can ignore this email.</td></tr>
</table></td></tr></table></body></html>`;
}

export function otpEmail(code, minutes) {
  return {
    subject: `${code} is your nookdoor sign-in code`,
    text: `Your nookdoor sign-in code is ${code}. It expires in ${minutes} minutes. Never share this code with anyone.`,
    html: layout('Your sign-in code', `<p style="margin:0 0 16px">Enter this code on nookdoor to sign in:</p>
<p style="font-size:32px;font-weight:700;letter-spacing:8px;margin:0 0 16px">${esc(code)}</p>
<p style="margin:0;color:#475569">It expires in ${minutes} minutes. Never share this code with anyone, including nookdoor staff.</p>`),
  };
}

export function resetEmail(link, minutes) {
  return {
    subject: 'Reset your nookdoor password',
    text: `Open this link to choose a new nookdoor password (valid for ${minutes} minutes): ${link}`,
    html: layout('Reset your password', `<p style="margin:0 0 16px">Click the button to choose a new password. The link works for ${minutes} minutes.</p>
<p style="margin:0 0 16px"><a href="${esc(link)}" style="display:inline-block;background:#2b5bd7;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:700">Choose a new password</a></p>
<p style="margin:0;font-size:12px;color:#64748b;word-break:break-all">${esc(link)}</p>`),
  };
}
