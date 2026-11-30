/*
 * "Sell property in <place>" pages: /sell-property-in-delhi, /sell-property-in-sector-62-noida.
 * They answer searches such as "sell property in Delhi" with how to sell on nookdoor, current
 * asking prices in the place and links to its buy and rent pages. Indexed only for places with
 * enough active listings (the same bar as location pages).
 */
import Property from '../../models/Property.js';
import { breadcrumb, findBySlug } from '../locationService.js';
import { formatINR } from '../../utils/format.js';
import { landingPath, PLACE_TYPES, placeLabel } from './landing.js';
import { breadcrumbList, faqPage, organization } from './schema.js';
import { siteUrl } from './settings.js';

export const SELL_PREFIX = 'sell-property-in-';
export const sellPath = (placeSlug) => `/${SELL_PREFIX}${placeSlug}`;

function sellFaq(label, stats) {
  return [
    {
      q: `How do I sell my property in ${label} on nookdoor?`,
      a: `Create a free account as an owner, agent or builder, click "Post property" and choose "Sell". Add the price, area, exact location, photos and documents. Buyers looking in ${label} contact you through nookdoor, and every enquiry appears in your dashboard as a lead.`,
    },
    { q: 'Is it free to post a property on nookdoor?', a: 'Yes. Posting a listing on nookdoor is free.' },
    {
      q: `What price should I ask for my property in ${label}?`,
      a: stats.medianPpsf
        ? `Active listings for sale in ${label} ask a median of ₹${stats.medianPpsf.toLocaleString('en-IN')} per sq ft (${stats.sampleSize} listings). These are asking prices, not sale prices. The property value calculator compares your home with similar listings in its locality.`
        : `Compare with similar listings near you: the property value calculator estimates a range from the asking prices of comparable listings in the same locality. Asking prices are not sale prices.`,
    },
    {
      q: 'Which documents do I need to sell a property?',
      a: 'Usually the sale deed and earlier title documents, an encumbrance certificate, recent property tax and utility receipts, the approved plan and occupancy or completion certificate, a society NOC for flats, and PAN and ID proofs. If the price is ₹50 lakh or more, the buyer deducts 1% TDS. Requirements vary by state; a property lawyer can confirm.',
    },
    {
      q: 'Do I pay tax when I sell?',
      a: 'Gains on property held for more than 24 months are long-term capital gains; held for less, they are taxed at your slab rate. Reinvesting in another home or specified bonds can reduce long-term gains tax. Confirm your case with a tax adviser.',
    },
  ];
}

/** Everything a sell page shows. { status: 200 | 301 | 404, ... } */
export async function resolveSell(slug, settings) {
  const m = String(slug || '').toLowerCase().match(/^sell-property-in-([a-z0-9-]{2,100})$/);
  if (!m) return { status: 404 };
  const { node, canonical } = await findBySlug(m[1]);
  if (!node || !PLACE_TYPES.has(node.type)) return { status: 404 };
  if (!canonical || node.slug !== m[1]) return { status: 301, location: sellPath(node.slug) };

  const crumbs = await breadcrumb(node);
  const label = placeLabel(node, crumbs);
  // Shown counts match the place's buy and rent pages (which include sample listings while there
  // are no real ones); whether the page is indexed depends on real listings only.
  const inPlace = { status: 'active', $or: [{ locationId: node._id }, { ancestors: node._id }] };
  const [real, sale, rent, ppsf] = await Promise.all([
    Property.countDocuments({ ...inPlace, ...(settings?.countDemoListings ? {} : { isDemo: { $ne: true } }) }),
    Property.countDocuments({ ...inPlace, listingType: 'sale' }),
    Property.countDocuments({ ...inPlace, listingType: 'rent' }),
    Property.find({ ...inPlace, listingType: 'sale', price: { $gt: 0 }, areaSqft: { $gt: 0 } }).select('price areaSqft').limit(2000).lean(),
  ]);
  const values = ppsf.map((p) => p.price / p.areaSqft).sort((a, b) => a - b);
  const median = values.length >= 3 ? Math.round(values[Math.floor(values.length / 2)]) : null;
  const stats = { sale, rent, medianPpsf: median, sampleSize: values.length };
  const min = settings?.minListingsForIndex ?? 3;
  const path = sellPath(node.slug);
  const h1 = `Sell Property in ${label}`;
  const title = `${h1}: Post Free | nookdoor`.length <= 60 ? `${h1}: Post Free | nookdoor` : `${h1} | nookdoor`;
  const description = `Sell your flat, house, plot or shop in ${label} on nookdoor. Post free, reach buyers searching in ${label}${median ? `, and compare with today's asking prices (median ${formatINR(median)}/sq ft)` : ''}.`.slice(0, 160);
  const faq = sellFaq(label, stats);
  const site = siteUrl();
  const url = `${site}${path}`;
  const crumbTrail = [{ name: 'Home', path: '/' }, ...crumbs.slice(0, -1).map((c) => ({ name: c.name, path: landingPath({ place: c.slug, listingType: 'sale' }) })), { name: h1, path }];
  return {
    status: 200,
    path,
    place: { name: node.name, slug: node.slug, type: node.type },
    label,
    h1,
    title,
    description,
    stats,
    indexable: real >= min,
    faq,
    links: [
      { label: `Property for sale in ${label}`, href: landingPath({ place: node.slug, listingType: 'sale' }) },
      { label: `Property for rent in ${label}`, href: landingPath({ place: node.slug, listingType: 'rent' }) },
      { label: 'Property value calculator', href: '/property-value-calculator' },
      { label: 'Post your property free', href: '/post' },
    ],
    crumbs: crumbTrail,
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        organization(site),
        { '@type': 'WebPage', '@id': url, url, name: title, description, inLanguage: 'en-IN', breadcrumb: { '@id': `${url}#breadcrumb` } },
        breadcrumbList(site, url, crumbTrail),
        faqPage(url, faq),
      ],
    },
  };
}
