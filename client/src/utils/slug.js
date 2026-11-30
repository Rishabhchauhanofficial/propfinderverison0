// Same rules as server/src/utils/slug.js.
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

/** Locality guide address: /locality/noida/sector-62 (never "Sector%2062"). */
export const localityPath = (city, locality) => `/locality/${slugify(city)}/${slugify(locality)}`;
