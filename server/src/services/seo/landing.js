/*
 * Location and category pages, e.g.
 *   /property-for-sale-in-noida            /property-for-rent-in-gurugram
 *   /flats-for-sale-in-sector-137-noida    /3-bhk-flats-for-sale-in-sector-62-noida
 *   /plots-for-sale-in-greater-noida       /offices-for-rent-in-bengaluru
 * Short forms (/flats-in-sector-137-noida, /3-bhk-flats-in-sector-62-noida) and aliases
 * (/property-for-rent-in-gurgaon) answer with a 301 to the canonical address.
 *
 * Thin and duplicate pages are kept out of the index: a page is indexable only when it has at least
 * settings.minListingsForIndex real (non-demo) active listings, and a BHK or type page that shows
 * exactly the same listings as its parent page is noindex (the parent is the useful one).
 */
import Property, { COMMERCIAL_TYPES } from '../../models/Property.js';
import Location from '../../models/Location.js';
import { Project } from '../../models/index.js';
import { breadcrumb, findBySlug } from '../locationService.js';
import { RESIDENTIAL } from './facts.js';

// URL word → listing filter. `canonical` is the word used in the canonical address.
export const LANDING_WORDS = {
  property: { label: 'Property', one: 'property' },
  flats: { propertyType: 'apartment', label: 'Flats', one: 'flat' },
  apartments: { propertyType: 'apartment', canonical: 'flats' },
  'builder-floors': { propertyType: 'builder-floor', label: 'Builder Floors', one: 'builder floor' },
  villas: { propertyType: 'villa', label: 'Villas', one: 'villa' },
  houses: { propertyType: 'independent-house', label: 'Independent Houses', one: 'house' },
  'independent-houses': { propertyType: 'independent-house', canonical: 'houses' },
  plots: { propertyType: 'plot', label: 'Plots', one: 'plot' },
  offices: { propertyType: 'office', label: 'Office Spaces', one: 'office space' },
  shops: { propertyType: 'retail-shop', label: 'Shops', one: 'shop' },
  'commercial-property': { propertyType: 'commercial', label: 'Commercial Property', one: 'commercial property', group: COMMERCIAL_TYPES },
};
const WORD_OF_TYPE = Object.fromEntries(Object.entries(LANDING_WORDS).filter(([, v]) => v.propertyType && !v.canonical).map(([k, v]) => [v.propertyType, k]));
const BHK_WORDS = new Set(['property', 'flats', 'builder-floors', 'villas', 'houses']);
export const PLACE_TYPES = new Set(['state', 'district', 'city', 'town', 'locality', 'village']);

const RE = /^(?:(\d{1,2})-bhk-)?([a-z-]+?)(?:-for-(sale|rent))?-in-([a-z0-9][a-z0-9-]*)$/;

/** Parse a landing slug (no leading slash). null when it is not one. */
export function parseLanding(slug) {
  const m = RE.exec(String(slug || '').toLowerCase());
  if (!m) return null;
  const [, bhk, word, act, place] = m;
  const def = LANDING_WORDS[word];
  if (!def) return null;
  const canonicalWord = def.canonical || word;
  const bedrooms = bhk ? Number(bhk) : 0;
  if (bedrooms && (!BHK_WORDS.has(canonicalWord) || bedrooms < 1 || bedrooms > 10)) return null;
  return { word: canonicalWord, propertyType: LANDING_WORDS[canonicalWord].propertyType || '', bedrooms, listingType: act === 'rent' ? 'rent' : 'sale', place };
}

export function landingSlug({ bedrooms = 0, propertyType = '', listingType = 'sale', place }) {
  const word = propertyType ? WORD_OF_TYPE[propertyType] : 'property';
  if (!word || !place) return '';
  return `${bedrooms ? `${bedrooms}-bhk-` : ''}${word}-for-${listingType === 'rent' ? 'rent' : 'sale'}-in-${place}`;
}

export const landingPath = (l) => `/${landingSlug(l)}`;

/*
 * Nationwide type pages: /villas-for-sale, /flats-for-rent, /commercial-property-for-sale.
 * They replace query addresses such as /buy?propertyType=villa.
 */
const TYPE_RE = /^([a-z-]+?)-for-(sale|rent)$/;

/** { word, propertyType, listingType, label } for a type page slug, or null. Aliases give `alias`. */
export function parseTypePage(slug) {
  const m = TYPE_RE.exec(String(slug || ''));
  // "property-for-sale" is /buy and /rent, not a type page.
  const def = m && m[1] !== 'property' && LANDING_WORDS[m[1]];
  if (!def) return null;
  const word = def.canonical || m[1];
  return { word, propertyType: LANDING_WORDS[word].propertyType, listingType: m[2], label: LANDING_WORDS[word].label, alias: word !== m[1] };
}

/** /villas-for-sale for ('villa', 'sale'); '' for an unknown type. */
export function typePagePath(propertyType, listingType = 'sale') {
  const word = WORD_OF_TYPE[propertyType];
  return word ? `/${word}-for-${listingType === 'rent' ? 'rent' : 'sale'}` : '';
}

/**
 * The address of a nationwide search (same rules as client/src/utils/landing.js searchUrl):
 * the type goes into the path when one type (or the commercial group) is picked, buy/rent is
 * the path, every type ticked is no type filter. Other filters stay in the query.
 */
export function searchAddress(listingType, params) {
  const rent = listingType === 'rent';
  const q = new URLSearchParams(params);
  q.delete('listingType');
  let types = (q.get('propertyType') || '').split(',').filter(Boolean);
  const all = Object.keys(WORD_OF_TYPE);
  const same = (a, b) => a.length === b.length && b.every((x) => a.includes(x));
  if (same(types, all)) types = [];
  let path = rent ? '/rent' : '/buy';
  if (types.length === 1 && WORD_OF_TYPE[types[0]]) path = typePagePath(types[0], listingType);
  else if (types.length && same(types, COMMERCIAL_TYPES)) path = typePagePath('commercial', listingType);
  if (path === '/buy' || path === '/rent') {
    if (types.length) q.set('propertyType', types.join(','));
    else q.delete('propertyType');
  } else q.delete('propertyType');
  const qs = q.toString();
  return qs ? `${path}?${qs}` : path;
}

/**
 * Real (non-demo) active listings behind each nationwide type page, e.g. { '/villas-for-sale': { count: 4, lastmod } }.
 * A type page is indexable, and listed in the sitemap, with at least settings.minListingsForIndex.
 */
export async function typePageCounts(settings) {
  const match = { status: 'active', ...(settings?.countDemoListings ? {} : { isDemo: { $ne: true } }) };
  const rows = await Property.aggregate([{ $match: match }, { $group: { _id: { t: '$propertyType', l: '$listingType' }, n: { $sum: 1 }, lastmod: { $max: '$updatedAt' } } }]);
  const out = {};
  const add = (path, n, lastmod) => {
    if (!path) return;
    const cur = out[path] || { count: 0, lastmod: null };
    out[path] = { count: cur.count + n, lastmod: !cur.lastmod || lastmod > cur.lastmod ? lastmod : cur.lastmod };
  };
  for (const r of rows) {
    add(typePagePath(r._id.t, r._id.l), r.n, r.lastmod);
    if (COMMERCIAL_TYPES.includes(r._id.t) && r._id.t !== 'commercial') add(typePagePath('commercial', r._id.l), r.n, r.lastmod);
  }
  return out;
}

export const TYPE_PAGE_PATHS = Object.keys(WORD_OF_TYPE).flatMap((t) => [typePagePath(t, 'sale'), typePagePath(t, 'rent')]);

/** "13 properties", "1 flat", "5 3 BHK flats" → the noun part: "properties", "flat", "3 BHK flats". */
export function landingNoun(l, n) {
  const def = LANDING_WORDS[l.propertyType ? WORD_OF_TYPE[l.propertyType] : 'property'];
  const bhk = l.bedrooms ? `${l.bedrooms} BHK ` : '';
  if (n === 1) return `${bhk}${def.one}`;
  return `${bhk}${def.label === 'Property' ? 'properties' : def.label.toLowerCase()}`;
}

/** "3 BHK Flats for Sale in Sector 62, Noida" */
export function landingHeading(l, placeLabel) {
  const def = LANDING_WORDS[l.propertyType ? WORD_OF_TYPE[l.propertyType] : 'property'];
  return `${l.bedrooms ? `${l.bedrooms} BHK ` : ''}${def.label} for ${l.listingType === 'rent' ? 'Rent' : 'Sale'} in ${placeLabel}`;
}

export function listingFilter(l, nodeId, { countDemo = false } = {}) {
  const f = { status: 'active', listingType: l.listingType, $or: [{ locationId: nodeId }, { ancestors: nodeId }] };
  if (l.propertyType === 'commercial') f.propertyType = { $in: COMMERCIAL_TYPES };
  else if (l.propertyType) f.propertyType = l.propertyType;
  if (l.bedrooms) f.bedrooms = l.bedrooms;
  if (!countDemo) f.isDemo = { $ne: true };
  return f;
}

/** "Sector 62, Noida" for a locality, "Noida" for a city. */
export function placeLabel(node, crumbs) {
  if (['locality', 'village'].includes(node.type)) {
    const city = [...crumbs].reverse().find((c) => ['city', 'town', 'district'].includes(c.type));
    if (city && !node.name.toLowerCase().includes(city.name.toLowerCase())) return `${node.name}, ${city.name}`;
  }
  return node.name;
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

/** Numbers about the listings on a page; the page intro is written from these. */
export async function landingStats(filter, node) {
  const docs = await Property.find(filter).select('price areaSqft bedrooms propertyType furnishing constructionStatus rera.status locality title slug placeSlug createdAt').sort({ createdAt: -1 }).limit(2000).lean();
  const sale = filter.listingType === 'sale';
  const count = (key) => docs.reduce((m, d) => (d[key] ? m.set(d[key], (m.get(d[key]) || 0) + 1) : m), new Map());
  const top = (m, n = 5) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => ({ key: k, count: v }));
  const ppsf = sale ? docs.filter((d) => d.areaSqft).map((d) => Math.round(d.price / d.areaSqft)) : [];
  const projects = node ? await Project.countDocuments({ $or: [{ locationId: node._id }, { ancestors: node._id }], status: { $ne: 'completed' } }).catch(() => 0) : 0;
  return {
    count: docs.length,
    minPrice: docs.length ? Math.min(...docs.map((d) => d.price)) : null,
    maxPrice: docs.length ? Math.max(...docs.map((d) => d.price)) : null,
    medianPrice: median(docs.map((d) => d.price)),
    medianPpsf: median(ppsf),
    bhk: top(count('bedrooms')),
    types: top(count('propertyType')),
    furnishing: top(count('furnishing'), 3),
    localities: ['locality', 'village'].includes(node?.type) ? [] : top(count('locality'), 6),
    ready: docs.filter((d) => d.constructionStatus === 'ready').length,
    underConstruction: docs.filter((d) => d.constructionStatus === 'under-construction').length,
    reraVerified: docs.filter((d) => d.rera?.status === 'verified').length,
    newestAt: docs[0]?.createdAt || null,
    projects,
    sample: docs.slice(0, 20).map((d) => ({ name: d.title, slug: d.slug, placeSlug: d.placeSlug })),
  };
}

/**
 * Everything about one landing slug. Returns { status: 404 } | { status: 301, location } |
 * { status: 200, slug, path, node, crumbs, landing, label, h1, total, real, stats, indexable, reason, parentPath }.
 */
export async function resolveLanding(slug, settings, { withStats = true } = {}) {
  const parsed = parseLanding(slug);
  if (!parsed) return { status: 404 };
  const { node, canonical } = await findBySlug(parsed.place);
  if (!node || !PLACE_TYPES.has(node.type)) return { status: 404 };
  const landing = { ...parsed, place: node.slug };
  const canonicalSlug = landingSlug(landing);
  if (!canonical || canonicalSlug !== slug) return { status: 301, location: `/${canonicalSlug}` };

  const crumbs = await breadcrumb(node);
  const label = placeLabel(node, crumbs);
  const countDemo = Boolean(settings?.countDemoListings);
  const [real, total] = await Promise.all([Property.countDocuments(listingFilter(landing, node._id, { countDemo })), Property.countDocuments(listingFilter(landing, node._id, { countDemo: true }))]);

  // A BHK page's parent is the type page; a type page's parent is the "property" page.
  const parent = landing.bedrooms ? { ...landing, bedrooms: 0 } : landing.propertyType ? { ...landing, propertyType: '' } : null;
  const parentReal = parent ? await Property.countDocuments(listingFilter(parent, node._id, { countDemo })) : null;
  const min = settings?.minListingsForIndex ?? 3;
  let reason = '';
  if (real < min) reason = total > real ? `Only ${real} real listings (${total - real} demo); needs ${min}` : `Only ${real} listings; needs ${min}`;
  else if (parent && parentReal === real) reason = `Shows the same ${real} listings as ${landingPath(parent)}`;

  const out = {
    status: 200,
    slug,
    path: `/${slug}`,
    node,
    crumbs,
    landing: { ...landing, placeName: label, cityName: crumbs.find((c) => ['city', 'town'].includes(c.type))?.name || '', placeType: node.type },
    label,
    h1: landingHeading(landing, label),
    total,
    real,
    indexable: !reason,
    reason,
    parentPath: parent ? landingPath(parent) : '',
  };
  if (withStats) out.stats = await landingStats(listingFilter(landing, node._id, { countDemo: countDemo || real === 0 }), node);
  return out;
}

/** Breadcrumb trail for a landing page: Home › state › city › locality › this page. */
export function landingCrumbs(r) {
  const act = r.landing.listingType === 'rent' ? 'rent' : 'sale';
  const trail = [{ name: 'Home', path: '/' }];
  for (const c of r.crumbs.filter((c) => ['state', 'city', 'town', 'locality', 'village'].includes(c.type))) {
    trail.push({ name: c.name, path: `/property-for-${act}-in-${c.slug}` });
  }
  const last = trail[trail.length - 1];
  if (last.path === r.path) last.name = r.h1;
  else trail.push({ name: r.h1, path: r.path });
  return trail;
}

/**
 * Landing pages worth having: every place × sale/rent × (all | type | BHK + type) combination with at
 * least `min` listings. One aggregate over active listings. Returns [{ slug, count }], capped.
 */
export async function qualifyingLandings(settings, { cap = 3000 } = {}) {
  const min = settings.minListingsForIndex ?? 3;
  const match = { status: 'active', ...(settings.countDemoListings ? {} : { isDemo: { $ne: true } }) };
  const rows = await Property.aggregate([
    { $match: match },
    { $project: { listingType: 1, propertyType: 1, bedrooms: 1, places: { $setUnion: [{ $ifNull: ['$ancestors', []] }, { $cond: [{ $ifNull: ['$locationId', false] }, ['$locationId'], []] }] } } },
    { $unwind: '$places' },
    { $group: { _id: { p: '$places', l: '$listingType', t: '$propertyType', b: '$bedrooms' }, n: { $sum: 1 } } },
  ]);
  const nodes = await Location.find({ _id: { $in: [...new Set(rows.map((r) => String(r._id.p)))] }, type: { $in: [...PLACE_TYPES] } }).select('slug type').lean();
  const slugOf = new Map(nodes.map((n) => [String(n._id), n.slug]));
  const counts = new Map();
  const bump = (l, n) => {
    const s = landingSlug(l);
    if (s) counts.set(s, (counts.get(s) || 0) + n);
  };
  for (const r of rows) {
    const place = slugOf.get(String(r._id.p));
    if (!place) continue;
    const base = { place, listingType: r._id.l };
    const type = COMMERCIAL_TYPES.includes(r._id.t) && !WORD_OF_TYPE[r._id.t] ? 'commercial' : r._id.t;
    bump(base, r.n);
    bump({ ...base, propertyType: type }, r.n);
    if (COMMERCIAL_TYPES.includes(r._id.t) && type !== 'commercial') bump({ ...base, propertyType: 'commercial' }, r.n);
    if (r._id.b && RESIDENTIAL.includes(r._id.t)) {
      bump({ ...base, propertyType: type, bedrooms: r._id.b }, r.n);
      bump({ ...base, bedrooms: r._id.b }, r.n);
    }
  }
  return [...counts]
    .filter(([, n]) => n >= min)
    .sort((a, b) => b[1] - a[1])
    .slice(0, cap)
    .map(([slug, count]) => ({ slug, count }));
}
