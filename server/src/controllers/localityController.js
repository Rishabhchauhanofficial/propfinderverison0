import Property from '../models/Property.js';
import Location from '../models/Location.js';
import { breadcrumb } from '../services/locationService.js';
import { escapeRegex } from '../utils/http.js';
import { localityPath, slugify } from '../utils/slug.js';

export async function listLocalities(req, res, next) {
  try {
    const rows = await Property.aggregate([
      {
        $match: {
          status: 'active',
          city: { $nin: [null, ''] },
          locality: { $nin: [null, ''] },
        },
      },
      {
        $group: {
          _id: { city: '$city', locality: '$locality' },
          count: { $sum: 1 },
          minPrice: { $min: '$price' },
          sampleImage: { $first: { $arrayElemAt: ['$images', 0] } },
          // Only sale listings with a known area contribute; $avg ignores nulls.
          avgPricePerSqft: {
            $avg: {
              $cond: [
                {
                  $and: [{ $eq: ['$listingType', 'sale'] }, { $gt: ['$areaSqft', 0] }],
                },
                { $divide: ['$price', '$areaSqft'] },
                null,
              ],
            },
          },
        },
      },
      { $sort: { count: -1, '_id.city': 1, '_id.locality': 1 } },
    ]);

    return res.json(
      rows.map((r) => ({
        city: r._id.city,
        locality: r._id.locality,
        count: r.count,
        avgPricePerSqft: r.avgPricePerSqft == null ? null : Math.round(r.avgPricePerSqft),
        minPrice: r.minPrice ?? null,
        sampleImage: r.sampleImage || null,
      }))
    );
  } catch (err) {
    return next(err);
  }
}

/**
 * City and locality names for a locality guide address (/locality/noida/sector-62 → Noida, Sector 62).
 * Candidates come from the city's listings; the one whose slugs match exactly wins.
 */
export async function findLocality(citySlug, localitySlug) {
  const c = slugify(citySlug);
  const l = slugify(localitySlug);
  if (!c || !l) return null;
  const city = new RegExp(`^[^a-z0-9]*${c.split('-').map(escapeRegex).join('[^a-z0-9]*')}[^a-z0-9]*$`, 'i');
  const rows = await Property.aggregate([
    { $match: { city, locality: { $nin: [null, ''] } } },
    { $group: { _id: { city: '$city', locality: '$locality' }, n: { $sum: 1 }, locationId: { $max: '$locationId' } } },
    { $sort: { n: -1 } },
  ]);
  const hit = rows.find((r) => slugify(r._id.city) === c && slugify(r._id.locality) === l);
  if (!hit) return null;
  // Places in the location tree, for links to /property-for-sale-in-<place> pages.
  const node = hit.locationId ? await Location.findById(hit.locationId).select('name slug type ancestors').lean() : null;
  const crumbs = await breadcrumb(node);
  const place = crumbs.find((n) => n.type === 'locality')?.slug || '';
  const cityPlace = crumbs.find((n) => ['city', 'town'].includes(n.type))?.slug || '';
  return { city: hit._id.city, locality: hit._id.locality, place, cityPlace };
}

export async function resolveLocality(req, res, next) {
  try {
    const found = await findLocality(req.params.city, req.params.locality);
    if (!found) return res.status(404).json({ error: 'Locality not found' });
    res.json({ ...found, path: localityPath(found.city, found.locality) });
  } catch (err) {
    next(err);
  }
}
