/*
 * Google APIs, official endpoints only, with the admin's OAuth consent:
 *   Search Console   searchAnalytics.query, sitemaps.submit/list, URL Inspection
 *   Analytics (GA4)  Data API runReport, Admin API accountSummaries
 *   PageSpeed        runPagespeed (lab + CrUX field data; API key optional)
 *   Google Ads       access token for Keyword Planner (keywords.js)
 *
 * OAuth: an admin opens the consent screen from the SEO settings; Google redirects to
 * <site>/api/seo/google/callback with a code and our signed `state`. The refresh token is stored
 * encrypted (settings.js). Register that callback URL in the Google Cloud OAuth client.
 *
 * Nothing here estimates data. When an API is not connected the callers show "not connected".
 * GOOGLE_API_BASE_OVERRIDE (tests) sends every call to <override>/<host>/<path>.
 */
import crypto from 'node:crypto';
import { AnalyticsRow, PageSpeedRun, SearchConsoleRow, SeoKeyword, SeoMeta, UrlInspection } from '../../models/seo.js';
import { clearGoogleConnection, getSettings, noteGoogle, saveGoogleConnection, secret, siteUrl } from './settings.js';

const SCOPES = {
  base: ['openid', 'email', 'https://www.googleapis.com/auth/webmasters', 'https://www.googleapis.com/auth/analytics.readonly'],
  ads: 'https://www.googleapis.com/auth/adwords',
};

export function googleFetch(url, opts = {}) {
  const override = process.env.GOOGLE_API_BASE_OVERRIDE;
  let target = url;
  if (override) {
    const u = new URL(url);
    target = `${override.replace(/\/+$/, '')}/${u.host}${u.pathname}${u.search}`;
  }
  return fetch(target, { signal: AbortSignal.timeout(Number(process.env.GOOGLE_TIMEOUT_MS) || 60000), ...opts });
}

export const callbackUrl = () => `${process.env.API_PUBLIC_URL?.replace(/\/+$/, '') || siteUrl()}/api/seo/google/callback`;

const stateKey = () => crypto.createHash('sha256').update(`google-oauth:${process.env.JWT_SECRET || 'dev'}`).digest();
function signState(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${crypto.createHmac('sha256', stateKey()).update(body).digest('base64url')}`;
}
function readState(state) {
  const [body, sig] = String(state || '').split('.');
  if (!body || !sig) return null;
  const want = crypto.createHmac('sha256', stateKey()).update(body).digest('base64url');
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  const p = JSON.parse(Buffer.from(body, 'base64url').toString());
  return p.exp > Date.now() ? p : null;
}

export async function googleAuthUrl(userId) {
  const s = await getSettings();
  const clientId = secret(s, 'googleClientId');
  if (!clientId || !secret(s, 'googleClientSecret')) {
    throw Object.assign(new Error('Add the Google OAuth client ID and secret first (SEO → Settings).'), { status: 400 });
  }
  const scopes = [...SCOPES.base, ...(s.keywordProvider === 'google-ads' ? [SCOPES.ads] : [])];
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: callbackUrl(),
    response_type: 'code',
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    scope: scopes.join(' '),
    state: signState({ uid: String(userId), exp: Date.now() + 10 * 60000, n: crypto.randomBytes(8).toString('hex') }),
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

/** OAuth callback: exchange the code and keep the refresh token. Returns where to send the browser. */
export async function googleCallback({ code, state, error }) {
  const back = (status) => `${siteUrl()}/admin?tab=seo&section=settings&google=${status}`;
  if (error) return back(encodeURIComponent(error));
  const st = readState(state);
  if (!st || !code) return back('invalid-state');
  const s = await getSettings({ fresh: true });
  const res = await googleFetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: secret(s, 'googleClientId'), client_secret: secret(s, 'googleClientSecret'), redirect_uri: callbackUrl(), grant_type: 'authorization_code' }),
  });
  const tok = await res.json().catch(() => ({}));
  if (!res.ok || !tok.access_token) return back('token-error');
  let email = '';
  try {
    const u = await googleFetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${tok.access_token}` } });
    email = (await u.json()).email || '';
  } catch {
    /* the email is only a label */
  }
  await saveGoogleConnection({ refreshToken: tok.refresh_token, email, scopes: String(tok.scope || '').split(' ').filter(Boolean) });
  tokenCache = { token: tok.access_token, until: Date.now() + (tok.expires_in - 60) * 1000 };
  return back('connected');
}

let tokenCache = { token: '', until: 0 };

export const googleConnected = (s) => Boolean(secret(s, 'googleRefreshToken'));

export async function googleAccessToken(settings) {
  const s = settings || (await getSettings());
  if (tokenCache.token && tokenCache.until > Date.now()) return tokenCache.token;
  const refresh = secret(s, 'googleRefreshToken');
  if (!refresh) throw Object.assign(new Error('Google is not connected (SEO → Settings → Connect Google).'), { status: 400 });
  const res = await googleFetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: secret(s, 'googleClientId'), client_secret: secret(s, 'googleClientSecret'), refresh_token: refresh, grant_type: 'refresh_token' }),
  });
  const tok = await res.json().catch(() => ({}));
  if (tok.error === 'invalid_grant') {
    await clearGoogleConnection('Google access was revoked or expired. Connect again.');
    throw new Error('Google access was revoked; connect Google again.');
  }
  if (!res.ok || !tok.access_token) throw new Error(`Google token refresh failed (${res.status})`);
  tokenCache = { token: tok.access_token, until: Date.now() + (tok.expires_in - 60) * 1000 };
  return tok.access_token;
}

export function resetGoogleToken() {
  tokenCache = { token: '', until: 0 };
}

async function gapi(url, { method = 'GET', body } = {}) {
  const token = await googleAccessToken();
  const res = await googleFetch(url, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw Object.assign(new Error(`Google API ${res.status}: ${data.error?.message || 'request failed'}`), { status: res.status === 403 || res.status === 404 ? 400 : 502 });
  return data;
}

/* ---------------- Search Console ---------------- */

export async function listSites() {
  const d = await gapi('https://www.googleapis.com/webmasters/v3/sites');
  return (d.siteEntry || []).map((e) => ({ siteUrl: e.siteUrl, permissionLevel: e.permissionLevel }));
}

const day = (d) => new Date(d).toISOString().slice(0, 10);

/** Public path of a Search Console page URL (for matching it to our pages). */
export function pathOf(url) {
  try {
    const u = new URL(url);
    return decodeURIComponent(u.pathname).replace(/\/+$/, '') || '/';
  } catch {
    return '';
  }
}

async function metaKeysByPath() {
  const metas = await SeoMeta.find({}).select('key path').lean();
  return new Map(metas.map((m) => [m.path, m.key]));
}

/**
 * Pull Search Console performance rows into the database. Two passes: page totals (date, page),
 * then page + query rows (date, page, query). Re-reads the last few days because Google revises them.
 */
export async function syncSearchConsole({ days = 30 } = {}) {
  const s = await getSettings({ fresh: true });
  const site = s.google.gscSite;
  if (!site) throw Object.assign(new Error('Pick the Search Console property first (SEO → Settings).'), { status: 400 });
  const end = day(Date.now() - 86400000);
  const start = day(Date.now() - days * 86400000);
  const byPath = await metaKeysByPath();
  let total = 0;
  for (const dims of [['date', 'page'], ['date', 'page', 'query']]) {
    for (let startRow = 0; ; startRow += 25000) {
      const d = await gapi(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, {
        method: 'POST',
        body: { startDate: start, endDate: end, dimensions: dims, rowLimit: 25000, startRow, dataState: 'all', type: 'web' },
      });
      const rows = d.rows || [];
      if (!rows.length) break;
      const ops = rows.map((r) => {
        const [date, page, query = ''] = r.keys;
        const doc = { site, date, page, query, clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position, metaKey: byPath.get(pathOf(page)) || '' };
        return { updateOne: { filter: { site, date, page, query }, update: { $set: doc }, upsert: true } };
      });
      await SearchConsoleRow.bulkWrite(ops, { ordered: false });
      total += rows.length;
      if (rows.length < 25000) break;
    }
  }
  await refreshPageTotals(site);
  await noteGoogle({ lastGscSyncAt: new Date(), lastError: '' });
  return { rows: total, from: start, to: end };
}

/** 28-day totals on each SeoMeta and each keyword's position, from the stored rows. */
async function refreshPageTotals(site) {
  const last = await SearchConsoleRow.findOne({ site }).sort({ date: -1 }).select('date').lean();
  if (!last) return;
  const from = day(new Date(last.date).getTime() - 27 * 86400000);
  const pages = await SearchConsoleRow.aggregate([
    { $match: { site, query: '', date: { $gte: from, $lte: last.date }, metaKey: { $ne: '' } } },
    { $group: { _id: '$metaKey', clicks: { $sum: '$clicks' }, impressions: { $sum: '$impressions' }, posW: { $sum: { $multiply: ['$position', '$impressions'] } } } },
  ]);
  if (pages.length) {
    await SeoMeta.bulkWrite(
      pages.map((p) => ({
        updateOne: {
          filter: { key: p._id },
          update: { $set: { gsc: { clicks: p.clicks, impressions: p.impressions, ctr: p.impressions ? p.clicks / p.impressions : 0, position: p.impressions ? p.posW / p.impressions : null, to: last.date } } },
        },
      })),
      { ordered: false }
    );
  }
  // Real queries become keywords of the page they rank for (origin gsc), with their position.
  const { intentOf, norm } = await import('./keywords.js'); // keywords.js imports this file
  const queries = await SearchConsoleRow.aggregate([
    { $match: { site, query: { $ne: '' }, date: { $gte: from, $lte: last.date }, metaKey: { $ne: '' } } },
    { $group: { _id: { k: '$metaKey', q: '$query' }, clicks: { $sum: '$clicks' }, impressions: { $sum: '$impressions' }, posW: { $sum: { $multiply: ['$position', '$impressions'] } } } },
    { $sort: { impressions: -1 } },
    { $limit: 20000 },
  ]);
  const ops = queries
    .filter((q) => norm(q._id.q))
    .map((q) => ({
      updateOne: {
        filter: { metaKey: q._id.k, keyword: norm(q._id.q) },
        update: {
          $set: { position: q.impressions ? q.posW / q.impressions : null, clicks: q.clicks, impressions: q.impressions, positionAt: new Date() },
          $setOnInsert: { type: 'secondary', intent: intentOf(q._id.q), origin: 'gsc' },
        },
        upsert: true,
      },
    }));
  if (ops.length) await SeoKeyword.bulkWrite(ops, { ordered: false });
}

const sumRows = (rows) => {
  const t = rows.reduce((a, r) => ({ clicks: a.clicks + r.clicks, impressions: a.impressions + r.impressions, posW: a.posW + r.position * r.impressions }), { clicks: 0, impressions: 0, posW: 0 });
  return { clicks: t.clicks, impressions: t.impressions, ctr: t.impressions ? t.clicks / t.impressions : 0, position: t.impressions ? t.posW / t.impressions : null };
};

/** Report from stored rows for [from, to]. Declining pages compare with the previous period of the same length. */
export async function searchConsoleReport({ from, to }) {
  const s = await getSettings();
  const site = s.google.gscSite;
  const base = { connected: googleConnected(s), site, lastSyncAt: s.google.lastGscSyncAt, from, to };
  if (!site) return { ...base, totals: null };
  const len = Math.round((new Date(to) - new Date(from)) / 86400000) + 1;
  const prevTo = day(new Date(from).getTime() - 86400000);
  const prevFrom = day(new Date(from).getTime() - len * 86400000);

  const pageRows = await SearchConsoleRow.find({ site, query: '', date: { $gte: from, $lte: to } }).lean();
  const totals = sumRows(pageRows);
  const daily = [...pageRows.reduce((m, r) => m.set(r.date, [...(m.get(r.date) || []), r]), new Map())].sort(([a], [b]) => a.localeCompare(b)).map(([date, rows]) => ({ date, ...sumRows(rows) }));

  const group = async (match, by) =>
    SearchConsoleRow.aggregate([
      { $match: { site, ...match } },
      { $group: { _id: by, clicks: { $sum: '$clicks' }, impressions: { $sum: '$impressions' }, posW: { $sum: { $multiply: ['$position', '$impressions'] } }, metaKey: { $first: '$metaKey' } } },
      { $project: { clicks: 1, impressions: 1, metaKey: 1, ctr: { $cond: ['$impressions', { $divide: ['$clicks', '$impressions'] }, 0] }, position: { $cond: ['$impressions', { $divide: ['$posW', '$impressions'] }, null] } } },
    ]);
  const [pages, prevPages, queries] = await Promise.all([
    group({ query: '', date: { $gte: from, $lte: to } }, '$page'),
    group({ query: '', date: { $gte: prevFrom, $lte: prevTo } }, '$page'),
    group({ query: { $ne: '' }, date: { $gte: from, $lte: to } }, '$query'),
  ]);
  const prev = new Map(prevPages.map((p) => [p._id, p]));
  const row = (p) => ({ page: p._id, path: pathOf(p._id), metaKey: p.metaKey, clicks: p.clicks, impressions: p.impressions, ctr: p.ctr, position: p.position });
  const declining = pages
    .map((p) => ({ ...row(p), before: prev.get(p._id)?.clicks || 0 }))
    .concat(prevPages.filter((p) => !pages.some((c) => c._id === p._id)).map((p) => ({ ...row({ ...p, clicks: 0, impressions: 0, ctr: 0, position: null }), before: p.clicks })))
    .filter((p) => p.before >= 5 && p.clicks <= p.before * 0.7)
    .sort((a, b) => b.before - b.clicks - (a.before - a.clicks))
    .slice(0, 25);
  return {
    ...base,
    totals,
    daily,
    topPages: [...pages].sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions).slice(0, 25).map(row),
    topQueries: [...queries].sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions).slice(0, 50).map((q) => ({ query: q._id, clicks: q.clicks, impressions: q.impressions, ctr: q.ctr, position: q.position })),
    declining,
    lowCtr: pages.filter((p) => p.impressions >= 100 && p.ctr < 0.015).sort((a, b) => b.impressions - a.impressions).slice(0, 25).map(row),
    previous: { from: prevFrom, to: prevTo, ...sumRows(await SearchConsoleRow.find({ site, query: '', date: { $gte: prevFrom, $lte: prevTo } }).lean()) },
  };
}

export async function submitSitemap() {
  const s = await getSettings({ fresh: true });
  if (!s.google.gscSite) throw Object.assign(new Error('Pick the Search Console property first.'), { status: 400 });
  const feed = `${siteUrl()}/sitemap.xml`;
  await gapi(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(s.google.gscSite)}/sitemaps/${encodeURIComponent(feed)}`, { method: 'PUT' });
  await noteGoogle({ lastSitemapSubmitAt: new Date() });
  return { submitted: feed };
}

export async function sitemapStatus() {
  const s = await getSettings();
  if (!googleConnected(s) || !s.google.gscSite) return [];
  const d = await gapi(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(s.google.gscSite)}/sitemaps`);
  return (d.sitemap || []).map((m) => ({ path: m.path, lastSubmitted: m.lastSubmitted, lastDownloaded: m.lastDownloaded, isPending: m.isPending, errors: Number(m.errors || 0), warnings: Number(m.warnings || 0), contents: m.contents || [] }));
}

const indexStatusOf = (r) => {
  if (!r) return 'unknown';
  if (r.verdict === 'PASS') return 'indexed';
  if (/noindex|excluded|duplicate|alternate|redirect|blocked/i.test(r.coverageState || '') || r.indexingState === 'BLOCKED_BY_META_TAG') return 'excluded';
  return 'not-indexed';
};

/** URL Inspection for one URL (quota: 2,000 a day per property). Stores the result and updates the page. */
export async function inspectUrl(url, metaKey = '') {
  const s = await getSettings();
  if (!s.google.gscSite) throw Object.assign(new Error('Pick the Search Console property first.'), { status: 400 });
  try {
    const d = await gapi('https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', { method: 'POST', body: { inspectionUrl: url, siteUrl: s.google.gscSite, languageCode: 'en-IN' } });
    const r = d.inspectionResult?.indexStatusResult || {};
    const doc = await UrlInspection.create({
      url,
      metaKey,
      verdict: r.verdict,
      coverageState: r.coverageState,
      robotsTxtState: r.robotsTxtState,
      indexingState: r.indexingState,
      pageFetchState: r.pageFetchState,
      googleCanonical: r.googleCanonical,
      userCanonical: r.userCanonical,
      lastCrawlTime: r.lastCrawlTime ? new Date(r.lastCrawlTime) : null,
      richResults: d.inspectionResult?.richResultsResult || null,
    });
    if (metaKey) {
      await SeoMeta.updateOne({ key: metaKey }, { $set: { index: { status: indexStatusOf(r), coverageState: r.coverageState || '', googleCanonical: r.googleCanonical || '', checkedAt: new Date() } } });
    }
    return doc.toObject();
  } catch (err) {
    await UrlInspection.create({ url, metaKey, error: err.message });
    if (metaKey) await SeoMeta.updateOne({ key: metaKey }, { $set: { 'index.status': 'error', 'index.checkedAt': new Date() } });
    throw err;
  }
}

/* ---------------- Analytics (GA4) ---------------- */

export async function listGa4Properties() {
  const d = await gapi('https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200');
  return (d.accountSummaries || []).flatMap((a) => (a.propertySummaries || []).map((p) => ({ id: p.property.replace('properties/', ''), name: p.displayName, account: a.displayName })));
}

const gaDate = (s) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;

/** Organic Search sessions by landing page and day. */
export async function syncAnalytics({ days = 30 } = {}) {
  const s = await getSettings({ fresh: true });
  const id = s.google.ga4PropertyId;
  if (!id) throw Object.assign(new Error('Pick the GA4 property first (SEO → Settings).'), { status: 400 });
  const byPath = await metaKeysByPath();
  let total = 0;
  for (let offset = 0; ; offset += 50000) {
    const d = await gapi(`https://analyticsdata.googleapis.com/v1beta/properties/${id}:runReport`, {
      method: 'POST',
      body: {
        dateRanges: [{ startDate: `${days}daysAgo`, endDate: 'yesterday' }],
        dimensions: [{ name: 'date' }, { name: 'landingPage' }],
        metrics: [{ name: 'sessions' }, { name: 'engagedSessions' }, { name: 'userEngagementDuration' }, { name: 'totalUsers' }, { name: 'keyEvents' }],
        dimensionFilter: { filter: { fieldName: 'sessionDefaultChannelGroup', stringFilter: { matchType: 'EXACT', value: 'Organic Search' } } },
        limit: 50000,
        offset,
      },
    });
    const rows = d.rows || [];
    if (!rows.length) break;
    const ops = rows.map((r) => {
      const [date, landingPage] = r.dimensionValues.map((v) => v.value);
      const [sessions, engagedSessions, engagementSeconds, users, keyEvents] = r.metricValues.map((v) => Number(v.value));
      const path = (landingPage.split('?')[0].replace(/\/+$/, '') || '/');
      const doc = { propertyId: id, date: gaDate(date), landingPage, sessions, engagedSessions, engagementSeconds, users, keyEvents, metaKey: byPath.get(path) || '' };
      return { updateOne: { filter: { propertyId: id, date: doc.date, landingPage }, update: { $set: doc }, upsert: true } };
    });
    await AnalyticsRow.bulkWrite(ops, { ordered: false });
    total += rows.length;
    if (offset + rows.length >= Number(d.rowCount || 0)) break;
  }
  await noteGoogle({ lastGaSyncAt: new Date(), lastError: '' });
  return { rows: total };
}

const templateOf = (path) => (/^\/property(?:-in-[a-z0-9-]+)?\//.test(path) ? 'Listing pages' : /-in-[a-z0-9-]+$/.test(path) || /^\/(buy|rent)\/[^/]+$/.test(path) ? 'Location pages' : path === '/' ? 'Home' : 'Other pages');

export async function analyticsReport({ from, to }) {
  const s = await getSettings();
  const id = s.google.ga4PropertyId;
  const base = { connected: googleConnected(s), propertyId: id, measurementId: s.ga4MeasurementId, lastSyncAt: s.google.lastGaSyncAt, from, to };
  if (!id) return { ...base, totals: null };
  const rows = await AnalyticsRow.find({ propertyId: id, date: { $gte: from, $lte: to } }).lean();
  const add = (a, r) => ({ sessions: a.sessions + r.sessions, engagedSessions: a.engagedSessions + r.engagedSessions, engagementSeconds: a.engagementSeconds + r.engagementSeconds, users: a.users + r.users, keyEvents: a.keyEvents + r.keyEvents });
  const zero = { sessions: 0, engagedSessions: 0, engagementSeconds: 0, users: 0, keyEvents: 0 };
  const totals = rows.reduce(add, zero);
  const by = (keyFn) => [...rows.reduce((m, r) => m.set(keyFn(r), add(m.get(keyFn(r)) || zero, r)), new Map())].map(([k, v]) => ({ key: k, ...v, engagementRate: v.sessions ? v.engagedSessions / v.sessions : 0 }));
  const pages = by((r) => r.landingPage.split('?')[0]).sort((a, b) => b.sessions - a.sessions);
  return {
    ...base,
    totals: { ...totals, engagementRate: totals.sessions ? totals.engagedSessions / totals.sessions : 0, avgEngagementSeconds: totals.sessions ? totals.engagementSeconds / totals.sessions : 0 },
    daily: by((r) => r.date).sort((a, b) => a.key.localeCompare(b.key)),
    landingPages: pages.slice(0, 50),
    propertyPages: pages.filter((p) => templateOf(p.key) === 'Listing pages').slice(0, 25),
    locationPages: pages.filter((p) => templateOf(p.key) === 'Location pages').slice(0, 25),
    byTemplate: by((r) => templateOf(r.landingPage.split('?')[0])),
  };
}

/* ---------------- PageSpeed Insights ---------------- */

export async function runPageSpeed(url, strategy = 'mobile') {
  const s = await getSettings();
  const q = new URLSearchParams({ url, strategy });
  q.append('category', 'performance');
  q.append('category', 'seo');
  const key = secret(s, 'pagespeedKey');
  if (key) q.set('key', key);
  try {
    const res = await googleFetch(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${q}`, { signal: AbortSignal.timeout(120000) });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error?.message || `PageSpeed ${res.status}`);
    const lh = d.lighthouseResult || {};
    const a = lh.audits || {};
    const num = (k) => (Number.isFinite(a[k]?.numericValue) ? Math.round(a[k].numericValue * 1000) / 1000 : null);
    const fm = d.loadingExperience?.metrics || {};
    const pct = (k) => (fm[k] ? { p75: fm[k].percentile, category: fm[k].category } : null);
    const doc = await PageSpeedRun.create({
      url,
      strategy,
      performance: lh.categories?.performance?.score != null ? Math.round(lh.categories.performance.score * 100) : null,
      seo: lh.categories?.seo?.score != null ? Math.round(lh.categories.seo.score * 100) : null,
      lab: { lcpMs: num('largest-contentful-paint'), cls: num('cumulative-layout-shift'), tbtMs: num('total-blocking-time'), fcpMs: num('first-contentful-paint') },
      field: d.loadingExperience?.metrics ? { lcp: pct('LARGEST_CONTENTFUL_PAINT_MS'), inp: pct('INTERACTION_TO_NEXT_PAINT'), cls: pct('CUMULATIVE_LAYOUT_SHIFT_SCORE'), overall: d.loadingExperience.overall_category } : null,
      mobileFriendly: a.viewport ? a.viewport.score === 1 && (a['font-size'] ? a['font-size'].score === 1 : true) : null,
    });
    return doc.toObject();
  } catch (err) {
    const doc = await PageSpeedRun.create({ url, strategy, error: err.message });
    return doc.toObject();
  }
}
