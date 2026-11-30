// Location / category page addresses, e.g. /property-for-sale-in-noida, /3-bhk-flats-for-sale-in-sector-62-noida.
// Same grammar as the server (services/seo/landing.js); the server decides whether the place exists.
const WORDS = new Set(['property', 'flats', 'apartments', 'builder-floors', 'villas', 'houses', 'independent-houses', 'plots', 'offices', 'shops', 'commercial-property']);
const RE = /^(?:(\d{1,2})-bhk-)?([a-z-]+?)(?:-for-(sale|rent))?-in-([a-z0-9][a-z0-9-]*)$/;

export function parseLandingSlug(slug) {
  const m = RE.exec(String(slug || ''));
  if (!m || !WORDS.has(m[2])) return null;
  return { bedrooms: m[1] ? Number(m[1]) : 0, word: m[2], listingType: m[3] === 'rent' ? 'rent' : 'sale', place: m[4] };
}

// Nationwide type pages: /villas-for-sale, /flats-for-rent (instead of /buy?propertyType=villa).
const TYPE_WORDS = { apartment: 'flats', 'builder-floor': 'builder-floors', villa: 'villas', 'independent-house': 'houses', plot: 'plots', office: 'offices', 'retail-shop': 'shops', commercial: 'commercial-property' };
const TYPE_ALIASES = { apartments: 'flats', 'independent-houses': 'houses' };
const LABELS = { flats: 'Flats', 'builder-floors': 'Builder floors', villas: 'Villas', houses: 'Independent houses', plots: 'Plots', offices: 'Office spaces', shops: 'Shops', 'commercial-property': 'Commercial property' };

/** /villas-for-sale for ('villa', 'sale'); '' for an unknown type. */
export function typePagePath(propertyType, listingType = 'sale') {
  const word = TYPE_WORDS[propertyType];
  return word ? `/${word}-for-${listingType === 'rent' ? 'rent' : 'sale'}` : '';
}

/** { propertyType, listingType, label, canonicalPath } for a type page slug, or null. */
export function parseTypeSlug(slug) {
  const m = /^([a-z-]+?)-for-(sale|rent)$/.exec(String(slug || ''));
  const word = m && (TYPE_ALIASES[m[1]] || m[1]);
  const propertyType = word && Object.keys(TYPE_WORDS).find((t) => TYPE_WORDS[t] === word);
  if (!propertyType) return null;
  // The commercial page covers every commercial type.
  const types = propertyType === 'commercial' ? COMMERCIAL_GROUP.join(',') : propertyType;
  return { propertyType: types, listingType: m[2], label: LABELS[word], canonicalPath: typePagePath(propertyType, m[2]) };
}

const ALL_TYPES = Object.keys(TYPE_WORDS);
export const COMMERCIAL_GROUP = ['commercial', 'office', 'retail-shop'];
const BHK_WORDS = new Set(['property', 'flats', 'builder-floors', 'villas', 'houses']);
const sameSet = (a, b) => a.length === b.length && b.every((x) => a.includes(x));

/**
 * The address for a search, with as much as possible in the path and the rest as a query:
 *   { listingType: 'rent', propertyType: 'villa', bedrooms: '3' }      → /villas-for-rent?bedrooms=3
 *   every type selected                                                → /buy
 *   on a place page ({ place: 'noida' })                               → /flats-for-sale-in-noida
 *   on that place's 3 BHK page ({ place, bhk: '3' }), bedrooms still 3 → /3-bhk-flats-for-sale-in-noida
 */
export function searchUrl(state, { place = '', bhk = '' } = {}) {
  const rent = state.listingType === 'rent';
  const q = { ...state };
  delete q.listingType;
  let types = String(q.propertyType || '').split(',').filter(Boolean);
  if (sameSet(types, ALL_TYPES)) types = [];
  let word = 'property';
  if (types.length === 1 && TYPE_WORDS[types[0]]) word = TYPE_WORDS[types[0]];
  else if (types.length && sameSet(types, COMMERCIAL_GROUP)) word = 'commercial-property';
  if (word === 'property' && types.length) q.propertyType = types.join(',');
  else delete q.propertyType;

  let path;
  if (place) {
    const withBhk = bhk && q.bedrooms === bhk && BHK_WORDS.has(word);
    if (withBhk) delete q.bedrooms;
    path = `/${withBhk ? `${bhk}-bhk-` : ''}${word}-for-${rent ? 'rent' : 'sale'}-in-${place}`;
  } else path = word === 'property' ? (rent ? '/rent' : '/buy') : `/${word}-for-${rent ? 'rent' : 'sale'}`;
  const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== '' && v != null)).toString();
  return qs ? `${path}?${qs}` : path;
}

/** /property-for-sale-in-<place> */
export const placeLandingPath = (place, listingType = 'sale') => `/property-for-${listingType === 'rent' ? 'rent' : 'sale'}-in-${place}`;
