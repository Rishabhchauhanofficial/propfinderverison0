// SEO slug helpers.

export function slugify(input) {
  return String(input || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // strip accents
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 80)
    .replace(/^-|-$/g, '');
}

// A readable, near-unique slug: "3-bhk-apartment-in-dlf-phase-2-gurugram-k3x9f"
export function uniqueSlug(input) {
  const base = slugify(input) || 'property';
  const suffix = Math.random().toString(36).slice(2, 7);
  return `${base}-${suffix}`;
}

/**
 * Public URL of a listing: /property-in-<state>-<city>/<slug>, e.g.
 * /property-in-uttar-pradesh-noida/3-bhk-apartment-in-sector-137-noida-73. placeSlug is set from the
 * location tree (locationService.placeSlugFor). Listings without one fall back to /property/<slug>,
 * which the site redirects once the listing loads.
 */
export function propertyPath(p) {
  const slug = p?.slug || p?._id || p?.id;
  return p?.placeSlug && p?.slug ? `/property-in-${p.placeSlug}/${p.slug}` : `/property/${slug}`;
}

/** Locality guide address: /locality/noida/sector-62 (never "Sector%2062"). */
export const localityPath = (city, locality) => `/locality/${slugify(city)}/${slugify(locality)}`;
