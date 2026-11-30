/*
 * SEO data. Every record points at the page it belongs to through `metaKey` (the SeoMeta key):
 *   property:<listing id>     a listing page
 *   landing:<path>            a location / category page, e.g. landing:/flats-for-sale-in-noida
 *   page:<path>               a fixed page (home, /projects, …)
 * Listing facts are never copied here; they are read from Property when needed.
 */
import mongoose from 'mongoose';

const { Schema, model } = mongoose;
const Mixed = Schema.Types.Mixed;

export const SEO_KINDS = ['property', 'landing', 'page'];
export const SEO_STATUSES = ['pending', 'published', 'needs-review', 'error', 'removed'];
export const KEYWORD_TYPES = ['primary', 'secondary', 'long-tail', 'location'];
export const KEYWORD_INTENTS = ['transactional', 'commercial', 'informational', 'local'];
export const INDEX_STATES = ['unknown', 'indexed', 'not-indexed', 'excluded', 'error'];
// Fields an admin can edit; an edited field is locked against automatic regeneration.
export const EDITABLE_FIELDS = ['title', 'metaDescription', 'h1', 'description', 'intro', 'headings', 'faq', 'og', 'twitter', 'images', 'keywords', 'canonical', 'robots', 'internalLinks', 'slug'];

const issueSchema = new Schema({ code: String, severity: { type: String, enum: ['error', 'warning', 'notice'] }, message: String, field: String }, { _id: false });

/* ---------------- per-page SEO record ---------------- */

const seoMetaSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    kind: { type: String, enum: SEO_KINDS, required: true, index: true },
    refId: { type: Schema.Types.ObjectId, default: null, index: true }, // Property id for listings
    path: { type: String, required: true, index: true }, // current public path
    // Landing pages: what the page lists. { place, placeName, listingType, propertyType, bedrooms }
    landing: { type: Mixed, default: null },

    status: { type: String, enum: SEO_STATUSES, default: 'pending', index: true },
    indexable: { type: Boolean, default: false, index: true },
    robots: { type: String, default: 'index,follow' },
    noindexReason: { type: String, default: '' },

    title: { type: String, default: '' },
    metaDescription: { type: String, default: '' },
    slug: { type: String, default: '' }, // suggested slug; the live one changes only when an admin applies it
    h1: { type: String, default: '' },
    headings: [{ _id: false, level: { type: Number, enum: [2, 3] }, text: String }],
    description: { type: String, default: '' }, // SEO description (listings)
    intro: { type: String, default: '' }, // shown under the H1 on landing pages
    images: [{ _id: false, url: String, alt: String, title: String, caption: String }],
    og: { title: String, description: String, image: String },
    twitter: { card: String, title: String, description: String, image: String },
    canonical: { type: String, default: '' },
    internalLinks: [{ _id: false, path: String, anchor: String, reason: String }],
    faq: [{ _id: false, q: String, a: String }],
    jsonLd: { type: Mixed, default: null },
    keywords: {
      primary: { type: String, default: '' },
      secondary: { type: [String], default: [] },
      longTail: { type: [String], default: [] },
      location: { type: [String], default: [] },
    },

    locked: { type: [String], default: [] }, // fields an admin edited
    score: { type: Number, default: null, index: true },
    issues: { type: [issueSchema], default: [] },
    errorCount: { type: Number, default: 0, index: true },

    source: { type: String, enum: ['', 'heuristic', 'ai', 'manual', 'mixed'], default: '' },
    provider: { type: String, default: '' },
    inputHash: { type: String, default: '' },
    generatedAt: { type: Date, default: null, index: true },
    analyzedAt: { type: Date, default: null },
    publishedAt: { type: Date, default: null },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    lastError: { type: String, default: '' },

    index: {
      status: { type: String, enum: INDEX_STATES, default: 'unknown', index: true },
      coverageState: { type: String, default: '' },
      googleCanonical: { type: String, default: '' },
      checkedAt: { type: Date, default: null },
    },
    // Search Console totals for the last 28 days of synced data (from the official API).
    gsc: {
      clicks: { type: Number, default: 0 },
      impressions: { type: Number, default: 0 },
      ctr: { type: Number, default: 0 },
      position: { type: Number, default: null },
      to: { type: String, default: '' },
    },
  },
  { timestamps: true }
);
seoMetaSchema.index({ kind: 1, status: 1, updatedAt: -1 });
seoMetaSchema.index({ title: 1 });
seoMetaSchema.index({ metaDescription: 1 });
export const SeoMeta = model('SeoMeta', seoMetaSchema);

/* ---------------- keywords ---------------- */

const seoKeywordSchema = new Schema(
  {
    metaKey: { type: String, required: true, index: true },
    keyword: { type: String, required: true, lowercase: true, trim: true, maxlength: 120 },
    type: { type: String, enum: KEYWORD_TYPES, default: 'secondary' },
    intent: { type: String, enum: KEYWORD_INTENTS, default: 'transactional' },
    // generated = from listing facts, ai = suggested by the AI, gsc = a real Search Console query, manual = admin
    origin: { type: String, enum: ['generated', 'ai', 'gsc', 'manual'], default: 'generated' },
    targeted: { type: Boolean, default: false }, // admin marked as a target
    manual: { type: Boolean, default: false }, // admin added or edited: never removed automatically
    // Average Google position of this page for this query, from Search Console only.
    position: { type: Number, default: null },
    clicks: { type: Number, default: null },
    impressions: { type: Number, default: null },
    positionAt: { type: Date, default: null },
  },
  { timestamps: true }
);
seoKeywordSchema.index({ metaKey: 1, keyword: 1 }, { unique: true });
seoKeywordSchema.index({ keyword: 1 });
export const SeoKeyword = model('SeoKeyword', seoKeywordSchema);

// Keyword metrics exactly as a provider returned them. Never estimated.
const keywordMetricSchema = new Schema(
  {
    keyword: { type: String, required: true, lowercase: true, trim: true },
    country: { type: String, default: 'IN' },
    language: { type: String, default: 'en' },
    source: { type: String, enum: ['dataforseo', 'google-ads'], required: true },
    volume: { type: Number, default: null }, // average monthly searches
    competition: { type: String, default: '' }, // LOW | MEDIUM | HIGH (paid-search competition)
    competitionIndex: { type: Number, default: null }, // 0-100
    difficulty: { type: Number, default: null }, // 0-100, DataForSEO Labs only
    cpc: { type: Number, default: null }, // INR or account currency, as returned
    monthly: [{ _id: false, year: Number, month: Number, volume: Number }],
    fetchedAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: false }
);
keywordMetricSchema.index({ keyword: 1, country: 1, language: 1, source: 1 }, { unique: true });
export const KeywordMetric = model('KeywordMetric', keywordMetricSchema);

const keywordResearchSchema = new Schema(
  {
    metaKey: { type: String, required: true, index: true },
    provider: { type: String, default: 'none' },
    candidates: { type: Number, default: 0 },
    metricsRequested: { type: Number, default: 0 },
    metricsReturned: { type: Number, default: 0 },
    primary: { type: String, default: '' },
    keywords: [{ _id: false, keyword: String, type: { type: String }, intent: String, origin: String }],
    error: { type: String, default: '' },
    ms: { type: Number, default: 0 },
  },
  { timestamps: true }
);
keywordResearchSchema.index({ createdAt: -1 });
export const KeywordResearch = model('KeywordResearch', keywordResearchSchema);

/* ---------------- generation history & automation ---------------- */

const seoGenerationSchema = new Schema(
  {
    metaKey: { type: String, required: true, index: true },
    engine: { type: String, enum: ['heuristic', 'ai', 'manual', 'recommendation'], required: true },
    provider: { type: String, default: '' },
    model: { type: String, default: '' },
    reason: { type: String, default: '' },
    changed: { type: [String], default: [] },
    before: { type: Mixed, default: null },
    after: { type: Mixed, default: null },
    rejected: [{ _id: false, field: String, why: String }], // AI output that failed validation
    score: { type: Number, default: null },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);
seoGenerationSchema.index({ createdAt: -1 });
export const SeoGeneration = model('SeoGeneration', seoGenerationSchema);

export const SEO_JOB_TYPES = ['property', 'landing', 'landing-scan', 'audit', 'gsc-sync', 'ga-sync', 'inspect', 'sitemap-submit', 'recommend', 'backfill', 'indexnow'];
const seoJobSchema = new Schema(
  {
    key: { type: String, required: true, unique: true }, // one live job per type + target
    type: { type: String, enum: SEO_JOB_TYPES, required: true },
    target: { type: String, default: '' },
    reason: { type: String, default: '' },
    force: { type: Boolean, default: false },
    status: { type: String, enum: ['queued', 'running', 'done', 'failed'], default: 'queued', index: true },
    runAt: { type: Date, default: Date.now, index: true },
    rerun: { type: Boolean, default: false }, // re-triggered while running
    attempts: { type: Number, default: 0 },
    lastError: { type: String, default: '' },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
  },
  { timestamps: true }
);
seoJobSchema.index({ status: 1, runAt: 1 });
export const SeoJob = model('SeoJob', seoJobSchema);

const seoLogSchema = new Schema({
  at: { type: Date, default: Date.now },
  type: String,
  target: String,
  ok: Boolean,
  message: String,
  ms: Number,
});
seoLogSchema.index({ at: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });
seoLogSchema.index({ target: 1, at: -1 });
export const SeoLog = model('SeoLog', seoLogSchema);

/* ---------------- audit ---------------- */

const seoAuditRunSchema = new Schema(
  {
    pages: { type: Number, default: 0 },
    rendered: { type: Number, default: 0 }, // pages opened in a real browser
    renderedNote: { type: String, default: '' },
    errorCount: { type: Number, default: 0 },
    warningCount: { type: Number, default: 0 },
    noticeCount: { type: Number, default: 0 },
    ms: { type: Number, default: 0 },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);
export const SeoAuditRun = model('SeoAuditRun', seoAuditRunSchema);

const seoIssueSchema = new Schema(
  {
    metaKey: { type: String, default: '', index: true }, // '' for site-wide issues
    path: { type: String, default: '' },
    code: { type: String, required: true },
    detail: { type: String, default: '' }, // distinguishes repeats of one code on a page (e.g. a link)
    severity: { type: String, enum: ['error', 'warning', 'notice'], required: true, index: true },
    message: { type: String, default: '' },
    fix: { type: String, default: '' },
    status: { type: String, enum: ['open', 'resolved'], default: 'open', index: true },
    firstSeen: { type: Date, default: Date.now },
    lastSeen: { type: Date, default: Date.now },
    resolvedAt: { type: Date, default: null },
  },
  { timestamps: false }
);
seoIssueSchema.index({ metaKey: 1, code: 1, detail: 1 }, { unique: true });
export const SeoIssue = model('SeoIssue', seoIssueSchema);

/* ---------------- Google data (official APIs only) ---------------- */

// query '' = the page's own totals (Search Console hides some queries, so these are kept apart).
const searchConsoleRowSchema = new Schema({
  site: { type: String, required: true },
  date: { type: String, required: true }, // YYYY-MM-DD (Search Console reporting day)
  page: { type: String, required: true },
  query: { type: String, default: '' },
  clicks: Number,
  impressions: Number,
  ctr: Number,
  position: Number,
  metaKey: { type: String, default: '', index: true },
});
searchConsoleRowSchema.index({ site: 1, date: 1, page: 1, query: 1 }, { unique: true });
searchConsoleRowSchema.index({ site: 1, query: 1, date: 1 });
export const SearchConsoleRow = model('SearchConsoleRow', searchConsoleRowSchema);

const analyticsRowSchema = new Schema({
  propertyId: { type: String, required: true }, // GA4 property
  date: { type: String, required: true },
  landingPage: { type: String, required: true },
  sessions: Number,
  engagedSessions: Number,
  engagementSeconds: Number,
  users: Number,
  keyEvents: Number,
  metaKey: { type: String, default: '', index: true },
});
analyticsRowSchema.index({ propertyId: 1, date: 1, landingPage: 1 }, { unique: true });
export const AnalyticsRow = model('AnalyticsRow', analyticsRowSchema);

const urlInspectionSchema = new Schema(
  {
    url: { type: String, required: true, index: true },
    metaKey: { type: String, default: '', index: true },
    verdict: String, // PASS | NEUTRAL | FAIL | PARTIAL
    coverageState: String,
    robotsTxtState: String,
    indexingState: String,
    pageFetchState: String,
    googleCanonical: String,
    userCanonical: String,
    lastCrawlTime: Date,
    richResults: Mixed,
    error: { type: String, default: '' },
  },
  { timestamps: true }
);
urlInspectionSchema.index({ createdAt: -1 });
export const UrlInspection = model('UrlInspection', urlInspectionSchema);

// Real-user Core Web Vitals sent by visitors' browsers.
const webVitalSchema = new Schema({
  at: { type: Date, default: Date.now },
  template: String, // property | landing | search | home | other
  path: String,
  metric: { type: String, enum: ['LCP', 'CLS', 'INP', 'FCP', 'TTFB'] },
  value: Number,
  device: { type: String, enum: ['mobile', 'desktop'] },
});
webVitalSchema.index({ at: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });
webVitalSchema.index({ metric: 1, template: 1, at: -1 });
export const WebVital = model('WebVital', webVitalSchema);

// Lab and field results from the PageSpeed Insights API.
const pageSpeedRunSchema = new Schema(
  {
    url: { type: String, required: true, index: true },
    strategy: { type: String, enum: ['mobile', 'desktop'] },
    performance: Number,
    seo: Number,
    lab: Mixed, // { lcpMs, cls, tbtMs, fcpMs }
    field: Mixed, // CrUX percentiles when Google has enough traffic data
    mobileFriendly: { type: Boolean, default: null }, // Lighthouse viewport + font-size audits
    error: { type: String, default: '' },
  },
  { timestamps: true }
);
export const PageSpeedRun = model('PageSpeedRun', pageSpeedRunSchema);

/* ---------------- recommendations & redirects ---------------- */

const seoRecommendationSchema = new Schema(
  {
    metaKey: { type: String, required: true, index: true },
    path: String,
    code: { type: String, required: true },
    severity: { type: String, enum: ['high', 'medium', 'low'], default: 'medium' },
    message: String,
    evidence: Mixed, // the numbers behind it (Search Console figures, lengths, …)
    suggestion: { field: String, value: Mixed },
    source: { type: String, enum: ['rule', 'ai'], default: 'rule' },
    status: { type: String, enum: ['open', 'applied', 'dismissed'], default: 'open', index: true },
    appliedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    appliedAt: { type: Date, default: null },
  },
  { timestamps: true }
);
seoRecommendationSchema.index({ metaKey: 1, code: 1 }, { unique: true });
export const SeoRecommendation = model('SeoRecommendation', seoRecommendationSchema);

const redirectSchema = new Schema(
  {
    from: { type: String, required: true, unique: true },
    to: { type: String, required: true },
    code: { type: Number, enum: [301, 302], default: 301 },
    source: { type: String, enum: ['auto', 'admin'], default: 'admin' },
    note: { type: String, default: '' },
    hits: { type: Number, default: 0 },
    lastHitAt: { type: Date, default: null },
  },
  { timestamps: true }
);
export const Redirect = model('Redirect', redirectSchema);

/* ---------------- settings (one document) ---------------- */

const seoSettingSchema = new Schema(
  {
    key: { type: String, default: 'default', unique: true },
    autoGenerate: { type: Boolean, default: true },
    autoKeywords: { type: Boolean, default: true },
    autoAudit: { type: Boolean, default: true },
    autoSitemap: { type: Boolean, default: true },
    // IndexNow (Bing, Yandex, Seznam, Naver…): new, changed and deleted pages are announced as they happen.
    autoIndexNow: { type: Boolean, default: true },
    indexNowKey: { type: String, default: '' }, // public by design: served at /indexnow-key.txt
    indexNowPending: { type: [String], default: [] }, // paths waiting for the next batch
    lastIndexNowAt: { type: Date, default: null },
    lastIndexNowCount: { type: Number, default: 0 },
    lastIndexNowError: { type: String, default: '' },
    aiProvider: { type: String, enum: ['auto', 'anthropic', 'openai', 'gemini', 'none'], default: 'auto' },
    aiModel: { type: String, default: '' },
    keywordProvider: { type: String, enum: ['none', 'dataforseo', 'google-ads'], default: 'none' },
    language: { type: String, default: 'en' },
    country: { type: String, default: 'IN' },
    targetLocation: { type: String, default: '' },
    minQualityScore: { type: Number, default: 70, min: 0, max: 100 },
    minListingsForIndex: { type: Number, default: 3, min: 1, max: 100 },
    countDemoListings: { type: Boolean, default: false }, // staging only: demo listings make pages indexable
    publishMode: { type: String, enum: ['auto-if-valid', 'approval'], default: 'auto-if-valid' },
    regenerateDays: { type: Number, default: 30, min: 0, max: 365 },
    keywordDailyLimit: { type: Number, default: 500, min: 0 },
    inspectDailyLimit: { type: Number, default: 200, min: 0, max: 2000 },
    robotsExtra: { type: String, default: '', maxlength: 4000 },
    ga4MeasurementId: { type: String, default: '' }, // public tag id (G-XXXX)
    // Encrypted at rest (see services/seo/crypto.js); never sent to the browser.
    secrets: { type: Map, of: String, default: {} },
    google: {
      email: { type: String, default: '' },
      scopes: { type: [String], default: [] },
      connectedAt: { type: Date, default: null },
      gscSite: { type: String, default: '' },
      ga4PropertyId: { type: String, default: '' },
      lastGscSyncAt: { type: Date, default: null },
      lastGaSyncAt: { type: Date, default: null },
      lastSitemapSubmitAt: { type: Date, default: null },
      lastError: { type: String, default: '' },
    },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);
export const SeoSetting = model('SeoSetting', seoSettingSchema);

/* ---------------- rank tracking & AI visibility ---------------- */

// One live search-results check: where this site ranked for a keyword on Google or Bing.
const rankCheckSchema = new Schema(
  {
    keyword: { type: String, required: true, lowercase: true, trim: true },
    engine: { type: String, enum: ['google', 'bing'], required: true },
    position: { type: Number, default: null }, // null = not in the results checked
    url: { type: String, default: '' }, // our page that ranked
    depth: { type: Number, default: 100 },
    top: [{ _id: false, rank: Number, domain: String, url: String, title: String }],
    error: { type: String, default: '' },
  },
  { timestamps: true }
);
rankCheckSchema.index({ keyword: 1, engine: 1, createdAt: -1 });
export const RankCheck = model('RankCheck', rankCheckSchema);

// One question put to an AI assistant with web search, and whether its answer used this site.
const aiVisibilitySchema = new Schema(
  {
    query: { type: String, required: true, trim: true, maxlength: 200 },
    engine: { type: String, enum: ['gemini', 'claude', 'chatgpt'], required: true },
    model: { type: String, default: '' },
    mentioned: { type: Boolean, default: false }, // brand or domain named in the answer
    cited: { type: Boolean, default: false }, // one of our pages among the sources
    citedRank: { type: Number, default: null }, // 1 = first source
    sources: [{ _id: false, domain: String, title: String, url: String }],
    answer: { type: String, default: '' }, // excerpt
    error: { type: String, default: '' },
  },
  { timestamps: true }
);
aiVisibilitySchema.index({ query: 1, engine: 1, createdAt: -1 });
export const AiVisibilityCheck = model('AiVisibilityCheck', aiVisibilitySchema);
