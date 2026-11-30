import crypto from 'node:crypto';
import Session, { SESSION_DAYS } from '../models/Session.js';
import { signToken } from '../utils/token.js';

/*
 * Device sessions. Every way of signing in (password, Google, email code, phone code, reset link)
 * ends in startSession(), which records the device and returns the token. Logout closes one session;
 * "log out everywhere", a password change or reset, and suspension close them all.
 */

/** "Chrome on Windows" from a User-Agent header; never stores the raw header. */
export function deviceName(ua = '') {
  const s = String(ua);
  const browser = /Edg\//.test(s) ? 'Edge' : /OPR\/|Opera/.test(s) ? 'Opera' : /SamsungBrowser/.test(s) ? 'Samsung Internet' : /Firefox\//.test(s) ? 'Firefox' : /Chrome\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : '';
  const os = /Android/.test(s) ? 'Android' : /iPhone|iPad|iPod/.test(s) ? 'iPhone / iPad' : /Windows/.test(s) ? 'Windows' : /Mac OS X|Macintosh/.test(s) ? 'Mac' : /Linux/.test(s) ? 'Linux' : '';
  if (browser && os) return `${browser} on ${os}`;
  return browser || os || 'Unknown device';
}

/** Opens a session for this request's device and returns { token, user } for the response. */
export async function startSession(req, user, method) {
  const sid = crypto.randomBytes(18).toString('base64url');
  await Session.create({
    sid,
    user: user._id,
    method,
    device: deviceName(req.headers['user-agent']),
    ip: String(req.ip || '').slice(0, 64),
    expiresAt: new Date(Date.now() + SESSION_DAYS * 86400000),
  });
  user.lastLoginAt = new Date();
  await user.save();
  return { token: signToken(user._id, sid, SESSION_DAYS), user: user.toSafeJSON() };
}

const TOUCH_EVERY_MS = 5 * 60000;

/** The open session for a token payload, or null. Updates lastSeenAt at most every 5 minutes. */
export async function activeSession(payload) {
  if (!payload?.sid) return null;
  const s = await Session.findOne({ sid: payload.sid }).lean();
  if (!s || s.revokedAt || s.expiresAt < new Date() || String(s.user) !== String(payload.sub)) return null;
  if (Date.now() - new Date(s.lastSeenAt).getTime() > TOUCH_EVERY_MS) {
    Session.updateOne({ _id: s._id }, { lastSeenAt: new Date() }).catch(() => {});
  }
  return s;
}

export const endSession = (sid) => Session.updateOne({ sid, revokedAt: null }, { revokedAt: new Date() });

/** Closes every open session of a user, except `keepSid` when given. Returns how many closed. */
export async function endAllSessions(userId, keepSid = null) {
  const q = { user: userId, revokedAt: null, ...(keepSid ? { sid: { $ne: keepSid } } : {}) };
  const r = await Session.updateMany(q, { revokedAt: new Date() });
  return r.modifiedCount || 0;
}

export async function listSessions(userId, currentSid) {
  const rows = await Session.find({ user: userId, revokedAt: null, expiresAt: { $gt: new Date() } }).sort({ lastSeenAt: -1 }).limit(50).lean();
  return rows.map((s) => ({ id: String(s._id), device: s.device, method: s.method, signedInAt: s.createdAt, lastSeenAt: s.lastSeenAt, current: s.sid === currentSid }));
}
