/*
 * JSON-LD, built in code from facts (never written by the AI). schema.org types used:
 * Organization, WebSite, WebPage / CollectionPage, BreadcrumbList, RealEstateListing, Offer,
 * Apartment / House / SingleFamilyResidence / Residence / Place, PostalAddress, GeoCoordinates,
 * ItemList, FAQPage (only when the questions are shown on the page).
 * No ratings or reviews are ever added.
 */
import { RESIDENTIAL } from './facts.js';

const BRAND = 'nookdoor';
const ACCOMMODATION = { apartment: 'Apartment', 'builder-floor': 'Apartment', villa: 'SingleFamilyResidence', 'independent-house': 'House' };

const abs = (site, url) => (!url ? undefined : /^https?:\/\//.test(url) ? url : `${site}${url.startsWith('/') ? '' : '/'}${url}`);
const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length)));

export const organization = (site) => ({ '@type': 'Organization', '@id': `${site}/#organization`, name: BRAND, url: `${site}/` });
export const website = (site) => ({ '@type': 'WebSite', '@id': `${site}/#website`, url: `${site}/`, name: BRAND, inLanguage: 'en-IN', publisher: { '@id': `${site}/#organization` } });

export function breadcrumbList(site, url, crumbs) {
  return {
    '@type': 'BreadcrumbList',
    '@id': `${url}#breadcrumb`,
    itemListElement: crumbs.map((c, i) => compact({ '@type': 'ListItem', position: i + 1, name: c.name, item: c.path ? abs(site, c.path) : undefined })),
  };
}

export function faqPage(url, faq) {
  return {
    '@type': 'FAQPage',
    '@id': `${url}#faq`,
    mainEntity: faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
  };
}

const address = (f) => compact({ '@type': 'PostalAddress', streetAddress: f.address || undefined, addressLocality: [f.locality, f.city].filter(Boolean).join(', '), addressRegion: f.state || undefined, postalCode: f.pinCode || undefined, addressCountry: 'IN' });

/** @graph for a listing page. */
export function listingGraph(f, { site, path, title, description, h1, images, crumbs, faq }) {
  const url = abs(site, path);
  const residential = RESIDENTIAL.includes(f.propertyType);
  const imageUrls = (images?.length ? images.map((i) => i.url) : f.images).map((u) => abs(site, u));
  const place = compact({
    '@type': ACCOMMODATION[f.propertyType] || (residential ? 'Residence' : 'Place'),
    '@id': `${url}#place`,
    name: h1 || title,
    address: address(f),
    geo: f.location ? { '@type': 'GeoCoordinates', latitude: f.location.lat, longitude: f.location.lng } : undefined,
    ...(ACCOMMODATION[f.propertyType]
      ? compact({
          numberOfRooms: f.bedrooms || undefined,
          numberOfBedrooms: f.bedrooms || undefined,
          numberOfBathroomsTotal: f.bathrooms || undefined,
          floorSize: f.areaSqft ? { '@type': 'QuantitativeValue', value: f.areaSqft, unitCode: 'FTK' } : undefined,
          floorLevel: f.floor !== null && f.floor !== undefined ? String(f.floor) : undefined,
          amenityFeature: f.amenities.length ? f.amenities.map((name) => ({ '@type': 'LocationFeatureSpecification', name, value: true })) : undefined,
        })
      : {}),
  });
  const offer = compact({
    '@type': 'Offer',
    price: f.price,
    priceCurrency: 'INR',
    businessFunction: f.listingType === 'rent' ? 'http://purl.org/goodrelations/v1#LeaseOut' : 'http://purl.org/goodrelations/v1#Sell',
    availability: f.status === 'active' ? 'https://schema.org/InStock' : 'https://schema.org/SoldOut',
    url,
    priceSpecification: f.listingType === 'rent' ? { '@type': 'UnitPriceSpecification', price: f.price, priceCurrency: 'INR', unitCode: 'MON' } : undefined,
  });
  const graph = [
    compact({ '@type': 'WebPage', '@id': `${url}#webpage`, url, name: title, description, isPartOf: { '@id': `${site}/#website` }, breadcrumb: { '@id': `${url}#breadcrumb` }, primaryImageOfPage: imageUrls[0] ? { '@type': 'ImageObject', url: imageUrls[0] } : undefined, inLanguage: 'en-IN' }),
    compact({ '@type': 'RealEstateListing', '@id': `${url}#listing`, url, name: h1 || title, description, datePosted: f.createdAt || undefined, dateModified: f.updatedAt || undefined, image: imageUrls, offers: offer, about: { '@id': `${url}#place` } }),
    place,
    breadcrumbList(site, url, crumbs),
  ];
  if (faq?.length) graph.push(faqPage(url, faq));
  return { '@context': 'https://schema.org', '@graph': graph };
}

/** @graph for a location / category page listing several properties. */
export function landingGraph({ site, path, title, description, crumbs, items = [] }) {
  const url = abs(site, path);
  return {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'CollectionPage', '@id': `${url}#webpage`, url, name: title, description, isPartOf: { '@id': `${site}/#website` }, breadcrumb: { '@id': `${url}#breadcrumb` }, inLanguage: 'en-IN' },
      breadcrumbList(site, url, crumbs),
      ...(items.length ? [{ '@type': 'ItemList', '@id': `${url}#listings`, itemListElement: items.slice(0, 20).map((it, i) => ({ '@type': 'ListItem', position: i + 1, url: abs(site, it.path), name: it.name })) }] : []),
    ],
  };
}

export const siteGraph = (site) => ({ '@context': 'https://schema.org', '@graph': [organization(site), website(site)] });

/* ---------------- validation ---------------- */

const REQUIRED = {
  RealEstateListing: ['name', 'url', 'offers'],
  Offer: ['price', 'priceCurrency'],
  BreadcrumbList: ['itemListElement'],
  ListItem: ['position', 'name'],
  PostalAddress: ['addressLocality', 'addressCountry'],
  WebPage: ['url', 'name'],
  CollectionPage: ['url', 'name'],
  FAQPage: ['mainEntity'],
  Organization: ['name', 'url'],
  WebSite: ['url', 'name'],
};
const ALLOWED = new Set(['Organization', 'WebSite', 'WebPage', 'CollectionPage', 'BreadcrumbList', 'ListItem', 'RealEstateListing', 'Offer', 'UnitPriceSpecification', 'Apartment', 'House', 'SingleFamilyResidence', 'Residence', 'Place', 'PostalAddress', 'GeoCoordinates', 'QuantitativeValue', 'LocationFeatureSpecification', 'ImageObject', 'ItemList', 'FAQPage', 'Question', 'Answer']);
const FORBIDDEN = ['aggregateRating', 'review', 'reviews'];

/** Problems in a JSON-LD object: [{ code, message }]. Empty when valid. */
export function validateJsonLd(doc) {
  const problems = [];
  if (!doc || typeof doc !== 'object') return [{ code: 'schema-missing', message: 'No structured data' }];
  if (doc['@context'] !== 'https://schema.org') problems.push({ code: 'schema-context', message: '@context must be https://schema.org' });
  const walk = (node, where) => {
    if (Array.isArray(node)) return node.forEach((n, i) => walk(n, `${where}[${i}]`));
    if (!node || typeof node !== 'object') return undefined;
    const type = node['@type'];
    if (type) {
      if (!ALLOWED.has(type)) problems.push({ code: 'schema-type', message: `Unsupported type ${type} at ${where}` });
      for (const k of REQUIRED[type] || []) if (node[k] === undefined || node[k] === '' || (Array.isArray(node[k]) && !node[k].length)) problems.push({ code: 'schema-required', message: `${type} is missing ${k}` });
      if (type === 'Offer' && !(Number(node.price) > 0)) problems.push({ code: 'schema-price', message: 'Offer price must be a positive number' });
    }
    for (const k of FORBIDDEN) if (k in node) problems.push({ code: 'schema-forbidden', message: `${k} must not be added` });
    for (const [k, v] of Object.entries(node)) if (typeof v === 'object') walk(v, `${where}.${k}`);
    return undefined;
  };
  walk(doc['@graph'] || doc, '$');
  return problems;
}
