/*
 * Links that follow the listings: the places that actually have listings, ordered by distance
 * from the visitor's approximate location (geoIpService). Nothing here is a fixed list; a new
 * listing in Agra puts Agra in the footer within CACHE_MS.
 *
 *   cities      up to 5 cities/towns with listings, nearest first ("Property for sale in Kanpur" → /property-for-sale-in-kanpur)
 *   localities  up to 5 localities near the visitor, busiest first
 *   projects    newest projects near the visitor
 *   fresh       newest listings near the visitor
 */
import Property from '../models/Property.js';
import Location from '../models/Location.js';
import { Project } from '../models/index.js';
import { haversineKm } from '../utils/geo.js';
import { propertyPath } from '../utils/slug.js';
import { landingPath } from './seo/landing.js';

const CACHE_MS = Number(process.env.EXPLORE_CACHE_MS ?? 5 * 60 * 1000);
const NEAR_KM = 75; // "near you" for localities, projects and fresh listings
const PER_COLUMN = 5; // links in each footer column
const CITY_TYPES = new Set(['city', 'town']);

let placeCache = { until: 0, value: null };

const pointOf = (node, fallback) => {
  const c = node?.geo?.coordinates;
  if (Array.isArray(c) && c.length === 2 && (c[0] || c[1])) return { lat: c[1], lng: c[0] };
  return fallback && Number.isFinite(fallback.lat) && Number.isFinite(fallback.lng) ? fallback : null;
};

/** Every place with active listings, with counts. Cached; one aggregate over listings. */
export async function placeStats({ fresh = false } = {}) {
  if (!fresh && placeCache.value && placeCache.until > Date.now()) return placeCache.value;
  const rows = await Property.aggregate([
    { $match: { status: 'active', $or: [{ locationId: { $ne: null } }, { 'ancestors.0': { $exists: true } }] } },
    {
      $project: {
        listingType: 1,
        lat: '$location.lat',
        lng: '$location.lng',
        places: { $setUnion: [{ $ifNull: ['$ancestors', []] }, { $cond: [{ $ifNull: ['$locationId', false] }, ['$locationId'], []] }] },
      },
    },
    { $unwind: '$places' },
    {
      $group: {
        _id: '$places',
        count: { $sum: 1 },
        sale: { $sum: { $cond: [{ $eq: ['$listingType', 'sale'] }, 1, 0] } },
        rent: { $sum: { $cond: [{ $eq: ['$listingType', 'rent'] }, 1, 0] } },
        lat: { $avg: '$lat' },
        lng: { $avg: '$lng' },
      },
    },
  ]);
  const nodes = await Location.find({ _id: { $in: rows.map((r) => r._id) } })
    .select('name slug type ancestors geo')
    .lean();
  const byId = new Map(nodes.map((n) => [String(n._id), n]));
  const places = rows
    .map((r) => {
      const node = byId.get(String(r._id));
      if (!node) return null;
      return { id: String(node._id), name: node.name, slug: node.slug, type: node.type, ancestors: (node.ancestors || []).map(String), count: r.count, sale: r.sale, rent: r.rent, point: pointOf(node, { lat: r.lat, lng: r.lng }) };
    })
    .filter(Boolean);

  // A state with listings but no city node under it (Delhi) acts as the city.
  const hasCity = new Set(places.filter((p) => CITY_TYPES.has(p.type)).flatMap((p) => p.ancestors));
  for (const p of places) p.cityLike = CITY_TYPES.has(p.type) || (p.type === 'state' && !hasCity.has(p.id));
  const placeById = new Map(places.map((p) => [p.id, p]));
  for (const p of places) {
    if (p.type !== 'locality') continue;
    const city = [...p.ancestors].reverse().map((id) => placeById.get(id)).find((a) => a?.cityLike);
    p.cityName = city?.name || '';
  }
  placeCache = { until: Date.now() + CACHE_MS, value: places };
  return places;
}

export const clearExploreCache = () => {
  placeCache = { until: 0, value: null };
};

const km = (a, b) => (a && b ? Math.round(haversineKm(a, b)) : null);
// The place's own page: /property-for-sale-in-<place> (or for rent when that is all it has).
const placePath = (p) => landingPath({ place: p.slug, listingType: p.sale >= p.rent || !p.rent ? 'sale' : 'rent' });

/** Footer/home links for a visitor at `here` ({lat,lng}) or, without a location, India-wide. */
export async function exploreLinks(here) {
  const places = await placeStats();
  const withKm = (p) => ({ ...p, km: km(here, p.point) });

  const byDistanceThenCount = (a, b) => (here ? (a.km ?? 1e9) - (b.km ?? 1e9) : 0) || b.count - a.count;
  const cities = places.filter((p) => p.cityLike).map(withKm).sort(byDistanceThenCount).slice(0, PER_COLUMN);
  const nearest = cities[0] || null;

  // Localities near the visitor, busiest first; topped up with the nearest ones elsewhere.
  const locs = places.filter((p) => p.type === 'locality').map(withKm);
  const close = locs.filter((p) => !here || (p.km ?? 1e9) <= NEAR_KM).sort((a, b) => b.count - a.count);
  const rest = locs.filter((p) => !close.includes(p)).sort(byDistanceThenCount);
  const localities = [...close, ...rest].slice(0, PER_COLUMN);

  const geoNear = here ? { geo: { $geoWithin: { $centerSphere: [[here.lng, here.lat], NEAR_KM / 6378.1] } } } : {};
  const topUp = async (Model, filter, select, limit) => {
    const nearDocs = here ? await Model.find({ ...filter, ...geoNear }).sort({ createdAt: -1 }).limit(limit).select(select).lean() : [];
    if (nearDocs.length >= limit) return nearDocs;
    const more = await Model.find({ ...filter, _id: { $nin: nearDocs.map((d) => d._id) } }).sort({ createdAt: -1 }).limit(limit - nearDocs.length).select(select).lean();
    return [...nearDocs, ...more];
  };
  const [projects, fresh] = await Promise.all([
    topUp(Project, { status: { $ne: 'completed' } }, 'name slug city locality', PER_COLUMN),
    topUp(Property, { status: 'active' }, 'title slug placeSlug city locality price listingType', PER_COLUMN),
  ]);

  const link = (p, label) => ({ name: p.name, label, path: placePath(p), count: p.count, km: p.km });
  return {
    near: nearest ? { name: nearest.name, slug: nearest.slug, km: nearest.km } : null,
    cities: cities.map((p) => link(p, `Property ${p.sale >= p.rent || !p.rent ? 'for sale' : 'for rent'} in ${p.name}`)),
    localities: localities.map((p) => link(p, `Property in ${p.name}${p.cityName && p.cityName !== p.name ? `, ${p.cityName}` : ''}`)),
    projects: projects.map((p) => ({ name: p.name, label: `${p.name}, ${p.locality ? `${p.locality}, ` : ''}${p.city}`, path: `/projects/${p.slug}` })),
    fresh: fresh.map((p) => ({ name: p.title, label: `${p.title}`, path: propertyPath(p), city: p.city, price: p.price, listingType: p.listingType })),
  };
}
