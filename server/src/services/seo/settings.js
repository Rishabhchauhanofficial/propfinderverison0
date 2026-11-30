/*
 * SEO settings (one document) and API credentials.
 *
 * Credentials typed in the admin console are encrypted with AES-256-GCM before they are saved.
 * The key comes from SEO_SECRET_KEY (falls back to JWT_SECRET; changing either makes saved
 * credentials unreadable, so they must be entered again). Environment variables work as well; a
 * value saved in the console is used first, then the environment.
 * Secrets are never returned to the browser; the console only sees "set, ends in …1234".
 */
import crypto from 'node:crypto';
import { SeoSetting } from '../../models/seo.js';

export const SECRET_NAMES = {
  anthropicKey: 'ANTHROPIC_API_KEY',
  openaiKey: 'OPENAI_API_KEY',
  geminiKey: 'GEMINI_API_KEY',
  dataforseoLogin: 'DATAFORSEO_LOGIN',
  dataforseoPassword: 'DATAFORSEO_PASSWORD',
  googleAdsDeveloperToken: 'GOOGLE_ADS_DEVELOPER_TOKEN',
  googleAdsCustomerId: 'GOOGLE_ADS_CUSTOMER_ID',
  googleAdsLoginCustomerId: 'GOOGLE_ADS_LOGIN_CUSTOMER_ID',
  googleClientId: 'GOOGLE_CLIENT_ID',
  googleClientSecret: 'GOOGLE_CLIENT_SECRET',
  googleRefreshToken: 'GOOGLE_REFRESH_TOKEN',
  pagespeedKey: 'PAGESPEED_API_KEY',
};

const keyBytes = () => crypto.createHash('sha256').update(String(process.env.SEO_SECRET_KEY || process.env.JWT_SECRET || 'propfinder-dev-only')).digest();

export function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', keyBytes(), iv);
  const body = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), body.toString('base64')].join(':');
}

export function decrypt(stored) {
  const [v, iv, tag, body] = String(stored || '').split(':');
  if (v !== 'v1' || !body) return '';
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', keyBytes(), Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(body, 'base64')), d.final()]).toString('utf8');
  } catch {
    return ''; // key changed: treat as not set
  }
}

let cache = { at: 0, doc: null };
const TTL_MS = 15000;

export async function getSettings({ fresh = false } = {}) {
  if (!fresh && cache.doc && Date.now() - cache.at < TTL_MS) return cache.doc;
  let doc = await SeoSetting.findOne({ key: 'default' });
  if (!doc) {
    try {
      doc = await SeoSetting.create({ key: 'default' });
    } catch {
      doc = await SeoSetting.findOne({ key: 'default' }); // created concurrently
    }
  }
  cache = { at: Date.now(), doc };
  return doc;
}

export const clearSettingsCache = () => {
  cache = { at: 0, doc: null };
};

const AI_KEYS = new Set(['anthropicKey', 'openaiKey', 'geminiKey']);

/** A credential: the console value first, then the environment. '' when neither is set. */
export function secret(settings, name) {
  const saved = settings?.secrets?.get?.(name);
  if (saved) {
    const plain = decrypt(saved);
    if (plain) return plain;
  }
  const envName = SECRET_NAMES[name];
  // The site-wide AI keys power the chat assistant. Background SEO jobs make many calls and would
  // use up a free quota, so they share those keys only with SEO_AI_USE_SITE_KEYS=on; a key saved
  // in the SEO console is always used.
  if (AI_KEYS.has(name) && process.env.SEO_AI_USE_SITE_KEYS !== 'on') return '';
  if (envName && process.env[envName]) return process.env[envName];
  const provider = String(process.env.AI_PROVIDER || 'anthropic').toLowerCase();
  if (process.env.AI_API_KEY && ((name === 'anthropicKey' && provider === 'anthropic') || (name === 'openaiKey' && provider === 'openai') || (name === 'geminiKey' && provider === 'gemini'))) {
    return process.env.AI_API_KEY;
  }
  return '';
}

const ENUMS = {
  aiProvider: ['auto', 'anthropic', 'openai', 'gemini', 'none'],
  keywordProvider: ['none', 'dataforseo', 'google-ads'],
  publishMode: ['auto-if-valid', 'approval'],
};
const BOOLS = ['autoGenerate', 'autoKeywords', 'autoAudit', 'autoSitemap', 'autoIndexNow', 'countDemoListings'];
const NUMS = { minQualityScore: [0, 100], minListingsForIndex: [1, 100], regenerateDays: [0, 365], keywordDailyLimit: [0, 100000], inspectDailyLimit: [0, 2000] };
const STRINGS = { aiModel: 80, language: 10, country: 2, targetLocation: 120, robotsExtra: 4000 };

/** Apply an admin's changes. Unknown keys are ignored; bad values throw a 400. */
export async function updateSettings(patch = {}, userId = null) {
  const doc = await getSettings({ fresh: true });
  const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
  for (const [k, allowed] of Object.entries(ENUMS)) {
    if (patch[k] === undefined) continue;
    if (!allowed.includes(patch[k])) throw bad(`${k} must be one of ${allowed.join(', ')}`);
    doc[k] = patch[k];
  }
  for (const k of BOOLS) if (typeof patch[k] === 'boolean') doc[k] = patch[k];
  for (const [k, [min, max]] of Object.entries(NUMS)) {
    if (patch[k] === undefined) continue;
    const n = Number(patch[k]);
    if (!Number.isFinite(n) || n < min || n > max) throw bad(`${k} must be between ${min} and ${max}`);
    doc[k] = Math.round(n);
  }
  for (const [k, max] of Object.entries(STRINGS)) {
    if (patch[k] !== undefined) doc[k] = String(patch[k]).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').slice(0, max).trim();
  }
  if (patch.country !== undefined) doc.country = doc.country.toUpperCase();
  if (patch.ga4MeasurementId !== undefined) {
    const id = String(patch.ga4MeasurementId).trim().toUpperCase();
    if (id && !/^G-[A-Z0-9]{4,16}$/.test(id)) throw bad('The GA4 measurement ID looks like G-XXXXXXX.');
    doc.ga4MeasurementId = id;
  }
  if (patch.google && typeof patch.google === 'object') {
    if (patch.google.gscSite !== undefined) doc.google.gscSite = String(patch.google.gscSite).slice(0, 300);
    if (patch.google.ga4PropertyId !== undefined) {
      const id = String(patch.google.ga4PropertyId).replace(/^properties\//, '').trim();
      if (id && !/^\d{5,15}$/.test(id)) throw bad('The GA4 property ID is a number, e.g. 412345678.');
      doc.google.ga4PropertyId = id;
    }
  }
  // secrets: { name: 'value' } sets, { name: '' } clears, absent keeps.
  if (patch.secrets && typeof patch.secrets === 'object') {
    for (const [name, value] of Object.entries(patch.secrets)) {
      if (!(name in SECRET_NAMES) || name === 'googleRefreshToken' || value === undefined) continue;
      const v = String(value).trim();
      if (v) doc.secrets.set(name, encrypt(v.slice(0, 2000)));
      else doc.secrets.delete(name);
    }
  }
  doc.updatedBy = userId;
  await doc.save();
  clearSettingsCache();
  return doc;
}

/** Settings as the admin console sees them: no secret values, only whether each is set. */
export function publicSettings(doc) {
  const o = doc.toObject();
  const secrets = {};
  for (const name of Object.keys(SECRET_NAMES)) {
    const v = secret(doc, name);
    const fromConsole = Boolean(doc.secrets?.get?.(name) && decrypt(doc.secrets.get(name)));
    secrets[name] = { set: Boolean(v), from: v ? (fromConsole ? 'console' : 'environment') : null, hint: v && v.length > 8 ? `…${v.slice(-4)}` : '' };
  }
  delete o.secrets;
  delete o.indexNowPending;
  delete o._id;
  delete o.__v;
  return { ...o, secrets };
}

export async function saveGoogleConnection({ refreshToken, email, scopes }) {
  const doc = await getSettings({ fresh: true });
  if (refreshToken) doc.secrets.set('googleRefreshToken', encrypt(refreshToken));
  doc.google.email = email || doc.google.email;
  doc.google.scopes = scopes || [];
  doc.google.connectedAt = new Date();
  doc.google.lastError = '';
  await doc.save();
  clearSettingsCache();
  return doc;
}

export async function clearGoogleConnection(reason = '') {
  const doc = await getSettings({ fresh: true });
  doc.secrets.delete('googleRefreshToken');
  doc.google.email = '';
  doc.google.scopes = [];
  doc.google.connectedAt = null;
  doc.google.lastError = reason;
  await doc.save();
  clearSettingsCache();
}

export async function noteGoogle(fields) {
  await SeoSetting.updateOne({ key: 'default' }, { $set: Object.fromEntries(Object.entries(fields).map(([k, v]) => [`google.${k}`, v])) });
  clearSettingsCache();
}

export const siteUrl = () => (process.env.CLIENT_URL || 'http://localhost:5173').split(',')[0].trim().replace(/\/+$/, '');
