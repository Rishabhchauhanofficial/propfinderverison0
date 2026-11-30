/*
 * Crawler files, served at the site root:
 *   /sitemap.xml                 sitemap index
 *   /sitemaps/pages.xml          fixed public pages
 *   /sitemaps/properties-N.xml   active listings (with image entries), 10,000 per file
 *   /sitemaps/locations.xml      indexable location pages (property for sale/rent in <place>)
 *   /sitemaps/categories.xml     indexable type and BHK pages (3 BHK flats for sale in <place>)
 *   /sitemaps/types.xml          nationwide type pages with enough real listings (/villas-for-sale)
 *   /sitemaps/projects.xml       project pages
 *   /sitemaps/localities.xml     locality guides with real listings
 *   /sitemaps/sell.xml           "sell property in <place>" pages for places with enough listings
 *   /robots.txt                  rules + the admin's extra lines (SEO → Settings); AI crawlers named
 *   /llms.txt                    plain-text guide to the site for AI assistants (llmstxt.org)
 *   /indexnow-key.txt            IndexNow key (services/seo/indexnow.js)
 * Only pages that may be indexed are listed: no demo listings, no noindex pages.
 * Files are cached; listing changes clear the cache (seo automation → clearSitemapCache).
 */
import { Router } from 'express';
import Property from '../models/Property.js';
import { Project } from '../models/index.js';
import { SeoMeta } from '../models/seo.js';
import { localityPath, propertyPath } from '../utils/slug.js';
import { getSettings, siteUrl } from '../services/seo/settings.js';
import { landingPath, typePageCounts } from '../services/seo/landing.js';
import { placeStats } from '../services/exploreService.js';
import { sellPath } from '../services/seo/sell.js';
import { KEY_PATH, indexNowEnabled, indexNowKey } from '../services/seo/indexnow.js';

const router = Router();
const PER_FILE = 10000;
const PAGES = ['/', '/buy', '/rent', '/commercial', '/projects', '/methodology', '/rera', '/contact', '/home-loans', '/home-loans/emi-calculator', '/property-value-calculator', '/rent-receipt-generator'];

const xmlEscape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const iso = (d) => (d ? new Date(d).toISOString() : '');

let cache = new Map();
export const clearSitemapCache = () => {
  cache = new Map();
};

async function cached(key, build) {
  const s = await getSettings();
  const ttl = s.autoSitemap ? 3600e3 : 6 * 3600e3;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.xml;
  const xml = await build(s);
  cache.set(key, { at: Date.now(), xml });
  return xml;
}

function urlset(urls, { images = false } = {}) {
  const body = urls
    .map((u) => {
      const lastmod = u.lastmod ? `\n    <lastmod>${iso(u.lastmod)}</lastmod>` : '';
      const imgs = (u.images || []).map((i) => `\n    <image:image><image:loc>${xmlEscape(i)}</image:loc></image:image>`).join('');
      return `  <url>\n    <loc>${xmlEscape(u.loc)}</loc>${lastmod}${imgs}\n  </url>`;
    })
    .join('\n');
  const ns = images ? ' xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"' : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${ns}>\n${body}\n</urlset>\n`;
}

const listingFilter = (s) => ({ status: 'active', ...(s.countDemoListings ? {} : { isDemo: { $ne: true } }) });

async function excludedListings() {
  // Listings an admin set to noindex.
  const rows = await SeoMeta.find({ kind: 'property', locked: 'robots', robots: /^noindex/ }).select('refId').lean();
  return rows.map((r) => r.refId).filter(Boolean);
}

async function landingUrls(base, typed) {
  const rows = await SeoMeta.find({ kind: 'landing', indexable: true, status: { $ne: 'removed' } }).select('path updatedAt landing').sort({ 'landing.real': -1 }).lean();
  return rows.filter((r) => Boolean(r.landing?.propertyType || r.landing?.bedrooms) === typed).map((r) => ({ loc: `${base}${r.path}`, lastmod: r.updatedAt }));
}

const FILES = {
  pages: async () => urlset(PAGES.map((p) => ({ loc: `${siteUrl()}${p}` }))),
  locations: async () => urlset(await landingUrls(siteUrl(), false)),
  categories: async () => urlset(await landingUrls(siteUrl(), true)),
  types: async (s) => {
    const counts = await typePageCounts(s);
    const rows = Object.entries(counts).filter(([, c]) => c.count >= s.minListingsForIndex).sort((a, b) => b[1].count - a[1].count);
    return urlset(rows.map(([path, c]) => ({ loc: `${siteUrl()}${path}`, lastmod: c.lastmod })));
  },
  projects: async () => {
    const rows = await Project.find().select('slug updatedAt').lean();
    return urlset(rows.map((p) => ({ loc: `${siteUrl()}/projects/${p.slug}`, lastmod: p.updatedAt })));
  },
  localities: async (s) => {
    const rows = await Property.aggregate([
      { $match: { ...listingFilter(s), city: { $nin: [null, ''] }, locality: { $nin: [null, ''] } } },
      { $group: { _id: { city: '$city', locality: '$locality' }, n: { $sum: 1 }, lastmod: { $max: '$updatedAt' } } },
      { $match: { n: { $gte: s.minListingsForIndex } } },
      { $sort: { '_id.city': 1, '_id.locality': 1 } },
    ]);
    return urlset(rows.map((l) => ({ loc: `${siteUrl()}${localityPath(l._id.city, l._id.locality)}`, lastmod: l.lastmod })));
  },
};

// Places whose sell page may be indexed: the same listing bar as location pages.
async function sellPlaces(s) {
  const places = await placeStats();
  return places.filter((p) => p.count >= s.minListingsForIndex && (p.cityLike || p.type === 'locality')).sort((a, b) => b.count - a.count);
}
FILES.sell = async (s) => urlset((await sellPlaces(s)).map((p) => ({ loc: `${siteUrl()}${sellPath(p.slug)}` })));

async function propertiesFile(n, s) {
  const base = siteUrl();
  const rows = await Property.find({ ...listingFilter(s), _id: { $nin: await excludedListings() } })
    .select('_id slug placeSlug updatedAt images')
    .sort({ _id: 1 })
    .skip((n - 1) * PER_FILE)
    .limit(PER_FILE)
    .lean();
  const abs = (u) => (/^https?:\/\//.test(u) ? u : `${base}${u.startsWith('/') ? '' : '/'}${u}`);
  return urlset(rows.map((p) => ({ loc: `${base}${propertyPath(p)}`, lastmod: p.updatedAt, images: (p.images || []).slice(0, 10).map(abs) })), { images: true });
}

router.get('/sitemap.xml', async (req, res, next) => {
  try {
    const xml = await cached('index', async (s) => {
      const base = siteUrl();
      const [count, newest] = await Promise.all([Property.countDocuments(listingFilter(s)), Property.findOne(listingFilter(s)).sort({ updatedAt: -1 }).select('updatedAt').lean()]);
      const files = ['pages', ...Array.from({ length: Math.max(1, Math.ceil(count / PER_FILE)) }, (_, i) => `properties-${i + 1}`), 'locations', 'categories', 'types', 'projects', 'localities', 'sell'];
      const body = files.map((f) => `  <sitemap>\n    <loc>${xmlEscape(`${base}/sitemaps/${f}.xml`)}</loc>${f.startsWith('properties') && newest ? `\n    <lastmod>${iso(newest.updatedAt)}</lastmod>` : ''}\n  </sitemap>`).join('\n');
      return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</sitemapindex>\n`;
    });
    res.type('application/xml; charset=utf-8').send(xml);
  } catch (err) {
    next(err);
  }
});

router.get('/sitemaps/:file.xml', async (req, res, next) => {
  try {
    const name = req.params.file;
    const m = /^properties-(\d{1,4})$/.exec(name);
    if (!m && !FILES[name]) return res.status(404).type('text/plain').send('Not found');
    const xml = await cached(name, (s) => (m ? propertiesFile(Number(m[1]), s) : FILES[name](s)));
    return res.type('application/xml; charset=utf-8').send(xml);
  } catch (err) {
    return next(err);
  }
});

// What crawlers read first. The comment block documents every public address type; every indexable
// address is in the sitemaps. Private areas are disallowed; /api/ stays crawlable because pages load
// their content from it. Filtered views (?bedrooms=, ?minPrice=…) stay crawlable so engines can see
// their noindex; only parameters that multiply without adding content are blocked.
const ROBOTS_HEADER = [
  '# nookdoor: robots.txt',
  '#',
  '# Public pages (indexable ones are listed in the sitemaps below):',
  '#   /                                              home',
  '#   /buy  /rent  /commercial  /projects            sections',
  '#   /property-in-<state>-<city>/<listing>          listings',
  '#   /property-for-sale-in-<place>                  location pages (state, city, locality)',
  '#   /<type>-for-<sale|rent>-in-<place>             e.g. /flats-for-sale-in-noida',
  '#   /<n>-bhk-<type>-for-<sale|rent>-in-<place>     e.g. /3-bhk-flats-for-sale-in-noida',
  '#   /<type>-for-<sale|rent>                        e.g. /villas-for-sale, /plots-for-rent',
  '#   /projects/<project>                            new projects',
  '#   /locality/<city>/<locality>                    locality guides, e.g. /locality/noida/sector-62',
  '#   /home-loans  /home-loans/emi-calculator        tools: loans and EMI',
  '#   /property-value-calculator  /rent-receipt-generator',
  '#   /sell-property-in-<place>                      selling guide and asking prices, e.g. /sell-property-in-delhi',
  '#   /llms.txt                                      summary of the site for AI assistants',
  '#',
  '# AI assistants and their search crawlers are welcome on the same terms as search engines.',
  '#',
  '# Filter combinations (?bedrooms=, ?minPrice=, several types…) are marked noindex: they repeat',
  '# the pages above. New and changed listings are announced through the sitemaps and IndexNow.',
  '',
];
export const AI_CRAWLERS = [
  'GPTBot', // OpenAI training
  'OAI-SearchBot', // ChatGPT search
  'ChatGPT-User', // ChatGPT browsing on a user's request
  'ClaudeBot', // Anthropic
  'Claude-SearchBot',
  'Claude-User',
  'PerplexityBot',
  'Perplexity-User',
  'Google-Extended', // Gemini and Vertex AI use of Google-crawled pages
  'Applebot-Extended',
  'Bingbot', // Bing, which also feeds Copilot and ChatGPT search
  'CCBot', // Common Crawl, used by many AI models
];
export const ROBOTS_BASE = [
  ...AI_CRAWLERS.map((ua) => `User-agent: ${ua}`),
  'User-agent: *',
  'Allow: /',
  'Allow: /uploads/',
  'Disallow: /admin',
  'Disallow: /dashboard',
  'Disallow: /saved',
  'Disallow: /profile',
  'Disallow: /post',
  'Disallow: /login',
  'Disallow: /register',
  'Disallow: /forgot-password',
  'Disallow: /reset-password',
  'Disallow: /property/*/edit',
  'Disallow: /api/files/',
  'Disallow: /api/media/',
  'Disallow: /api/admin/',
  '# Sort orders, "near me" circles and site-search results: endless variants, nothing new to index',
  'Disallow: /*?sort=',
  'Disallow: /*&sort=',
  'Disallow: /*?near=',
  'Disallow: /*&near=',
  'Disallow: /*?radiusKm=',
  'Disallow: /*&radiusKm=',
  'Disallow: /*?q=',
  'Disallow: /*&q=',
  'Disallow: /search',
];

export async function robotsTxt() {
  const s = await getSettings();
  const extra = String(s.robotsExtra || '').trim();
  return `${ROBOTS_HEADER.join('\n')}\n${ROBOTS_BASE.join('\n')}\n${extra ? `\n# Added in the admin console\n${extra}\n` : ''}\nSitemap: ${siteUrl()}/sitemap.xml\n`;
}

router.get('/robots.txt', async (req, res, next) => {
  try {
    res.type('text/plain').send(await robotsTxt());
  } catch (err) {
    next(err);
  }
});

/*
 * /llms.txt (llmstxt.org): a short Markdown guide that AI assistants read to understand the site:
 * what nookdoor is, its main sections and tools, and the buy / rent / sell pages for the places
 * with the most listings. Built from live data; cached with the sitemaps.
 */
export async function llmsTxt() {
  const s = await getSettings();
  const base = siteUrl();
  const cities = (await placeStats()).filter((p) => p.cityLike && p.count > 0).sort((a, b) => b.count - a.count).slice(0, 25);
  // Counted like the city lines below (placeStats), so the numbers agree.
  const [listings, projects] = await Promise.all([Property.countDocuments({ status: 'active' }), Project.countDocuments()]);
  const line = (label, path, note = '') => `- [${label}](${base}${path})${note ? `: ${note}` : ''}`;
  return [
    '# nookdoor',
    '',
    `> nookdoor is an Indian property website for buying, renting and selling homes, plots and commercial property. It currently has ${listings} active listings${projects ? ` and ${projects} new projects` : ''}. Every listing page shows the asking price, price per sq ft compared with similar listings, nearby schools, hospitals and metro stations, rental-yield estimates and RERA registration status. Owners, agents and builders post listings free.`,
    '',
    'Prices on nookdoor are asking prices set by owners and agents, not registered sale prices. "RERA registration verified" means the number was matched against the state RERA authority\'s record.',
    '',
    '## Buy, rent and sell by city',
    '',
    ...cities.flatMap((p) => [
      line(`Property for sale in ${p.name}`, landingPath({ place: p.slug, listingType: 'sale' }), `${p.sale} listings`),
      line(`Property for rent in ${p.name}`, landingPath({ place: p.slug, listingType: 'rent' }), `${p.rent} listings`),
      line(`Sell property in ${p.name}`, sellPath(p.slug), 'how to sell and current asking prices'),
    ]),
    '',
    '## Sections',
    '',
    line('Buy property', '/buy', 'all properties for sale in India'),
    line('Rent property', '/rent', 'all properties for rent'),
    line('Commercial property', '/commercial', 'offices, shops and commercial spaces'),
    line('New projects', '/projects', 'new and under-construction projects with RERA details'),
    line('Post a property free', '/post', 'for owners, agents and builders'),
    '',
    '## Tools',
    '',
    line('Home loans', '/home-loans', 'loan eligibility, EMI, documents and steps'),
    line('EMI calculator', '/home-loans/emi-calculator'),
    line('Property value calculator', '/property-value-calculator', 'estimate from comparable asking prices'),
    line('Rent receipt generator', '/rent-receipt-generator', 'monthly receipts for HRA'),
    '',
    '## Guides',
    '',
    line('RERA verification and legal checklist', '/rera'),
    line('How nookdoor scores properties', '/methodology'),
    '',
    '## Optional',
    '',
    line('Sitemap', '/sitemap.xml', 'every indexable page'),
    line('Contact', '/contact'),
    '',
  ].join('\n');
}

router.get('/llms.txt', async (req, res, next) => {
  try {
    const text = await cached('llms', () => llmsTxt());
    res.type('text/plain; charset=utf-8').set('Cache-Control', 'public, max-age=3600').send(text);
  } catch (err) {
    next(err);
  }
});

// IndexNow ownership check: the engines fetch this file and compare it with the key we sent.
router.get(KEY_PATH, async (req, res, next) => {
  try {
    const s = await getSettings();
    if (!indexNowEnabled(s)) return res.status(404).type('text/plain').send('Not found');
    return res.type('text/plain').set('Cache-Control', 'public, max-age=3600').send(await indexNowKey());
  } catch (err) {
    return next(err);
  }
});

export default router;
