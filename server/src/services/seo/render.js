/*
 * What the server says about a public URL before any JavaScript runs:
 *   status   200, 301/302 (redirects, aliases, old addresses), 404 (unknown), 410 (deleted listing)
 *   head     <title>, meta description, canonical, robots, Open Graph, Twitter, JSON-LD
 * Express serves the built site (client/dist) through renderPage(), injecting this head into
 * index.html, so crawlers that do not run JavaScript still get the right tags and status codes.
 * The same values reach the browser through the APIs, so the rendered page shows the same head.
 */
import fs from 'node:fs';
import Property from '../../models/Property.js';
import { Project } from '../../models/index.js';
import { Redirect, SeoMeta } from '../../models/seo.js';
import { findBySlug } from '../locationService.js';
import { isId } from '../../utils/http.js';
import { localityPath, propertyPath } from '../../utils/slug.js';
import { findLocality } from '../../controllers/localityController.js';
import { propertyFacts } from './facts.js';
import { landingCrumbs, landingNoun, landingPath, listingFilter, parseLanding, parseTypePage, resolveLanding, searchAddress, typePageCounts, typePagePath } from './landing.js';
import { landingBody, propertyBody, sellBody, simpleBody } from './snapshot.js';
import { resolveSell, sellPath, SELL_PREFIX } from './sell.js';
import { placeStats } from '../exploreService.js';
import { landingGraph, listingGraph, siteGraph } from './schema.js';
import { getSettings, siteUrl } from './settings.js';

const DEFAULT_DESCRIPTION = 'nookdoor helps you buy, sell and rent homes, apartments, villas and plots across India.';

const PUBLIC_PAGES = {
  '/': ['nookdoor – Buy, Sell & Rent Property in India', DEFAULT_DESCRIPTION],
  '/buy': ['Properties for Sale in India | nookdoor', 'Browse flats, houses, villas and plots for sale with price insights and RERA status.'],
  '/rent': ['Properties for Rent in India | nookdoor', 'Browse flats and houses for rent with photos, rents and locality insights.'],
  '/commercial': ['Commercial Property for Sale and Rent | nookdoor', 'Offices, shops and commercial spaces for sale and rent across India.'],
  '/projects': ['New Projects in India | nookdoor', 'New and under-construction residential projects with RERA details.'],
  '/methodology': ['How nookdoor Scores Properties | nookdoor', 'How nookdoor calculates price insights, scores and RERA checks.'],
  '/rera': ['RERA Verification Explained | nookdoor', 'What RERA registration means and how nookdoor checks it.'],
  '/contact': ['Contact nookdoor', 'Get in touch with the nookdoor team.'],
  '/assistant': ['Property Assistant | nookdoor', 'Ask questions about listings, localities and buying or renting property.'],
  '/search': ['Search Properties | nookdoor', DEFAULT_DESCRIPTION],
  '/compare': ['Compare Properties | nookdoor', 'Compare listings side by side.'],
  '/home-loans': ['Home Loans: Eligibility, EMI & Documents | nookdoor', 'Check how much home loan you can get, your monthly EMI, the documents banks ask for and the steps from application to disbursal.'],
  '/home-loans/emi-calculator': ['Home Loan EMI Calculator | nookdoor', 'Calculate your home loan EMI, total interest and year-by-year repayment schedule.'],
  '/property-value-calculator': ['Property Value Calculator | nookdoor', 'Estimate a property’s value from current asking prices of comparable listings in its locality.'],
  '/rent-receipt-generator': ['Rent Receipt Generator for HRA | nookdoor', 'Create monthly rent receipts for HRA claims and print them or save them as PDF. Free, nothing is stored.'],
};
const PRIVATE = /^\/(admin|dashboard|saved|profile|post|login|register|forgot-password|reset-password)(\/|$)|^\/property\/[^/]+\/edit$/;

/* ---------------- redirects ---------------- */

let redirectCache = { at: 0, map: new Map() };
export const clearRedirectCache = () => {
  redirectCache = { at: 0, map: new Map() };
};
async function redirectFor(path) {
  if (Date.now() - redirectCache.at > 60000) {
    const rows = await Redirect.find({}).select('from to code').lean();
    redirectCache = { at: Date.now(), map: new Map(rows.map((r) => [r.from, r])) };
  }
  const r = redirectCache.map.get(path);
  if (r) Redirect.updateOne({ _id: r._id }, { $inc: { hits: 1 }, $set: { lastHitAt: new Date() } }).catch(() => {});
  return r || null;
}

/** Record a moved page. Earlier redirects to `from` are pointed at `to` so there are no chains. */
export async function addRedirect(from, to, { code = 301, source = 'auto', note = '' } = {}) {
  if (!from || !to || from === to) return;
  await Redirect.updateMany({ to: from }, { $set: { to } });
  await Redirect.deleteMany({ from: to }); // the new address is live again
  await Redirect.updateOne({ from }, { $set: { to, code, source, note } }, { upsert: true });
  clearRedirectCache();
}

/* ---------------- head for one page ---------------- */

const clip = (s, n) => (String(s || '').length > n ? `${String(s).slice(0, n - 1).replace(/\s+\S*$/, '')}…` : String(s || ''));

function headFromMeta(meta, site) {
  return {
    title: meta.title,
    description: meta.metaDescription,
    canonical: meta.canonical || `${site}${meta.path}`,
    robots: meta.robots || (meta.indexable ? 'index,follow' : 'noindex,follow'),
    og: { type: meta.kind === 'property' ? 'product' : 'website', title: meta.og?.title || meta.title, description: meta.og?.description || meta.metaDescription, image: meta.og?.image || '', url: `${site}${meta.path}` },
    twitter: { card: meta.twitter?.card || 'summary', title: meta.twitter?.title || meta.title, description: meta.twitter?.description || meta.metaDescription, image: meta.twitter?.image || '' },
    jsonLd: meta.jsonLd ? [meta.jsonLd] : [],
  };
}

/** Published SEO fields of a listing, for the property API (null when nothing is published). */
export function publicSeo(meta) {
  if (!meta || meta.status !== 'published') return null;
  return {
    title: meta.title,
    metaDescription: meta.metaDescription,
    h1: meta.h1,
    canonical: meta.canonical,
    robots: meta.robots,
    og: meta.og,
    twitter: meta.twitter,
    images: (meta.images || []).map((i) => ({ url: i.url, alt: i.alt, title: i.title })),
    faq: meta.faq || [],
    internalLinks: meta.internalLinks || [],
    jsonLd: meta.jsonLd,
  };
}

async function propertyPage(slugOrId, pathname, site, settings) {
  const property = await Property.findOne(isId(slugOrId) ? { _id: slugOrId } : { slug: slugOrId }).sort({ createdAt: -1 }).populate('project', 'name slug');
  if (!property) {
    const gone = await SeoMeta.exists({ kind: 'property', path: pathname, status: 'removed' });
    return { status: gone ? 410 : 404 };
  }
  if (['draft', 'paused', 'archived'].includes(property.status)) return { status: 404 };
  const path = propertyPath(property);
  if (path !== pathname && !path.startsWith('/property/')) return { status: 301, location: path };

  const meta = await SeoMeta.findOne({ key: `property:${property._id}` }).lean();
  const noindex = property.status !== 'active' || (property.isDemo && !settings.countDemoListings);
  const placeLinks = [
    property.locality && property.city ? { label: `${property.locality}, ${property.city}: prices and locality guide`, href: localityPath(property.city, property.locality) } : null,
    { label: `More property ${property.listingType === 'rent' ? 'for rent' : 'for sale'} on nookdoor`, href: property.listingType === 'rent' ? '/rent' : '/buy' },
  ].filter(Boolean);
  const body = propertyBody(property, { crumbs: [{ name: 'Home', path: '/' }, { name: property.title, path }], placeLinks });
  if (meta?.status === 'published') {
    const head = headFromMeta(meta, site);
    if (noindex) head.robots = 'noindex,follow';
    return { status: 200, head, body };
  }
  // Not generated or not approved yet: the listing's own text, and schema built from its facts.
  const f = propertyFacts(property);
  const title = `${clip(property.title, 48)} | nookdoor`;
  const description = clip(property.description || `${property.title} in ${property.locality}, ${property.city}.`, 160);
  const image = f.images[0] ? (/^https?:/.test(f.images[0]) ? f.images[0] : `${site}${f.images[0]}`) : '';
  return {
    status: 200,
    head: {
      title,
      description,
      canonical: `${site}${path}`,
      robots: noindex ? 'noindex,follow' : 'index,follow',
      og: { type: 'product', title: property.title, description, image, url: `${site}${path}` },
      twitter: { card: image ? 'summary_large_image' : 'summary', title: property.title, description, image },
      jsonLd: [listingGraph(f, { site, path, title, description, h1: property.title, crumbs: [{ name: 'Home', path: '/' }, { name: property.title, path }] })],
    },
    body,
  };
}

async function landingPage(slug, site, settings, query) {
  const r = await resolveLanding(slug, settings, { withStats: false });
  if (r.status !== 200) return r;
  const meta = await SeoMeta.findOne({ key: `landing:${r.path}` }).lean();
  const page = Number(query.get('page')) || 1;
  const filtered = [...query.keys()].some((k) => k !== 'page');
  let head;
  if (meta?.status === 'published') head = headFromMeta(meta, site);
  else {
    const title = `${r.h1} | nookdoor`;
    const description = `Browse ${r.total} ${landingNoun(r.landing, r.total)} ${r.landing.listingType === 'rent' ? 'for rent' : 'for sale'} in ${r.label} on nookdoor, with photos, price insights and RERA status.`;
    head = {
      title,
      description,
      canonical: `${site}${r.path}`,
      robots: r.indexable ? 'index,follow' : 'noindex,follow',
      og: { type: 'website', title: r.h1, description, image: '', url: `${site}${r.path}` },
      twitter: { card: 'summary', title: r.h1, description, image: '' },
      jsonLd: [landingGraph({ site, path: r.path, title, description, crumbs: landingCrumbs(r) })],
    };
  }
  // Index state follows the listings now, not when the record was generated.
  head.robots = r.indexable && !filtered ? 'index,follow' : 'noindex,follow';
  if (page > 1) {
    head.canonical = `${site}${r.path}?page=${page}`;
    head.title = `${head.title.replace(/ \| nookdoor$/, '')} – Page ${page} | nookdoor`;
  }
  const l = r.landing;
  const items = await Property.find(listingFilter(l, r.node._id, { countDemo: Boolean(settings.countDemoListings) || r.real === 0 }))
    .select('title price listingType areaSqft locality city slug placeSlug')
    .sort({ createdAt: -1 })
    .skip((page - 1) * 20)
    .limit(20)
    .lean();
  const sale = l.listingType !== 'rent';
  const intro = meta?.status === 'published' && meta.intro ? meta.intro : `${sale ? 'Buy' : 'Rent'} ${landingNoun(l, 2)} in ${r.label}: ${r.total} ${landingNoun(l, r.total)} ${sale ? 'for sale' : 'for rent'} on nookdoor, with photos, asking prices, price per sq ft and RERA status.`;
  const links = [
    { label: `Property ${sale ? 'for rent' : 'for sale'} in ${r.label}`, href: landingPath({ place: l.place, listingType: sale ? 'rent' : 'sale' }) },
    { label: `Sell property in ${r.label}`, href: sellPath(l.place) },
    r.parentPath ? { label: 'All property in this area', href: r.parentPath } : null,
  ].filter(Boolean);
  return { status: 200, head, body: landingBody({ h1: meta?.status === 'published' && meta.h1 ? meta.h1 : r.h1, intro, items, total: r.total, links, crumbs: landingCrumbs(r) }) };
}

const basic = (title, description, canonical, robots = 'index,follow', jsonLd = []) => ({
  title,
  description,
  canonical,
  robots,
  og: { type: 'website', title, description, image: '', url: canonical },
  twitter: { card: 'summary', title, description, image: '' },
  jsonLd,
});

/** Status and head for a path (with optional query string). Never throws for bad input. */
export async function resolvePage(rawUrl) {
  const site = siteUrl();
  const u = new URL(rawUrl, 'http://x');
  let pathname;
  try {
    pathname = decodeURIComponent(u.pathname);
  } catch {
    return { status: 404, head: basic('Page not found | nookdoor', DEFAULT_DESCRIPTION, `${site}/`, 'noindex,follow') };
  }
  if (pathname.length > 1 && pathname.endsWith('/')) return { status: 301, location: pathname.replace(/\/+$/, '') + u.search };

  const redirect = await redirectFor(pathname);
  if (redirect) return { status: redirect.code, location: redirect.to + u.search };

  const settings = await getSettings();
  // No canonical on a 404: it would point search engines at an address that does not exist.
  const notFound = { status: 404, head: basic('Page not found | nookdoor', 'The page you are looking for does not exist.', '', 'noindex,follow') };
  const withHead = (r) => (r.status === 404 || r.status === 410 ? { ...notFound, status: r.status } : r);

  if (PRIVATE.test(pathname)) return { status: 200, head: basic('nookdoor', DEFAULT_DESCRIPTION, `${site}${pathname}`, 'noindex,nofollow') };
  // /buy?propertyType=villa → /villas-for-sale, /rent?listingType=sale → /buy, every type ticked → /buy.
  if (pathname === '/buy' || pathname === '/rent') {
    const target = searchAddress(u.searchParams.get('listingType') || (pathname === '/rent' ? 'rent' : 'sale'), u.searchParams);
    if (target !== pathname + u.search) return { status: 301, location: target };
  }
  if (PUBLIC_PAGES[pathname]) {
    const [title, description] = PUBLIC_PAGES[pathname];
    const filtered = [...u.searchParams.keys()].some((k) => k !== 'page');
    const links = pathname === '/' ? await cityLinks() : [];
    return { status: 200, head: basic(title, description, `${site}${pathname === '/' ? '/' : pathname}`, filtered ? 'noindex,follow' : 'index,follow', pathname === '/' ? [siteGraph(site)] : []), body: simpleBody(title.replace(/ [|–-] nookdoor$/, '').replace(/^nookdoor [–-] /, ''), description, links) };
  }

  // /sell-property-in-delhi: how to sell in a place, with its asking prices.
  if (pathname.startsWith(`/${SELL_PREFIX}`)) {
    const v = await resolveSell(pathname.slice(1), settings);
    if (v.status === 301) return { status: 301, location: v.location + u.search };
    if (v.status !== 200) return notFound;
    const head = basic(v.title, v.description, `${site}${v.path}`, v.indexable ? 'index,follow' : 'noindex,follow', [v.jsonLd]);
    return { status: 200, head, body: sellBody(v) };
  }

  // Category pages are flat (/commercial, /flats-for-sale-in-noida); nested forms such as
  // /commercial/commercial-properties are never used, so send them to the category page.
  if (/^\/commercial\/.+/.test(pathname)) return { status: 301, location: `/commercial${u.search}` };
  if (pathname === '/emi-calculator') return { status: 301, location: '/home-loans/emi-calculator' };

  let m = pathname.match(/^\/(?:property|property-in-[a-z0-9-]+)\/([^/]+)$/);
  if (m) return withHead(await propertyPage(m[1], pathname, site, settings));

  m = pathname.match(/^\/(buy|rent)\/([^/]+)$/);
  if (m) {
    const { node, canonical } = await findBySlug(m[2]);
    if (!node) return notFound;
    if (!canonical) return { status: 301, location: `/${m[1]}/${node.slug}${u.search}` };
    const target = landingPath({ place: node.slug, listingType: m[1] === 'rent' ? 'rent' : 'sale' });
    const title = `Property for ${m[1] === 'rent' ? 'Rent' : 'Sale'} in ${node.name} | nookdoor`;
    // Same listings as the place's own page, so its canonical points there (no noindex: Google advises against mixing the two).
    return { status: 200, head: basic(title, `Browse property for ${m[1] === 'rent' ? 'rent' : 'sale'} in ${node.name} on nookdoor.`, `${site}${target}`) };
  }

  m = pathname.match(/^\/projects\/([^/]+)$/);
  if (m) {
    const p = await Project.findOne({ slug: m[1] }).select('name city locality description developerName').lean();
    if (!p) return notFound;
    const description = clip(p.description || `${p.name} by ${p.developerName || 'the developer'} in ${p.locality}, ${p.city}.`, 160);
    return { status: 200, head: basic(`${clip(p.name, 30)}, ${p.locality}, ${p.city} | nookdoor`, description, `${site}${pathname}`), body: simpleBody(`${p.name}, ${p.locality}, ${p.city}`, p.description || description) };
  }

  m = pathname.match(/^\/locality\/([^/]+)\/([^/]+)$/);
  if (m) {
    // /locality/noida/sector-62; older "Noida/Sector 62" addresses move there.
    const found = await findLocality(m[1], m[2]);
    if (!found) return notFound;
    const path = localityPath(found.city, found.locality);
    if (path !== pathname) return { status: 301, location: path + u.search };
    const description = `Asking prices, listings and nearby places in ${found.locality}, ${found.city}.`;
    return { status: 200, head: basic(`${found.locality}, ${found.city}: Prices and Locality Guide | nookdoor`, description, `${site}${path}`), body: simpleBody(`${found.locality}, ${found.city}`, description) };
  }

  m = pathname.match(/^\/compare\/([a-z0-9-]+)$/);
  if (m) return { status: 200, head: basic('Compare Properties | nookdoor', 'Compare listings side by side.', `${site}${pathname}`, 'noindex,follow') };

  m = pathname.match(/^\/([a-z0-9-]+)$/);
  const typePage = m && parseTypePage(m[1]);
  if (typePage) {
    if (typePage.alias) return { status: 301, location: typePagePath(typePage.propertyType, typePage.listingType) + u.search };
    const act = typePage.listingType === 'rent' ? 'Rent' : 'Sale';
    const filtered = [...u.searchParams.keys()].some((k) => k !== 'page');
    // Same bar as location pages: indexed only with enough real listings (and then it is in the sitemap).
    const real = (await typePageCounts(settings))[pathname]?.count || 0;
    const thin = real < (settings?.minListingsForIndex ?? 3);
    return { status: 200, head: basic(`${typePage.label} for ${act} in India | nookdoor`, `Browse ${typePage.label.toLowerCase()} for ${act.toLowerCase()} across India with prices, photos and RERA status on nookdoor.`, `${site}${pathname}`, filtered || thin ? 'noindex,follow' : 'index,follow') };
  }
  if (m && parseLanding(m[1])) {
    const r = await landingPage(m[1], site, settings, u.searchParams);
    return r.status === 301 ? { ...r, location: r.location + u.search } : withHead(r);
  }
  return notFound;
}

/** Buy, rent and sell pages for the cities with the most listings (home page content). */
async function cityLinks() {
  const places = (await placeStats()).filter((p) => p.cityLike).sort((x, y) => y.count - x.count).slice(0, 12);
  return places.flatMap((p) => [
    { label: `Buy property in ${p.name}`, href: landingPath({ place: p.slug, listingType: 'sale' }) },
    { label: `Rent property in ${p.name}`, href: landingPath({ place: p.slug, listingType: 'rent' }) },
    { label: `Sell property in ${p.name}`, href: sellPath(p.slug) },
  ]);
}

/* ---------------- HTML ---------------- */

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Head tags for a resolved page. Marked data-ssr so the app replaces them once it starts. */
export function headTags(head) {
  const t = [];
  const meta = (attr, key, value) => value && t.push(`<meta ${attr}="${key}" content="${esc(value)}" data-ssr>`);
  meta('name', 'description', head.description);
  meta('name', 'robots', head.robots);
  if (head.canonical) t.push(`<link rel="canonical" href="${esc(head.canonical)}" data-ssr>`);
  meta('property', 'og:site_name', 'nookdoor');
  meta('property', 'og:type', head.og?.type);
  meta('property', 'og:title', head.og?.title);
  meta('property', 'og:description', head.og?.description);
  meta('property', 'og:url', head.og?.url);
  meta('property', 'og:image', head.og?.image);
  meta('name', 'twitter:card', head.twitter?.card);
  meta('name', 'twitter:title', head.twitter?.title);
  meta('name', 'twitter:description', head.twitter?.description);
  meta('name', 'twitter:image', head.twitter?.image);
  for (const j of head.jsonLd || []) t.push(`<script type="application/ld+json" data-ssr>${JSON.stringify(j).replace(/</g, '\\u003c')}</script>`);
  return t.join('\n    ');
}

/** index.html with this page's title and head tags in place of the defaults. */
export function injectHead(html, head) {
  if (!head) return html;
  return html
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${esc(head.title)}</title>`)
    .replace(/<meta\s+name="description"[\s\S]*?\/?>/i, '')
    .replace('</head>', `    ${headTags(head)}\n  </head>`);
}

/** Puts the page's readable content inside the app's root element (replaced when the app starts). */
export function injectBody(html, body) {
  if (!body) return html;
  return html.replace(/<div id="root"><\/div>/, () => `<div id="root">${body}</div>`);
}

/** Express handler serving the built site's index.html for every page route. */
export function renderPage(templatePath) {
  let cached = { mtime: 0, html: '' };
  const template = () => {
    const st = fs.statSync(templatePath);
    if (st.mtimeMs !== cached.mtime) cached = { mtime: st.mtimeMs, html: fs.readFileSync(templatePath, 'utf8') };
    return cached.html;
  };
  return async (req, res, next) => {
    if (!['GET', 'HEAD'].includes(req.method)) return next();
    try {
      const r = await resolvePage(req.originalUrl);
      if (r.status === 301 || r.status === 302) return res.redirect(r.status, r.location);
      res.status(r.status).set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      if (r.head?.robots?.startsWith('noindex')) res.set('X-Robots-Tag', r.head.robots);
      return res.send(injectBody(injectHead(template(), r.head), r.status === 200 ? r.body : ''));
    } catch (err) {
      return next(err);
    }
  };
}
