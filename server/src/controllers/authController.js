import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import User, { PHONE_EMAIL_DOMAIN, PUBLIC_ROLES } from '../models/User.js';
import Otp from '../models/Otp.js';
import EmailOtp from '../models/EmailOtp.js';
import Session from '../models/Session.js';
import { audit, cleanText } from '../utils/http.js';
import { CONSENT_VERSION } from '../services/activityService.js';
import { endAllSessions, endSession, listSessions, startSession } from '../services/sessionService.js';
import { mailReady, otpEmail, resetEmail, sendMail } from '../services/mailer.js';
import { firebaseConfig, firebaseReady, googleClientId, googleReady, verifyFirebasePhoneToken, verifyGoogleIdToken } from '../services/googleAuth.js';

/*
 * Sign-in for every account type (buyer, tenant, owner, agent, builder, admin):
 *   email + password      /register, /login, /forgot-password, /reset-password
 *   Continue with Google  /google            (GOOGLE_CLIENT_ID)
 *   email one-time code   /email-otp/*       (sent by Gmail or SMTP; on screen outside production)
 *   phone one-time code   /phone/firebase    (Firebase sends the SMS) or /otp/* (test mode, never in production)
 * Every method ends in startSession(), so each device has its own server-side session:
 *   /logout ends this device, /logout-all ends every device, /sessions lists them.
 * Accounts made with Google or a code have no password until the user sets one (passwordSet=false).
 * Admin is never self-assigned; new accounts start as buyers and pick their type right after.
 */

const normalizeEmail = (email) => String(email || '').trim().toLowerCase();
const digitsOnly = (p) => String(p || '').replace(/\D/g, '');
const OTP_TTL_MIN = 10;
const RESEND_AFTER_SEC = 30;
const RESET_TTL_MIN = 30;
const MAX_ATTEMPTS = 5;
const isProd = () => process.env.NODE_ENV === 'production';
const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SUSPENDED = 'This account is suspended. Contact support.';

function validatePassword(pw) {
  const s = String(pw || '');
  if (s.length < 8) return 'Password must be at least 8 characters.';
  if (!/[A-Za-z]/.test(s) || !/\d/.test(s)) return 'Password must include at least one letter and one number.';
  return null;
}

const sixDigits = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
const randomPassword = () => crypto.randomBytes(24).toString('hex');
const nameFromEmail = (email) => {
  const local = String(email).split('@')[0].replace(/[._\-+]+/g, ' ').replace(/\d+/g, ' ').trim();
  return local ? local.replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 60) : 'nookdoor user';
};

/** Indian 10-digit numbers are stored as +91XXXXXXXXXX; other E.164 numbers as given. */
function canonicalPhone(raw) {
  const s = String(raw || '').trim();
  const d = digitsOnly(s);
  if (s.startsWith('+') && !s.startsWith('+91')) return `+${d}`;
  const ten = d.slice(-10);
  return ten.length === 10 ? `+91${ten}` : '';
}

/** Finds the account for a phone number however it was typed when saved ("98765 43210", "+91-98765…"). */
function findByPhone(phone) {
  const ten = digitsOnly(phone).slice(-10);
  const loose = new RegExp(`${ten.split('').join('\\D*')}$`);
  return User.findOne({ $or: [{ phone }, { phone: loose }] });
}

async function newUser(fields) {
  const user = new User({ passwordSet: false, ...fields });
  await user.setPassword(randomPassword());
  await user.save();
  return user;
}

/** Common end of every sign-in: blocks suspended accounts, opens a session, sends { token, user, isNew }. */
async function finish(req, res, user, method, isNew = false, status = 200) {
  if (user.status === 'suspended') return res.status(403).json({ error: SUSPENDED });
  const session = await startSession(req, user, method);
  await audit({ userId: user.id }, `auth.login.${method}`, 'user', user.id);
  return res.status(status).json({ ...session, isNew });
}

/* ---------------- what the login page can offer ---------------- */

export function config(req, res) {
  const fb = firebaseConfig();
  res.json({
    password: true,
    google: googleReady() ? { clientId: googleClientId() } : null,
    // Email codes work when email is set up; outside production they are also shown on screen.
    emailOtp: mailReady() || !isProd() ? { delivery: mailReady() ? 'email' : 'screen' } : null,
    phoneOtp: fb ? { provider: 'firebase', firebase: fb } : !isProd() ? { provider: 'test' } : null,
  });
}

/* ---------------- email + password ---------------- */

export async function register(req, res, next) {
  try {
    const { name, email, password, phone, role, company, city } = req.body || {};

    if (!name || !email || !password) {
      return res.status(400).json({ error: 'name, email and password are required' });
    }
    if (!EMAIL_RX.test(String(email).trim())) return res.status(400).json({ error: 'Enter a valid email address.' });
    const pwError = validatePassword(password);
    if (pwError) return res.status(400).json({ error: pwError });

    const normalized = normalizeEmail(email);
    if (await User.exists({ email: normalized })) {
      return res.status(409).json({ error: 'Email already registered' });
    }

    const user = new User({
      name: cleanText(name, 120),
      email: normalized,
      phone: phone ? cleanText(phone, 30) : undefined,
      // Admin can never be self-assigned.
      role: PUBLIC_ROLES.includes(role) ? role : 'buyer',
      company: cleanText(company, 120),
      city: cleanText(city, 60),
    });
    await user.setPassword(String(password));
    // Separate, unticked opt-in on the sign-up form; only an explicit true counts as consent.
    if (req.body?.shareActivity === true) {
      user.activitySharing = { enabled: true, consentedAt: new Date(), withdrawnAt: null, version: CONSENT_VERSION };
    }
    await user.save();

    return finish(req, res, user, 'register', true, 201);
  } catch (err) {
    if (err?.code === 11000) {
      return res.status(409).json({ error: 'Email already registered' });
    }
    if (err?.name === 'ValidationError') {
      return res.status(400).json({ error: err.message });
    }
    return next(err);
  }
}

export async function login(req, res, next) {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'email and password are required' });
    }

    const user = await User.findOne({ email: normalizeEmail(email) });
    if (!user || !(await user.checkPassword(String(password)))) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    return finish(req, res, user, 'password');
  } catch (err) {
    return next(err);
  }
}

// ---- Password reset: emailed when email is set up; outside production the link is also returned ----

export async function forgotPassword(req, res, next) {
  try {
    const email = normalizeEmail(req.body?.email);
    const generic = { ok: true, message: 'If an account exists for that email, a reset link has been sent.' };
    if (!EMAIL_RX.test(email) || email.endsWith(PHONE_EMAIL_DOMAIN)) return res.json(generic);

    const user = await User.findOne({ email });
    if (!user || user.status === 'suspended') return res.json(generic);

    const token = crypto.randomBytes(32).toString('hex');
    user.resetTokenHash = crypto.createHash('sha256').update(token).digest('hex');
    user.resetTokenExpires = new Date(Date.now() + RESET_TTL_MIN * 60000);
    await user.save();

    const base = (process.env.CLIENT_URL || 'http://localhost:5173').replace(/\/+$/, '');
    const link = `${base}/reset-password?token=${token}&email=${encodeURIComponent(email)}`;
    let emailDelivery = 'not-configured';
    if (mailReady()) {
      try {
        await sendMail({ to: email, ...resetEmail(link, RESET_TTL_MIN) });
        emailDelivery = 'sent';
      } catch (err) {
        console.warn('[mail] reset email failed:', err.message);
        emailDelivery = 'failed';
      }
    }
    const payload = { ...generic, emailDelivery };
    if (!isProd() && emailDelivery !== 'sent') payload.devResetUrl = link;
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
}

export async function resetPassword(req, res, next) {
  try {
    const email = normalizeEmail(req.body?.email);
    const token = String(req.body?.token || '');
    const pwError = validatePassword(req.body?.password);
    if (pwError) return res.status(400).json({ error: pwError });

    const user = await User.findOne({ email }).select('+resetTokenHash +resetTokenExpires');
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    if (
      !user ||
      !user.resetTokenHash ||
      user.resetTokenExpires < new Date() ||
      !crypto.timingSafeEqual(Buffer.from(user.resetTokenHash), Buffer.from(hash))
    ) {
      return res.status(400).json({ error: 'This reset link is invalid or has expired.' });
    }
    await user.setPassword(String(req.body.password));
    user.resetTokenHash = null;
    user.resetTokenExpires = null;
    user.passwordSet = true;
    user.emailVerified = true; // they opened a link sent to this address
    await user.save();
    // A reset signs out every other device (whoever knew the old password is out).
    await endAllSessions(user._id);
    await audit({ userId: user.id }, 'auth.password-reset', 'user', user.id);
    if (user.status === 'suspended') return res.status(403).json({ error: SUSPENDED });
    const session = await startSession(req, user, 'reset');
    return res.json({ ok: true, ...session });
  } catch (err) {
    return next(err);
  }
}

/* ---------------- Continue with Google ---------------- */

export async function google(req, res, next) {
  try {
    if (!googleReady()) return res.status(503).json({ error: 'Google sign-in is not set up yet.' });
    const g = await verifyGoogleIdToken(req.body?.credential);

    let user = await User.findOne({ googleId: g.sub }).select('+googleId');
    let isNew = false;
    if (!user) {
      user = await User.findOne({ email: g.email }).select('+googleId');
      if (user) {
        // Same verified email: link Google to the existing account.
        user.googleId = g.sub;
        user.emailVerified = true;
        if (!user.avatar && g.picture) user.avatar = g.picture;
        await user.save();
      } else {
        user = await newUser({ name: cleanText(g.name, 120) || nameFromEmail(g.email), email: g.email, googleId: g.sub, avatar: g.picture, emailVerified: true });
        isNew = true;
      }
    }
    return finish(req, res, user, 'google', isNew);
  } catch (err) {
    if (err?.status === 401) return res.status(401).json({ error: err.message });
    if (err?.code === 11000) return res.status(409).json({ error: 'This Google account is linked to another nookdoor account.' });
    return next(err);
  }
}

/* ---------------- email one-time code ---------------- */

export async function emailOtpRequest(req, res, next) {
  try {
    const email = normalizeEmail(req.body?.email);
    if (!EMAIL_RX.test(email) || email.endsWith(PHONE_EMAIL_DOMAIN)) return res.status(400).json({ error: 'Enter a valid email address.' });
    if (!mailReady() && isProd()) return res.status(503).json({ error: 'Email sign-in is not available right now. Use another method.' });

    const prev = await EmailOtp.findOne({ email });
    const wait = prev ? RESEND_AFTER_SEC - Math.floor((Date.now() - prev.sentAt.getTime()) / 1000) : 0;
    if (wait > 0) return res.status(429).json({ error: `Please wait ${wait} seconds before asking for another code.`, retryAfterSec: wait });

    const code = sixDigits();
    await EmailOtp.findOneAndUpdate(
      { email },
      { email, codeHash: await bcrypt.hash(code, 10), expiresAt: new Date(Date.now() + OTP_TTL_MIN * 60000), attempts: 0, sentAt: new Date() },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    const payload = { sent: true, email, expiresInSec: OTP_TTL_MIN * 60, resendAfterSec: RESEND_AFTER_SEC, delivery: 'screen' };
    if (mailReady()) {
      try {
        await sendMail({ to: email, ...otpEmail(code, OTP_TTL_MIN) });
        payload.delivery = 'email';
      } catch (err) {
        console.warn('[mail] sign-in code email failed:', err.message);
        if (isProd()) {
          await EmailOtp.deleteOne({ email });
          return res.status(502).json({ error: 'We could not send the email. Please try again or use another method.' });
        }
        payload.delivery = 'failed';
      }
    }
    // Outside production, when the email did not go out, the code is shown on screen for testing.
    if (!isProd() && payload.delivery !== 'email') payload.devCode = code;
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
}

export async function emailOtpVerify(req, res, next) {
  try {
    const email = normalizeEmail(req.body?.email);
    const code = digitsOnly(req.body?.code);
    if (!email || !code) return res.status(400).json({ error: 'Email and code are required.' });

    const otp = await EmailOtp.findOne({ email });
    if (!otp || otp.expiresAt < new Date()) return res.status(400).json({ error: 'Code expired. Please request a new one.' });
    if (otp.attempts >= MAX_ATTEMPTS) {
      await EmailOtp.deleteOne({ email });
      return res.status(429).json({ error: 'Too many attempts. Request a new code.' });
    }
    if (!(await bcrypt.compare(code, otp.codeHash))) {
      otp.attempts += 1;
      await otp.save();
      return res.status(400).json({ error: `Incorrect code. ${MAX_ATTEMPTS - otp.attempts} tries left.` });
    }
    await EmailOtp.deleteOne({ email });

    let user = await User.findOne({ email });
    let isNew = false;
    if (!user) {
      user = await newUser({ name: nameFromEmail(email), email, emailVerified: true });
      isNew = true;
    } else if (!user.emailVerified) {
      user.emailVerified = true;
      await user.save();
    }
    return finish(req, res, user, 'email-otp', isNew);
  } catch (err) {
    if (err?.code === 11000) return res.status(409).json({ error: 'This email is linked to another account.' });
    return next(err);
  }
}

/* ---------------- phone one-time code ---------------- */

async function phoneLogin(req, res, rawPhone) {
  const phone = canonicalPhone(rawPhone);
  if (!phone) return res.status(400).json({ error: 'Enter a valid mobile number.' });
  let user = await findByPhone(phone);
  let isNew = false;
  if (!user) {
    const ten = digitsOnly(phone).slice(-10);
    user = await newUser({ name: `User ${ten.slice(-4)}`, phone, email: `${digitsOnly(phone)}${PHONE_EMAIL_DOMAIN}`, phoneVerified: true });
    isNew = true;
  } else if (!user.phoneVerified) {
    user.phoneVerified = true;
    await user.save();
  }
  return finish(req, res, user, 'phone-otp', isNew);
}

/** Firebase sent the SMS and checked the code in the browser; this checks Firebase's token. */
export async function firebasePhone(req, res, next) {
  try {
    if (!firebaseReady()) return res.status(503).json({ error: 'Phone sign-in is not set up yet.' });
    const { phone } = await verifyFirebasePhoneToken(req.body?.idToken);
    return await phoneLogin(req, res, phone);
  } catch (err) {
    if (err?.status === 401) return res.status(401).json({ error: err.message });
    if (err?.code === 11000) return res.status(409).json({ error: 'This phone is linked to another account.' });
    return next(err);
  }
}

// Test mode only (no SMS is sent): the code is returned for the screen. Off in production and when
// Firebase is set up, so it can never be used to sign in to a real account without the phone.
const testPhoneOtp = () => !isProd() && !firebaseReady();

export async function otpRequest(req, res, next) {
  try {
    if (!testPhoneOtp()) return res.status(400).json({ error: firebaseReady() ? 'Use the phone sign-in on the login page.' : 'Phone sign-in is not available right now.' });
    const phone = canonicalPhone(req.body?.phone);
    if (!phone) return res.status(400).json({ error: 'Enter a valid 10-digit mobile number.' });

    const code = sixDigits();
    await Otp.findOneAndUpdate(
      { phone },
      { phone, codeHash: await bcrypt.hash(code, 10), expiresAt: new Date(Date.now() + OTP_TTL_MIN * 60000), attempts: 0 },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    return res.json({ sent: true, phone, expiresInSec: OTP_TTL_MIN * 60, smsDelivery: 'not-configured', devCode: code });
  } catch (err) {
    return next(err);
  }
}

export async function otpVerify(req, res, next) {
  try {
    if (!testPhoneOtp()) return res.status(400).json({ error: 'Phone sign-in is not available right now.' });
    const phone = canonicalPhone(req.body?.phone);
    const code = digitsOnly(req.body?.code);
    if (!phone || !code) return res.status(400).json({ error: 'Phone and code are required.' });

    const otp = await Otp.findOne({ phone });
    if (!otp || otp.expiresAt < new Date()) return res.status(400).json({ error: 'Code expired. Please request a new one.' });
    if (otp.attempts >= MAX_ATTEMPTS) {
      await Otp.deleteOne({ phone });
      return res.status(429).json({ error: 'Too many attempts. Request a new code.' });
    }
    if (!(await bcrypt.compare(code, otp.codeHash))) {
      otp.attempts += 1;
      await otp.save();
      return res.status(400).json({ error: 'Incorrect code.' });
    }
    await Otp.deleteOne({ phone });
    return await phoneLogin(req, res, phone);
  } catch (err) {
    if (err?.code === 11000) return res.status(409).json({ error: 'This phone is linked to another account.' });
    return next(err);
  }
}

/* ---------------- logout and devices ---------------- */

export async function logout(req, res, next) {
  try {
    await endSession(req.sessionId);
    await audit(req, 'auth.logout', 'user', req.userId);
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
}

export async function logoutAll(req, res, next) {
  try {
    const ended = await endAllSessions(req.userId);
    await audit(req, 'auth.logout-all', 'user', req.userId, { ended });
    return res.json({ ok: true, ended });
  } catch (err) {
    return next(err);
  }
}

export async function sessions(req, res, next) {
  try {
    return res.json({ sessions: await listSessions(req.userId, req.sessionId) });
  } catch (err) {
    return next(err);
  }
}

export async function endOneSession(req, res, next) {
  try {
    const id = String(req.params.id || '');
    if (!mongoose.isValidObjectId(id)) return res.status(404).json({ error: 'Session not found.' });
    const r = await Session.updateOne({ _id: id, user: req.userId, revokedAt: null }, { revokedAt: new Date() });
    if (!r.modifiedCount) return res.status(404).json({ error: 'Session not found.' });
    await audit(req, 'auth.session-end', 'user', req.userId);
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
}

/* ---------------- profile ---------------- */

export async function me(req, res, next) {
  try {
    const user = await User.findById(req.userId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    return res.json({ user: user.toSafeJSON() });
  } catch (err) {
    return next(err);
  }
}

export async function updateProfile(req, res, next) {
  try {
    const user = await User.findById(req.userId);
    const b = req.body || {};
    if (b.name !== undefined) user.name = cleanText(b.name, 120) || user.name;
    if (b.phone !== undefined) {
      const phone = cleanText(b.phone, 30);
      if (digitsOnly(phone).slice(-10) !== digitsOnly(user.phone).slice(-10)) user.phoneVerified = false;
      user.phone = phone;
    }
    if (b.company !== undefined) user.company = cleanText(b.company, 120);
    if (b.city !== undefined) user.city = cleanText(b.city, 60);
    // Buyers/tenants/owners/agents/builders may switch among public roles; admin is never self-assigned.
    if (b.role !== undefined && user.role !== 'admin') {
      if (!PUBLIC_ROLES.includes(b.role)) return res.status(400).json({ error: 'Invalid role.' });
      user.role = b.role;
    }
    if (b.notificationPrefs && typeof b.notificationPrefs === 'object') {
      for (const k of ['leads', 'siteVisits', 'savedSearches', 'reviews']) {
        if (typeof b.notificationPrefs[k] === 'boolean') user.notificationPrefs[k] = b.notificationPrefs[k];
      }
    }
    if (b.shareActivity === true && !user.activitySharing?.enabled) {
      user.activitySharing = { enabled: true, consentedAt: new Date(), withdrawnAt: null, version: CONSENT_VERSION };
    }
    await user.save();
    return res.json({ user: user.toSafeJSON() });
  } catch (err) {
    return next(err);
  }
}

/** Change (or, for Google / code accounts, set a first) password. Signs out every other device. */
export async function changePassword(req, res, next) {
  try {
    const user = await User.findById(req.userId);
    if (user.passwordSet !== false && !(await user.checkPassword(String(req.body?.currentPassword || '')))) {
      return res.status(400).json({ error: 'Current password is incorrect.' });
    }
    const pwError = validatePassword(req.body?.newPassword);
    if (pwError) return res.status(400).json({ error: pwError });
    const first = user.passwordSet === false;
    await user.setPassword(String(req.body.newPassword));
    user.passwordSet = true;
    await user.save();
    const ended = await endAllSessions(user._id, req.sessionId);
    await audit(req, first ? 'auth.password-set' : 'auth.password-change', 'user', user.id, { endedSessions: ended });
    return res.json({ ok: true, endedSessions: ended, user: user.toSafeJSON() });
  } catch (err) {
    return next(err);
  }
}
