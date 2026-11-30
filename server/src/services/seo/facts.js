/*
 * The facts SEO copy may use, taken from a listing. Generated text is checked against these:
 * anything that is not here (a number, a distance, a claim) is not allowed in the output.
 */
import crypto from 'node:crypto';
import { bhkLabel, formatINR, propertyTypeLabel } from '../../utils/format.js';

// Words people search with, per property type: [singular, plural, url word]
export const TYPE_WORDS = {
  apartment: { one: 'flat', many: 'flats', alt: 'apartment', alts: 'apartments' },
  'builder-floor': { one: 'builder floor', many: 'builder floors', alt: 'independent floor', alts: 'independent floors' },
  villa: { one: 'villa', many: 'villas', alt: 'villa', alts: 'villas' },
  'independent-house': { one: 'house', many: 'houses', alt: 'independent house', alts: 'independent houses' },
  plot: { one: 'plot', many: 'plots', alt: 'residential plot', alts: 'residential plots' },
  commercial: { one: 'commercial property', many: 'commercial properties', alt: 'commercial space', alts: 'commercial spaces' },
  office: { one: 'office space', many: 'office spaces', alt: 'office', alts: 'offices' },
  'retail-shop': { one: 'shop', many: 'shops', alt: 'retail shop', alts: 'retail shops' },
};
export const RESIDENTIAL = ['apartment', 'builder-floor', 'villa', 'independent-house'];

const plain = (p) => (p && typeof p.toObject === 'function' ? p.toObject({ virtuals: true }) : { ...(p || {}) });
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const words = (s) => clean(s).split(' ').filter(Boolean).length;

/** Short Indian price text: 12000000 → "₹1.2 Cr", 85,00,000 → "₹85 Lakh", 25000 → "₹25,000". */
export const shortPrice = (n) => formatINR(n).replace(' Crore', ' Cr');

export function propertyFacts(input) {
  const p = plain(input);
  const isRent = p.listingType === 'rent';
  const tw = TYPE_WORDS[p.propertyType] || { one: 'property', many: 'properties', alt: 'property', alts: 'properties' };
  const bhk = RESIDENTIAL.includes(p.propertyType) ? bhkLabel(p.bedrooms) : '';
  const nearby = {};
  for (const [k, v] of Object.entries(p.nearbySummary || {})) if (Number.isFinite(v)) nearby[k] = Math.round(v * 10) / 10;
  return {
    id: p._id ? String(p._id) : '',
    title: clean(p.title),
    ownerDescription: clean(p.description),
    ownerDescriptionWords: words(p.description),
    listingType: isRent ? 'rent' : 'sale',
    action: isRent ? 'for rent' : 'for sale',
    propertyType: p.propertyType,
    typeLabel: propertyTypeLabel(p.propertyType),
    typeWords: tw,
    bhk, // "3 BHK" or ''
    bedrooms: p.bedrooms || 0,
    bathrooms: p.bathrooms || 0,
    areaSqft: p.areaSqft || null,
    carpetAreaSqft: p.carpetAreaSqft || null,
    furnishing: RESIDENTIAL.includes(p.propertyType) || p.propertyType === 'office' ? p.furnishing || '' : '',
    constructionStatus: p.constructionStatus || '',
    possessionDate: p.possessionDate ? new Date(p.possessionDate).toISOString().slice(0, 7) : '',
    floor: Number.isFinite(p.floor) ? p.floor : null,
    totalFloors: Number.isFinite(p.totalFloors) ? p.totalFloors : null,
    facing: clean(p.facing),
    ageYears: Number.isFinite(p.ageYears) ? p.ageYears : null,
    price: p.price,
    priceText: `${shortPrice(p.price)}${isRent ? '/month' : ''}`,
    pricePerSqft: !isRent && p.areaSqft ? Math.round(p.price / p.areaSqft) : null,
    locality: clean(p.locality),
    city: clean(p.city),
    state: clean(p.state),
    pinCode: clean(p.pinCode),
    amenities: (p.amenities || []).map(clean).filter(Boolean).slice(0, 12),
    images: (p.images || []).filter(Boolean),
    developerName: clean(p.developerName),
    projectName: clean(p.project?.name),
    rera: { number: clean(p.rera?.number), status: p.rera?.status || 'not-provided' },
    nearby, // nearest distance in km per facility, only when fetched
    isDemo: Boolean(p.isDemo),
    status: p.status,
    createdAt: p.createdAt ? new Date(p.createdAt).toISOString() : null,
    updatedAt: p.updatedAt ? new Date(p.updatedAt).toISOString() : null,
    location: Number.isFinite(p.location?.lat) && Number.isFinite(p.location?.lng) ? { lat: p.location.lat, lng: p.location.lng } : null,
    address: clean(p.address),
  };
}

/** Numbers the copy may mention (as typed digits), from the facts. */
export function allowedNumbers(f) {
  const out = new Set();
  const add = (v) => {
    if (v === null || v === undefined || v === '') return;
    const s = String(v);
    out.add(s);
    out.add(s.replace(/,/g, ''));
  };
  [f.bedrooms, f.bathrooms, f.areaSqft, f.carpetAreaSqft, f.floor, f.totalFloors, f.ageYears, f.pricePerSqft, f.price, f.pinCode].forEach(add);
  if (f.pricePerSqft) add(f.pricePerSqft.toLocaleString('en-IN'));
  if (f.areaSqft) add(f.areaSqft.toLocaleString('en-IN'));
  for (const m of `${f.priceText} ${f.locality} ${f.city} ${f.title} ${f.possessionDate} ${f.projectName} ${f.rera.number}`.matchAll(/\d+(?:[.,]\d+)*/g)) add(m[0]);
  for (const v of Object.values(f.nearby || {})) add(v);
  if (f.images?.length) add(f.images.length);
  return out;
}

export const factsHash = (...parts) => crypto.createHash('sha1').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
