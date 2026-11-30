/*
 * SEO automation: a small job queue in MongoDB, worked one job at a time in the background so
 * listing saves stay fast.
 *
 *   listing created / updated / moved / photos changed / published / removed
 *     → onListingSaved / onListingRemoved
 *     → 301 from the old address when it moved, sitemap cache cleared
 *     → job "property:<id>": research keywords → generate → validate → duplicate check → save
 *     → job "landing-scan": location / category pages re-counted, created or set to noindex
 *
 * One live job per type + target (the unique `key`), so repeated saves never pile up duplicates.
 * Failures retry after 1, 10 and 60 minutes, then stay "failed" with the error. Jobs left
 * "running" by a crash are picked up again after 10 minutes. Every run is logged (SeoLog, 90 days).
 *
 * Scheduled (every SEO_SCHEDULE_MS, default 10 minutes): missing SEO backfill, regeneration after
 * settings.regenerateDays, daily audit, Search Console / GA4 sync, URL inspection, sitemap submit.
 */
import Property from '../../models/Property.js';
import { SearchConsoleRow, SeoAuditRun, SeoJob, SeoLog, SeoMeta, UrlInspection, AnalyticsRow } from '../../models/seo.js';
import { propertyPath } from '../../utils/slug.js';
import { clearSitemapCache } from '../../routes/seo.js';
import { flushIndexNow, noteForIndexNow } from './indexnow.js';
import { ensureLandingMeta, ensurePropertyMeta, generateForLanding, generateForProperty } from './generate.js';
import { qualifyingLandings } from './landing.js';
import { runAudit } from './audit.js';
import { refreshRecommendations } from './recommend.js';
import { googleConnected, inspectUrl, submitSitemap, syncAnalytics, syncSearchConsole } from './google.js';
import { addRedirect } from './render.js';
import { getSettings, siteUrl } from './settings.js';

const BACKOFF_MS = [60e3, 10 * 60e3, 60 * 60e3];
const DAY = 86400e3;
let sitemapDirty = false;

/** Queue (or re-queue) a job. Returns the job. */
export async function queueSeoJob(type, target = '', { reason = '', delayMs = 0, force = false } = {}) {
  const key = `${type}:${target}`;
  const runAt = new Date(Date.now() + delayMs);
  const cur = await SeoJob.findOne({ key });
  if (cur?.status === 'running') {
    cur.rerun = true;
    cur.force = cur.force || force;
    await cur.save();
    return cur;
  }
  if (cur?.status === 'queued') {
    cur.runAt = cur.runAt < runAt ? cur.runAt : runAt;
    cur.force = cur.force || force;
    cur.reason = reason || cur.reason;
    await cur.save();
    return cur;
  }
  try {
    return await SeoJob.findOneAndUpdate({ key }, { $set: { type, target, reason, force, status: 'queued', runAt, attempts: 0, lastError: '', rerun: false } }, { upsert: true, new: true });
  } catch {
    return SeoJob.findOne({ key }); // queued at the same moment elsewhere
  }
}

async function inspectBatch(settings) {
  if (!googleConnected(settings) || !settings.google.gscSite) return 'not connected';
  const since = new Date();
  since.setHours(0, 0, 0, 0);
  const left = settings.inspectDailyLimit - (await UrlInspection.countDocuments({ createdAt: { $gte: since } }));
  if (left <= 0) return 'daily inspection limit reached';
  const stale = new Date(Date.now() - 7 * DAY);
  const pages = await SeoMeta.find({ indexable: true, status: 'published', $or: [{ 'index.checkedAt': null }, { 'index.checkedAt': { $lt: stale } }] })
    .sort({ 'gsc.impressions': -1, updatedAt: -1 })
    .limit(Math.min(left, 100))
    .select('key path')
    .lean();
  let done = 0;
  for (const p of pages) {
    try {
      await inspectUrl(`${siteUrl()}${p.path}`, p.key);
      done += 1;
    } catch (err) {
      if (/quota|rate/i.test(err.message)) break;
    }
  }
  return `inspected ${done}`;
}

/** Queue public paths for IndexNow; one batch goes out a minute after the last change. */
export async function announce(paths) {
  try {
    if (await noteForIndexNow(paths)) await queueSeoJob('indexnow', '', { reason: 'pages changed', delayMs: Number(process.env.INDEXNOW_DELAY_MS ?? 60000) });
  } catch (err) {
    console.warn(`[seo] IndexNow: ${err.message}`);
  }
}

const HANDLERS = {
  async property(job, s) {
    const r = await generateForProperty(job.target, { settings: s, force: job.force, again: job.reason === 'scheduled', research: s.autoKeywords, reason: job.reason });
    if (r.gone) return 'listing deleted';
    return r.skipped ? `skipped (${r.skipped})` : `score ${r.meta.score}, ${r.meta.status}${r.changed.length ? `, changed ${r.changed.join(', ')}` : ''}${r.rejected?.length ? `, AI fields rejected: ${r.rejected.map((x) => x.field).join(', ')}` : ''}`;
  },
  async landing(job, s) {
    const r = await generateForLanding(job.target, { settings: s, force: job.force, again: job.reason === 'scheduled', research: s.autoKeywords, reason: job.reason });
    if (r.meta?.indexable && r.changed?.length) await announce([r.meta.path]);
    return r.gone ? 'page no longer exists' : r.skipped ? `skipped (${r.skipped})` : `score ${r.meta.score}, ${r.meta.indexable ? 'indexable' : `noindex: ${r.meta.noindexReason}`}`;
  },
  async 'landing-scan'(job, s) {
    const wanted = await qualifyingLandings(s);
    const known = await SeoMeta.find({ kind: 'landing', status: { $ne: 'removed' } }).select('path landing indexable').lean();
    const byPath = new Map(known.map((k) => [k.path, k]));
    let queued = 0;
    for (const w of wanted) {
      const k = byPath.get(`/${w.slug}`);
      if (!k) await ensureLandingMeta(w.slug);
      if (!k || k.landing?.real !== w.count || !k.indexable) {
        await queueSeoJob('landing', w.slug, { reason: job.reason || 'listings changed' });
        queued += 1;
      }
    }
    const wantedSet = new Set(wanted.map((w) => `/${w.slug}`));
    for (const k of known) {
      if (!wantedSet.has(k.path) && (k.indexable || k.landing?.real)) {
        await queueSeoJob('landing', k.path.slice(1), { reason: 'fewer listings' });
        queued += 1;
      }
    }
    clearSitemapCache();
    return `${wanted.length} qualifying pages, ${queued} queued`;
  },
  async backfill(job, s) {
    const have = new Set((await SeoMeta.find({ kind: 'property' }).select('refId').lean()).map((m) => String(m.refId)));
    const all = await Property.find({}).select('_id slug placeSlug').lean();
    for (const p of all) if (!have.has(String(p._id))) await ensurePropertyMeta(p);
    if (!s.autoGenerate) return 'records created; generation is off';
    const todo = await SeoMeta.find({ kind: 'property', generatedAt: null, status: { $ne: 'removed' } }).select('refId').limit(200).lean();
    for (const m of todo) await queueSeoJob('property', String(m.refId), { reason: 'backfill' });
    return `${todo.length} listings queued`;
  },
  async audit() {
    const run = await runAudit();
    return `${run.errorCount} errors, ${run.warningCount} warnings, ${run.noticeCount} notices on ${run.pages} pages${run.renderedNote ? ` (${run.renderedNote})` : `, ${run.rendered} rendered`}`;
  },
  async 'gsc-sync'(job, s) {
    const first = !(await SearchConsoleRow.exists({ site: s.google.gscSite }));
    const r = await syncSearchConsole({ days: first ? 180 : 10 });
    await queueSeoJob('recommend', '', { reason: 'after Search Console sync' });
    return `${r.rows} rows ${r.from}..${r.to}`;
  },
  async 'ga-sync'(job, s) {
    const first = !(await AnalyticsRow.exists({ propertyId: s.google.ga4PropertyId }));
    const r = await syncAnalytics({ days: first ? 180 : 10 });
    return `${r.rows} rows`;
  },
  async inspect(job, s) {
    return inspectBatch(s);
  },
  async 'sitemap-submit'() {
    const r = await submitSitemap();
    sitemapDirty = false;
    return `submitted ${r.submitted}`;
  },
  async indexnow() {
    const r = await flushIndexNow();
    return r.note || `sent ${r.sent} URLs`;
  },
  async recommend() {
    const r = await refreshRecommendations();
    return `${r.recommendations} recommendations on ${r.pages} pages`;
  },
};

async function finish(job, ok, message, started) {
  await SeoLog.create({ type: job.type, target: job.target, ok, message: String(message).slice(0, 500), ms: Date.now() - started });
  const fresh = await SeoJob.findById(job._id);
  if (!fresh) return;
  if (ok) {
    fresh.status = fresh.rerun ? 'queued' : 'done';
    fresh.runAt = new Date();
    fresh.attempts = 0;
    fresh.lastError = '';
  } else {
    fresh.attempts += 1;
    fresh.lastError = String(message).slice(0, 500);
    const wait = BACKOFF_MS[fresh.attempts - 1];
    fresh.status = wait ? 'queued' : 'failed';
    fresh.runAt = new Date(Date.now() + (wait || 0));
  }
  fresh.rerun = false;
  fresh.finishedAt = new Date();
  await fresh.save();
}

/** Claim and run the next due job. Returns true when one ran. */
export async function runNextJob() {
  const job = await SeoJob.findOneAndUpdate({ status: 'queued', runAt: { $lte: new Date() } }, { $set: { status: 'running', startedAt: new Date() } }, { sort: { runAt: 1 }, new: true });
  if (!job) return false;
  const started = Date.now();
  try {
    const s = await getSettings({ fresh: true });
    const message = await HANDLERS[job.type](job, s);
    await finish(job, true, message || 'ok', started);
  } catch (err) {
    console.warn(`[seo] ${job.type} ${job.target} failed: ${err.message}`);
    await finish(job, false, err.message, started);
  }
  return true;
}

/** Run every due job now (tests and the admin "run queue" button). */
export async function drainSeoQueue({ max = 500 } = {}) {
  let n = 0;
  while (n < max && (await runNextJob())) n += 1;
  return n;
}

/* ---------------- hooks for listing changes ---------------- */

/** After a listing is created or saved. `oldPath` is its address before the change. */
export async function onListingSaved(property, { oldPath = '', reason = 'listing updated' } = {}) {
  try {
    const path = propertyPath(property);
    if (oldPath && oldPath !== path && !oldPath.startsWith('/property/')) await addRedirect(oldPath, path, { source: 'auto', note: 'Listing moved' });
    await ensurePropertyMeta(property);
    const s = await getSettings();
    if (s.autoGenerate) await queueSeoJob('property', String(property._id), { reason, delayMs: Number(process.env.SEO_EDIT_DELAY_MS ?? 2000) });
    clearSitemapCache();
    sitemapDirty = true;
    // New, changed, paused or sold: the engines should look again (demo listings are never public pages).
    if (!property.isDemo || s.countDemoListings) await announce([path, oldPath].filter((p) => p && !p.startsWith('/property/')));
    await queueSeoJob('landing-scan', '', { reason: 'listings changed', delayMs: Number(process.env.SEO_SCAN_DELAY_MS ?? 30000) });
  } catch (err) {
    console.warn(`[seo] could not queue SEO for listing ${property?._id}: ${err.message}`);
  }
}

/** After a listing is deleted: its address answers 410 Gone and leaves the sitemap. */
export async function onListingRemoved(property) {
  try {
    await SeoMeta.updateOne({ key: `property:${property._id}` }, { $set: { status: 'removed', indexable: false, robots: 'noindex,follow', noindexReason: 'Listing deleted', path: propertyPath(property) } });
    clearSitemapCache();
    sitemapDirty = true;
    if (!property.isDemo) await announce([propertyPath(property)]); // now answers 410 Gone
    await queueSeoJob('landing-scan', '', { reason: 'listing removed', delayMs: Number(process.env.SEO_SCAN_DELAY_MS ?? 30000) });
  } catch (err) {
    console.warn(`[seo] could not update SEO for deleted listing ${property?._id}: ${err.message}`);
  }
}

/* ---------------- schedule ---------------- */

async function lastLog(type) {
  const l = await SeoLog.findOne({ type, ok: true }).sort({ at: -1 }).select('at').lean();
  return l ? l.at.getTime() : 0;
}

export async function scheduleTick() {
  const s = await getSettings({ fresh: true });
  const now = Date.now();
  if (now - (await lastLog('backfill')) > 3600e3) await queueSeoJob('backfill', '', { reason: 'scheduled' });
  if (s.autoGenerate && s.regenerateDays > 0) {
    const due = await SeoMeta.find({ kind: { $in: ['property', 'landing'] }, status: { $in: ['published', 'needs-review'] }, generatedAt: { $lt: new Date(now - s.regenerateDays * DAY) } }).select('kind refId path').limit(100).lean();
    for (const m of due) await queueSeoJob(m.kind, m.kind === 'property' ? String(m.refId) : m.path.slice(1), { reason: 'scheduled' });
  }
  if (now - (await lastLog('landing-scan')) > DAY) await queueSeoJob('landing-scan', '', { reason: 'daily' });
  if (s.autoAudit) {
    const last = await SeoAuditRun.findOne().sort({ createdAt: -1 }).select('createdAt').lean();
    if (!last || now - last.createdAt.getTime() > DAY) await queueSeoJob('audit', '', { reason: 'daily' });
  }
  if (googleConnected(s)) {
    if (s.google.gscSite && now - (s.google.lastGscSyncAt?.getTime() || 0) > DAY) await queueSeoJob('gsc-sync', '', { reason: 'daily' });
    if (s.google.ga4PropertyId && now - (s.google.lastGaSyncAt?.getTime() || 0) > DAY) await queueSeoJob('ga-sync', '', { reason: 'daily' });
    if (s.google.gscSite && now - (await lastLog('inspect')) > DAY) await queueSeoJob('inspect', '', { reason: 'daily' });
    if (s.autoSitemap && s.google.gscSite && (sitemapDirty || !s.google.lastSitemapSubmitAt) && now - (s.google.lastSitemapSubmitAt?.getTime() || 0) > DAY) {
      await queueSeoJob('sitemap-submit', '', { reason: 'sitemap changed' });
    }
  }
}

let timers = [];
let busy = false;

export function startSeoAutomation() {
  if (process.env.SEO_AUTOMATION === 'off' || timers.length) return;
  // Jobs left running by a crash or restart (only this process works the queue).
  SeoJob.updateMany({ status: 'running' }, { $set: { status: 'queued', runAt: new Date() } }).catch(() => {});
  const work = async () => {
    if (busy) return;
    busy = true;
    try {
      for (let i = 0; i < 20 && (await runNextJob()); i += 1);
    } catch (err) {
      console.warn(`[seo] queue error: ${err.message}`);
    } finally {
      busy = false;
    }
  };
  timers.push(setInterval(work, Number(process.env.SEO_TICK_MS) || 3000));
  const schedule = () => scheduleTick().catch((err) => console.warn(`[seo] schedule error: ${err.message}`));
  timers.push(setInterval(schedule, Number(process.env.SEO_SCHEDULE_MS) || 10 * 60e3));
  setTimeout(schedule, 15000);
  for (const t of timers) t.unref?.();
}

export function stopSeoAutomation() {
  for (const t of timers) clearInterval(t);
  timers = [];
}
