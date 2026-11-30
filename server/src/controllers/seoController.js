/*
 * SEO endpoints. Public: page head, landing view, GA4 tag id, Web Vitals beacon, Google OAuth
 * callback. Everything under /api/admin/seo is admin-only (routes/seoApi.js).
 */
import Property from '../models/Property.js';
import {
  EDITABLE_FIELDS, KEYWORD_INTENTS, KEYWORD_TYPES, KeywordMetric, KeywordResearch, PageSpeedRun, Redirect, SearchConsoleRow, SeoAuditRun, SeoGeneration,
  SeoIssue, SeoJob, SeoKeyword, SeoLog, SeoMeta, SeoRecommendation, UrlInspection, WebVital,
} from '../models/seo.js';
import { audit, badRequest, cleanText, isId, notFound, paging, str, wrap, escapeRegex } from '../utils/http.js';
import { propertyPath } from '../utils/slug.js';
import { getSettings, publicSettings, siteUrl, updateSettings, clearGoogleConnection, SECRET_NAMES } from '../services/seo/settings.js';
import { generateForLanding, generateForProperty, landingView, rebuildDerived, reanalyze, ensurePropertyMeta } from '../services/seo/generate.js';
import { researchKeywords, propertyCandidates, landingCandidates, keywordMetrics, intentOf, norm, keywordProviderReady } from '../services/seo/keywords.js';
import { propertyFacts } from '../services/seo/facts.js';
import { resolvePage, headTags, addRedirect, clearRedirectCache } from '../services/seo/render.js';
import { resolveSell } from '../services/seo/sell.js';
import { runAudit } from '../services/seo/audit.js';
import { applyRecommendation, refreshRecommendations } from '../services/seo/recommend.js';
import { queueSeoJob } from '../services/seo/automation.js';
import { aiConfig, aiJson } from '../services/seo/ai.js';
import {
  analyticsReport, callbackUrl, googleAuthUrl, googleCallback, googleConnected, inspectUrl, listGa4Properties, listSites, resetGoogleToken, runPageSpeed,
  searchConsoleReport, sitemapStatus, submitSitemap,
} from '../services/seo/google.js';
import { AI_CRAWLERS, clearSitemapCache } from '../routes/seo.js';
import { availableEngines, checkVisibility, ENGINES, ourHost, suggestedQueries, visibilityReport } from '../services/seo/visibility.js';
import { dataForSeoReady, keywordIdeas, rankCheck, rankReport, trends, trendsUrl } from '../services/seo/serp.js';
import { indexNowEnabled, publicSite } from '../services/seo/indexnow.js';

const day = (d) => new Date(d).toISOString().slice(0, 10);

/** { from, to } from ?preset=7d|28d|3m|6m or ?from=&to= (YYYY-MM-DD). Ends yesterday by default. */
function range(q) {
  const presets = { '7d': 7, '28d': 28, '3m': 90, '6m': 180 };
  const to = /^\d{4}-\d{2}-\d{2}$/.test(str(q.to)) ? str(q.to) : day(Date.now() - 86400000);
  if (/^\d{4}-\d{2}-\d{2}$/.test(str(q.from))) {
    if (str(q.from) > to) throw badRequest('The start date is after the end date.');
    return { from: str(q.from), to };
  }
  const n = presets[str(q.preset)] || 28;
  return { from: day(new Date(to).getTime() - (n - 1) * 86400000), to };
}

async function findMeta(id) {
  if (!isId(id)) throw notFound('SEO record not found');
  const meta = await SeoMeta.findById(id);
  if (!meta) throw notFound('SEO record not found');
  return meta;
}

/* ---------------- public ---------------- */

/** GET /api/seo/head?path= — status and head tags for a page (used by the Vite dev server). */
export const head = wrap(async (req, res) => {
  const path = str(req.query.path) || '/';
  if (!path.startsWith('/')) throw badRequest('path must start with /');
  const r = await resolvePage(path);
  res.json({ status: r.status, location: r.location || null, title: r.head?.title || '', tags: r.head ? headTags(r.head) : '', body: r.status === 200 ? r.body || '' : '' });
});

/** GET /api/seo/sell/:slug — what a "sell property in <place>" page shows. */
export const sell = wrap(async (req, res) => {
  const v = await resolveSell(str(req.params.slug).toLowerCase(), await getSettings());
  if (v.status === 404) throw notFound('Page not found');
  if (v.status === 301) return res.json({ redirect: v.location });
  return res.json(v);
});

/** GET /api/seo/landing/:slug — what a location / category page shows. */
export const landing = wrap(async (req, res) => {
  const r = await landingView(str(req.params.slug).toLowerCase(), await getSettings());
  if (r.status === 404) throw notFound('Page not found');
  if (r.status === 301) return res.json({ redirect: r.location });
  return res.json(r);
});

export const publicConfig = wrap(async (req, res) => {
  const s = await getSettings();
  res.set('Cache-Control', 'public, max-age=300').json({ ga4MeasurementId: s.ga4MeasurementId || '' });
});

const VITALS = new Set(['LCP', 'CLS', 'INP', 'FCP', 'TTFB']);
const templateOf = (p) => (/^\/property(?:-in-[a-z0-9-]+)?\//.test(p) ? 'property' : /^\/[a-z0-9-]+-in-[a-z0-9-]+$/.test(p) || /^\/(buy|rent)\//.test(p) ? 'landing' : /^\/(buy|rent|search|commercial)$/.test(p) ? 'search' : p === '/' ? 'home' : 'other');

/** POST /api/seo/vitals — Core Web Vitals from a visitor's browser. */
export const vitals = wrap(async (req, res) => {
  const items = (Array.isArray(req.body) ? req.body : [req.body]).slice(0, 10);
  const docs = [];
  for (const b of items) {
    const metric = str(b?.name).toUpperCase();
    const value = Number(b?.value);
    const path = str(b?.path).split('?')[0].slice(0, 300);
    if (!VITALS.has(metric) || !Number.isFinite(value) || value < 0 || value > 600000 || !path.startsWith('/')) continue;
    docs.push({ metric, value, path, template: templateOf(path), device: b?.device === 'desktop' ? 'desktop' : 'mobile' });
  }
  if (docs.length) await WebVital.insertMany(docs);
  res.status(204).end();
});

/** GET /api/seo/google/callback — Google sends the admin back here after consent. */
export const oauthCallback = wrap(async (req, res) => {
  res.redirect(302, await googleCallback({ code: str(req.query.code), state: str(req.query.state), error: str(req.query.error) }));
});

/* ---------------- overview ---------------- */

export const overview = wrap(async (req, res) => {
  const s = await getSettings();
  const since = day(Date.now() - 28 * 86400000);
  const [activeListings, metaCounts, landingCounts, indexed, gscRows, topKeywords, jobs, lastAudit, openIssues, openRecs, failedJobs] = await Promise.all([
    Property.countDocuments({ status: 'active' }),
    SeoMeta.aggregate([{ $match: { kind: 'property', status: { $ne: 'removed' } } }, { $group: { _id: null, total: { $sum: 1 }, optimized: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'published'] }, { $eq: ['$errorCount', 0] }] }, 1, 0] } }, missing: { $sum: { $cond: [{ $eq: ['$generatedAt', null] }, 1, 0] } }, errors: { $sum: { $cond: [{ $gt: ['$errorCount', 0] }, 1, 0] } }, review: { $sum: { $cond: [{ $eq: ['$status', 'needs-review'] }, 1, 0] } }, avgScore: { $avg: '$score' } } }]),
    SeoMeta.aggregate([{ $match: { kind: 'landing', status: { $ne: 'removed' } } }, { $group: { _id: '$indexable', n: { $sum: 1 } } }]),
    SeoMeta.countDocuments({ 'index.status': 'indexed' }),
    s.google.gscSite ? SearchConsoleRow.find({ site: s.google.gscSite, query: '', date: { $gte: since } }).select('clicks impressions position').lean() : [],
    SeoKeyword.find({ impressions: { $gt: 0 } }).sort({ clicks: -1, impressions: -1 }).limit(10).lean(),
    SeoJob.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    SeoAuditRun.findOne().sort({ createdAt: -1 }).lean(),
    SeoIssue.aggregate([{ $match: { status: 'open' } }, { $group: { _id: '$severity', n: { $sum: 1 } } }]),
    SeoRecommendation.countDocuments({ status: 'open' }),
    SeoJob.countDocuments({ status: 'failed' }),
  ]);
  const m = metaCounts[0] || { total: 0, optimized: 0, missing: 0, errors: 0, review: 0, avgScore: null };
  const clicks = gscRows.reduce((a, r) => a + r.clicks, 0);
  const impressions = gscRows.reduce((a, r) => a + r.impressions, 0);
  const posW = gscRows.reduce((a, r) => a + r.position * r.impressions, 0);
  const metaKeys = [...new Set(topKeywords.map((k) => k.metaKey))];
  const paths = new Map((await SeoMeta.find({ key: { $in: metaKeys } }).select('key path').lean()).map((x) => [x.key, x.path]));
  res.json({
    listings: { active: activeListings, withRecord: m.total, optimized: m.optimized, missing: m.missing, errors: m.errors, review: m.review, avgScore: m.avgScore === null ? null : Math.round(m.avgScore) },
    landing: { indexable: landingCounts.find((x) => x._id === true)?.n || 0, noindex: landingCounts.find((x) => x._id === false)?.n || 0 },
    indexed: { verified: indexed, note: googleConnected(s) ? 'From URL Inspection results' : 'Connect Search Console to verify indexing' },
    searchConsole: s.google.gscSite ? { from: since, clicks, impressions, ctr: impressions ? clicks / impressions : null, position: impressions ? posW / impressions : null, lastSyncAt: s.google.lastGscSyncAt } : null,
    keywords: topKeywords.map((k) => ({ keyword: k.keyword, clicks: k.clicks, impressions: k.impressions, position: k.position, path: paths.get(k.metaKey) || '' })),
    jobs: Object.fromEntries(jobs.map((j) => [j._id, j.n])),
    failedJobs,
    lastAudit,
    openIssues: Object.fromEntries(openIssues.map((i) => [i._id, i.n])),
    openRecommendations: openRecs,
    connections: { google: googleConnected(s), gscSite: s.google.gscSite, ga4: s.google.ga4PropertyId, ai: aiConfig(s)?.provider || null, keywords: keywordProviderReady(s) ? s.keywordProvider : null },
  });
});

/* ---------------- pages ---------------- */

/** GET /api/admin/seo/pages — the listing SEO manager table (and location pages with kind=landing). */
export const pages = wrap(async (req, res) => {
  const { page, limit, skip } = paging(req.query, { defLimit: 25, maxLimit: 100 });
  const kind = str(req.query.kind) === 'landing' ? 'landing' : 'property';
  const match = { kind, status: { $ne: 'removed' } };
  const seo = str(req.query.seo);
  if (seo === 'optimized') Object.assign(match, { status: 'published', errorCount: 0 });
  if (seo === 'missing') match.generatedAt = null;
  if (seo === 'errors') match.errorCount = { $gt: 0 };
  if (seo === 'review') match.status = 'needs-review';
  const idx = str(req.query.index);
  if (idx === 'indexed') match['index.status'] = 'indexed';
  if (idx === 'not-indexed') match['index.status'] = { $in: ['not-indexed', 'excluded', 'error'] };
  if (idx === 'unknown') match['index.status'] = 'unknown';
  if (str(req.query.indexable) === '1') match.indexable = true;
  if (str(req.query.indexable) === '0') match.indexable = false;
  const q = str(req.query.q).trim().slice(0, 80);

  const pipeline = [{ $match: match }];
  if (kind === 'property') {
    pipeline.push({ $lookup: { from: 'properties', localField: 'refId', foreignField: '_id', as: 'p', pipeline: [{ $project: { title: 1, city: 1, locality: 1, propertyType: 1, listingType: 1, status: 1, isDemo: 1, slug: 1, placeSlug: 1 } }] } }, { $unwind: { path: '$p', preserveNullAndEmptyArrays: true } });
    const pm = {};
    if (str(req.query.city)) pm['p.city'] = new RegExp(`^${escapeRegex(str(req.query.city))}$`, 'i');
    if (str(req.query.propertyType)) pm['p.propertyType'] = str(req.query.propertyType);
    if (q) pm.$or = [{ 'p.title': new RegExp(escapeRegex(q), 'i') }, { path: new RegExp(escapeRegex(q), 'i') }, { 'p.locality': new RegExp(escapeRegex(q), 'i') }, { title: new RegExp(escapeRegex(q), 'i') }];
    if (Object.keys(pm).length) pipeline.push({ $match: pm });
  } else if (q) pipeline.push({ $match: { $or: [{ path: new RegExp(escapeRegex(q), 'i') }, { h1: new RegExp(escapeRegex(q), 'i') }] } });
  const sort = { score: { score: 1 }, updated: { generatedAt: -1 }, impressions: { 'gsc.impressions': -1 } }[str(req.query.sort)] || { updatedAt: -1 };
  pipeline.push({ $sort: { ...sort, _id: 1 } }, { $facet: { items: [{ $skip: skip }, { $limit: limit }], total: [{ $count: 'n' }] } });
  const [r] = await SeoMeta.aggregate(pipeline);
  const items = r.items.map((m) => ({
    id: m._id,
    key: m.key,
    kind: m.kind,
    propertyId: m.refId,
    name: m.p?.title || m.h1 || m.path,
    location: m.p ? `${m.p.locality}, ${m.p.city}` : m.landing?.placeName || '',
    propertyType: m.p?.propertyType || m.landing?.propertyType || '',
    listingStatus: m.p?.status || '',
    isDemo: Boolean(m.p?.isDemo),
    path: m.path,
    primaryKeyword: m.keywords?.primary || '',
    title: m.title,
    metaDescription: m.metaDescription,
    score: m.score,
    status: m.status,
    indexable: m.indexable,
    noindexReason: m.noindexReason,
    indexStatus: m.index?.status || 'unknown',
    errors: m.errorCount,
    generatedAt: m.generatedAt,
    locked: m.locked,
    gsc: m.gsc,
    real: m.landing?.real,
  }));
  res.json({ items, total: r.total[0]?.n || 0, page, pages: Math.max(1, Math.ceil((r.total[0]?.n || 0) / limit)) });
});

async function keywordRows(metaKey, settings) {
  const rows = await SeoKeyword.find({ metaKey }).sort({ type: 1, impressions: -1 }).lean();
  const metrics = await KeywordMetric.find({ keyword: { $in: rows.map((r) => r.keyword) }, country: settings.country, language: settings.language }).lean();
  const by = new Map();
  for (const m of metrics) if (!by.has(m.keyword) || m.source === settings.keywordProvider) by.set(m.keyword, m);
  return rows.map((r) => ({ ...r, metrics: by.get(r.keyword) || null }));
}

export const pageDetail = wrap(async (req, res) => {
  const meta = await findMeta(req.params.id);
  const s = await getSettings();
  const [keywords, history, issues, recommendations, inspections, research, property] = await Promise.all([
    keywordRows(meta.key, s),
    SeoGeneration.find({ metaKey: meta.key }).sort({ createdAt: -1 }).limit(20).populate('by', 'name').lean(),
    SeoIssue.find({ metaKey: meta.key, status: 'open' }).sort({ severity: 1 }).lean(),
    SeoRecommendation.find({ metaKey: meta.key, status: 'open' }).lean(),
    UrlInspection.find({ metaKey: meta.key }).sort({ createdAt: -1 }).limit(5).lean(),
    KeywordResearch.find({ metaKey: meta.key }).sort({ createdAt: -1 }).limit(5).lean(),
    meta.refId ? Property.findById(meta.refId).select('title slug placeSlug city locality status isDemo description propertyType listingType').lean() : null,
  ]);
  res.json({ meta: meta.toObject(), site: siteUrl(), keywords, history, issues, recommendations, inspections, research, property, editable: EDITABLE_FIELDS });
});

const LIMITS = { title: 70, metaDescription: 200, h1: 120, description: 6000, intro: 2000, canonical: 500, slug: 120, robots: 40 };

/** PUT /api/admin/seo/pages/:id — admin edit. Edited fields are locked against regeneration. */
export const updatePage = wrap(async (req, res) => {
  const meta = await findMeta(req.params.id);
  const b = req.body || {};
  const changed = [];
  const before = {};
  const set = (k, v) => {
    if (JSON.stringify(meta[k]?.toObject?.() ?? meta[k]) === JSON.stringify(v)) return;
    before[k] = meta[k]?.toObject?.() ?? meta[k];
    meta[k] = v;
    changed.push(k);
  };
  for (const [k, max] of Object.entries(LIMITS)) if (b[k] !== undefined) set(k, cleanText(b[k], max));
  if (b.robots !== undefined && !['index,follow', 'noindex,follow', 'noindex,nofollow'].includes(meta.robots)) throw badRequest('robots must be index,follow, noindex,follow or noindex,nofollow');
  if (b.canonical !== undefined && meta.canonical && !/^https?:\/\//.test(meta.canonical)) throw badRequest('The canonical URL must be absolute (https://…).');
  if (b.headings !== undefined) set('headings', (Array.isArray(b.headings) ? b.headings : []).filter((h) => [2, 3].includes(Number(h?.level)) && h.text).slice(0, 12).map((h) => ({ level: Number(h.level), text: cleanText(h.text, 120) })));
  if (b.faq !== undefined) set('faq', (Array.isArray(b.faq) ? b.faq : []).filter((f) => f?.q && f?.a).slice(0, 10).map((f) => ({ q: cleanText(f.q, 200), a: cleanText(f.a, 800) })));
  if (b.images !== undefined) {
    const old = new Map((meta.images || []).map((i) => [i.url, i]));
    set('images', (Array.isArray(b.images) ? b.images : []).filter((i) => old.has(i?.url)).map((i) => ({ url: i.url, alt: cleanText(i.alt, 200), title: cleanText(i.title, 200), caption: cleanText(i.caption, 400) })));
  }
  for (const k of ['og', 'twitter']) {
    if (b[k] && typeof b[k] === 'object') set(k, { ...(meta[k]?.toObject?.() || {}), title: cleanText(b[k].title, 120), description: cleanText(b[k].description, 300), ...(b[k].image !== undefined ? { image: cleanText(b[k].image, 500) } : {}), ...(k === 'twitter' ? { card: ['summary', 'summary_large_image'].includes(b[k].card) ? b[k].card : meta.twitter?.card || 'summary' } : {}) });
  }
  if (b.keywords && typeof b.keywords === 'object') {
    const list = (v) => (Array.isArray(v) ? v : []).map(norm).filter(Boolean).slice(0, 12);
    set('keywords', { primary: norm(b.keywords.primary), secondary: list(b.keywords.secondary), longTail: list(b.keywords.longTail), location: list(b.keywords.location) });
  }
  const unlock = Array.isArray(b.unlock) ? b.unlock.filter((f) => EDITABLE_FIELDS.includes(f)) : [];
  meta.locked = [...new Set([...(meta.locked || []), ...changed.filter((k) => EDITABLE_FIELDS.includes(k))])].filter((f) => !unlock.includes(f));
  if (changed.includes('robots')) meta.indexable = meta.robots.startsWith('index');
  const settings = await getSettings();
  await rebuildDerived(meta, settings);
  if (b.draft) meta.status = 'needs-review';
  else if (changed.length && meta.status !== 'removed') {
    meta.status = 'published';
    meta.publishedAt = meta.publishedAt || new Date();
    meta.approvedBy = req.userId;
  }
  meta.source = 'mixed';
  await meta.save();
  if (changed.length) await SeoGeneration.create({ metaKey: meta.key, engine: 'manual', reason: 'admin edit', changed, before, after: Object.fromEntries(changed.map((k) => [k, meta[k]])), score: meta.score, by: req.userId });
  if (changed.includes('robots')) clearSitemapCache();
  await audit(req, 'seo.edit', 'seo', meta._id, { path: meta.path, changed, unlocked: unlock });
  res.json({ meta: meta.toObject(), changed });
});

async function generateOne(meta, { by, force, useAi, reason }) {
  const settings = await getSettings({ fresh: true });
  const opts = { settings, force, again: true, useAi, by, reason };
  if (meta.kind === 'property') return generateForProperty(meta.refId, opts);
  if (meta.kind === 'landing') return generateForLanding(meta.path.slice(1), opts);
  throw badRequest('This page has no generator');
}

/** POST /api/admin/seo/pages/:id/generate { force?, useAi? } — runs now and returns the result. */
export const generatePage = wrap(async (req, res) => {
  const meta = await findMeta(req.params.id);
  const r = await generateOne(meta, { by: req.userId, force: req.body?.force === true, useAi: req.body?.useAi !== false, reason: req.body?.force ? 'admin regenerate (overwrite edits)' : 'admin generate' });
  if (r.gone) throw notFound('The page no longer exists');
  await audit(req, 'seo.generate', 'seo', meta._id, { path: meta.path, force: req.body?.force === true, changed: r.changed });
  res.json({ meta: r.meta.toObject(), changed: r.changed, rejected: r.rejected || [] });
});

export const researchPage = wrap(async (req, res) => {
  const meta = await findMeta(req.params.id);
  const settings = await getSettings({ fresh: true });
  let facts;
  let candidates;
  if (meta.kind === 'property') {
    const p = await Property.findById(meta.refId).lean();
    if (!p) throw notFound('Listing not found');
    facts = propertyFacts(p);
    candidates = propertyCandidates(facts);
  } else {
    facts = meta.landing || {};
    candidates = landingCandidates(facts);
  }
  const summary = await researchKeywords(meta, { facts, candidates, settings, refreshMetrics: req.body?.refreshMetrics === true });
  if (!(meta.locked || []).includes('keywords')) meta.keywords = summary;
  await reanalyze(meta);
  res.json({ summary, keywords: await keywordRows(meta.key, settings), research: await KeywordResearch.findOne({ metaKey: meta.key }).sort({ createdAt: -1 }).lean() });
});

export const analyzePage = wrap(async (req, res) => {
  const meta = await findMeta(req.params.id);
  await reanalyze(meta);
  await refreshRecommendations({ keys: [meta.key], useAi: req.body?.useAi !== false });
  res.json({ meta: meta.toObject(), recommendations: await SeoRecommendation.find({ metaKey: meta.key, status: 'open' }).lean() });
});

export const approvePage = wrap(async (req, res) => {
  const meta = await findMeta(req.params.id);
  await reanalyze(meta);
  if (meta.errorCount) throw badRequest(`Fix the ${meta.errorCount} error(s) first: ${meta.issues.filter((i) => i.severity === 'error').map((i) => i.message).join('; ')}`);
  meta.status = 'published';
  meta.publishedAt = new Date();
  meta.approvedBy = req.userId;
  await meta.save();
  await audit(req, 'seo.approve', 'seo', meta._id, { path: meta.path });
  res.json({ meta: meta.toObject() });
});

export const inspectPage = wrap(async (req, res) => {
  const meta = await findMeta(req.params.id);
  res.json({ inspection: await inspectUrl(`${siteUrl()}${meta.path}`, meta.key), meta: (await SeoMeta.findById(meta._id).lean()) });
});

/** POST /api/admin/seo/pages/:id/apply-slug — use the suggested slug; the old address 301s to the new one. */
export const applySlug = wrap(async (req, res) => {
  const meta = await findMeta(req.params.id);
  if (meta.kind !== 'property') throw badRequest('Only listing addresses can be changed here.');
  const p = await Property.findById(meta.refId);
  if (!p) throw notFound('Listing not found');
  const base = String(meta.slug || '').replace(/[^a-z0-9-]/g, '').slice(0, 80);
  if (!base) throw badRequest('No suggested slug yet; generate SEO first.');
  const suffix = p.slug.split('-').pop();
  const next = `${base}-${suffix}`;
  if (next === p.slug) throw badRequest('The listing already uses this slug.');
  const oldPath = propertyPath(p);
  p.slug = next;
  await p.save();
  const newPath = propertyPath(p);
  await addRedirect(oldPath, newPath, { source: 'auto', note: 'Slug changed by admin' });
  meta.path = newPath;
  meta.canonical = `${siteUrl()}${newPath}`;
  await rebuildDerived(meta, await getSettings());
  clearSitemapCache();
  await audit(req, 'seo.slug', 'property', p._id, { from: oldPath, to: newPath });
  res.json({ meta: meta.toObject(), from: oldPath, to: newPath });
});

/** POST /api/admin/seo/listings/:propertyId/record — the SEO record for a listing (created if missing). */
export const recordForListing = wrap(async (req, res) => {
  if (!isId(req.params.propertyId)) throw notFound('Listing not found');
  const p = await Property.findById(req.params.propertyId).select('_id slug placeSlug').lean();
  if (!p) throw notFound('Listing not found');
  res.json({ id: (await ensurePropertyMeta(p))._id });
});

/** POST /api/admin/seo/bulk { ids, action: generate | research | analyze | approve } */
export const bulk = wrap(async (req, res) => {
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).filter(isId).slice(0, 500);
  const action = str(req.body?.action);
  if (!ids.length) throw badRequest('Select at least one page.');
  if (!['generate', 'regenerate', 'analyze', 'approve'].includes(action)) throw badRequest('Unknown action');
  const metas = await SeoMeta.find({ _id: { $in: ids } });
  const out = { queued: 0, done: 0, failed: [] };
  for (const m of metas) {
    if (action === 'generate' || action === 'regenerate') {
      await queueSeoJob(m.kind, m.kind === 'property' ? String(m.refId) : m.path.slice(1), { reason: 'admin bulk', force: action === 'regenerate' && req.body?.force === true });
      out.queued += 1;
    } else {
      await reanalyze(m);
      if (action === 'approve') {
        if (m.errorCount) {
          out.failed.push({ path: m.path, why: `${m.errorCount} error(s)` });
          continue;
        }
        m.status = 'published';
        m.publishedAt = new Date();
        m.approvedBy = req.userId;
        await m.save();
      }
      out.done += 1;
    }
  }
  await audit(req, `seo.bulk-${action}`, 'seo', '', { count: ids.length });
  res.json(out);
});

/* ---------------- keywords ---------------- */

export const keywords = wrap(async (req, res) => {
  const s = await getSettings();
  const { page, limit, skip } = paging(req.query, { defLimit: 50, maxLimit: 200 });
  const match = {};
  if (str(req.query.q)) match.keyword = new RegExp(escapeRegex(norm(req.query.q)), 'i');
  if (KEYWORD_TYPES.includes(str(req.query.type))) match.type = str(req.query.type);
  if (KEYWORD_INTENTS.includes(str(req.query.intent))) match.intent = str(req.query.intent);
  if (['generated', 'ai', 'gsc', 'manual'].includes(str(req.query.origin))) match.origin = str(req.query.origin);
  if (str(req.query.targeted) === '1') match.targeted = true;
  if (str(req.query.metaKey)) match.metaKey = str(req.query.metaKey);
  const sortBy = { volume: { 'm.volume': -1 }, impressions: { impressions: -1 }, position: { position: 1 }, difficulty: { 'm.difficulty': 1 } }[str(req.query.sort)] || { impressions: -1, updatedAt: -1 };
  const [r] = await SeoKeyword.aggregate([
    { $match: match },
    { $lookup: { from: 'keywordmetrics', let: { k: '$keyword' }, pipeline: [{ $match: { $expr: { $eq: ['$keyword', '$$k'] }, country: s.country, language: s.language } }, { $sort: { fetchedAt: -1 } }, { $limit: 1 }], as: 'm' } },
    { $unwind: { path: '$m', preserveNullAndEmptyArrays: true } },
    { $sort: { ...sortBy, _id: 1 } },
    { $facet: { items: [{ $skip: skip }, { $limit: limit }], total: [{ $count: 'n' }] } },
  ]);
  const paths = new Map((await SeoMeta.find({ key: { $in: [...new Set(r.items.map((k) => k.metaKey))] } }).select('key path _id').lean()).map((m) => [m.key, m]));
  res.json({
    provider: s.keywordProvider,
    providerReady: keywordProviderReady(s),
    items: r.items.map((k) => ({ ...k, metrics: k.m || null, m: undefined, path: paths.get(k.metaKey)?.path || '', pageId: paths.get(k.metaKey)?._id || null })),
    total: r.total[0]?.n || 0,
    page,
    pages: Math.max(1, Math.ceil((r.total[0]?.n || 0) / limit)),
  });
});

export const addKeyword = wrap(async (req, res) => {
  const meta = await findMeta(req.body?.pageId);
  const keyword = norm(req.body?.keyword);
  if (keyword.length < 3 || keyword.length > 120) throw badRequest('Enter a keyword of 3-120 characters.');
  const type = KEYWORD_TYPES.includes(req.body?.type) ? req.body.type : 'secondary';
  const doc = await SeoKeyword.findOneAndUpdate(
    { metaKey: meta.key, keyword },
    { $set: { type, intent: KEYWORD_INTENTS.includes(req.body?.intent) ? req.body.intent : intentOf(keyword), manual: true, targeted: req.body?.targeted !== false }, $setOnInsert: { origin: 'manual' } },
    { upsert: true, new: true }
  );
  if (type === 'primary') await SeoKeyword.updateMany({ metaKey: meta.key, _id: { $ne: doc._id }, type: 'primary' }, { $set: { type: 'secondary' } });
  await audit(req, 'seo.keyword-add', 'seo', meta._id, { keyword, type });
  res.status(201).json(doc);
});

export const updateKeyword = wrap(async (req, res) => {
  if (!isId(req.params.id)) throw notFound('Keyword not found');
  const k = await SeoKeyword.findById(req.params.id);
  if (!k) throw notFound('Keyword not found');
  const b = req.body || {};
  if (b.keyword !== undefined) {
    const v = norm(b.keyword);
    if (v.length < 3) throw badRequest('Keyword too short');
    k.keyword = v;
  }
  if (KEYWORD_TYPES.includes(b.type)) k.type = b.type;
  if (KEYWORD_INTENTS.includes(b.intent)) k.intent = b.intent;
  if (typeof b.targeted === 'boolean') k.targeted = b.targeted;
  k.manual = true;
  await k.save();
  if (k.type === 'primary') await SeoKeyword.updateMany({ metaKey: k.metaKey, _id: { $ne: k._id }, type: 'primary' }, { $set: { type: 'secondary' } });
  res.json(k);
});

export const removeKeyword = wrap(async (req, res) => {
  if (!isId(req.params.id)) throw notFound('Keyword not found');
  const k = await SeoKeyword.findByIdAndDelete(req.params.id);
  if (!k) throw notFound('Keyword not found');
  await audit(req, 'seo.keyword-remove', 'seo', k._id, { keyword: k.keyword });
  res.json({ ok: true });
});

/** POST /api/admin/seo/keywords/metrics { keywords } — fetch provider metrics now (skips the cache). */
export const refreshKeywordMetrics = wrap(async (req, res) => {
  const s = await getSettings({ fresh: true });
  const list = (Array.isArray(req.body?.keywords) ? req.body.keywords : []).map(norm).filter(Boolean).slice(0, 200);
  if (!list.length) throw badRequest('No keywords given');
  if (!keywordProviderReady(s)) throw badRequest('Set up a keyword data provider first (SEO → Settings).');
  const r = await keywordMetrics(s, list, { refresh: true });
  await KeywordResearch.create({ metaKey: 'manual', provider: s.keywordProvider, candidates: list.length, metricsRequested: r.requested, metricsReturned: r.returned, error: r.note });
  res.json({ requested: r.requested, returned: r.returned, note: r.note, metrics: [...r.metrics.values()] });
});

/* ---------------- audit & recommendations ---------------- */

export const runAuditNow = wrap(async (req, res) => {
  const run = await runAudit({ by: req.userId });
  await audit(req, 'seo.audit', 'seo', run._id, { errors: run.errorCount, warnings: run.warningCount });
  res.json(run);
});

export const auditReport = wrap(async (req, res) => {
  const { page, limit, skip } = paging(req.query, { defLimit: 50, maxLimit: 200 });
  const filter = { status: str(req.query.status) === 'resolved' ? 'resolved' : 'open' };
  if (['error', 'warning', 'notice'].includes(str(req.query.severity))) filter.severity = str(req.query.severity);
  if (str(req.query.code)) filter.code = str(req.query.code);
  const [runs, items, total, byCode] = await Promise.all([
    SeoAuditRun.find().sort({ createdAt: -1 }).limit(10).lean(),
    SeoIssue.find(filter).sort({ severity: 1, lastSeen: -1 }).skip(skip).limit(limit).lean(),
    SeoIssue.countDocuments(filter),
    SeoIssue.aggregate([{ $match: { status: 'open' } }, { $group: { _id: { code: '$code', severity: '$severity' }, n: { $sum: 1 }, fix: { $first: '$fix' } } }, { $sort: { n: -1 } }]),
  ]);
  const ids = new Map((await SeoMeta.find({ key: { $in: [...new Set(items.map((i) => i.metaKey).filter(Boolean))] } }).select('key _id').lean()).map((m) => [m.key, m._id]));
  res.json({ runs, items: items.map((i) => ({ ...i, pageId: ids.get(i.metaKey) || null })), total, page, pages: Math.max(1, Math.ceil(total / limit)), byCode: byCode.map((c) => ({ code: c._id.code, severity: c._id.severity, count: c.n, fix: c.fix })) });
});

export const recommendations = wrap(async (req, res) => {
  const filter = { status: ['applied', 'dismissed'].includes(str(req.query.status)) ? str(req.query.status) : 'open' };
  const items = await SeoRecommendation.find(filter).sort({ severity: 1, updatedAt: -1 }).limit(200).lean();
  const ids = new Map((await SeoMeta.find({ key: { $in: [...new Set(items.map((i) => i.metaKey))] } }).select('key _id title').lean()).map((m) => [m.key, m]));
  res.json({ items: items.map((r) => ({ ...r, pageId: ids.get(r.metaKey)?._id || null, currentTitle: ids.get(r.metaKey)?.title || '' })) });
});

export const generateRecommendations = wrap(async (req, res) => {
  res.json(await refreshRecommendations({ useAi: req.body?.useAi !== false }));
});

export const applyRec = wrap(async (req, res) => {
  if (!isId(req.params.id)) throw notFound('Recommendation not found');
  const r = await applyRecommendation(req.params.id, req.userId);
  await audit(req, 'seo.recommendation-apply', 'seo', req.params.id, { code: r.recommendation.code, path: r.recommendation.path });
  res.json(r);
});

export const dismissRec = wrap(async (req, res) => {
  if (!isId(req.params.id)) throw notFound('Recommendation not found');
  const r = await SeoRecommendation.findByIdAndUpdate(req.params.id, { $set: { status: 'dismissed' } }, { new: true });
  if (!r) throw notFound('Recommendation not found');
  res.json(r);
});

/* ---------------- Google ---------------- */

export const searchConsole = wrap(async (req, res) => res.json(await searchConsoleReport(range(req.query))));
export const analytics = wrap(async (req, res) => res.json(await analyticsReport(range(req.query))));

export const syncNow = wrap(async (req, res) => {
  const type = { gsc: 'gsc-sync', ga: 'ga-sync', inspect: 'inspect', recommend: 'recommend', scan: 'landing-scan', backfill: 'backfill', audit: 'audit' }[str(req.params.what)];
  if (!type) throw badRequest('Unknown job');
  const job = await queueSeoJob(type, '', { reason: 'admin' });
  res.status(202).json({ queued: type, job });
});

export const indexing = wrap(async (req, res) => {
  const s = await getSettings();
  const [byStatus, attention, recent, noindexPublished] = await Promise.all([
    SeoMeta.aggregate([{ $match: { indexable: true, status: { $ne: 'removed' } } }, { $group: { _id: '$index.status', n: { $sum: 1 } } }]),
    SeoMeta.find({ indexable: true, status: { $ne: 'removed' }, $or: [{ 'index.status': { $in: ['not-indexed', 'excluded', 'error'] } }, { $expr: { $and: [{ $gt: ['$index.googleCanonical', ''] }, { $ne: ['$index.googleCanonical', '$canonical'] }] } }] })
      .select('path kind index canonical title')
      .sort({ 'index.checkedAt': -1 })
      .limit(100)
      .lean(),
    UrlInspection.find().sort({ createdAt: -1 }).limit(25).lean(),
    SeoMeta.countDocuments({ indexable: false, status: { $ne: 'removed' } }),
  ]);
  let sitemaps = [];
  let sitemapError = '';
  try {
    sitemaps = await sitemapStatus();
  } catch (err) {
    sitemapError = err.message;
  }
  res.json({
    connected: googleConnected(s),
    site: s.google.gscSite,
    byStatus: Object.fromEntries(byStatus.map((b) => [b._id || 'unknown', b.n])),
    attention: attention.map((a) => ({ ...a, canonicalMismatch: Boolean(a.index?.googleCanonical && a.index.googleCanonical !== a.canonical) })),
    recent,
    noindexPages: noindexPublished,
    sitemaps,
    sitemapError,
    lastSitemapSubmitAt: s.google.lastSitemapSubmitAt,
    sitemapUrl: `${siteUrl()}/sitemap.xml`,
  });
});

export const submitSitemapNow = wrap(async (req, res) => {
  const r = await submitSitemap();
  await audit(req, 'seo.sitemap-submit', 'seo', '', r);
  res.json(r);
});

export const googleAuth = wrap(async (req, res) => res.json({ url: await googleAuthUrl(req.userId), redirectUri: callbackUrl() }));

export const googleDisconnect = wrap(async (req, res) => {
  await clearGoogleConnection('');
  resetGoogleToken();
  await audit(req, 'seo.google-disconnect', 'seo', '', {});
  res.json({ ok: true });
});

export const googleSites = wrap(async (req, res) => res.json({ sites: await listSites() }));
export const googleGa4 = wrap(async (req, res) => res.json({ properties: await listGa4Properties() }));

/* ---------------- vitals & PageSpeed ---------------- */

const p75 = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.75))];
};
const RATING = { LCP: [2500, 4000], INP: [200, 500], CLS: [0.1, 0.25], FCP: [1800, 3000], TTFB: [800, 1800] };

export const webVitals = wrap(async (req, res) => {
  const since = new Date(Date.now() - 28 * 86400000);
  const rows = await WebVital.find({ at: { $gte: since } }).select('metric value template device').limit(200000).lean();
  const groups = new Map();
  for (const r of rows) {
    const k = `${r.template}|${r.device}|${r.metric}`;
    groups.set(k, [...(groups.get(k) || []), r.value]);
  }
  const items = [...groups].map(([k, values]) => {
    const [template, device, metric] = k.split('|');
    const v = p75(values);
    const [good, poor] = RATING[metric];
    return { template, device, metric, p75: v, samples: values.length, rating: v <= good ? 'good' : v <= poor ? 'needs-improvement' : 'poor' };
  });
  res.json({ since, items, runs: await PageSpeedRun.find().sort({ createdAt: -1 }).limit(20).lean() });
});

export const pageSpeed = wrap(async (req, res) => {
  const path = str(req.body?.path);
  const url = /^https?:\/\//.test(str(req.body?.url)) ? str(req.body.url) : `${siteUrl()}${path.startsWith('/') ? path : `/${path}`}`;
  if (/^https?:\/\/(localhost|127\.|10\.|192\.168\.)/.test(url)) throw badRequest('PageSpeed Insights can only test a public URL. Set CLIENT_URL to your live site address.');
  res.json(await runPageSpeed(url, req.body?.strategy === 'desktop' ? 'desktop' : 'mobile'));
});

/* ---------------- redirects ---------------- */

export const redirects = wrap(async (req, res) => res.json({ items: await Redirect.find().sort({ updatedAt: -1 }).limit(500).lean() }));

export const saveRedirect = wrap(async (req, res) => {
  const from = str(req.body?.from).trim();
  const to = str(req.body?.to).trim();
  const code = Number(req.body?.code) === 302 ? 302 : 301;
  if (!/^\/[^\s?#]*$/.test(from) || from === '/' || from.startsWith('/api/')) throw badRequest('“From” must be a path on this site, like /old-page.');
  if (!/^(\/[^\s]*|https:\/\/[^\s]+)$/.test(to)) throw badRequest('“To” must be a path (/new-page) or an https:// address.');
  if (from === to) throw badRequest('A page cannot redirect to itself.');
  await addRedirect(from, to, { code, source: 'admin', note: cleanText(req.body?.note, 200) });
  clearRedirectCache();
  await audit(req, 'seo.redirect', 'redirect', from, { to, code });
  res.status(201).json(await Redirect.findOne({ from }).lean());
});

export const deleteRedirect = wrap(async (req, res) => {
  if (!isId(req.params.id)) throw notFound('Redirect not found');
  const r = await Redirect.findByIdAndDelete(req.params.id);
  if (!r) throw notFound('Redirect not found');
  clearRedirectCache();
  await audit(req, 'seo.redirect-delete', 'redirect', r.from, { to: r.to });
  res.json({ ok: true });
});

/* ---------------- settings, providers, jobs ---------------- */

export const settings = wrap(async (req, res) => res.json({ ...publicSettings(await getSettings({ fresh: true })), redirectUri: callbackUrl(), siteUrl: siteUrl(), secretNames: Object.keys(SECRET_NAMES) }));

export const saveSettings = wrap(async (req, res) => {
  const doc = await updateSettings(req.body || {}, req.userId);
  clearSitemapCache();
  const changedSecrets = Object.keys(req.body?.secrets || {});
  await audit(req, 'seo.settings', 'seo', '', { fields: Object.keys(req.body || {}).filter((k) => k !== 'secrets'), secrets: changedSecrets });
  res.json({ ...publicSettings(doc), redirectUri: callbackUrl(), siteUrl: siteUrl() });
});

/** POST /api/admin/seo/providers/test { kind: ai | keywords | google } */
export const testProvider = wrap(async (req, res) => {
  const s = await getSettings({ fresh: true });
  const kind = str(req.body?.kind);
  if (!['ai', 'keywords', 'google'].includes(kind)) throw badRequest('Unknown provider');
  try {
    if (kind === 'ai') {
      const cfg = aiConfig(s);
      if (!cfg) throw new Error('No AI provider has a key');
      const { data } = await aiJson(s, 'Reply with JSON only.', 'Return {"ok": true}.', { maxTokens: 50 });
      return res.json({ ok: data.ok === true, detail: `${cfg.provider} · ${cfg.model}` });
    }
    if (kind === 'keywords') {
      const r = await keywordMetrics(s, ['flats for sale in noida'], { refresh: true });
      const m = [...r.metrics.values()][0];
      return res.json({ ok: Boolean(m), detail: m ? `“flats for sale in noida”: ${m.volume ?? 'no'} monthly searches (${m.source})` : r.note || 'No data returned' });
    }
    const sites = await listSites();
    return res.json({ ok: true, detail: `${sites.length} Search Console propert${sites.length === 1 ? 'y' : 'ies'} visible` });
  } catch (err) {
    return res.json({ ok: false, detail: err.message });
  }
});

export const jobs = wrap(async (req, res) => {
  const [counts, active, failed, logs] = await Promise.all([
    SeoJob.aggregate([{ $group: { _id: { type: '$type', status: '$status' }, n: { $sum: 1 } } }]),
    SeoJob.find({ status: { $in: ['queued', 'running'] } }).sort({ runAt: 1 }).limit(50).lean(),
    SeoJob.find({ status: 'failed' }).sort({ updatedAt: -1 }).limit(50).lean(),
    SeoLog.find().sort({ at: -1 }).limit(100).lean(),
  ]);
  res.json({ counts: counts.map((c) => ({ type: c._id.type, status: c._id.status, n: c.n })), active, failed, logs });
});

export const retryJob = wrap(async (req, res) => {
  if (!isId(req.params.id)) throw notFound('Job not found');
  const j = await SeoJob.findByIdAndUpdate(req.params.id, { $set: { status: 'queued', runAt: new Date(), attempts: 0, lastError: '' } }, { new: true });
  if (!j) throw notFound('Job not found');
  res.json(j);
});

/* ---------------- AI visibility, keyword ideas, trends, rank checks ---------------- */

const listOf = (v, max) => (Array.isArray(v) ? v : []).map((x) => String(x || '').trim()).filter(Boolean).slice(0, max);

/** GET /api/admin/seo/visibility — readiness checklist, engines, suggested questions and results. */
export const visibility = wrap(async (req, res) => {
  const s = await getSettings();
  const site = siteUrl();
  const [engines, suggestions, report] = await Promise.all([availableEngines(), suggestedQueries(), visibilityReport()]);
  res.json({
    site,
    checklist: [
      { key: 'public', ok: publicSite(site), label: 'Site is live on its own https domain', note: publicSite(site) ? site : `Set CLIENT_URL to the live https address (now ${site}). Search engines and AI assistants cannot reach localhost.` },
      { key: 'content', ok: true, label: 'Pages carry readable text for crawlers that do not run JavaScript (AI crawlers, link previews)' },
      { key: 'robots', ok: true, label: `robots.txt welcomes AI crawlers (${AI_CRAWLERS.length} named, e.g. GPTBot, ClaudeBot, PerplexityBot, Google-Extended)` },
      { key: 'llms', ok: true, label: '/llms.txt describes the site and its main city pages for AI assistants', href: '/llms.txt' },
      { key: 'schema', ok: true, label: 'Structured data (schema.org) on listings, location, sell and FAQ pages' },
      { key: 'sitemap', ok: true, label: 'Sitemaps list every indexable page', href: '/sitemap.xml' },
      { key: 'indexnow', ok: indexNowEnabled(s), label: 'IndexNow tells Bing (which feeds ChatGPT search and Copilot) about new listings at once', note: indexNowEnabled(s) ? '' : 'Starts working once the site is public on https.' },
      { key: 'gsc', ok: googleConnected(s), label: 'Google Search Console connected (real Google positions and clicks)', note: googleConnected(s) ? '' : 'Connect it in SEO → Settings after going live.' },
      { key: 'dataforseo', ok: dataForSeoReady(s), label: 'DataForSEO connected (Google Trends, search volumes, live Google and Bing ranks)', note: dataForSeoReady(s) ? '' : 'Optional, paid per request.' },
    ],
    engines,
    suggestions,
    ...report,
  });
});

/** POST /api/admin/seo/visibility/check { queries[], engines[] } — ask the assistants now (max 5 × 3). */
export const runVisibility = wrap(async (req, res) => {
  const queries = listOf(req.body?.queries, 5).map((q) => q.slice(0, 200));
  const engines = listOf(req.body?.engines, 3).filter((e) => ENGINES.includes(e));
  if (!queries.length || !engines.length) throw badRequest('Choose at least one question and one assistant.');
  const results = [];
  for (const q of queries) results.push(...(await Promise.all(engines.map((e) => checkVisibility(q, e)))));
  await audit(req, 'seo.ai-visibility', 'seo', null, { queries: queries.length, engines });
  res.json({ results });
});

/** POST /api/admin/seo/keyword-ideas { seed?, propertyId? } — ideas with the page meant to rank for each. */
export const keywordIdeasHandler = wrap(async (req, res) => {
  const s = await getSettings();
  const seed = cleanText(req.body?.seed, 100);
  let listing = null;
  const ideas = new Map();
  if (isId(req.body?.propertyId)) {
    const p = await Property.findById(req.body.propertyId);
    if (!p) throw notFound('Listing not found');
    listing = { id: String(p._id), title: p.title, path: propertyPath(p) };
    for (const c of propertyCandidates(propertyFacts(p))) ideas.set(norm(c.keyword), { keyword: norm(c.keyword), intent: intentOf(c.keyword), type: c.type, page: listing.path, source: 'listing' });
  }
  let place = null;
  let note = '';
  const seedText = seed || (listing ? `${listing.title}` : '');
  if (seed) {
    const r = await keywordIdeas(s, seed);
    place = r.place;
    note = r.note;
    for (const i of r.ideas) if (!ideas.has(i.keyword)) ideas.set(i.keyword, i);
  }
  if (!ideas.size) throw badRequest('Enter a seed keyword or pick a listing.');
  // Search volumes from the configured keyword provider (cached), when there is one.
  const list = [...ideas.values()];
  if (keywordProviderReady(s)) {
    try {
      const m = await keywordMetrics(s, list.map((i) => i.keyword));
      for (const i of list) {
        const row = m.metrics.get(i.keyword);
        if (row) Object.assign(i, { volume: i.volume ?? row.volume ?? null, difficulty: i.difficulty ?? row.difficulty ?? null, competition: row.competition || '' });
      }
      if (m.note) note = note || m.note;
    } catch (err) {
      note = note || err.message;
    }
  }
  res.json({ seed: seedText, place, listing, ideas: list, trendsUrl: trendsUrl(list.slice(0, 5).map((i) => i.keyword)), note });
});

/** POST /api/admin/seo/trends { keywords[] } — Google Trends for up to 5 keywords. */
export const trendsHandler = wrap(async (req, res) => {
  const keywords = listOf(req.body?.keywords, 5);
  if (!keywords.length) throw badRequest('Pick up to 5 keywords.');
  try {
    res.json(await trends(await getSettings(), keywords));
  } catch (err) {
    throw badRequest(err.message);
  }
});

/** POST /api/admin/seo/rank-check { keywords[], engines[] } — live Google / Bing positions (max 10 keywords). */
export const runRankCheck = wrap(async (req, res) => {
  const s = await getSettings();
  if (!dataForSeoReady(s)) throw badRequest('Live rank checks use DataForSEO: add its login in SEO → Settings. Search Console positions are shown without it.');
  const keywords = listOf(req.body?.keywords, 10);
  const engines = listOf(req.body?.engines, 2).filter((e) => ['google', 'bing'].includes(e));
  if (!keywords.length || !engines.length) throw badRequest('Choose keywords and at least one search engine.');
  const results = [];
  for (const k of keywords) for (const e of engines) results.push(await rankCheck(s, k, e));
  await audit(req, 'seo.rank-check', 'seo', null, { keywords: keywords.length, engines });
  res.json({ results });
});

/** GET /api/admin/seo/ranks — tracked keywords with Search Console positions and the latest live checks. */
export const ranks = wrap(async (req, res) => {
  const s = await getSettings();
  const [tracked, live] = await Promise.all([
    SeoKeyword.find({ $or: [{ targeted: true }, { type: 'primary' }, { origin: 'gsc' }] }).sort({ impressions: -1, updatedAt: -1 }).limit(300).lean(),
    rankReport(),
  ]);
  const metas = await SeoMeta.find({ key: { $in: [...new Set(tracked.map((k) => k.metaKey))] } }).select('key path title').lean();
  const pathOf = new Map(metas.map((m) => [m.key, m.path]));
  const byKeyword = new Map();
  for (const k of tracked) {
    const e = byKeyword.get(k.keyword) || { keyword: k.keyword, pages: [], gscPosition: null, clicks: 0, impressions: 0, google: null, bing: null };
    e.pages.push(pathOf.get(k.metaKey) || k.metaKey);
    if (k.position != null && (e.gscPosition == null || k.position < e.gscPosition)) e.gscPosition = k.position;
    e.clicks += k.clicks || 0;
    e.impressions += k.impressions || 0;
    byKeyword.set(k.keyword, e);
  }
  for (const r of live) {
    const e = byKeyword.get(r.keyword) || { keyword: r.keyword, pages: [], gscPosition: null, clicks: 0, impressions: 0, google: null, bing: null };
    e[r.engine] = { position: r.latest.position, url: r.latest.url, at: r.latest.createdAt, previous: r.previous?.position ?? null, top: r.latest.top };
    byKeyword.set(r.keyword, e);
  }
  res.json({ items: [...byKeyword.values()], dataforseo: dataForSeoReady(s), gsc: googleConnected(s), host: ourHost() });
});
