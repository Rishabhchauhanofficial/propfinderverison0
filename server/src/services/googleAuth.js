import crypto from 'node:crypto';

/*
 * Checks sign-in tokens issued by Google, without extra libraries:
 *   verifyGoogleIdToken(t)   "Continue with Google" (Google Identity Services ID token)
 *   verifyFirebasePhoneToken(t)  Firebase phone sign-in (Firebase Auth ID token)
 * Both are RS256 JWTs: the signature is checked against Google's published keys (cached for as long
 * as Google says), then issuer, audience and expiry. Settings come from server/.env:
 *   GOOGLE_CLIENT_ID                          the OAuth web client id
 *   FIREBASE_PROJECT_ID (+ FIREBASE_API_KEY, FIREBASE_AUTH_DOMAIN, FIREBASE_APP_ID for the browser)
 * GOOGLE_JWKS_URL / FIREBASE_JWKS_URL override the key addresses (tests use a local fake).
 */
const GOOGLE_JWKS = () => process.env.GOOGLE_JWKS_URL || 'https://www.googleapis.com/oauth2/v3/certs';
const FIREBASE_JWKS = () => process.env.FIREBASE_JWKS_URL || 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const SKEW_SEC = 120;

const keyCache = new Map(); // url -> { keys: Map(kid -> KeyObject), until }

async function keysFor(url, forceRefresh = false) {
  const hit = keyCache.get(url);
  if (hit && !forceRefresh && hit.until > Date.now()) return hit.keys;
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`Could not load Google sign-in keys (${res.status}).`);
  const body = await res.json();
  const keys = new Map();
  for (const jwk of body.keys || []) {
    if (jwk.kid && jwk.kty === 'RSA') keys.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
  }
  const maxAge = Number(res.headers.get('cache-control')?.match(/max-age=(\d+)/)?.[1]) || 3600;
  keyCache.set(url, { keys, until: Date.now() + Math.min(maxAge, 86400) * 1000 });
  return keys;
}

const b64json = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

class TokenError extends Error {
  constructor(message) {
    super(message);
    this.status = 401;
  }
}

/** Verifies signature + standard claims; returns the payload. */
async function verifyJwt(token, { jwksUrl, issuers, audience }) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new TokenError('Sign-in token is malformed.');
  let header;
  let payload;
  try {
    header = b64json(parts[0]);
    payload = b64json(parts[1]);
  } catch {
    throw new TokenError('Sign-in token is malformed.');
  }
  if (header.alg !== 'RS256' || !header.kid) throw new TokenError('Sign-in token uses an unexpected algorithm.');

  let keys = await keysFor(jwksUrl);
  if (!keys.has(header.kid)) keys = await keysFor(jwksUrl, true); // Google rotated its keys
  const key = keys.get(header.kid);
  if (!key) throw new TokenError('Sign-in token was not signed by Google.');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
  if (!ok) throw new TokenError('Sign-in token signature is invalid.');

  const now = Math.floor(Date.now() / 1000);
  if (!issuers.includes(payload.iss)) throw new TokenError('Sign-in token has the wrong issuer.');
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(audience)) throw new TokenError('Sign-in token was issued for another app.');
  if (!payload.exp || payload.exp + SKEW_SEC < now) throw new TokenError('Sign-in has expired. Please try again.');
  if (payload.iat && payload.iat - SKEW_SEC > now) throw new TokenError('Sign-in token is not valid yet.');
  return payload;
}

export const googleClientId = () => (process.env.GOOGLE_CLIENT_ID || '').trim();
export const googleReady = () => Boolean(googleClientId());

/** { sub, email, name, picture } of a verified Google account. */
export async function verifyGoogleIdToken(token) {
  if (!googleReady()) throw Object.assign(new Error('Google sign-in is not set up.'), { status: 503 });
  const p = await verifyJwt(token, { jwksUrl: GOOGLE_JWKS(), issuers: ['accounts.google.com', 'https://accounts.google.com'], audience: googleClientId() });
  if (!p.sub || !p.email) throw new TokenError('Google did not share an email address.');
  if (p.email_verified !== true && p.email_verified !== 'true') throw new TokenError('This Google email address is not verified.');
  return { sub: String(p.sub), email: String(p.email).toLowerCase(), name: p.name || '', picture: p.picture || '' };
}

export function firebaseConfig() {
  const e = process.env;
  const projectId = (e.FIREBASE_PROJECT_ID || '').trim();
  if (!projectId || !e.FIREBASE_API_KEY) return null;
  return { apiKey: e.FIREBASE_API_KEY.trim(), authDomain: (e.FIREBASE_AUTH_DOMAIN || `${projectId}.firebaseapp.com`).trim(), projectId, appId: (e.FIREBASE_APP_ID || '').trim() };
}
export const firebaseReady = () => Boolean(firebaseConfig());

/** { uid, phone } of a phone number Firebase has just verified by SMS. */
export async function verifyFirebasePhoneToken(token) {
  const cfg = firebaseConfig();
  if (!cfg) throw Object.assign(new Error('Phone sign-in is not set up.'), { status: 503 });
  const p = await verifyJwt(token, { jwksUrl: FIREBASE_JWKS(), issuers: [`https://securetoken.google.com/${cfg.projectId}`], audience: cfg.projectId });
  if (!p.sub) throw new TokenError('Sign-in token has no user.');
  if (p.auth_time && p.auth_time - SKEW_SEC > Math.floor(Date.now() / 1000)) throw new TokenError('Sign-in token is not valid yet.');
  if (!p.phone_number || p.firebase?.sign_in_provider !== 'phone') throw new TokenError('This token is not from a phone sign-in.');
  // A phone code older than 10 minutes is not accepted as a fresh login.
  if (p.auth_time && Math.floor(Date.now() / 1000) - p.auth_time > 600) throw new TokenError('Phone sign-in is too old. Please request a new code.');
  return { uid: String(p.sub), phone: String(p.phone_number) };
}
