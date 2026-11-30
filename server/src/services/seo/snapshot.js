/*
 * Readable page content put inside <div id="root"> before the app starts.
 *
 * Search engines that run JavaScript see the full app anyway; AI crawlers (GPTBot, ClaudeBot,
 * PerplexityBot…) and link previews mostly do not, so without this they would find an empty page.
 * The app replaces this markup as soon as it mounts. Content mirrors what the page shows: facts
 * from the listing or the place, never extra claims.
 */
import { formatINR, propertyTypeLabel } from '../../utils/format.js';
import { propertyPath } from '../../utils/slug.js';

export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const a = (href, text) => `<a href="${esc(href)}">${esc(text)}</a>`;
const ul = (items) => (items.length ? `<ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>` : '');

const NAV = [
  ['/buy', 'Buy'],
  ['/rent', 'Rent'],
  ['/commercial', 'Commercial'],
  ['/projects', 'New projects'],
  ['/post', 'Post property free'],
  ['/home-loans', 'Home loans'],
];

function page(main, crumbs = []) {
  const trail = crumbs.length > 1 ? `<nav aria-label="Breadcrumb">${crumbs.map((c, i) => (i < crumbs.length - 1 && c.path ? a(c.path, c.name) : esc(c.name))).join(' › ')}</nav>` : '';
  return `<div class="ssr-page"><header><a href="/"><strong>nookdoor</strong></a> <nav>${NAV.map(([h, t]) => a(h, t)).join(' · ')}</nav></header>${trail}<main>${main}</main></div>`;
}

const money = (p) => `${formatINR(p.price)}${p.listingType === 'rent' ? ' per month' : ''}`;

/** A listing page. `p` is the Property document (lean or not). */
export function propertyBody(p, { crumbs = [], placeLinks = [] } = {}) {
  const facts = [
    ['Price', money(p)],
    ['Type', `${propertyTypeLabel(p.propertyType)} for ${p.listingType === 'rent' ? 'rent' : 'sale'}`],
    p.bedrooms ? ['Bedrooms', `${p.bedrooms} BHK`] : null,
    p.bathrooms ? ['Bathrooms', String(p.bathrooms)] : null,
    p.areaSqft ? ['Built-up area', `${p.areaSqft.toLocaleString('en-IN')} sq ft`] : null,
    p.carpetAreaSqft ? ['Carpet area', `${p.carpetAreaSqft.toLocaleString('en-IN')} sq ft`] : null,
    p.price && p.areaSqft && p.listingType === 'sale' ? ['Price per sq ft', `₹${Math.round(p.price / p.areaSqft).toLocaleString('en-IN')}`] : null,
    p.furnishing ? ['Furnishing', String(p.furnishing).replace(/-/g, ' ')] : null,
    p.constructionStatus ? ['Status', p.constructionStatus === 'ready' ? 'Ready to move' : 'Under construction'] : null,
    ['Location', [p.locality, p.city, p.state].filter(Boolean).join(', ')],
    p.rera?.number ? ['RERA registration', `${p.rera.number}${p.rera.status === 'verified' ? ' (verified against the state RERA record)' : ''}`] : null,
  ].filter(Boolean);
  const amenities = (p.amenities || []).slice(0, 20).map((x) => esc(String(x).replace(/-/g, ' ')));
  const main = [
    `<h1>${esc(p.title)}</h1>`,
    `<p><strong>${esc(money(p))}</strong> · ${esc([p.locality, p.city].filter(Boolean).join(', '))}</p>`,
    `<dl>${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`,
    p.description ? `<h2>About this property</h2><p>${esc(String(p.description).slice(0, 3000))}</p>` : '',
    amenities.length ? `<h2>Amenities</h2>${ul(amenities)}` : '',
    `<p>Contact the ${esc(p.postedByRole === 'admin' ? 'lister' : p.postedByRole || 'lister')} through nookdoor to ask questions or book a site visit. Prices are as asked by the lister.</p>`,
    placeLinks.length ? `<h2>More in ${esc(p.locality || p.city)}</h2>${ul(placeLinks.map((l) => a(l.href, l.label)))}` : '',
  ];
  return page(main.join(''), crumbs);
}

/** A location or category page with its listings. */
export function landingBody({ h1, intro, items = [], total = 0, links = [], crumbs = [] }) {
  const rows = items.map((p) => `${a(propertyPath(p), p.title)} – ${esc(money(p))}${p.areaSqft ? `, ${p.areaSqft.toLocaleString('en-IN')} sq ft` : ''}${p.locality ? `, ${esc(p.locality)}` : ''}`);
  const main = [
    `<h1>${esc(h1)}</h1>`,
    intro ? `<p>${esc(intro)}</p>` : '',
    total ? `<p>${total} ${total === 1 ? 'property' : 'properties'} listed on nookdoor.</p>` : '<p>No active listings here right now. Save a search on nookdoor to hear about new ones.</p>',
    ul(rows),
    links.length ? `<h2>Related pages</h2>${ul(links.map((l) => a(l.href, l.label)))}` : '',
  ];
  return page(main.join(''), crumbs);
}

/** A "sell property in <place>" page (see sell.js). */
export function sellBody(v) {
  const s = v.stats;
  const main = [
    `<h1>${esc(v.h1)}</h1>`,
    `<p>${esc(v.description)}</p>`,
    `<h2>How to sell on nookdoor</h2><ol><li>Create a free account as an owner, agent or builder.</li><li>Click "Post property", choose Sell and add the price, area, location, photos and documents.</li><li>Buyers searching in ${esc(v.label)} contact you through nookdoor; every enquiry appears in your dashboard.</li></ol>`,
    `<h2>Market in ${esc(v.label)}</h2>${ul([`${s.sale} properties for sale and ${s.rent} for rent on nookdoor`, s.medianPpsf ? `Median asking price: ₹${s.medianPpsf.toLocaleString('en-IN')} per sq ft (${s.sampleSize} listings for sale; asking prices, not sale prices)` : 'Too few listings for sale to show a typical price per sq ft yet'].map(esc))}`,
    `<h2>Questions</h2>${v.faq.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join('')}`,
    `<h2>Related pages</h2>${ul(v.links.map((l) => a(l.href, l.label)))}`,
  ];
  return page(main.join(''), v.crumbs);
}

/** Fixed pages: a heading, a summary and links (the home page lists the main city pages). */
export function simpleBody(h1, description, links = []) {
  return page(`<h1>${esc(h1)}</h1><p>${esc(description)}</p>${links.length ? ul(links.map((l) => a(l.href, l.label))) : ''}`);
}
