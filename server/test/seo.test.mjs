// SEO system: automation, generation, page heads, sitemaps, location pages, admin edits,
// keyword provider, AI checks, Google integrations (against a local fake of each API).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
process.env.CLIENT_DIST = path.join(here, 'fixtures', 'dist');
process.env.SEO_AUDIT_RENDER = 'off';
process.env.KEYWORD_MIN_GAP_MS = '0';
process.env.SEO_EDIT_DELAY_MS = '0';
process.env.SEO_SCAN_DELAY_MS = '0';
process.env.INDEXNOW = 'force'; // the test site is http://localhost, which IndexNow would otherwise skip
process.env.INDEXNOW_DELAY_MS = '0';

/* ---------------- fake external APIs ---------------- */

const calls = [];
let aiReply = null; // (system, user) => object
const SQL = 'https://localhost-test.example/'; // Search Console property
let listingUrl = '';

const fake = http.createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  const json = body && req.headers['content-type']?.includes('json') ? JSON.parse(body) : body;
  calls.push({ method: req.method, url: req.url, body: json, headers: req.headers });
  const send = (code, obj) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  const u = req.url;
  if (u.startsWith('/dfs/v3/keywords_data/google_ads/search_volume/live')) {
    const kws = json[0].keywords;
    return send(200, { status_code: 20000, tasks: [{ status_code: 20000, result: kws.map((k, i) => ({ keyword: k, search_volume: k.includes('apartment for sale in sector 54') ? 900 : 10 + i, competition: 'LOW', competition_index: 20, cpc: 12.5, monthly_searches: [{ year: 2026, month: 9, search_volume: 100 }] })) }] });
  }
  if (u.startsWith('/dfs/v3/dataforseo_labs/google/bulk_keyword_difficulty/live')) {
    return send(200, { status_code: 20000, tasks: [{ status_code: 20000, result: [{ items: json[0].keywords.map((k) => ({ keyword: k, keyword_difficulty: 33 })) }] }] });
  }
  if (u.startsWith('/dfs/v3/serp/')) {
    const engine = u.includes('/bing/') ? 'bing' : 'google';
    const items = [
      { type: 'organic', rank_group: 1, rank_absolute: 1, domain: 'www.bigportal.example', url: 'https://www.bigportal.example/delhi', title: 'Property in Delhi' },
      { type: 'organic', rank_group: engine === 'google' ? 4 : 2, rank_absolute: 5, domain: 'nookdoor.example', url: 'https://nookdoor.example/property-for-sale-in-delhi', title: 'Property for Sale in Delhi | nookdoor' },
    ];
    return send(200, { status_code: 20000, tasks: [{ status_code: 20000, result: [{ items }] }] });
  }
  if (u.startsWith('/dfs/v3/keywords_data/google_trends/explore/live')) {
    const kws = json[0].keywords;
    const data = Array.from({ length: 52 }, (_, w) => ({ date_from: `2026-${String((w % 12) + 1).padStart(2, '0')}-01`, values: kws.map((_, i) => (w >= 39 ? 60 : 40) + i), missing_data: false }));
    return send(200, { status_code: 20000, tasks: [{ status_code: 20000, result: [{ items: [{ type: 'google_trends_graph', keywords: kws, data }] }] }] });
  }
  if (u.startsWith('/dfs/v3/dataforseo_labs/google/keyword_suggestions/live')) {
    return send(200, { status_code: 20000, tasks: [{ status_code: 20000, result: [{ items: [{ keyword: 'property dealers in delhi', keyword_info: { search_volume: 1900, cpc: 20 }, keyword_properties: { keyword_difficulty: 41 } }] }] }] });
  }
  if (u.startsWith('/gemini/v1beta/models/')) {
    return send(200, { candidates: [{ content: { parts: [{ text: 'Popular options include bigportal and nookdoor for listings in Delhi.' }] }, groundingMetadata: { groundingChunks: [{ web: { title: 'bigportal.example', uri: 'https://vertexaisearch.example/redirect/1' } }, { web: { title: 'nookdoor.example', uri: 'https://vertexaisearch.example/redirect/2' } }] } }] });
  }
  if (u.startsWith('/anthropic/v1/messages')) {
    return send(200, { id: 'msg_1', type: 'message', role: 'assistant', model: json.model, stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }, content: [
      { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'buy property in delhi' } },
      { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', content: [{ type: 'web_search_result', url: 'https://www.bigportal.example/delhi', title: 'Big portal', encrypted_content: 'x' }] },
      { type: 'text', text: 'You can browse listings on property portals.', citations: [{ type: 'web_search_result_location', url: 'https://www.bigportal.example/delhi', title: 'Big portal', cited_text: 'x', encrypted_index: 'y' }] },
    ] });
  }
  if (u.startsWith('/openai/v1/responses')) return send(401, { error: { message: 'Incorrect API key provided' } });
  if (u.startsWith('/openai/v1/chat/completions')) {
    const system = json.messages[0].content;
    const user = json.messages[1].content;
    return send(200, { choices: [{ message: { content: JSON.stringify(aiReply ? aiReply(system, user) : {}) } }] });
  }
  if (u === '/oauth2.googleapis.com/token') return send(200, { access_token: 'ya29.test', expires_in: 3600, scope: 'https://www.googleapis.com/auth/webmasters' });
  if (u === '/www.googleapis.com/webmasters/v3/sites') return send(200, { siteEntry: [{ siteUrl: SQL, permissionLevel: 'siteOwner' }] });
  if (u.includes('/searchAnalytics/query')) {
    if (json.startRow > 0) return send(200, { rows: [] });
    const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
    const rows = [];
    for (let d = 2; d <= 8; d += 1) {
      if (json.dimensions.length === 2) rows.push({ keys: [day(d), listingUrl], clicks: 1, impressions: 100, ctr: 0.01, position: 6 });
      else rows.push({ keys: [day(d), listingUrl, '3 bhk flat for sale in sector 54 gurugram'], clicks: 1, impressions: 80, ctr: 0.0125, position: 6 });
    }
    return send(200, { rows });
  }
  if (u.includes('/sitemaps/') && req.method === 'PUT') return send(200, {});
  if (u === '/indexnow' && req.method === 'POST') return send(202, {});
  if (u === '/searchconsole.googleapis.com/v1/urlInspection/index:inspect') {
    return send(200, { inspectionResult: { indexStatusResult: { verdict: 'PASS', coverageState: 'Submitted and indexed', robotsTxtState: 'ALLOWED', indexingState: 'INDEXING_ALLOWED', pageFetchState: 'SUCCESSFUL', googleCanonical: json.inspectionUrl, userCanonical: json.inspectionUrl, lastCrawlTime: new Date().toISOString() } } });
  }
  return send(404, { error: { message: `fake: no route ${u}` } });
});

let t;
let admin;
let owner;
let buyer;
let lib;
let fakeBase;

before(async () => {
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  fakeBase = `http://127.0.0.1:${fake.address().port}`;
  process.env.DATAFORSEO_BASE_URL = `${fakeBase}/dfs`;
  process.env.OPENAI_BASE_URL = `${fakeBase}/openai`;
  process.env.GOOGLE_API_BASE_OVERRIDE = fakeBase;
  process.env.INDEXNOW_ENDPOINT = `${fakeBase}/indexnow`;
  const { startServer } = await import('./helpers.mjs');
  t = await startServer();
  [admin, owner, buyer] = await Promise.all([t.login('admin@propfinder.in'), t.login('priya@example.com'), t.login('demo@propfinder.in')]);
  lib = {
    ...(await import('../src/services/seo/automation.js')),
    ...(await import('../src/models/seo.js')),
    ...(await import('../src/services/seo/schema.js')),
    ...(await import('../src/services/seo/landing.js')),
    ...(await import('../src/services/seo/audit.js')),
    settings: await import('../src/services/seo/settings.js'),
    sitemaps: await import('../src/routes/seo.js'),
  };
});
after(async () => {
  await t.stop();
  fake.close();
});

const listing = (over = {}) => ({
  title: 'Test 3 BHK Apartment in Sector 54',
  description: 'Corner three bedroom home with two balconies, modular kitchen and covered parking. The society has a gym, a pool and round-the-clock security. Close to the main road; the owner is open to a quick sale.',
  listingType: 'sale',
  propertyType: 'apartment',
  price: 25000000,
  areaSqft: 1800,
  carpetAreaSqft: 1350,
  bedrooms: 3,
  bathrooms: 3,
  furnishing: 'semi-furnished',
  constructionStatus: 'ready',
  city: 'Gurugram',
  locality: 'Sector 54',
  location: { lat: 28.4401, lng: 77.0951 },
  amenities: ['Lift', 'Gym', 'Swimming Pool'],
  images: [],
  ...over,
});

const html = async (p, opts = {}) => {
  const res = await fetch(`${t.base}${p}`, { redirect: 'manual', ...opts });
  return { status: res.status, location: res.headers.get('location'), text: await res.text() };
};
const tag = (text, re) => (text.match(re) || [])[1];
const jsonLdOf = (text) => [...text.matchAll(/<script type="application\/ld\+json" data-ssr>([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));

let created; // the test listing

test('a new listing gets keywords and SEO in the background, and its page carries them', async () => {
  const r = await t.api('/api/properties', { method: 'POST', token: owner, body: listing() });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  created = r.data;
  const job = await lib.SeoJob.findOne({ key: `property:${created.id}` }).lean();
  assert.ok(job && job.status === 'queued', 'creating a listing queues its SEO job');
  // Saving again does not add a second job.
  await t.api(`/api/properties/${created.id}`, { method: 'PUT', token: owner, body: { furnishing: 'furnished' } });
  assert.equal(await lib.SeoJob.countDocuments({ key: `property:${created.id}` }), 1);

  await lib.drainSeoQueue();
  const meta = await lib.SeoMeta.findOne({ key: `property:${created.id}` }).lean();
  assert.equal(meta.status, 'published', JSON.stringify(meta.issues));
  assert.ok(meta.score >= 70);
  assert.match(meta.title, /3 BHK Apartment for Sale in Sector 54, Gurugram/);
  assert.ok(meta.title.length <= 60);
  assert.ok(meta.metaDescription.length >= 110 && meta.metaDescription.length <= 160, meta.metaDescription);
  assert.equal(meta.h1, '3 BHK Apartment for Sale in Sector 54, Gurugram');
  assert.equal(meta.keywords.primary, '3 bhk flat for sale in sector 54 gurugram');
  assert.ok(meta.keywords.longTail.some((k) => k.startsWith('ready to move')), 'ready-to-move long tail from the listing status');
  assert.ok(meta.faq.length >= 3);
  assert.ok(meta.headings.length >= 3 && meta.headings[0].level === 2);
  assert.deepEqual(lib.validateJsonLd(meta.jsonLd), []);
  assert.ok(await lib.SeoKeyword.countDocuments({ metaKey: meta.key }) >= 8);
  assert.ok(await lib.KeywordResearch.exists({ metaKey: meta.key }));
  const kw = await lib.SeoKeyword.findOne({ metaKey: meta.key, keyword: meta.keywords.primary }).lean();
  assert.equal(kw.intent, 'transactional');

  // The listing API hands the published SEO to the page.
  const api = await t.api(`/api/properties/${created.slug}`);
  assert.equal(api.data.property.seo.title, meta.title);
  assert.equal(api.data.property.seo.faq.length, meta.faq.length);

  // The server-rendered page.
  const page = await html(created.path);
  assert.equal(page.status, 200);
  assert.equal(tag(page.text, /<title>([^<]*)<\/title>/), meta.title.replace(/&/g, '&amp;'));
  assert.equal(tag(page.text, /<meta name="description" content="([^"]*)"/), meta.metaDescription);
  assert.equal(tag(page.text, /<link rel="canonical" href="([^"]*)"/), `http://localhost:5173${created.path}`);
  assert.equal(tag(page.text, /<meta name="robots" content="([^"]*)"/), 'index,follow');
  assert.ok(!page.text.includes('Default description'), 'the template description is replaced');
  const [ld] = jsonLdOf(page.text);
  assert.deepEqual(lib.validateJsonLd(ld), []);
  const types = ld['@graph'].map((n) => n['@type']);
  for (const want of ['WebPage', 'RealEstateListing', 'Apartment', 'BreadcrumbList', 'FAQPage']) assert.ok(types.includes(want), `${want} in ${types}`);
  assert.equal(ld['@graph'].find((n) => n['@type'] === 'RealEstateListing').offers.price, 25000000);
  assert.ok(!JSON.stringify(ld).includes('aggregateRating'));
});

test('sitemaps list real listings and indexable pages only', async () => {
  const index = await html('/sitemap.xml');
  assert.match(index.text, /<sitemapindex/);
  for (const f of ['pages', 'properties-1', 'locations', 'categories', 'projects', 'localities']) assert.ok(index.text.includes(`/sitemaps/${f}.xml`), f);
  const props = await html('/sitemaps/properties-1.xml');
  assert.ok(props.text.includes(created.path), 'the new listing is in the sitemap');
  const demo = await (await import('../src/models/Property.js')).default.findOne({ isDemo: true }).lean();
  assert.ok(!props.text.includes(demo.slug), 'demo listings are left out (they are noindex)');
  const robots = await html('/robots.txt');
  assert.match(robots.text, /Disallow: \/admin/);
  assert.doesNotMatch(robots.text, /Disallow: \/api\/\n/, 'the API that pages render from stays crawlable');
  assert.match(robots.text, /Sitemap: http:\/\/localhost:5173\/sitemap.xml/);
});

test('location pages: canonical forms, aliases, thin pages and duplicates of their parent', async () => {
  assert.deepEqual(lib.parseLanding('3-bhk-flats-in-sector-62-noida'), { word: 'flats', propertyType: 'apartment', bedrooms: 3, listingType: 'sale', place: 'sector-62-noida' });
  assert.equal(lib.parseLanding('3-bhk-plots-for-sale-in-noida'), null, 'BHK makes no sense for plots');
  assert.equal(lib.parseLanding('about-us'), null);

  let r = await html('/flats-in-sector-137-noida');
  assert.equal(r.status, 301);
  assert.equal(r.location, '/flats-for-sale-in-sector-137-noida');
  r = await html('/property-for-rent-in-gurgaon?page=2');
  assert.equal(r.status, 301);
  assert.equal(r.location, '/property-for-rent-in-gurugram?page=2');
  assert.equal((await html('/property-for-sale-in-atlantis')).status, 404);
  assert.equal((await html('/some-random-page')).status, 404);
  assert.ok(!(await html('/some-random-page')).text.includes('rel="canonical"'), 'a 404 has no canonical');

  // Flat category addresses only: query and nested forms move to them.
  r = await html('/buy?propertyType=villa');
  assert.equal(r.status, 301);
  assert.equal(r.location, '/villas-for-sale');
  assert.equal((await html('/rent?propertyType=apartment')).location, '/flats-for-rent');
  assert.equal((await html('/buy?propertyType=villa&bedrooms=3')).location, '/villas-for-sale?bedrooms=3');
  assert.equal((await html('/rent?listingType=sale')).location, '/buy');
  assert.equal((await html('/rent?listingType=rent')).location, '/rent');
  assert.equal((await html('/buy?propertyType=apartment%2Cindependent-house%2Cvilla%2Cplot%2Cbuilder-floor%2Ccommercial%2Coffice%2Cretail-shop')).location, '/buy');
  assert.equal((await html('/buy?propertyType=office%2Cretail-shop%2Ccommercial')).location, '/commercial-property-for-sale');
  assert.equal((await html('/buy?propertyType=villa%2Cplot')).status, 200, 'several types stay a query');
  assert.equal((await html('/buy?bedrooms=3')).status, 200);
  assert.equal((await html('/apartments-for-sale')).location, '/flats-for-sale');
  assert.equal((await html('/commercial/commercial-properties')).location, '/commercial');
  // Locality guides use slugs; names with spaces move to them.
  const [loc] = (await t.api('/api/localities')).data;
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9\s-]/g, '').trim().replace(/\s+/g, '-');
  const locPath = `/locality/${slug(loc.city)}/${slug(loc.locality)}`;
  r = await html(`/locality/${encodeURIComponent(loc.city)}/${encodeURIComponent(loc.locality)}`);
  if (locPath !== `/locality/${encodeURIComponent(loc.city)}/${encodeURIComponent(loc.locality)}`) assert.equal(r.location, locPath);
  assert.equal((await html(locPath)).status, 200);
  assert.equal((await html('/locality/nowhere/at-all')).status, 404);
  r = await html('/villas-for-sale');
  assert.equal(r.status, 200);
  assert.equal(tag(r.text, /<title>([^<]*)<\/title>/), 'Villas for Sale in India | nookdoor');
  assert.ok(r.text.includes('/villas-for-sale" data-ssr'), 'self canonical');

  // One real listing: thin, so noindex (demo listings do not count).
  r = await html('/property-for-sale-in-gurugram');
  assert.equal(r.status, 200);
  assert.equal(tag(r.text, /<meta name="robots" content="([^"]*)"/), 'noindex,follow');
  const view = await t.api('/api/seo/landing/property-for-sale-in-gurugram');
  assert.equal(view.data.indexable, false);
  assert.match(view.data.reason, /real listings/);
  assert.deepEqual(view.data.params, { listingType: 'sale', location: 'gurugram' });
  const bhk = await t.api('/api/seo/landing/3-bhk-flats-for-sale-in-gurugram');
  assert.deepEqual(bhk.data.params, { listingType: 'sale', location: 'gurugram', propertyType: 'apartment', bedrooms: '3', bedroomsExact: '1' });

  // With a lower bar, the city page qualifies; the flats page shows the same single listing, so it stays out.
  await lib.settings.updateSettings({ minListingsForIndex: 1 });
  await lib.queueSeoJob('landing-scan', '', { reason: 'test' });
  await lib.drainSeoQueue();
  const city = await lib.SeoMeta.findOne({ key: 'landing:/property-for-sale-in-gurugram' }).lean();
  assert.equal(city.indexable, true, city.noindexReason);
  assert.equal(city.status, 'published', JSON.stringify(city.issues));
  assert.match(city.intro, /nookdoor has 1 property for sale in Gurugram/);
  const flats = await lib.SeoMeta.findOne({ key: 'landing:/flats-for-sale-in-gurugram' }).lean();
  assert.equal(flats.indexable, false);
  assert.match(flats.noindexReason, /same 1 listings as \/property-for-sale-in-gurugram/);
  const locs = await html('/sitemaps/locations.xml');
  assert.ok(locs.text.includes('/property-for-sale-in-gurugram'));
  const cats = await html('/sitemaps/categories.xml');
  assert.ok(!cats.text.includes('/flats-for-sale-in-gurugram'), 'noindex pages are not in the sitemap');
  r = await html('/property-for-sale-in-gurugram');
  assert.equal(tag(r.text, /<meta name="robots" content="([^"]*)"/), 'index,follow');
  assert.equal(tag(r.text, /<title>([^<]*)<\/title>/), city.title);
  r = await html('/property-for-sale-in-gurugram?bedrooms=2');
  assert.equal(tag(r.text, /<meta name="robots" content="([^"]*)"/), 'noindex,follow', 'filtered variants are not indexed');
  await lib.settings.updateSettings({ minListingsForIndex: 3 });
});

test('admin edits are locked against regeneration unless a forced regenerate is asked for', async () => {
  const list = await t.api(`/api/admin/seo/pages?q=${encodeURIComponent('Sector 54')}`, { token: admin });
  assert.equal(list.status, 200);
  const row = list.data.items.find((i) => String(i.propertyId) === created.id);
  assert.ok(row);
  for (const k of ['primaryKeyword', 'title', 'metaDescription', 'score', 'indexStatus', 'generatedAt', 'location']) assert.ok(k in row, k);

  const edited = await t.api(`/api/admin/seo/pages/${row.id}`, { method: 'PUT', token: admin, body: { title: 'Corner 3 BHK Flat in Sector 54 Gurugram, Ready to Move' } });
  assert.equal(edited.status, 200, JSON.stringify(edited.data));
  assert.ok(edited.data.meta.locked.includes('title'));
  assert.equal(edited.data.meta.jsonLd['@graph'][0].name, 'Corner 3 BHK Flat in Sector 54 Gurugram, Ready to Move', 'structured data follows the edit');

  // An owner edit regenerates SEO automatically; the admin's title stays.
  await t.api(`/api/properties/${created.id}`, { method: 'PUT', token: owner, body: { price: 24500000 } });
  await lib.drainSeoQueue();
  let meta = await lib.SeoMeta.findById(row.id).lean();
  assert.equal(meta.title, 'Corner 3 BHK Flat in Sector 54 Gurugram, Ready to Move');
  assert.match(meta.metaDescription, /₹2.45 Cr/, 'unlocked fields follow the new price');
  const page = await html(created.path);
  assert.equal(tag(page.text, /<title>([^<]*)<\/title>/), 'Corner 3 BHK Flat in Sector 54 Gurugram, Ready to Move');

  // Plain "Generate" keeps it too; "force" overwrites.
  await t.api(`/api/admin/seo/pages/${row.id}/generate`, { method: 'POST', token: admin, body: {} });
  meta = await lib.SeoMeta.findById(row.id).lean();
  assert.equal(meta.title, 'Corner 3 BHK Flat in Sector 54 Gurugram, Ready to Move');
  const forced = await t.api(`/api/admin/seo/pages/${row.id}/generate`, { method: 'POST', token: admin, body: { force: true } });
  assert.match(forced.data.meta.title, /^3 BHK Apartment for Sale/);
  assert.deepEqual(forced.data.meta.locked, []);

  const detail = await t.api(`/api/admin/seo/pages/${row.id}`, { token: admin });
  assert.ok(detail.data.history.some((h) => h.engine === 'manual'));
  assert.ok(detail.data.keywords.length >= 8);

  // Not for non-admins.
  assert.equal((await t.api('/api/admin/seo/pages', { token: buyer })).status, 403);
  assert.equal((await t.api('/api/admin/seo/overview')).status, 401);
});

test('keyword metrics come from the provider, are cached, and choose the primary keyword', async () => {
  await lib.settings.updateSettings({ keywordProvider: 'dataforseo', secrets: { dataforseoLogin: 'me@test.in', dataforseoPassword: 'pw-123456789' } });
  const meta = await lib.SeoMeta.findOne({ key: `property:${created.id}` });
  const r = await t.api(`/api/admin/seo/pages/${meta._id}/keywords`, { method: 'POST', token: admin, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.summary.primary, '3 bhk apartment for sale in sector 54 gurugram', 'the option with the most searches wins');
  const row = r.data.keywords.find((k) => k.keyword === r.data.summary.primary);
  assert.equal(row.metrics.volume, 900);
  assert.equal(row.metrics.difficulty, 33);
  assert.equal(row.metrics.source, 'dataforseo');
  const auth = calls.find((c) => c.url.includes('search_volume')).headers.authorization;
  assert.equal(auth, `Basic ${Buffer.from('me@test.in:pw-123456789').toString('base64')}`);

  // Cached: a second run does not call the provider again.
  const before = calls.filter((c) => c.url.includes('search_volume')).length;
  await t.api(`/api/admin/seo/pages/${meta._id}/keywords`, { method: 'POST', token: admin, body: {} });
  assert.equal(calls.filter((c) => c.url.includes('search_volume')).length, before);

  // Admin-added target keyword.
  const add = await t.api('/api/admin/seo/keywords', { method: 'POST', token: admin, body: { pageId: meta._id, keyword: 'Corner flat Sector 54 Gurugram', type: 'long-tail' } });
  assert.equal(add.status, 201);
  assert.equal(add.data.manual, true);
  const listed = await t.api('/api/admin/seo/keywords?sort=volume', { token: admin });
  assert.equal(listed.data.items[0].metrics.volume, 900);

  // Settings never send secrets to the browser.
  const s = await t.api('/api/admin/seo/settings', { token: admin });
  assert.equal(s.data.secrets.dataforseoPassword.set, true);
  assert.ok(!JSON.stringify(s.data).includes('pw-123456789'));
  const raw = await lib.SeoSetting.findOne({ key: 'default' }).lean();
  assert.ok(!JSON.stringify(raw).includes('pw-123456789'), 'stored encrypted');
  await lib.settings.updateSettings({ keywordProvider: 'none' });
});

test('AI copy is used only where it passes the fact checks', async () => {
  await lib.settings.updateSettings({ aiProvider: 'openai', secrets: { openaiKey: 'sk-test-abcdefgh' } });
  aiReply = (system) => {
    if (system.includes('suggest Google search queries')) return { keywords: ['corner 3 bhk flat in sector 54 gurugram', 'flats in sector 99 gurugram', '3 bhk flat with 7 parking in sector 54'] };
    return {
      title: '3 BHK Flat for Sale in Sector 54, Gurugram with Pool',
      metaDescription: 'A semi-furnished 3 BHK flat for sale in Sector 54, Gurugram, two minutes from the metro and a top school, with lift, gym and pool access.',
      h1: '3 BHK Flat for Sale in Sector 54, Gurugram',
      description: 'This three bedroom flat sits in Sector 54, Gurugram, and is ready to move in. It offers three bathrooms, a semi-furnished interior and a lift.\n\nResidents get a gym and a swimming pool inside the society, along with covered parking and security around the clock.\n\nThe owner describes a corner home with two balconies and a modular kitchen, close to the main road, and is open to a quick sale for the right buyer.\n\nSee the photos, check the RERA status shown here and compare the asking price with similar homes nearby before you schedule a visit.',
      headings: [{ level: 2, text: 'About this flat' }, { level: 3, text: 'Society amenities' }, { level: 3, text: 'What the owner says' }, { level: 3, text: 'Before you visit' }],
    };
  };
  const meta = await lib.SeoMeta.findOne({ key: `property:${created.id}` });
  const r = await t.api(`/api/admin/seo/pages/${meta._id}/generate`, { method: 'POST', token: admin, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const m = r.data.meta;
  assert.equal(m.title, '3 BHK Flat for Sale in Sector 54, Gurugram with Pool');
  assert.equal(m.source, 'ai');
  assert.ok(r.data.rejected.some((x) => x.field === 'metaDescription' && /metro|school|top|minutes/.test(x.why)), JSON.stringify(r.data.rejected));
  assert.match(m.metaDescription, /^3 BHK Apartment for sale in Sector 54/, 'the rejected field falls back to the rule-based one');
  assert.match(m.description, /corner home with two balconies/);
  const ai = await lib.SeoKeyword.find({ metaKey: m.key, origin: 'ai' }).lean();
  assert.deepEqual(ai.map((k) => k.keyword), ['corner 3 bhk flat in sector 54 gurugram'], 'AI keyword ideas with new places or numbers are dropped');
  const gen = await lib.SeoGeneration.findOne({ metaKey: m.key, engine: 'ai' }).lean();
  assert.equal(gen.provider, 'openai');
  await lib.settings.updateSettings({ aiProvider: 'none' });
  aiReply = null;
});

test('Search Console and indexing: real rows in, recommendations out, applied on approval', async () => {
  const s = await lib.settings.updateSettings({ secrets: { googleClientId: 'cid.apps.googleusercontent.com', googleClientSecret: 'secret-xyz' }, google: { gscSite: SQL } });
  await lib.settings.saveGoogleConnection({ refreshToken: '1//refresh', email: 'seo@test.in', scopes: [] });
  assert.ok(s);
  listingUrl = `http://localhost:5173${created.path}`;

  const auth = await t.api('/api/admin/seo/google/auth-url', { token: admin });
  const consent = new URL(auth.data.url);
  assert.equal(consent.host, 'accounts.google.com');
  assert.match(consent.searchParams.get('scope'), /webmasters/);
  assert.equal(consent.searchParams.get('access_type'), 'offline');
  // A forged state is refused.
  const cb = await fetch(`${t.base}/api/seo/google/callback?code=x&state=forged.sig`, { redirect: 'manual' });
  assert.match(cb.headers.get('location'), /google=invalid-state/);

  const sites = await t.api('/api/admin/seo/google/sites', { token: admin });
  assert.equal(sites.data.sites[0].siteUrl, SQL);

  await lib.queueSeoJob('gsc-sync', '', { reason: 'test' });
  await lib.drainSeoQueue();
  const meta = await lib.SeoMeta.findOne({ key: `property:${created.id}` }).lean();
  assert.equal(meta.gsc.impressions, 700);
  assert.equal(meta.gsc.clicks, 7);
  const rep = await t.api('/api/admin/seo/search-console?preset=28d', { token: admin });
  assert.equal(rep.data.totals.impressions, 700);
  assert.equal(rep.data.topQueries[0].query, '3 bhk flat for sale in sector 54 gurugram');
  assert.equal(rep.data.topPages[0].path, created.path);
  assert.equal(rep.data.lowCtr.length, 1, 'many impressions, few clicks');
  const q = await lib.SeoKeyword.findOne({ metaKey: meta.key, keyword: '3 bhk flat for sale in sector 54 gurugram' }).lean();
  assert.equal(q.position, 6);

  // Low CTR → a title built from the real query; applied only when the admin says so.
  const recs = await t.api('/api/admin/seo/recommendations', { token: admin });
  const low = recs.data.items.find((x) => x.code === 'low-ctr' && x.metaKey === meta.key);
  assert.ok(low, JSON.stringify(recs.data.items.map((x) => x.code)));
  assert.equal(low.suggestion.field, 'title');
  assert.match(low.suggestion.value, /^3 BHK Flat for Sale in Sector 54 Gurugram/);
  assert.equal((await lib.SeoMeta.findOne({ key: meta.key }).lean()).title, meta.title, 'nothing changes before approval');
  const applied = await t.api(`/api/admin/seo/recommendations/${low._id}/apply`, { method: 'POST', token: admin });
  assert.equal(applied.status, 200, JSON.stringify(applied.data));
  assert.equal(applied.data.meta.title, low.suggestion.value);
  assert.ok(applied.data.meta.locked.includes('title'));

  // URL Inspection.
  const ins = await t.api(`/api/admin/seo/pages/${meta._id}/inspect`, { method: 'POST', token: admin });
  assert.equal(ins.data.inspection.verdict, 'PASS');
  assert.equal(ins.data.meta.index.status, 'indexed');
  const idx = await t.api('/api/admin/seo/indexing', { token: admin });
  assert.equal(idx.data.byStatus.indexed, 1);

  const sub = await t.api('/api/admin/seo/sitemap/submit', { method: 'POST', token: admin });
  assert.equal(sub.data.submitted, 'http://localhost:5173/sitemap.xml');
  assert.ok(calls.some((c) => c.method === 'PUT' && c.url.includes(encodeURIComponent('http://localhost:5173/sitemap.xml'))));
  const ov = await t.api('/api/admin/seo/overview', { token: admin });
  assert.equal(ov.data.searchConsole.impressions, 700);
  assert.equal(ov.data.indexed.verified, 1);
});

test('a moved listing redirects, a deleted one answers 410 and leaves the sitemap', async () => {
  const oldPath = created.path;
  const moved = await t.api(`/api/properties/${created.id}`, { method: 'PUT', token: owner, body: { city: 'Noida', locality: 'Sector 137', location: { lat: 28.513, lng: 77.401 } } });
  assert.equal(moved.status, 200);
  assert.notEqual(moved.data.path, oldPath);
  const r = await html(oldPath);
  assert.equal(r.status, 301);
  assert.equal(r.location, moved.data.path);
  await lib.drainSeoQueue();
  const meta = await lib.SeoMeta.findOne({ key: `property:${created.id}` }).lean();
  assert.equal(meta.path, moved.data.path);
  assert.equal(meta.canonical, `http://localhost:5173${moved.data.path}`);

  const del = await t.api(`/api/properties/${created.id}`, { method: 'DELETE', token: owner });
  assert.equal(del.status, 200);
  assert.equal((await html(moved.data.path)).status, 410);
  assert.equal((await html(oldPath)).status, 301, 'the old address still points at the last one');
  const sm = await html('/sitemaps/properties-1.xml');
  assert.ok(!sm.text.includes(moved.data.path));
});

test('audit finds duplicates, robots mistakes and broken redirects', async () => {
  await lib.queueSeoJob('backfill', '', { reason: 'test' });
  await lib.drainSeoQueue(); // SEO for the demo listings too
  const [a, b] = await lib.SeoMeta.find({ kind: 'property', status: 'published' }).limit(2);
  await t.api(`/api/admin/seo/pages/${a._id}`, { method: 'PUT', token: admin, body: { title: b.title } });
  await lib.settings.updateSettings({ robotsExtra: 'Disallow: /api/' });
  const bad = await t.api('/api/admin/seo/redirects', { method: 'POST', token: admin, body: { from: '/old-offer', to: '/no-such-page' } });
  assert.equal(bad.status, 201);
  assert.equal((await t.api('/api/admin/seo/redirects', { method: 'POST', token: admin, body: { from: 'https://evil.example/x', to: '/' } })).status, 400);

  const run = await t.api('/api/admin/seo/audit', { method: 'POST', token: admin });
  assert.equal(run.status, 200, JSON.stringify(run.data));
  const report = await t.api('/api/admin/seo/audit?severity=error', { token: admin });
  const codes = report.data.items.map((i) => i.code);
  for (const want of ['title-duplicate', 'robots-blocks-api', 'redirect-broken']) assert.ok(codes.includes(want), `${want} in ${codes}`);
  assert.ok(report.data.items.find((i) => i.code === 'robots-blocks-api').fix.length > 10, 'issues come with a fix');
  assert.equal(lib.robotsBlocks(lib.robotsRules('User-agent: *\nDisallow: /admin\nAllow: /admin/help'), '/admin/help'), false);
  assert.equal(lib.robotsBlocks(lib.robotsRules('User-agent: *\nDisallow: /*?sort='), '/buy?sort=new'), true);

  // Fixed → resolved on the next run.
  await lib.settings.updateSettings({ robotsExtra: '' });
  await t.api('/api/admin/seo/audit', { method: 'POST', token: admin });
  assert.equal(await lib.SeoIssue.countDocuments({ code: 'robots-blocks-api', status: 'open' }), 0);
});

test('Web Vitals from visitors are stored and summarised at p75', async () => {
  for (const v of [1800, 2100, 2600, 3900]) {
    const r = await fetch(`${t.base}/api/seo/vitals`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'LCP', value: v, path: '/property-in-x/y', device: 'mobile' }) });
    assert.equal(r.status, 204);
  }
  await fetch(`${t.base}/api/seo/vitals`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'EVIL', value: 1, path: '/' }) });
  const r = await t.api('/api/admin/seo/vitals', { token: admin });
  const lcp = r.data.items.find((i) => i.metric === 'LCP' && i.template === 'property');
  assert.equal(lcp.samples, 4);
  assert.equal(lcp.p75, 3900);
  assert.equal(lcp.rating, 'needs-improvement');
});

test('failed jobs retry with backoff and keep their error', async () => {
  await lib.settings.updateSettings({ google: { gscSite: '' } });
  await lib.queueSeoJob('gsc-sync', '', { reason: 'test' });
  await lib.drainSeoQueue();
  const job = await lib.SeoJob.findOne({ key: 'gsc-sync:' }).lean();
  assert.equal(job.status, 'queued');
  assert.equal(job.attempts, 1);
  assert.match(job.lastError, /Search Console property/);
  assert.ok(job.runAt > new Date(Date.now() + 30000), 'retried later, not straight away');
  assert.ok(await lib.SeoLog.exists({ type: 'gsc-sync', ok: false }));
});

test('robots.txt documents the public addresses, blocks only crawl traps; type pages and IndexNow', async () => {
  const robots = await html('/robots.txt');
  assert.equal(robots.status, 200);
  assert.match(robots.text, /# {3}\/<type>-for-<sale\|rent> /);
  assert.match(robots.text, /\nSitemap: http:\/\/[^\n]+\/sitemap\.xml\n/);
  const rules = lib.robotsRules(robots.text);
  for (const p of ['/villas-for-sale', '/3-bhk-flats-for-sale-in-noida', '/property-in-haryana-gurugram/x-1', '/locality/noida/sector-62', '/buy?bedrooms=3', '/uploads/tours/a.jpg', '/projects/demo']) {
    assert.ok(!lib.robotsBlocks(rules, p), `${p} must stay crawlable`);
  }
  for (const p of ['/buy?sort=price_asc', '/rent?bedrooms=2&sort=newest', '/buy?near=28.4,77.0&radiusKm=5', '/buy?q=pool', '/search', '/dashboard/properties/x/tour', '/login']) {
    assert.ok(lib.robotsBlocks(rules, p), `${p} should be blocked`);
  }

  // A real listing appears on its nationwide type page; thin type pages are noindex and stay out of the sitemap.
  calls.length = 0;
  const r = await t.api('/api/properties', { method: 'POST', token: owner, body: listing({ title: 'Villa for IndexNow test', propertyType: 'villa', bedrooms: 4 }) });
  assert.equal(r.status, 201);
  await lib.drainSeoQueue();
  await lib.settings.updateSettings({ minListingsForIndex: 1 });
  lib.sitemaps.clearSitemapCache();
  assert.ok((await html('/sitemap.xml')).text.includes('/sitemaps/types.xml'));
  const types = await html('/sitemaps/types.xml');
  assert.ok(types.text.includes('/villas-for-sale</loc>'), types.text);
  assert.ok(!types.text.includes('/plots-for-rent<'), 'no real listings, not listed');
  assert.equal(tag((await html('/villas-for-sale')).text, /<meta name="robots" content="([^"]*)"/), 'index,follow');
  assert.equal(tag((await html('/plots-for-rent')).text, /<meta name="robots" content="([^"]*)"/), 'noindex,follow');
  await lib.settings.updateSettings({ minListingsForIndex: 3 });
  lib.sitemaps.clearSitemapCache();

  // IndexNow: key file served; the new listing was announced with that key.
  const key = await html('/indexnow-key.txt');
  assert.equal(key.status, 200);
  assert.match(key.text, /^[0-9a-f]{32}$/);
  const sent = calls.filter((c) => c.url === '/indexnow');
  assert.equal(sent.length, 1, 'one batch for the burst of changes');
  assert.equal(sent[0].body.key, key.text);
  assert.match(sent[0].body.keyLocation, /\/indexnow-key\.txt$/);
  const path = r.data.placeSlug ? `/property-in-${r.data.placeSlug}/${r.data.slug}` : '';
  assert.ok(sent[0].body.urlList.some((u) => u.endsWith(path)), JSON.stringify(sent[0].body.urlList));

  // Deleting it announces the address again (it now answers 410).
  calls.length = 0;
  await t.api(`/api/properties/${r.data.id || r.data._id}`, { method: 'DELETE', token: owner });
  await lib.drainSeoQueue();
  const gone = calls.filter((c) => c.url === '/indexnow');
  assert.ok(gone.some((c) => c.body.urlList.some((u) => u.endsWith(path))));
  assert.equal((await html(path)).status, 410);
});

/* ---------------- AI visibility, sell pages, keyword tools ---------------- */

test('crawlers that do not run JavaScript get readable pages, robots welcome AI crawlers, llms.txt exists', async () => {
  const robots = await html('/robots.txt');
  for (const ua of ['GPTBot', 'OAI-SearchBot', 'ClaudeBot', 'PerplexityBot', 'Google-Extended']) assert.match(robots.text, new RegExp(`^User-agent: ${ua}$`, 'm'));
  // AI crawlers share the main group, so private areas stay closed to them too.
  assert.match(robots.text, /User-agent: CCBot\nUser-agent: \*\nAllow: \/\n[\s\S]*Disallow: \/admin/);

  const llms = await html('/llms.txt');
  assert.equal(llms.status, 200);
  assert.match(llms.text, /^# nookdoor/);
  assert.match(llms.text, /\[Property for sale in Gurugram\]\(http[^)]+\/property-for-sale-in-gurugram\)/);
  assert.match(llms.text, /\[Sell property in Gurugram\]\([^)]+\/sell-property-in-gurugram\)/);

  // A listing page: its facts are in the HTML itself.
  const list = await t.api('/api/properties?city=Gurugram&listingType=sale&limit=1');
  const p = list.data.items[0];
  const page = await html(`/property/${p.id}`, { redirect: 'follow' });
  const root = tag(page.text, /<div id="root">([\s\S]*)<\/div>\s*<\/body>/);
  assert.ok(root && root.includes(`<h1>${p.title.replace(/&/g, '&amp;')}</h1>`), 'listing title in the page');
  assert.match(root, /Price per sq ft|per month/);

  // A location page lists its listings as links.
  const loc = await html('/property-for-sale-in-gurugram');
  assert.match(loc.text, /<h1>[^<]*Gurugram[^<]*<\/h1>/);
  assert.match(loc.text, /<li><a href="\/property-in-[^"]+">/);
  assert.match(loc.text, /href="\/sell-property-in-gurugram"/);
});

test('sell pages answer "sell property in <city>" with prices, steps and FAQ schema', async () => {
  const r = await html('/sell-property-in-gurugram');
  assert.equal(r.status, 200);
  assert.equal(tag(r.text, /<title>([^<]*)<\/title>/), 'Sell Property in Gurugram: Post Free | nookdoor');
  assert.match(r.text, /<h1>Sell Property in Gurugram<\/h1>/);
  assert.match(r.text, /How to sell on nookdoor/);
  const types = jsonLdOf(r.text).flatMap((d) => (d['@graph'] || [d]).map((n) => n['@type']));
  assert.ok(types.includes('FAQPage') && types.includes('BreadcrumbList'));

  const api = await t.api('/api/seo/sell/sell-property-in-gurugram');
  assert.equal(api.status, 200);
  assert.ok(api.data.stats.sale > 0);
  assert.ok(api.data.links.some((l) => l.href === '/property-for-sale-in-gurugram'));
  assert.equal((await html('/sell-property-in-nowhere-at-all')).status, 404);
  assert.equal((await html('/sell-property-in-gurgaon')).location, '/sell-property-in-gurugram', 'aliases redirect');

  lib.sitemaps.clearSitemapCache();
  assert.ok((await html('/sitemap.xml')).text.includes('/sitemaps/sell.xml'));
});

test('admin: keyword ideas map to the page that should rank; Trends and live ranks via DataForSEO', async () => {
  const noAuth = await t.api('/api/admin/seo/keyword-ideas', { method: 'POST', token: buyer, body: { seed: 'property in gurugram' } });
  assert.equal(noAuth.status, 403);

  // Without DataForSEO: pattern ideas with their pages, and a Google Trends link.
  await lib.settings.updateSettings({ keywordProvider: 'none', secrets: { dataforseoLogin: '', dataforseoPassword: '' } });
  const plain = await t.api('/api/admin/seo/keyword-ideas', { method: 'POST', token: admin, body: { seed: 'buy property in gurugram' } });
  assert.equal(plain.status, 200);
  const page = (k) => plain.data.ideas.find((i) => i.keyword === k)?.page;
  assert.equal(page('buy property in gurugram'), '/property-for-sale-in-gurugram');
  assert.equal(page('sell property in gurugram'), '/sell-property-in-gurugram');
  assert.equal(page('2 bhk flats for sale in gurugram'), '/2-bhk-flats-for-sale-in-gurugram');
  assert.match(plain.data.trendsUrl, /^https:\/\/trends\.google\.com\/trends\/explore\?geo=IN/);
  assert.equal((await t.api('/api/admin/seo/rank-check', { method: 'POST', token: admin, body: { keywords: ['x y z'], engines: ['google'] } })).status, 400);

  // A listing's own keywords come with it.
  const list = await t.api('/api/properties?city=Gurugram&listingType=sale&limit=1');
  const forListing = await t.api('/api/admin/seo/keyword-ideas', { method: 'POST', token: admin, body: { propertyId: list.data.items[0].id } });
  assert.ok(forListing.data.ideas.some((i) => i.source === 'listing'));

  // With DataForSEO: suggestions with volumes, trends and live positions.
  await lib.settings.updateSettings({ keywordProvider: 'dataforseo', secrets: { dataforseoLogin: 'me@test.in', dataforseoPassword: 'pw-123456789' } });
  const rich = await t.api('/api/admin/seo/keyword-ideas', { method: 'POST', token: admin, body: { seed: 'buy property in gurugram' } });
  const sug = rich.data.ideas.find((i) => i.keyword === 'property dealers in delhi');
  assert.equal(sug.volume, 1900);
  const tr = await t.api('/api/admin/seo/trends', { method: 'POST', token: admin, body: { keywords: ['buy property in delhi', 'sell property in delhi'] } });
  assert.equal(tr.status, 200);
  assert.equal(tr.data.summary.length, 2);
  assert.equal(tr.data.summary[0].change, 50, 'last 3 months vs the 3 before');

  const prev = process.env.CLIENT_URL;
  process.env.CLIENT_URL = 'https://nookdoor.example';
  try {
    const rc = await t.api('/api/admin/seo/rank-check', { method: 'POST', token: admin, body: { keywords: ['buy property in delhi'], engines: ['google', 'bing'] } });
    assert.equal(rc.status, 200);
    const pos = Object.fromEntries(rc.data.results.map((r) => [r.engine, r.position]));
    assert.deepEqual(pos, { google: 4, bing: 2 });
    const ranks = await t.api('/api/admin/seo/ranks', { token: admin });
    const row = ranks.data.items.find((i) => i.keyword === 'buy property in delhi');
    assert.equal(row.google.position, 4);
    assert.equal(row.google.top[0].domain, 'www.bigportal.example');
  } finally {
    if (prev === undefined) delete process.env.CLIENT_URL;
    else process.env.CLIENT_URL = prev;
    await lib.settings.updateSettings({ keywordProvider: 'none' });
  }
});

test('admin: AI visibility asks Gemini, Claude and ChatGPT with web search and records citations', async () => {
  const env = { GEMINI_API_KEY: 'g-test', GEMINI_BASE_URL: `${fakeBase}/gemini`, ANTHROPIC_API_KEY: 'a-test', ANTHROPIC_BASE_URL: `${fakeBase}/anthropic`, OPENAI_API_KEY: 'o-test', CLIENT_URL: 'https://nookdoor.example' };
  const prev = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    const v = await t.api('/api/admin/seo/visibility', { token: admin });
    assert.equal(v.status, 200);
    assert.ok(v.data.engines.every((e) => e.ready));
    assert.ok(v.data.suggestions.some((q) => /^buy property in /.test(q)));
    assert.ok(v.data.checklist.find((c) => c.key === 'public').ok);

    const r = await t.api('/api/admin/seo/visibility/check', { method: 'POST', token: admin, body: { queries: ['buy property in delhi'], engines: ['gemini', 'claude', 'chatgpt'] } });
    assert.equal(r.status, 200);
    const by = Object.fromEntries(r.data.results.map((x) => [x.engine, x]));
    assert.equal(by.gemini.cited, true);
    assert.equal(by.gemini.citedRank, 2);
    assert.equal(by.gemini.mentioned, true);
    assert.equal(by.claude.cited, false);
    assert.equal(by.claude.sources[0].domain, 'bigportal.example');
    assert.match(by.chatgpt.error, /OpenAI 401/);

    const report = await t.api('/api/admin/seo/visibility', { token: admin });
    assert.ok(report.data.items.some((i) => i.engine === 'gemini' && i.cited === 1));
    assert.ok(report.data.competitors.some((c) => c.domain === 'bigportal.example'));
    assert.equal((await t.api('/api/admin/seo/visibility', { token: buyer })).status, 403);
  } finally {
    for (const [k, val] of Object.entries(prev)) {
      if (val === undefined) delete process.env[k];
      else process.env[k] = val;
    }
  }
});
