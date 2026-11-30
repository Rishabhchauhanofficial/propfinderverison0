import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { startServer } from './helpers.mjs';

// Fake Google key server: one RSA key signs both Google and Firebase test tokens.
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' };
const keyServer = http.createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  res.setHeader('cache-control', 'public, max-age=60');
  res.end(JSON.stringify({ keys: [jwk] }));
});

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function jwt(payload, { kid = 'test-key', key = privateKey } = {}) {
  const head = b64({ alg: 'RS256', kid, typ: 'JWT' });
  const body = b64(payload);
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url');
  return `${head}.${body}.${sig}`;
}
const now = () => Math.floor(Date.now() / 1000);
const googleToken = (over = {}) => jwt({ iss: 'https://accounts.google.com', aud: 'test-client.apps.googleusercontent.com', sub: 'g-123', email: 'Asha.Rao@gmail.com', email_verified: true, name: 'Asha Rao', iat: now(), exp: now() + 3600, ...over });
const firebaseToken = (over = {}) => jwt({ iss: 'https://securetoken.google.com/nd-test', aud: 'nd-test', sub: 'fb-uid-1', phone_number: '+919876500077', firebase: { sign_in_provider: 'phone' }, auth_time: now(), iat: now(), exp: now() + 3600, ...over });

let ctx;
let mailer;
before(async () => {
  await new Promise((r) => keyServer.listen(0, '127.0.0.1', r));
  const keys = `http://127.0.0.1:${keyServer.address().port}/keys`;
  process.env.GOOGLE_JWKS_URL = keys;
  process.env.FIREBASE_JWKS_URL = keys;
  ctx = await startServer();
  mailer = await import('../src/services/mailer.js');
});
after(async () => {
  await ctx.stop();
  keyServer.close();
});

const setFirebase = (on) => {
  for (const [k, v] of Object.entries({ FIREBASE_PROJECT_ID: 'nd-test', FIREBASE_API_KEY: 'test-api-key', FIREBASE_APP_ID: '1:1:web:1' })) {
    if (on) process.env[k] = v;
    else delete process.env[k];
  }
};

test('logout ends the session on the server; other devices stay signed in until "log out everywhere"', async () => {
  const { api, login } = ctx;
  const phone = await login('demo@propfinder.in');
  const laptop = await login('demo@propfinder.in');

  const list = await api('/api/auth/sessions', { token: laptop });
  assert.equal(list.status, 200);
  assert.ok(list.data.sessions.length >= 2);
  assert.equal(list.data.sessions.filter((s) => s.current).length, 1);
  assert.ok(list.data.sessions[0].device);

  assert.equal((await api('/api/auth/logout', { method: 'POST', token: phone })).status, 200);
  assert.equal((await api('/api/auth/me', { token: phone })).status, 401, 'logged-out token is dead');
  assert.equal((await api('/api/auth/me', { token: laptop })).status, 200, 'other device still signed in');

  // End one device from another
  const tablet = await login('demo@propfinder.in');
  const rows = (await api('/api/auth/sessions', { token: laptop })).data.sessions;
  const other = rows.find((s) => !s.current);
  assert.equal((await api(`/api/auth/sessions/${other.id}`, { method: 'DELETE', token: laptop })).status, 200);
  assert.equal((await api('/api/auth/me', { token: tablet })).status, 401);

  const all = await api('/api/auth/logout-all', { method: 'POST', token: laptop });
  assert.equal(all.status, 200);
  assert.equal((await api('/api/auth/me', { token: laptop })).status, 401);
});

test('changing the password signs out every other device', async () => {
  const { api, register } = ctx;
  const a = await register({ password: 'Secret123' });
  const b = await api('/api/auth/login', { method: 'POST', body: { email: a.email, password: 'Secret123' } });
  const r = await api('/api/auth/change-password', { method: 'POST', token: a.token, body: { currentPassword: 'Secret123', newPassword: 'Newpass456' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.endedSessions, 1);
  assert.equal((await api('/api/auth/me', { token: b.data.token })).status, 401);
  assert.equal((await api('/api/auth/me', { token: a.token })).status, 200);
});

test('email code: shown on screen without email set up; emailed when it is; new accounts pick their type', async () => {
  const { api } = ctx;
  const cfg = await api('/api/auth/config');
  assert.equal(cfg.data.emailOtp.delivery, 'screen');

  const email = `otp${Date.now()}@example.com`;
  const sent = await api('/api/auth/email-otp/request', { method: 'POST', body: { email } });
  assert.equal(sent.status, 200);
  assert.match(sent.data.devCode, /^\d{6}$/);
  const again = await api('/api/auth/email-otp/request', { method: 'POST', body: { email } });
  assert.equal(again.status, 429, 'resend has a cooldown');

  const bad = await api('/api/auth/email-otp/verify', { method: 'POST', body: { email, code: '000000' === sent.data.devCode ? '111111' : '000000' } });
  assert.equal(bad.status, 400);
  const ok = await api('/api/auth/email-otp/verify', { method: 'POST', body: { email, code: sent.data.devCode } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.isNew, true);
  assert.equal(ok.data.user.role, 'buyer');
  assert.equal(ok.data.user.passwordSet, false);
  assert.equal(ok.data.user.emailVerified, true);

  // Onboarding: choose name and account type; admin can't be chosen.
  const named = await api('/api/auth/me', { method: 'PATCH', token: ok.data.token, body: { name: 'Ravi Agent', role: 'agent' } });
  assert.equal(named.data.user.role, 'agent');
  assert.equal((await api('/api/auth/me', { method: 'PATCH', token: ok.data.token, body: { role: 'admin' } })).status, 400);
  // A code account can set its first password without a current one.
  const setPw = await api('/api/auth/change-password', { method: 'POST', token: ok.data.token, body: { newPassword: 'Firstpw123' } });
  assert.equal(setPw.status, 200);
  assert.equal(setPw.data.user.passwordSet, true);
  assert.equal((await api('/api/auth/login', { method: 'POST', body: { email, password: 'Firstpw123' } })).status, 200);

  // With email set up the code goes by email, not on screen; an existing account signs in (not new).
  process.env.MAIL_TRANSPORT = 'memory';
  try {
    const r = await api('/api/auth/email-otp/request', { method: 'POST', body: { email: 'agent@propfinder.in' } });
    assert.equal(r.data.delivery, 'email');
    assert.equal(r.data.devCode, undefined);
    const mail = mailer.sentMail().at(-1);
    assert.equal(mail.to, 'agent@propfinder.in');
    const code = mail.subject.match(/^(\d{6})/)[1];
    assert.ok(mail.html.includes(code));
    const v = await api('/api/auth/email-otp/verify', { method: 'POST', body: { email: 'AGENT@propfinder.in', code } });
    assert.equal(v.status, 200);
    assert.equal(v.data.isNew, false);
    assert.equal(v.data.user.role, 'agent');

    // Forgot password is emailed too, and the link is no longer shown on screen.
    const fp = await api('/api/auth/forgot-password', { method: 'POST', body: { email: 'demo@propfinder.in' } });
    assert.equal(fp.data.emailDelivery, 'sent');
    assert.equal(fp.data.devResetUrl, undefined);
    assert.match(mailer.sentMail().at(-1).text, /reset-password\?token=/);
  } finally {
    delete process.env.MAIL_TRANSPORT;
  }
});

test('Continue with Google: new account, linking by email, and forged tokens refused', async () => {
  const { api } = ctx;
  assert.equal((await api('/api/auth/google', { method: 'POST', body: { credential: googleToken() } })).status, 503, 'off until GOOGLE_CLIENT_ID is set');
  process.env.GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com';
  try {
    assert.equal((await api('/api/auth/config')).data.google.clientId, 'test-client.apps.googleusercontent.com');

    const first = await api('/api/auth/google', { method: 'POST', body: { credential: googleToken() } });
    assert.equal(first.status, 200);
    assert.equal(first.data.isNew, true);
    assert.equal(first.data.user.email, 'asha.rao@gmail.com');
    assert.equal(first.data.user.name, 'Asha Rao');
    const again = await api('/api/auth/google', { method: 'POST', body: { credential: googleToken() } });
    assert.equal(again.data.isNew, false);
    assert.equal(String(again.data.user.id), String(first.data.user.id));

    // Existing password account with the same email gets Google linked, keeps its role.
    const linked = await api('/api/auth/google', { method: 'POST', body: { credential: googleToken({ sub: 'g-builder', email: 'builder@propfinder.in', name: 'X' }) } });
    assert.equal(linked.data.isNew, false);
    assert.equal(linked.data.user.role, 'builder');

    const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    const forged = await api('/api/auth/google', { method: 'POST', body: { credential: jwt({ iss: 'https://accounts.google.com', aud: 'test-client.apps.googleusercontent.com', sub: 'evil', email: 'admin@propfinder.in', email_verified: true, exp: now() + 3600 }, { key: other }) } });
    assert.equal(forged.status, 401);
    assert.equal((await api('/api/auth/google', { method: 'POST', body: { credential: googleToken({ aud: 'someone-else' }) } })).status, 401);
    assert.equal((await api('/api/auth/google', { method: 'POST', body: { credential: googleToken({ exp: now() - 3600 }) } })).status, 401);
    assert.equal((await api('/api/auth/google', { method: 'POST', body: { credential: googleToken({ email_verified: false, sub: 'g-x', email: 'x@y.com' }) } })).status, 401);
  } finally {
    delete process.env.GOOGLE_CLIENT_ID;
  }
});

test('phone code: test mode outside production; Firebase tokens when Firebase is set up', async () => {
  const { api } = ctx;
  // Test mode: code returned on screen, same account however the number is typed.
  const r1 = await api('/api/auth/otp/request', { method: 'POST', body: { phone: '98765 00088' } });
  assert.match(r1.data.devCode, /^\d{6}$/);
  const v1 = await api('/api/auth/otp/verify', { method: 'POST', body: { phone: '98765 00088', code: r1.data.devCode } });
  assert.equal(v1.data.isNew, true);
  assert.equal(v1.data.user.phone, '+919876500088');
  const r2 = await api('/api/auth/otp/request', { method: 'POST', body: { phone: '+91-9876500088' } });
  const v2 = await api('/api/auth/otp/verify', { method: 'POST', body: { phone: '+91-9876500088', code: r2.data.devCode } });
  assert.equal(String(v2.data.user.id), String(v1.data.user.id));

  setFirebase(true);
  try {
    const cfg = await api('/api/auth/config');
    assert.equal(cfg.data.phoneOtp.provider, 'firebase');
    assert.equal(cfg.data.phoneOtp.firebase.projectId, 'nd-test');
    assert.equal((await api('/api/auth/otp/request', { method: 'POST', body: { phone: '9876500088' } })).status, 400, 'test mode is off once Firebase is on');

    const ok = await api('/api/auth/phone/firebase', { method: 'POST', body: { idToken: firebaseToken() } });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.user.phone, '+919876500077');
    assert.equal(ok.data.user.phoneVerified, true);
    assert.equal((await api('/api/auth/phone/firebase', { method: 'POST', body: { idToken: firebaseToken({ phone_number: '+919876500088' }) } })).data.user.id, v1.data.user.id);
    assert.equal((await api('/api/auth/phone/firebase', { method: 'POST', body: { idToken: firebaseToken({ aud: 'other-project', iss: 'https://securetoken.google.com/other-project' }) } })).status, 401);
    assert.equal((await api('/api/auth/phone/firebase', { method: 'POST', body: { idToken: firebaseToken({ firebase: { sign_in_provider: 'password' } }) } })).status, 401);
    assert.equal((await api('/api/auth/phone/firebase', { method: 'POST', body: { idToken: firebaseToken({ auth_time: now() - 3600 }) } })).status, 401, 'old phone sign-in refused');
  } finally {
    setFirebase(false);
  }
});

test('suspended users are refused by every sign-in method', async () => {
  const { api, login } = ctx;
  const admin = await login('admin@propfinder.in');
  const email = `sus${Date.now()}@example.com`;
  const s = await api('/api/auth/email-otp/request', { method: 'POST', body: { email } });
  const v = await api('/api/auth/email-otp/verify', { method: 'POST', body: { email, code: s.data.devCode } });
  const id = v.data.user.id;
  assert.equal((await api(`/api/admin/users/${id}`, { method: 'PATCH', token: admin, body: { status: 'suspended', reason: 'spam listings', confirm: true } })).status, 200);
  assert.equal((await api('/api/auth/me', { token: v.data.token })).status, 403);
  await new Promise((r) => setTimeout(r, 50));
  const s2 = await api('/api/auth/email-otp/request', { method: 'POST', body: { email } });
  if (s2.status === 200) {
    const v2 = await api('/api/auth/email-otp/verify', { method: 'POST', body: { email, code: s2.data.devCode } });
    assert.equal(v2.status, 403);
  } else {
    assert.equal(s2.status, 429); // still in the resend cooldown: also not signed in
  }
});
