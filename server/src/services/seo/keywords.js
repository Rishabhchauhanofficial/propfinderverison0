/*
 * Keyword research for a listing or a location/category page.
 *
 * 1. Candidates are built from the page's own facts (type, BHK, locality, city, budget, status…),
 *    optionally widened by the AI, and joined with real Search Console queries for the page.
 * 2. Search volume, competition and difficulty come only from a keyword data provider:
 *      DataForSEO (Google Ads search volume + DataForSEO Labs keyword difficulty), or
 *      Google Ads Keyword Planner (generateKeywordHistoricalMetrics; no difficulty).
 *    Without a provider the metrics stay empty. Nothing is estimated.
 * 3. The primary keyword is the specific candidate with the most searches when metrics exist,
 *    otherwise the most specific one; an admin's targeted primary keyword always wins.
 * Metrics are cached (KEYWORD_CACHE_DAYS, default 30) and capped per day (settings.keywordDailyLimit).
 */
import { KeywordMetric, KeywordResearch, SeoKeyword } from '../../models/seo.js';
import { RESIDENTIAL, TYPE_WORDS } from './facts.js';
import { secret } from './settings.js';
import { aiConfig, aiJson } from './ai.js';
import { asData, UNTRUSTED_RULE } from '../llmService.js';
import { googleAccessToken, googleFetch } from './google.js';

const CACHE_DAYS = Number(process.env.KEYWORD_CACHE_DAYS) || 30;
const MIN_GAP_MS = Number(process.env.KEYWORD_MIN_GAP_MS ?? 1500);
const LOCATION_CODES = { IN: 2356 }; // DataForSEO / Google Ads geo target for India
const LANGUAGE_IDS = { en: 1000, hi: 1023 }; // Google Ads language constants

export const norm = (k) => String(k || '').toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').replace(/\s+/g, ' ').trim();
const place = (s) => norm(s);

/** Search intent from the words used. */
export function intentOf(keyword) {
  const k = norm(keyword);
  if (/\b(how|what|why|guide|tips|rules|stamp duty|registry|meaning|is it)\b/.test(k)) return 'informational';
  if (/\b(best|top|vs|compare|review|reviews|rates? trend)\b/.test(k)) return 'commercial';
  if (/\b(buy|sale|purchase|rent|rental|lease|price|prices|cost|under|budget|resale|ready to move)\b/.test(k)) return 'transactional';
  if (/\b(in|near|nearby|around)\b/.test(k)) return 'local';
  return 'commercial';
}

function budgetPhrase(price, rent) {
  const steps = rent
    ? [10000, 15000, 20000, 25000, 30000, 40000, 50000, 75000, 100000, 150000, 200000]
    : [2e6, 3e6, 4e6, 5e6, 6e6, 7.5e6, 1e7, 1.25e7, 1.5e7, 2e7, 2.5e7, 3e7, 4e7, 5e7, 7.5e7, 1e8, 1.5e8, 2e8];
  const cap = steps.find((s) => s >= price);
  if (!cap) return '';
  if (rent) return `under ${cap.toLocaleString('en-IN')}`;
  return cap >= 1e7 ? `under ${Number((cap / 1e7).toFixed(2))} crore` : `under ${cap / 1e5} lakh`;
}

/** Candidate keywords for a listing, most specific first within each type. */
export function propertyCandidates(f) {
  const tw = f.typeWords || TYPE_WORDS[f.propertyType] || { one: 'property', many: 'properties', alt: 'property', alts: 'properties' };
  const loc = place(f.locality);
  const city = place(f.city);
  const where = loc && city && !loc.includes(city) ? `${loc} ${city}` : loc || city;
  const bhk = f.bhk ? `${f.bhk.toLowerCase()} ` : '';
  const rent = f.listingType === 'rent';
  const act = rent ? 'for rent' : 'for sale';
  const out = [];
  const add = (keyword, type) => out.push({ keyword: norm(keyword), type });

  // primary options (one is chosen)
  add(`${bhk}${tw.one} ${act} in ${where}`, 'primary');
  add(`${bhk}${tw.one} in ${where}`, 'primary');
  if (tw.alt !== tw.one) add(`${bhk}${tw.alt} ${act} in ${where}`, 'primary');

  add(`${bhk}${tw.alt} ${act} in ${city}`, 'secondary');
  add(`${tw.many} ${act} in ${loc}`, 'secondary');
  add(`${rent ? 'rent' : 'buy'} ${tw.one} in ${where}`, 'secondary');
  if (bhk) add(`${bhk}${tw.many} in ${city}`, 'secondary');
  add(`${tw.alts} in ${where}`, 'secondary');

  if (f.constructionStatus === 'ready' && !rent) add(`ready to move ${tw.many} in ${loc}`, 'long-tail');
  if (f.constructionStatus === 'under-construction') add(`under construction ${tw.many} in ${loc}`, 'long-tail');
  if (['furnished', 'semi-furnished'].includes(f.furnishing)) add(`${f.furnishing.replace('-', ' ')} ${bhk}${tw.one} ${act} in ${loc}`, 'long-tail');
  const budget = budgetPhrase(f.price, rent);
  if (budget) add(`${bhk}${tw.one} ${act} ${budget} in ${city}`, 'long-tail');
  if (f.projectName) add(`${f.projectName} ${loc}`, 'long-tail');
  if (f.developerName) add(`${f.developerName} ${tw.many} in ${city}`, 'long-tail');
  if (f.rera?.status === 'verified') add(`rera approved ${tw.many} in ${city}`, 'long-tail');
  if (!rent && f.areaSqft && RESIDENTIAL.includes(f.propertyType)) add(`${f.areaSqft} sq ft ${bhk}${tw.one} in ${loc}`, 'long-tail');
  if (Number.isFinite(f.nearby?.metro) && f.nearby.metro <= 2) add(`${bhk}${tw.one} near metro in ${loc}`, 'long-tail');

  add(`property in ${where}`, 'location');
  add(`${bhk}property near ${where}`, 'location');
  add(`real estate in ${city}`, 'location');
  if (!rent) add(`${loc} ${city} property rates`, 'location');
  else add(`${tw.one} on rent in ${loc}`, 'location');

  const seen = new Set();
  return out.filter((c) => c.keyword && c.keyword.split(' ').length >= 2 && !seen.has(c.keyword) && seen.add(c.keyword));
}

/** Candidates for a location / category page. landing: { placeName, cityName, listingType, propertyType, bedrooms } */
export function landingCandidates(l) {
  const tw = TYPE_WORDS[l.propertyType] || { one: 'property', many: 'property', alt: 'property', alts: 'properties' };
  const what = l.propertyType ? tw.many : 'property';
  const bhk = l.bedrooms ? `${l.bedrooms} bhk ` : '';
  const rent = l.listingType === 'rent';
  const act = rent ? 'for rent' : 'for sale';
  const where = place(l.placeName) + (l.cityName && !place(l.placeName).includes(place(l.cityName)) ? ` ${place(l.cityName)}` : '');
  const out = [];
  const add = (keyword, type) => out.push({ keyword: norm(keyword), type });
  add(`${bhk}${what} ${act} in ${where}`, 'primary');
  add(`${bhk}${what} in ${where}`, 'secondary');
  add(`${rent ? 'rent' : 'buy'} ${bhk}${l.propertyType ? tw.one : 'property'} in ${where}`, 'secondary');
  if (l.propertyType) add(`${bhk}${tw.alts} ${act} in ${where}`, 'secondary');
  if (!rent) add(`${l.propertyType ? tw.one : 'property'} price in ${where}`, 'long-tail');
  if (!rent && l.hasReady) add(`ready to move ${bhk}${l.propertyType ? tw.many : 'flats'} in ${where}`, 'long-tail');
  if (l.hasNewProjects) add(`new projects in ${where}`, 'long-tail');
  if (rent) add(`${bhk}${l.propertyType ? tw.one : 'house'} on rent in ${where}`, 'long-tail');
  add(`real estate in ${where}`, 'location');
  const seen = new Set();
  return out.filter((c) => c.keyword && !seen.has(c.keyword) && seen.add(c.keyword));
}

/* ---------------- providers ---------------- */

let lastCall = 0;
async function paced() {
  const wait = lastCall + MIN_GAP_MS - Date.now();
  lastCall = Date.now() + Math.max(0, wait);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

async function dataForSeo(settings, keywords) {
  const login = secret(settings, 'dataforseoLogin');
  const password = secret(settings, 'dataforseoPassword');
  if (!login || !password) throw new Error('DataForSEO login and password are not set');
  const base = process.env.DATAFORSEO_BASE_URL || 'https://api.dataforseo.com';
  const auth = `Basic ${Buffer.from(`${login}:${password}`).toString('base64')}`;
  const body = JSON.stringify([{ keywords, location_code: LOCATION_CODES[settings.country] || 2356, language_code: settings.language || 'en' }]);
  const call = async (path) => {
    await paced();
    const res = await fetch(`${base}${path}`, { method: 'POST', headers: { Authorization: auth, 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(60000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.status_code !== 20000) throw new Error(`DataForSEO ${res.status} ${data.status_message || ''}`.trim());
    const task = data.tasks?.[0];
    if (!task || task.status_code !== 20000) throw new Error(`DataForSEO task: ${task?.status_message || 'no task'}`);
    return task.result || [];
  };
  const volumes = await call('/v3/keywords_data/google_ads/search_volume/live');
  const out = new Map();
  for (const r of volumes) {
    out.set(norm(r.keyword), {
      volume: Number.isFinite(r.search_volume) ? r.search_volume : null,
      competition: typeof r.competition === 'string' ? r.competition.toUpperCase() : '',
      competitionIndex: Number.isFinite(r.competition_index) ? r.competition_index : null,
      cpc: Number.isFinite(r.cpc) ? r.cpc : null,
      monthly: (r.monthly_searches || []).map((m) => ({ year: m.year, month: m.month, volume: m.search_volume })).slice(0, 12),
    });
  }
  try {
    const kd = await call('/v3/dataforseo_labs/google/bulk_keyword_difficulty/live');
    for (const item of kd[0]?.items || []) {
      const row = out.get(norm(item.keyword)) || {};
      row.difficulty = Number.isFinite(item.keyword_difficulty) ? item.keyword_difficulty : null;
      out.set(norm(item.keyword), row);
    }
  } catch (err) {
    console.warn(`[seo] keyword difficulty unavailable: ${err.message}`);
  }
  return out;
}

const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];

async function googleAds(settings, keywords) {
  const developerToken = secret(settings, 'googleAdsDeveloperToken');
  const customerId = secret(settings, 'googleAdsCustomerId').replace(/\D/g, '');
  if (!developerToken || !customerId) throw new Error('Google Ads developer token and customer ID are not set');
  const token = await googleAccessToken(settings);
  const loginCustomer = secret(settings, 'googleAdsLoginCustomerId').replace(/\D/g, '');
  const version = process.env.GOOGLE_ADS_API_VERSION || 'v21';
  await paced();
  const res = await googleFetch(`https://googleads.googleapis.com/${version}/customers/${customerId}:generateKeywordHistoricalMetrics`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'developer-token': developerToken,
      ...(loginCustomer ? { 'login-customer-id': loginCustomer } : {}),
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      keywords,
      geoTargetConstants: [`geoTargetConstants/${LOCATION_CODES[settings.country] || 2356}`],
      language: `languageConstants/${LANGUAGE_IDS[settings.language] || 1000}`,
      keywordPlanNetwork: 'GOOGLE_SEARCH',
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Google Ads ${res.status}: ${data.error?.message || 'request failed'}`);
  const out = new Map();
  for (const r of data.results || []) {
    const m = r.keywordMetrics || {};
    out.set(norm(r.text), {
      volume: m.avgMonthlySearches !== undefined ? Number(m.avgMonthlySearches) : null,
      competition: m.competition && m.competition !== 'UNSPECIFIED' && m.competition !== 'UNKNOWN' ? m.competition : '',
      competitionIndex: m.competitionIndex !== undefined ? Number(m.competitionIndex) : null,
      cpc: m.highTopOfPageBidMicros ? Number(m.highTopOfPageBidMicros) / 1e6 : null,
      difficulty: null, // Keyword Planner has no difficulty score
      monthly: (m.monthlySearchVolumes || []).map((v) => ({ year: Number(v.year), month: MONTHS.indexOf(v.month) + 1, volume: Number(v.monthlySearches) })).slice(-12),
    });
  }
  return out;
}

export const keywordProviderReady = (settings) => {
  if (settings.keywordProvider === 'dataforseo') return Boolean(secret(settings, 'dataforseoLogin') && secret(settings, 'dataforseoPassword'));
  if (settings.keywordProvider === 'google-ads') return Boolean(secret(settings, 'googleAdsDeveloperToken') && secret(settings, 'googleAdsCustomerId') && secret(settings, 'googleRefreshToken'));
  return false;
};

async function usedToday() {
  const since = new Date();
  since.setHours(0, 0, 0, 0);
  const [r] = await KeywordResearch.aggregate([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: null, n: { $sum: '$metricsRequested' } } }]);
  return r?.n || 0;
}

/**
 * Metrics for keywords: cached rows first, then the provider for the rest (within today's budget).
 * Returns { metrics: Map(keyword → KeywordMetric), requested, returned, note }.
 */
export async function keywordMetrics(settings, keywords, { refresh = false } = {}) {
  const source = settings.keywordProvider;
  const list = [...new Set(keywords.map(norm).filter(Boolean))];
  const metrics = new Map();
  if (source === 'none' || !list.length) return { metrics, requested: 0, returned: 0, note: source === 'none' ? 'No keyword data provider configured' : '' };

  const fresh = new Date(Date.now() - CACHE_DAYS * 86400000);
  const cached = await KeywordMetric.find({ keyword: { $in: list }, country: settings.country, language: settings.language, source }).lean();
  for (const c of cached) if (!refresh && c.fetchedAt >= fresh) metrics.set(c.keyword, c);
  let missing = list.filter((k) => !metrics.has(k));
  if (!missing.length) return { metrics, requested: 0, returned: 0, note: '' };
  if (!keywordProviderReady(settings)) return { metrics, requested: 0, returned: 0, note: `${source} credentials are not set` };

  const left = settings.keywordDailyLimit - (await usedToday());
  if (left <= 0) return { metrics, requested: 0, returned: 0, note: 'Daily keyword lookup limit reached' };
  missing = missing.slice(0, Math.min(left, 1000));

  const got = source === 'dataforseo' ? await dataForSeo(settings, missing) : await googleAds(settings, missing);
  const ops = [];
  for (const k of missing) {
    const m = got.get(k);
    if (!m) continue;
    const row = { keyword: k, country: settings.country, language: settings.language, source, ...m, fetchedAt: new Date() };
    metrics.set(k, row);
    ops.push({ updateOne: { filter: { keyword: k, country: row.country, language: row.language, source }, update: { $set: row }, upsert: true } });
  }
  if (ops.length) await KeywordMetric.bulkWrite(ops, { ordered: false });
  return { metrics, requested: missing.length, returned: ops.length, note: '' };
}

/** AI ideas: real-estate searches built only from the given facts. Dropped when they add new places or numbers. */
async function aiIdeas(settings, facts, existing) {
  if (!aiConfig(settings)) return [];
  try {
    const { data } = await aiJson(
      settings,
      `You suggest Google search queries Indian home buyers and tenants type, for one property page. Use only the places, property type, size and features in the facts. Do not add other localities, landmarks, numbers or claims. ${UNTRUSTED_RULE} Respond with JSON only.`,
      `Return {"keywords": [up to 10 lowercase search queries]} that are not already in this list: ${JSON.stringify(existing)}.\n${asData('facts', facts)}`,
      { maxTokens: 600 }
    );
    const places = [facts.locality, facts.city, facts.placeName, facts.cityName, facts.projectName, facts.developerName].filter(Boolean).map(norm);
    // Numbers the page states (BHK, area, floor, "Sector 54", price text), not ids or coordinates.
    const stated = [facts.bedrooms, facts.bathrooms, facts.areaSqft, facts.carpetAreaSqft, facts.floor, facts.totalFloors, facts.locality, facts.city, facts.placeName, facts.cityName, facts.projectName, facts.priceText].filter((v) => v !== null && v !== undefined).join(' ');
    const allowed = new Set(stated.match(/\d+/g) || []);
    return (Array.isArray(data.keywords) ? data.keywords : [])
      .map(norm)
      .filter((k) => k.length >= 6 && k.length <= 80 && k.split(' ').length <= 9)
      .filter((k) => places.some((p) => p && k.includes(p))) // stays about this place
      .filter((k) => (k.match(/\d+/g) || []).every((n) => allowed.has(n))) // no invented numbers ("sector 99")
      .slice(0, 10);
  } catch (err) {
    console.warn(`[seo] AI keyword ideas unavailable: ${err.message}`);
    return [];
  }
}

/**
 * Research keywords for one SeoMeta and save them. facts: propertyFacts() or landing facts.
 * Returns the summary saved on the page: { primary, secondary, longTail, location }.
 */
export async function researchKeywords(meta, { facts, candidates, settings, useAi = true, refreshMetrics = false }) {
  const started = Date.now();
  const metaKey = meta.key;
  let error = '';
  const ideas = useAi && settings.autoKeywords !== false ? await aiIdeas(settings, facts, candidates.map((c) => c.keyword)) : [];
  const all = [...candidates.map((c) => ({ ...c, origin: 'generated' })), ...ideas.map((k) => ({ keyword: k, type: 'long-tail', origin: 'ai' }))];

  const existing = await SeoKeyword.find({ metaKey }).lean();
  const keep = existing.filter((k) => k.manual || k.origin === 'gsc' || k.targeted);
  let metricsResult = { metrics: new Map(), requested: 0, returned: 0, note: '' };
  try {
    metricsResult = await keywordMetrics(settings, [...all.map((c) => c.keyword), ...keep.map((k) => k.keyword)], { refresh: refreshMetrics });
  } catch (err) {
    error = err.message;
  }
  const vol = (k) => metricsResult.metrics.get(k)?.volume ?? null;

  // Primary: an admin's targeted primary, else the specific option with the most searches, else the first option.
  const targetedPrimary = keep.find((k) => k.targeted && k.type === 'primary');
  const options = all.filter((c) => c.type === 'primary');
  let primary = targetedPrimary?.keyword || options[0]?.keyword || '';
  if (!targetedPrimary && options.some((o) => vol(o.keyword) > 0)) {
    primary = [...options].sort((a, b) => (vol(b.keyword) || 0) - (vol(a.keyword) || 0))[0].keyword;
  }
  for (const c of all) if (c.type === 'primary') c.type = c.keyword === primary ? 'primary' : 'secondary';
  if (targetedPrimary) for (const c of all) if (c.keyword === primary) c.type = 'primary';

  const keepSet = new Set(keep.map((k) => k.keyword));
  const ops = all
    .filter((c) => !keepSet.has(c.keyword))
    .map((c) => ({ updateOne: { filter: { metaKey, keyword: c.keyword }, update: { $set: { type: c.type, intent: intentOf(c.keyword), origin: c.origin } }, upsert: true } }));
  if (ops.length) await SeoKeyword.bulkWrite(ops, { ordered: false });
  // Drop old automatic keywords this run no longer suggests (manual, targeted and Search Console ones stay).
  await SeoKeyword.deleteMany({ metaKey, manual: false, targeted: false, origin: { $in: ['generated', 'ai'] }, keyword: { $nin: all.map((c) => c.keyword) } });

  const rows = await SeoKeyword.find({ metaKey }).lean();
  const byVolume = (a, b) => (vol(b.keyword) ?? -1) - (vol(a.keyword) ?? -1);
  const pick = (type, n) => rows.filter((r) => r.type === type && r.keyword !== primary).sort(byVolume).slice(0, n).map((r) => r.keyword);
  const summary = { primary, secondary: pick('secondary', 6), longTail: pick('long-tail', 8), location: pick('location', 6) };

  await KeywordResearch.create({
    metaKey,
    provider: settings.keywordProvider,
    candidates: all.length,
    metricsRequested: metricsResult.requested,
    metricsReturned: metricsResult.returned,
    primary,
    keywords: all.map((c) => ({ keyword: c.keyword, type: c.type, intent: intentOf(c.keyword), origin: c.origin })),
    error: error || metricsResult.note,
    ms: Date.now() - started,
  });
  return summary;
}
