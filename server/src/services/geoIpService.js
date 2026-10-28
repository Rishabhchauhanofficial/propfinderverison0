/*
 * Approximate visitor location from the network, with no browser permission prompt.
 *
 * City-level at best (mobile networks often resolve to the operator's hub city), so it is only
 * used to order results and pick nearby links, never shown as "your location" with precision.
 * The IP address is used for the lookup and kept in memory only (cache), never stored or logged.
 *
 * Order: CDN geo headers (Cloudflare, Vercel, CloudFront) → IP lookup → nothing.
 *   GEOIP_PROVIDER = ipwho (default, https://ipwho.is, no key) | geojs | none | fixture (tests)
 */

const TTL_MS = 24 * 3600 * 1000;
const MAX_CACHE = 5000;
const cache = new Map();

const num = (v) => (v === undefined || v === null || v === '' ? NaN : Number(v));
const valid = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng);

const PRIVATE_IP = /^(::1|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|fc|fd|fe80|::ffff:(127|10|192\.168)\.)/i;

function fromHeaders(h) {
  const pairs = [
    ['cf-iplatitude', 'cf-iplongitude', 'cf-ipcity', 'cf-region'],
    ['x-vercel-ip-latitude', 'x-vercel-ip-longitude', 'x-vercel-ip-city', 'x-vercel-ip-country-region'],
    ['cloudfront-viewer-latitude', 'cloudfront-viewer-longitude', 'cloudfront-viewer-city', 'cloudfront-viewer-country-region-name'],
  ];
  for (const [la, ln, c, r] of pairs) {
    const lat = num(h[la]);
    const lng = num(h[ln]);
    if (valid(lat, lng)) return { lat, lng, city: decodeURIComponent(h[c] || ''), region: decodeURIComponent(h[r] || ''), source: 'cdn' };
  }
  return null;
}

async function lookup(ip) {
  const provider = String(process.env.GEOIP_PROVIDER || 'ipwho').toLowerCase();
  const signal = AbortSignal.timeout(Number(process.env.GEOIP_TIMEOUT_MS) || 3000);
  if (provider === 'ipwho') {
    const r = await fetch(`https://ipwho.is/${ip || ''}?fields=success,latitude,longitude,city,region,country_code`, { signal });
    const d = await r.json();
    if (!d.success) return null;
    return { lat: d.latitude, lng: d.longitude, city: d.city || '', region: d.region || '', country: d.country_code || '' };
  }
  if (provider === 'geojs') {
    const r = await fetch(ip ? `https://get.geojs.io/v1/ip/geo/${ip}.json` : 'https://get.geojs.io/v1/ip/geo.json', { signal });
    const d = await r.json();
    return { lat: num(d.latitude), lng: num(d.longitude), city: d.city || '', region: d.region || '', country: d.country_code || '' };
  }
  return null;
}

/**
 * { lat, lng, city, region, source: 'cdn' | 'ip' } or null. Never throws.
 * On a private/loopback address (local development) the server's own public address is looked
 * up instead, which is the developer's own location; in production that is skipped.
 */
export async function approxLocation(req) {
  const provider = String(process.env.GEOIP_PROVIDER || 'ipwho').toLowerCase();
  if (provider === 'none') return null;
  if (provider === 'fixture') {
    const [lat, lng] = String(req.headers['x-test-geo'] || '').split(',').map(Number);
    return valid(lat, lng) ? { lat, lng, city: String(req.headers['x-test-geo-city'] || ''), region: '', source: 'ip' } : null;
  }
  const cdn = fromHeaders(req.headers);
  if (cdn) return cdn;

  let ip = String(req.ip || '').replace(/^::ffff:/, '');
  if (!ip || PRIVATE_IP.test(ip)) {
    if (process.env.NODE_ENV === 'production') return null;
    ip = ''; // look up our own public address
  }
  const key = ip || 'self';
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.value;

  let value = null;
  try {
    const d = await lookup(ip);
    if (d && valid(num(d.lat), num(d.lng)) && (!d.country || d.country === 'IN')) {
      value = { lat: num(d.lat), lng: num(d.lng), city: d.city, region: d.region, source: 'ip' };
    }
  } catch {
    /* provider down or slow: carry on without a location */
  }
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
  cache.set(key, { value, until: Date.now() + (value ? TTL_MS : 10 * 60 * 1000) });
  return value;
}
