/*
 * IndexNow: tells Bing, Yandex, Seznam, Naver and the other IndexNow engines the moment a public page
 * is added, changed or removed, instead of waiting for them to re-read the sitemap.
 * (Google does not take IndexNow; it reads the sitemap, which Search Console is told about.)
 *
 * The key is generated once and served at /indexnow-key.txt, which is how the engines check that the
 * site sent the URLs. Pages are collected in settings.indexNowPending and sent in one batch by the
 * "indexnow" job a minute later, so a burst of edits is one request. Off for local addresses (the
 * engines cannot reach them), when INDEXNOW=off, or when the admin turns it off.
 */
import crypto from 'node:crypto';
import { SeoSetting } from '../../models/seo.js';
import { getSettings, siteUrl } from './settings.js';

const ENDPOINT = () => process.env.INDEXNOW_ENDPOINT || 'https://api.indexnow.org/indexnow';
const MAX_BATCH = 10000; // protocol limit per request
export const KEY_PATH = '/indexnow-key.txt';

/** Public, reachable site (https, not localhost): the only kind the engines will accept. */
export function publicSite(url = siteUrl()) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !/^(localhost|127\.|0\.0\.0\.0|\[::1\]|10\.|192\.168\.)|\.local$/.test(u.hostname);
  } catch {
    return false;
  }
}

export function indexNowEnabled(s) {
  if (process.env.INDEXNOW === 'off') return false;
  if (process.env.INDEXNOW === 'force') return Boolean(s.autoIndexNow); // tests and staging behind https proxies
  return Boolean(s.autoIndexNow) && publicSite();
}

/** The site's IndexNow key, created on first use. */
export async function indexNowKey() {
  const s = await getSettings({ fresh: true });
  if (s.indexNowKey) return s.indexNowKey;
  const key = crypto.randomBytes(16).toString('hex');
  await SeoSetting.updateOne({ _id: s._id, indexNowKey: '' }, { $set: { indexNowKey: key } });
  return (await getSettings({ fresh: true })).indexNowKey;
}

/** Remember paths to announce. Returns true when something was added (the caller queues the job). */
export async function noteForIndexNow(paths) {
  const list = [...new Set((paths || []).filter((p) => typeof p === 'string' && p.startsWith('/')))];
  if (!list.length) return false;
  const s = await getSettings();
  if (!indexNowEnabled(s)) return false;
  await SeoSetting.updateOne({ _id: s._id }, { $addToSet: { indexNowPending: { $each: list } } });
  return true;
}

/** Send everything pending in one request. On failure the paths go back for the job's retry. */
export async function flushIndexNow() {
  const s = await getSettings({ fresh: true });
  if (!indexNowEnabled(s)) {
    await SeoSetting.updateOne({ _id: s._id }, { $set: { indexNowPending: [] } });
    return { sent: 0, note: 'IndexNow is off for this site' };
  }
  const before = await SeoSetting.findOneAndUpdate({ _id: s._id }, { $set: { indexNowPending: [] } }, { new: false }).lean();
  const paths = (before?.indexNowPending || []).slice(0, MAX_BATCH);
  const rest = (before?.indexNowPending || []).slice(MAX_BATCH);
  if (rest.length) await SeoSetting.updateOne({ _id: s._id }, { $addToSet: { indexNowPending: { $each: rest } } });
  if (!paths.length) return { sent: 0 };

  const site = siteUrl();
  const key = await indexNowKey();
  const body = { host: new URL(site).host, key, keyLocation: `${site}${KEY_PATH}`, urlList: paths.map((p) => `${site}${p}`) };
  try {
    const res = await fetch(ENDPOINT(), { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    // 200 OK and 202 Accepted (key check pending) are both success.
    if (res.status !== 200 && res.status !== 202) {
      const why = { 400: 'bad request', 403: 'key not valid (is /indexnow-key.txt reachable?)', 422: 'URLs do not belong to this host', 429: 'too many requests' }[res.status] || `HTTP ${res.status}`;
      throw new Error(`IndexNow refused the batch: ${why}`);
    }
    await SeoSetting.updateOne({ _id: s._id }, { $set: { lastIndexNowAt: new Date(), lastIndexNowCount: paths.length, lastIndexNowError: '' } });
    return { sent: paths.length };
  } catch (err) {
    await SeoSetting.updateOne({ _id: s._id }, { $addToSet: { indexNowPending: { $each: paths } }, $set: { lastIndexNowError: String(err.message).slice(0, 300) } });
    throw err;
  }
}
