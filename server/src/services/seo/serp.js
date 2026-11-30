/*
 * Keyword research tool, Google Trends and live rank checks.
 *
 *   ideas(seed)      search phrases for a seed ("property in delhi"), each with the nookdoor page
 *                    meant to rank for it; widened by DataForSEO keyword suggestions when set up
 *   trends(keywords) Google Trends interest over the last 12 months (DataForSEO Google Trends API),
 *                    plus a link to compare the same keywords on trends.google.com
 *   rankCheck(kw)    where this site ranks on Google or Bing right now (DataForSEO SERP API)
 *
 * Google has no public Google Trends or rank API, so live numbers need a DataForSEO account
 * (SEO → Settings). Search Console positions (google.js) remain the free, first-party source.
 */
import { RankCheck } from '../../models/seo.js';
import { secret } from './settings.js';
import { intentOf, norm } from './keywords.js';
import { landingPath } from './landing.js';
import { sellPath } from './sell.js';
import { placeStats } from '../exploreService.js';
import { ourHost } from './visibility.js';

const LOCATION = 2356; // India

export const dataForSeoReady = (s) => Boolean(secret(s, 'dataforseoLogin') && secret(s, 'dataforseoPassword'));

async function dfs(s, path, payload) {
  const login = secret(s, 'dataforseoLogin');
  const password = secret(s, 'dataforseoPassword');
  if (!login || !password) throw new Error('DataForSEO is not set up (SEO → Settings)');
  const base = process.env.DATAFORSEO_BASE_URL || 'https://api.dataforseo.com';
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${login}:${password}`).toString('base64')}`, 'content-type': 'application/json' },
    body: JSON.stringify([payload]),
    signal: AbortSignal.timeout(90000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.status_code !== 20000) throw new Error(`DataForSEO ${res.status} ${data.status_message || ''}`.trim());
  const task = data.tasks?.[0];
  if (!task || task.status_code !== 20000) throw new Error(`DataForSEO: ${task?.status_message || 'no result'}`);
  return task.result || [];
}

/* ---------------- keyword ideas ---------------- */

// Search patterns and the page type that answers each.
const PATTERNS = [
  ['buy property in {p}', { listingType: 'sale' }],
  ['property for sale in {p}', { listingType: 'sale' }],
  ['flats for sale in {p}', { listingType: 'sale', propertyType: 'apartment' }],
  ['2 bhk flats for sale in {p}', { listingType: 'sale', propertyType: 'apartment', bedrooms: 2 }],
  ['3 bhk flats for sale in {p}', { listingType: 'sale', propertyType: 'apartment', bedrooms: 3 }],
  ['independent house for sale in {p}', { listingType: 'sale', propertyType: 'independent-house' }],
  ['plots for sale in {p}', { listingType: 'sale', propertyType: 'plot' }],
  ['commercial property for sale in {p}', { listingType: 'sale', propertyType: 'commercial' }],
  ['ready to move flats in {p}', { listingType: 'sale', propertyType: 'apartment' }],
  ['flats for rent in {p}', { listingType: 'rent', propertyType: 'apartment' }],
  ['2 bhk flat for rent in {p}', { listingType: 'rent', propertyType: 'apartment', bedrooms: 2 }],
  ['house for rent in {p}', { listingType: 'rent', propertyType: 'independent-house' }],
  ['office space for rent in {p}', { listingType: 'rent', propertyType: 'office' }],
  ['sell property in {p}', { sell: true }],
  ['sell my flat in {p}', { sell: true }],
  ['property rates in {p}', { sell: true }],
];

function pageFor(rule, slug) {
  if (!slug) return '';
  if (rule.sell) return sellPath(slug);
  return landingPath({ place: slug, listingType: rule.listingType, propertyType: rule.propertyType || '', bedrooms: rule.bedrooms || 0 });
}

/**
 * Ideas for a seed phrase. A place named in the seed (a city or locality with listings) gives the
 * full set of buy / rent / sell phrases for it; DataForSEO suggestions are added when available.
 * Returns { place, ideas: [{ keyword, intent, page, source, volume?, difficulty? }], note }.
 */
export async function keywordIdeas(s, seed, { withProvider = true } = {}) {
  const q = norm(seed);
  if (q.length < 3) throw new Error('Enter at least 3 characters');
  const places = (await placeStats()).sort((a, b) => b.name.length - a.name.length);
  const place = places.find((p) => q.includes(norm(p.name))) || null;
  const ideas = new Map();
  const add = (keyword, extra) => {
    const k = norm(keyword);
    if (k && !ideas.has(k)) ideas.set(k, { keyword: k, intent: intentOf(k), ...extra });
  };
  if (place) {
    const name = norm(place.name);
    for (const [pattern, rule] of PATTERNS) add(pattern.replace('{p}', name), { page: pageFor(rule, place.slug), source: 'pattern' });
  } else {
    add(q, { page: '', source: 'seed' });
  }
  let note = '';
  if (withProvider && dataForSeoReady(s)) {
    try {
      const [r] = await dfs(s, '/v3/dataforseo_labs/google/keyword_suggestions/live', { keyword: q, location_code: LOCATION, language_code: s.language || 'en', limit: 50, include_seed_keyword: true });
      for (const it of r?.items || []) {
        add(it.keyword, { page: '', source: 'dataforseo' });
        const row = ideas.get(norm(it.keyword));
        row.volume = it.keyword_info?.search_volume ?? null;
        row.difficulty = it.keyword_properties?.keyword_difficulty ?? null;
        row.cpc = it.keyword_info?.cpc ?? null;
      }
    } catch (err) {
      note = err.message;
    }
  } else if (withProvider) {
    note = 'Connect DataForSEO in SEO → Settings to add search volumes and more suggestions.';
  }
  return { place: place ? { name: place.name, slug: place.slug, listings: place.count } : null, ideas: [...ideas.values()], note };
}

/* ---------------- Google Trends ---------------- */

/** Compare up to 5 keywords on trends.google.com (India, last 12 months). */
export const trendsUrl = (keywords) => `https://trends.google.com/trends/explore?geo=IN&date=today%2012-m&q=${keywords.slice(0, 5).map((k) => encodeURIComponent(k)).join(',')}`;

const trendCache = new Map();

/**
 * Interest over time (0-100, relative to the busiest point among the keywords compared) for up to
 * 5 keywords. Returns { keywords, points: [{ date, values }], summary: [{ keyword, average, change }], url }.
 * `change` compares the last 3 months with the 3 before (percent).
 */
export async function trends(s, list) {
  const keywords = [...new Set(list.map(norm).filter(Boolean))].slice(0, 5);
  if (!keywords.length) throw new Error('No keywords given');
  const url = trendsUrl(keywords);
  if (!dataForSeoReady(s)) return { keywords, points: [], summary: [], url, note: 'Connect DataForSEO in SEO → Settings to see Google Trends here, or open the comparison on Google Trends.' };
  const key = keywords.join('|');
  const hit = trendCache.get(key);
  if (hit && Date.now() - hit.at < 24 * 3600e3) return hit.value;
  const [r] = await dfs(s, '/v3/keywords_data/google_trends/explore/live', { keywords, location_code: LOCATION, language_code: s.language || 'en', time_range: 'past_12_months', type: 'web' });
  const graph = (r?.items || []).find((i) => i.type === 'google_trends_graph');
  const order = graph?.keywords || keywords;
  const points = (graph?.data || []).filter((d) => !d.missing_data).map((d) => ({ date: d.date_from, values: d.values }));
  const summary = order.map((k, i) => {
    const series = points.map((p) => Number(p.values?.[i]) || 0);
    const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
    const recent = avg(series.slice(-13));
    const before = avg(series.slice(-26, -13));
    return { keyword: k, average: Math.round(avg(series)), change: before ? Math.round(((recent - before) / before) * 100) : null };
  });
  const value = { keywords: order, points, summary, url, note: '' };
  trendCache.set(key, { at: Date.now(), value });
  return value;
}

/* ---------------- rank checks ---------------- */

const isOurs = (domain) => {
  const h = ourHost();
  const d = String(domain || '').toLowerCase().replace(/^www\./, '');
  return Boolean(d && h) && (d === h || d.endsWith(`.${h}`));
};

/** Live position of this site for a keyword on Google or Bing (top 100, India, desktop). Saved. */
export async function rankCheck(s, keyword, engine = 'google') {
  const k = norm(keyword);
  if (!['google', 'bing'].includes(engine)) throw new Error('engine must be google or bing');
  try {
    const [r] = await dfs(s, `/v3/serp/${engine}/organic/live/regular`, { keyword: k, location_code: LOCATION, language_code: s.language || 'en', depth: 100 });
    const organic = (r?.items || []).filter((i) => i.type === 'organic');
    const ours = organic.find((i) => isOurs(i.domain));
    return RankCheck.create({
      keyword: k,
      engine,
      position: ours ? ours.rank_group ?? ours.rank_absolute : null,
      url: ours?.url || '',
      top: organic.slice(0, 10).map((i) => ({ rank: i.rank_group ?? i.rank_absolute, domain: i.domain, url: i.url, title: i.title })),
    });
  } catch (err) {
    return RankCheck.create({ keyword: k, engine, error: String(err.message).slice(0, 300) });
  }
}

/** Latest rank per keyword and engine, with the previous one for movement. */
export async function rankReport() {
  const rows = await RankCheck.find({ error: '' }).sort({ createdAt: -1 }).limit(2000).lean();
  const map = new Map();
  for (const r of rows) {
    const key = `${r.keyword}|${r.engine}`;
    const e = map.get(key);
    if (!e) map.set(key, { keyword: r.keyword, engine: r.engine, latest: r, previous: null });
    else if (!e.previous) e.previous = r;
  }
  return [...map.values()];
}
