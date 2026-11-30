/*
 * SEO copy for listings and location/category pages.
 *
 * Rule-based copy is always produced from the facts. When an AI provider is configured, the AI may
 * rewrite the title, meta description, H1, headings, description (listings) or intro (location
 * pages). Each AI field is checked: length, no claims or numbers that are not in the facts, no
 * keyword stuffing. A field that fails falls back to the rule-based one, and the rejection is logged.
 *
 * Fields an admin edited are locked: regeneration leaves them alone unless `force` is given.
 * JSON-LD, FAQ answers, image text and canonical URLs are always built in code from facts.
 */
import Property from '../../models/Property.js';
import Location from '../../models/Location.js';
import { Project } from '../../models/index.js';
import { SeoGeneration, SeoMeta } from '../../models/seo.js';
import { localityPath, propertyPath, slugify } from '../../utils/slug.js';
import { formatINR } from '../../utils/format.js';
import { allowedNumbers, factsHash, propertyFacts, RESIDENTIAL, shortPrice } from './facts.js';
import { landingCandidates, propertyCandidates, researchKeywords, norm } from './keywords.js';
import { landingCrumbs, landingNoun, landingPath, landingSlug, resolveLanding } from './landing.js';
import { landingGraph, listingGraph, validateJsonLd } from './schema.js';
import { aiConfig, aiJson } from './ai.js';
import { asData, UNTRUSTED_RULE } from '../llmService.js';
import { siteUrl } from './settings.js';

const BRAND = 'nookdoor';
const STOP = new Set(['a', 'an', 'the', 'in', 'on', 'for', 'of', 'and', 'with', 'at', 'to', 'by', 'near', 'is', 'this', 'from', 'or', 'sq', 'ft']);
// Claims the copy may not make unless the lister's own text says them.
const CLAIMS = /\b(best|luxur\w*|prime|premium|world[- ]class|guaranteed|assured|cheapest|lowest|no\.? ?1|number one|top[- ]rated|award\w*|spacious|stunning|breathtaking|dream|investment opportunity|high returns?|appreciat\w*|vastu|peaceful|serene|posh|exclusive|unbeatable|must[- ]see|rare)\b/gi;
const PLACES = /\b(metro|school|college|hospital|airport|mall|railway|station|highway|expressway|market|park|temple|office hub|it park|minutes?|walking distance|km)\b/gi;

const clip = (s, max) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  return cut.slice(0, cut.lastIndexOf(' ') > max * 0.6 ? cut.lastIndexOf(' ') : max).replace(/[,;:\s–-]+$/, '');
};
const wordsIn = (s) => String(s || '').toLowerCase().match(/[a-z0-9]+/g) || [];
const wordCount = (s) => wordsIn(s).length;
// Capitalise the first letter, except the brand name, which is always lowercase.
const sentence = (s) => (s ? `${s.startsWith(BRAND) ? s.charAt(0) : s.charAt(0).toUpperCase()}${s.slice(1)}`.replace(/\s*\.?$/, '.') : '');
const joinList = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const fits = (parts, max, sep = ' ') => parts.reduce((acc, p) => (p && `${acc}${acc ? sep : ''}${p}`.length <= max ? `${acc}${acc ? sep : ''}${p}` : acc), '');

/* ---------------- listing: rule-based ---------------- */

function listingCopy(f) {
  const what = [f.bhk, f.typeLabel].filter(Boolean).join(' ');
  const act = f.listingType === 'rent' ? 'for Rent' : 'for Sale';
  const where = f.locality && f.city && !f.locality.toLowerCase().includes(f.city.toLowerCase()) ? `${f.locality}, ${f.city}` : f.locality || f.city;
  const h1 = `${what} ${act} in ${where}`;
  const titleBase = [`${h1} | ${f.priceText}`, h1, `${what} ${act} in ${f.locality}`].find((t) => t.length <= 60) || clip(h1, 60);
  const title = `${titleBase} | ${BRAND}`.length <= 60 ? `${titleBase} | ${BRAND}` : titleBase;

  const area = f.areaSqft ? `${f.areaSqft.toLocaleString('en-IN')} sq ft` : '';
  const status = f.constructionStatus === 'ready' ? 'ready to move' : f.constructionStatus === 'under-construction' ? `under construction${f.possessionDate ? `, possession ${f.possessionDate} as declared` : ''}` : '';
  const floor = f.floor === null ? '' : `${f.floor === 0 ? 'ground floor' : `floor ${f.floor}`}${f.totalFloors ? ` of ${f.totalFloors}` : ''}`;
  const meta = fits(
    [
      sentence(`${what} ${act.toLowerCase()} in ${where} at ${f.priceText}${area ? `, ${area}` : ''}`),
      sentence([status, f.furnishing, floor].filter(Boolean).join(', ')),
      f.amenities.length >= 2 ? sentence(`Includes ${f.amenities[0].toLowerCase()} and ${f.amenities[1].toLowerCase()}`) : '',
      'See photos, RERA status and price insights on nookdoor.',
    ],
    160
  );

  const headings = [];
  const parts = [];
  const section = (text, body) => {
    if (!body) return;
    headings.push({ level: headings.length ? 3 : 2, text });
    parts.push(body);
  };
  section(
    `About this ${what.toLowerCase()} in ${f.locality}`,
    [
      sentence(`This ${what.toLowerCase()} is listed ${act.toLowerCase()} in ${where}${f.state ? `, ${f.state}` : ''}`),
      f.bedrooms ? sentence(`It has ${f.bedrooms} bedroom${f.bedrooms > 1 ? 's' : ''}${f.bathrooms ? ` and ${f.bathrooms} bathroom${f.bathrooms > 1 ? 's' : ''}` : ''}`) : '',
      floor ? sentence(`It is on the ${floor}`) : '',
      f.facing ? sentence(`The property faces ${f.facing.toLowerCase()}`) : '',
      status ? sentence(`Status: ${status}`) : '',
      f.furnishing ? sentence(`It is offered ${f.furnishing}`) : '',
      f.projectName ? sentence(`It is part of ${f.projectName}${f.developerName ? ` by ${f.developerName}` : ''}`) : f.developerName ? sentence(`Developer: ${f.developerName}`) : '',
    ]
      .filter(Boolean)
      .join(' ')
  );
  section(
    'Price and area',
    [
      sentence(`The asking ${f.listingType === 'rent' ? 'rent is' : 'price is'} ${formatINR(f.price)}${f.listingType === 'rent' ? ' per month' : ''}`),
      area ? sentence(`The ${f.propertyType === 'plot' ? 'plot' : 'built-up'} area is ${area}${f.carpetAreaSqft ? `, with a carpet area of ${f.carpetAreaSqft.toLocaleString('en-IN')} sq ft` : ''}`) : '',
      f.pricePerSqft ? sentence(`That works out to about ₹${f.pricePerSqft.toLocaleString('en-IN')} per sq ft of ${f.propertyType === 'plot' ? 'plot' : 'built-up'} area`) : '',
      'Prices are set by the lister and may be negotiable.',
    ]
      .filter(Boolean)
      .join(' ')
  );
  if (f.amenities.length) section('Amenities', sentence(`The lister mentions ${joinList(f.amenities.map((a) => a.toLowerCase()))}`));
  const near = Object.entries(f.nearby || {}).filter(([, km]) => km <= 5).slice(0, 4);
  section(
    `Location: ${where}`,
    [
      sentence(`The property is in ${f.locality}, ${f.city}${f.pinCode ? ` (PIN ${f.pinCode})` : ''}`),
      near.length ? sentence(`Straight-line distances to the nearest facilities: ${near.map(([k, km]) => `${k.replace(/([A-Z])/g, ' $1').toLowerCase()} ${km} km`).join(', ')}`) : '',
    ]
      .filter(Boolean)
      .join(' ')
  );
  if (f.rera.number) {
    section('RERA registration', f.rera.status === 'verified' ? sentence(`RERA registration ${f.rera.number} was checked against the state RERA records`) : sentence(`The lister gave RERA registration ${f.rera.number}; nookdoor shows its verification status on this page`));
  }

  const faq = [];
  faq.push({ q: `What is the ${f.listingType === 'rent' ? 'monthly rent' : 'price'} of this ${what.toLowerCase()} in ${f.locality}?`, a: sentence(`The asking ${f.listingType === 'rent' ? 'rent' : 'price'} is ${formatINR(f.price)}${f.listingType === 'rent' ? ' per month' : ''}${f.pricePerSqft ? `, about ₹${f.pricePerSqft.toLocaleString('en-IN')} per sq ft` : ''}, as set by the lister`) });
  if (area) faq.push({ q: `What is the area of this ${f.typeLabel.toLowerCase()}?`, a: sentence(`The ${f.propertyType === 'plot' ? 'plot' : 'built-up'} area is ${area}${f.carpetAreaSqft ? ` and the carpet area is ${f.carpetAreaSqft.toLocaleString('en-IN')} sq ft` : ''}`) });
  if (f.constructionStatus) faq.push({ q: 'Is it ready to move?', a: f.constructionStatus === 'ready' ? 'Yes, the lister says it is ready to move.' : sentence(`No, it is under construction${f.possessionDate ? `; the declared possession date is ${f.possessionDate}` : ''}`) });
  if (f.furnishing && RESIDENTIAL.includes(f.propertyType)) faq.push({ q: 'Is it furnished?', a: sentence(`It is listed as ${f.furnishing}`) });
  if (f.rera.number) faq.push({ q: 'Is this property RERA registered?', a: f.rera.status === 'verified' ? sentence(`Yes. RERA number ${f.rera.number} was checked against the state RERA records`) : sentence(`The lister gave RERA number ${f.rera.number}. Check its current verification status on this page before you pay anything`) });

  const n = f.images.length;
  const images = f.images.map((url, i) => ({
    url,
    alt: `${what} ${act.toLowerCase()} in ${where}, photo ${i + 1} of ${n}`,
    title: `${h1}, photo ${i + 1}`,
    caption: `Photo ${i + 1} of ${n} of the ${what.toLowerCase()} in ${where}, uploaded by the lister.`,
  }));

  return { title, metaDescription: meta, h1, headings, description: parts.join('\n\n'), faq: faq.slice(0, 5), images, slug: slugify(`${what} ${act} in ${f.locality} ${f.city}`) };
}

/* ---------------- AI checks ---------------- */

function claimProblems(text, f) {
  const own = `${f.ownerDescription} ${f.amenities.join(' ')} ${f.title}`.toLowerCase();
  const bad = [];
  for (const m of String(text).matchAll(CLAIMS)) if (!own.includes(m[0].toLowerCase())) bad.push(`claim "${m[0]}"`);
  const nearbyKeys = Object.keys(f.nearby || {}).join(' ').toLowerCase();
  for (const m of String(text).matchAll(PLACES)) {
    const w = m[0].toLowerCase();
    if (!own.includes(w) && !nearbyKeys.includes(w.replace(/s$/, '')) && !(w === 'km' && nearbyKeys)) bad.push(`unlisted "${m[0]}"`);
  }
  return bad;
}

function numberProblems(text, allowed) {
  const bad = [];
  for (const m of String(text).matchAll(/\d+(?:[.,]\d+)*/g)) {
    const n = m[0].replace(/[.,]$/, '');
    if (!allowed.has(n) && !allowed.has(n.replace(/,/g, ''))) bad.push(`number ${n}`);
  }
  return bad;
}

function stuffed(text, primary) {
  const counts = new Map();
  for (const w of wordsIn(text)) if (!STOP.has(w) && w.length > 2) counts.set(w, (counts.get(w) || 0) + 1);
  const max = Math.max(0, ...counts.values());
  const phrase = primary ? (String(text).toLowerCase().split(primary).length - 1) : 0;
  return max >= 5 || phrase > 3;
}

/** AI field values that pass; the rest are reported in `rejected`. */
export function vetAi(raw, f, allowed, primary, limits) {
  const ok = {};
  const rejected = [];
  for (const [field, [min, max]] of Object.entries(limits)) {
    let v = raw?.[field];
    if (field === 'headings') {
      const hs = Array.isArray(v) ? v.filter((h) => h && [2, 3].includes(Number(h.level)) && typeof h.text === 'string').map((h) => ({ level: Number(h.level), text: clip(h.text, 70) })) : [];
      const why = hs.length < min || hs.length > max ? 'wrong number of headings' : [...hs.flatMap((h) => [...claimProblems(h.text, f), ...numberProblems(h.text, allowed)])][0];
      if (why) rejected.push({ field, why });
      else ok.headings = hs;
      continue;
    }
    if (typeof v !== 'string' || !v.trim()) {
      rejected.push({ field, why: 'empty' });
      continue;
    }
    v = v.replace(/\s+/g, ' ').trim();
    if (field === 'description' || field === 'intro') v = String(raw[field]).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    const len = field === 'description' || field === 'intro' ? wordCount(v) : v.length;
    if (field === 'title' && len > max && len <= max + 8) v = clip(v, max);
    const size = field === 'description' || field === 'intro' ? wordCount(v) : v.length;
    const why =
      size < min || size > max
        ? `length ${size} outside ${min}-${max}`
        : [...claimProblems(v, f), ...numberProblems(v, allowed)][0] || (stuffed(v, primary) ? 'keyword stuffing' : '') || (/[\u{1F300}-\u{1FAFF}]/u.test(v) ? 'emoji' : '');
    if (why) rejected.push({ field, why });
    else ok[field] = v;
  }
  return { ok, rejected };
}

async function aiListingCopy(settings, f, keywords) {
  const facts = { ...f, images: f.images.length, ownerDescription: f.ownerDescription.slice(0, 1500) };
  delete facts.id;
  const { data, provider, model } = await aiJson(
    settings,
    `You write SEO copy for an Indian property listing page. Write for people first: clear, specific, natural Indian English. Use only the facts given; never add amenities, distances, landmarks, numbers, prices or claims that are not in the facts. No superlatives, no emojis, no keyword stuffing (use the primary keyword once in the title and once in the description). ${UNTRUSTED_RULE} Respond with one JSON object only.`,
    'Return JSON with exactly these keys:\n' +
      '{"title": string 45-60 chars, "metaDescription": string 120-160 chars, "h1": string up to 75 chars, ' +
      '"description": string 120-250 words in 3-5 short paragraphs separated by blank lines, ' +
      '"headings": [{"level": 2 or 3, "text": string}] 3-5 items, one heading per paragraph, first level 2}\n' +
      `Primary keyword: ${keywords.primary}\nSecondary keywords (use naturally, only if they fit): ${keywords.secondary.slice(0, 4).join('; ')}\n` +
      asData('listing facts', facts),
    { maxTokens: 1400 }
  );
  return { data, provider, model };
}

/* ---------------- validation & score ---------------- */

/** Issues and a 0-100 score for an SEO record. */
export async function checkMeta(m, { site = siteUrl(), facts = null, minListings = 3 } = {}) {
  const issues = [];
  const add = (severity, code, message, field) => issues.push({ severity, code, message, field });
  const title = m.title || '';
  const desc = m.metaDescription || '';
  if (!title) add('error', 'title-missing', 'No SEO title', 'title');
  else if (title.length < 30) add('warning', 'title-short', `Title is ${title.length} characters; aim for 30-60`, 'title');
  else if (title.length > 60) add('warning', 'title-long', `Title is ${title.length} characters; Google usually cuts it after about 60`, 'title');
  if (!desc) add('error', 'meta-missing', 'No meta description', 'metaDescription');
  else if (desc.length < 70) add('warning', 'meta-short', `Meta description is ${desc.length} characters; aim for 120-160`, 'metaDescription');
  else if (desc.length > 160) add('warning', 'meta-long', `Meta description is ${desc.length} characters; keep it under 160`, 'metaDescription');
  else if (desc.length < 110) add('notice', 'meta-shortish', `Meta description is ${desc.length} characters; 120-160 uses the space better`, 'metaDescription');
  if (!m.h1) add('error', 'h1-missing', 'No H1 heading', 'h1');

  const primary = m.keywords?.primary || '';
  if (primary && title) {
    const need = wordsIn(primary).filter((w) => !STOP.has(w));
    const have = new Set(wordsIn(title));
    const share = need.length ? need.filter((w) => have.has(w) || have.has(w.replace(/s$/, '')) || have.has(`${w}s`)).length / need.length : 1;
    if (share < 0.6) add('warning', 'title-keyword', `The title covers few words of the primary keyword “${primary}”`, 'title');
  }
  if (!primary) add('notice', 'keyword-missing', 'No primary keyword yet', 'keywords');
  if (stuffed(`${title} ${desc}`, '') || stuffed(m.description || m.intro || '', norm(primary))) add('warning', 'keyword-stuffing', 'A word or the primary keyword repeats too often', 'description');

  const expected = `${site}${m.path}`;
  if (!m.canonical) add('error', 'canonical-missing', 'No canonical URL', 'canonical');
  else if (m.indexable && m.canonical !== expected) add('error', 'canonical-mismatch', `Canonical ${m.canonical} is not this page (${expected})`, 'canonical');

  const noAlt = (m.images || []).filter((i) => !i.alt).length;
  if (noAlt) add('warning', 'image-alt-missing', `${noAlt} image${noAlt > 1 ? 's have' : ' has'} no alt text`, 'images');

  const schema = validateJsonLd(m.jsonLd);
  if (schema.length) add('error', 'schema-invalid', schema.map((s) => s.message).slice(0, 3).join('; '), 'jsonLd');

  if (m.kind === 'property' && facts && facts.ownerDescriptionWords < 30) add('warning', 'thin-content', `The listing description has ${facts.ownerDescriptionWords} words; ask the lister for more detail`, 'description');
  if (m.kind === 'landing' && m.indexable && wordCount(m.intro) < 40) add('warning', 'thin-content', 'The page introduction is under 40 words', 'intro');
  if (!m.indexable) add('notice', 'noindex', `Not indexed: ${m.noindexReason || 'set to noindex'}`, 'robots');
  if (m.kind === 'landing' && m.landing?.real !== undefined && m.landing.real < minListings) add('notice', 'few-listings', `${m.landing.real} real listings`, '');

  // Duplicates against other pages.
  const collation = { locale: 'en', strength: 2 };
  const others = { key: { $ne: m.key }, status: { $ne: 'removed' } };
  const [dupTitle, dupDesc] = await Promise.all([
    title ? SeoMeta.findOne({ ...others, title }).collation(collation).select('path').lean() : null,
    desc ? SeoMeta.findOne({ ...others, metaDescription: desc }).collation(collation).select('path').lean() : null,
  ]);
  if (dupTitle) add('error', 'title-duplicate', `Same title as ${dupTitle.path}`, 'title');
  if (dupDesc) add('error', 'meta-duplicate', `Same meta description as ${dupDesc.path}`, 'metaDescription');

  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.filter((i) => i.severity === 'warning').length;
  return { issues, errors, score: Math.max(0, Math.min(100, 100 - errors * 25 - warnings * 8)) };
}

/** Make a title / description unique by adding a distinguishing fact. */
async function uniquify(meta, field, value, extras) {
  const collation = { locale: 'en', strength: 2 };
  const max = field === 'title' ? 60 : 160;
  for (const candidate of [value, ...extras.filter(Boolean).map((x) => (field === 'title' ? `${value.replace(/ \| nookdoor$/, '')} | ${x}` : `${value.replace(/\.$/, '')}. ${x}.`))]) {
    const v = clip(candidate, max);
    if (!(await SeoMeta.exists({ key: { $ne: meta.key }, status: { $ne: 'removed' }, [field]: v }).collation(collation))) return v;
  }
  return value;
}

/* ---------------- saving ---------------- */

const FIELDS = ['title', 'metaDescription', 'h1', 'headings', 'description', 'intro', 'faq', 'images', 'og', 'twitter', 'canonical', 'internalLinks', 'jsonLd', 'keywords', 'slug', 'robots'];
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

async function save(meta, next, { engine, provider = '', model = '', reason = '', rejected = [], by = null, settings, force = false, facts = null }) {
  const locked = new Set(force ? [] : meta.locked || []);
  const before = {};
  const changed = [];
  for (const k of FIELDS) {
    if (next[k] === undefined || locked.has(k)) continue;
    const cur = typeof meta[k]?.toObject === 'function' ? meta[k].toObject() : meta[k];
    if (!same(cur, next[k])) {
      before[k] = cur;
      meta[k] = next[k];
      changed.push(k);
    }
  }
  if (force) meta.locked = [];
  for (const k of ['indexable', 'noindexReason', 'path', 'landing', 'inputHash']) if (next[k] !== undefined) meta[k] = next[k];
  if (!locked.has('robots')) meta.robots = meta.indexable ? 'index,follow' : 'noindex,follow';

  const check = await checkMeta(meta, { facts, minListings: settings.minListingsForIndex });
  meta.issues = check.issues;
  meta.score = check.score;
  meta.errorCount = check.errors;
  meta.analyzedAt = new Date();
  meta.generatedAt = new Date();
  meta.source = locked.size ? 'mixed' : engine;
  meta.provider = provider;
  meta.lastError = '';
  const good = check.errors === 0 && check.score >= settings.minQualityScore;
  if (meta.status !== 'removed') {
    if (settings.publishMode === 'auto-if-valid' && good) {
      if (meta.status !== 'published') meta.publishedAt = new Date();
      meta.status = 'published';
    } else if (meta.status !== 'published' || !good) {
      meta.status = 'needs-review';
    }
  }
  await meta.save();
  if (changed.length) {
    await SeoGeneration.create({ metaKey: meta.key, engine, provider, model, reason, changed, before, after: Object.fromEntries(changed.map((k) => [k, meta[k]])), rejected, score: meta.score, by });
  }
  return { meta, changed, rejected };
}

/* ---------------- listings ---------------- */

const plainOf = (v) => (v && typeof v.toObject === 'function' ? v.toObject() : Array.isArray(v) ? v.map((x) => (typeof x?.toObject === 'function' ? x.toObject() : x)) : v);

function listingCrumbs(places, f, h1, path) {
  const city = [...places].reverse().find((n) => ['city', 'town'].includes(n.type));
  const loc = [...places].reverse().find((n) => ['locality', 'village'].includes(n.type));
  return [
    { name: 'Home', path: '/' },
    ...(city ? [{ name: city.name, path: landingPath({ place: city.slug, listingType: f.listingType }) }] : []),
    ...(loc ? [{ name: loc.name, path: landingPath({ place: loc.slug, listingType: f.listingType }) }] : []),
    { name: h1, path },
  ];
}

async function placesOf(property) {
  const ids = [...(property.ancestors || []), property.locationId].filter(Boolean);
  const nodes = await Location.find({ _id: { $in: ids } }).select('name slug type').lean();
  const byId = new Map(nodes.map((n) => [String(n._id), n]));
  return ids.map((id) => byId.get(String(id))).filter(Boolean);
}

async function listingLinks(property, f, places) {
  const act = f.listingType;
  const city = [...places].reverse().find((n) => ['city', 'town'].includes(n.type)) || places.find((n) => n.type === 'state' && !places.some((x) => ['city', 'town'].includes(x.type)));
  const loc = [...places].reverse().find((n) => ['locality', 'village'].includes(n.type));
  const wanted = [];
  if (loc) {
    wanted.push({ path: landingPath({ place: loc.slug, listingType: act }), anchor: `Property ${act === 'rent' ? 'for rent' : 'for sale'} in ${loc.name}`, reason: 'locality page' });
    wanted.push({ path: landingPath({ place: loc.slug, listingType: act, propertyType: f.propertyType }), anchor: `${f.typeWords.many} ${act === 'rent' ? 'for rent' : 'for sale'} in ${loc.name}`, reason: 'type in locality' });
  }
  if (city) {
    wanted.push({ path: landingPath({ place: city.slug, listingType: act }), anchor: `Property ${act === 'rent' ? 'for rent' : 'for sale'} in ${city.name}`, reason: 'city page' });
    if (f.bedrooms && RESIDENTIAL.includes(f.propertyType)) wanted.push({ path: landingPath({ place: city.slug, listingType: act, propertyType: f.propertyType, bedrooms: f.bedrooms }), anchor: `${f.bhk} ${f.typeWords.many} in ${city.name}`, reason: 'BHK in city' });
  }
  const live = new Set((await SeoMeta.find({ kind: 'landing', indexable: true, path: { $in: wanted.map((w) => w.path) } }).select('path').lean()).map((m) => m.path));
  const links = wanted.filter((w) => w.path && live.has(w.path)).map((w) => ({ ...w, anchor: w.anchor.charAt(0).toUpperCase() + w.anchor.slice(1) }));
  links.push({ path: localityPath(f.city, f.locality), anchor: `${f.locality} locality guide`, reason: 'locality insights' });
  if (property.project) {
    const p = await Project.findById(property.project).select('name slug').lean();
    if (p) links.push({ path: `/projects/${p.slug}`, anchor: p.name, reason: 'project' });
  }
  const similar = await Property.find({ _id: { $ne: property._id }, status: 'active', listingType: f.listingType, locality: f.locality, city: f.city }).select('title slug placeSlug').sort({ createdAt: -1 }).limit(3).lean();
  for (const s of similar) links.push({ path: propertyPath(s), anchor: s.title, reason: 'similar listing' });
  return links;
}

export const propertyKey = (id) => `property:${id}`;

/** Get or create the SEO record for a listing (no generation). */
export async function ensurePropertyMeta(property) {
  const key = propertyKey(property._id);
  const path = propertyPath(property);
  let meta = await SeoMeta.findOne({ key });
  if (!meta) {
    try {
      meta = await SeoMeta.create({ key, kind: 'property', refId: property._id, path, status: 'pending' });
    } catch {
      meta = await SeoMeta.findOne({ key });
    }
  } else if (meta.path !== path) {
    meta.path = path;
    await meta.save();
  }
  return meta;
}

/** Research keywords and (re)generate SEO for one listing. Returns { meta, changed, skipped? }. */
export async function generateForProperty(propertyId, { settings, force = false, again = false, useAi = true, research = true, by = null, reason = 'auto' }) {
  const property = await Property.findById(propertyId).populate('project', 'name slug');
  if (!property) return { gone: true };
  const meta = await ensurePropertyMeta(property);
  const f = propertyFacts(property);
  const site = siteUrl();
  const path = propertyPath(property);
  const indexable = property.status === 'active' && (!property.isDemo || settings.countDemoListings);
  const noindexReason = indexable ? '' : property.status !== 'active' ? `Listing is ${property.status}` : 'Demo listing';

  const hash = factsHash(f, settings.aiProvider, settings.keywordProvider);
  if (!force && !again && meta.inputHash === hash && meta.generatedAt && meta.indexable === indexable) return { meta, changed: [], skipped: 'unchanged' };

  const keywords = research ? await researchKeywords(meta, { facts: f, candidates: propertyCandidates(f), settings, useAi }) : meta.keywords?.toObject?.() || meta.keywords;
  const base = listingCopy(f);
  let copy = { ...base };
  let engine = 'heuristic';
  let provider = '';
  let model = '';
  let rejected = [];
  if (useAi && aiConfig(settings)) {
    try {
      const ai = await aiListingCopy(settings, f, keywords);
      const vetted = vetAi(ai.data, f, allowedNumbers(f), norm(keywords.primary), { title: [30, 60], metaDescription: [110, 160], h1: [15, 80], description: [80, 300], headings: [2, 6] });
      copy = { ...copy, ...vetted.ok };
      rejected = vetted.rejected;
      if (Object.keys(vetted.ok).length) ({ provider, model } = ai);
      engine = Object.keys(vetted.ok).length ? 'ai' : 'heuristic';
    } catch (err) {
      rejected = [{ field: '*', why: err.message }];
    }
  }
  const places = await placesOf(property);
  const locked = new Set(force ? [] : meta.locked || []);
  for (const k of ['title', 'metaDescription', 'h1', 'headings', 'description', 'images', 'faq']) if (locked.has(k)) copy[k] = plainOf(meta[k]);
  const ref = property.slug.split('-').pop();
  if (!locked.has('title')) copy.title = await uniquify(meta, 'title', copy.title, [f.areaSqft ? `${f.areaSqft} sq ft` : '', f.priceText, f.floor !== null ? `Floor ${f.floor}` : '', ref]);
  if (!locked.has('metaDescription')) copy.metaDescription = await uniquify(meta, 'metaDescription', copy.metaDescription, [f.areaSqft ? `${f.areaSqft} sq ft` : '', f.facing ? `${f.facing} facing` : '', `Ref ${ref}`]);

  const img = copy.images[0]?.url ? (/^https?:/.test(copy.images[0].url) ? copy.images[0].url : `${site}${copy.images[0].url}`) : '';
  const crumbs = listingCrumbs(places, f, copy.h1, path);
  const next = {
    ...copy,
    og: { title: copy.h1, description: copy.metaDescription, image: img },
    twitter: { card: img ? 'summary_large_image' : 'summary', title: copy.h1, description: copy.metaDescription, image: img },
    canonical: `${site}${path}`,
    internalLinks: await listingLinks(property, f, places),
    keywords,
    path,
    indexable,
    noindexReason,
    inputHash: hash,
  };
  // FAQ is shown on the listing page, so its markup may be included.
  next.jsonLd = listingGraph(f, { site, path, title: copy.title, description: copy.metaDescription, h1: copy.h1, images: copy.images, crumbs, faq: copy.faq });
  return save(meta, next, { engine, provider, model, reason, rejected, by, settings, force, facts: f });
}

/* ---------------- location / category pages ---------------- */

export const landingKey = (path) => `landing:${path}`;

function landingIntro(r) {
  const s = r.stats;
  const act = r.landing.listingType === 'rent' ? 'for rent' : 'for sale';
  const price = (n) => `${shortPrice(n)}${r.landing.listingType === 'rent' ? ' a month' : ''}`;
  const out = [];
  out.push(sentence(`nookdoor has ${s.count} ${landingNoun(r.landing, s.count)} ${act} in ${r.label} right now`));
  if (s.count > 1 && s.minPrice !== s.maxPrice) out.push(sentence(`Asking ${r.landing.listingType === 'rent' ? 'rents' : 'prices'} range from ${price(s.minPrice)} to ${price(s.maxPrice)}, with a median of ${price(s.medianPrice)}${s.medianPpsf ? ` (about ₹${s.medianPpsf.toLocaleString('en-IN')} per sq ft)` : ''}`));
  else if (s.count) out.push(sentence(`The asking ${r.landing.listingType === 'rent' ? 'rent' : 'price'} is ${price(s.medianPrice)}`));
  const bhk = s.bhk.filter((b) => Number(b.key) > 0).slice(0, 3);
  if (!r.landing.bedrooms && bhk.length > 1) out.push(sentence(`Most are ${joinList(bhk.map((b) => `${b.key} BHK (${b.count})`))}`));
  if (s.ready || s.underConstruction) out.push(sentence([s.ready ? `${s.ready} ${s.ready === 1 ? 'is' : 'are'} ready to move` : '', s.underConstruction ? `${s.underConstruction} ${s.underConstruction === 1 ? 'is' : 'are'} under construction` : ''].filter(Boolean).join(' and ')));
  if (s.reraVerified) out.push(sentence(`${s.reraVerified} ${s.reraVerified === 1 ? 'has its' : 'have their'} RERA registration checked against the state records`));
  if (s.localities.length > 1) out.push(sentence(`Localities with the most listings: ${joinList(s.localities.slice(0, 4).map((l) => `${l.key} (${l.count})`))}`));
  if (s.projects) out.push(sentence(`${s.projects} new or ongoing project${s.projects > 1 ? 's are' : ' is'} listed here as well`));
  out.push('Prices shown are asking prices set by owners and agents, not sale records.');
  return out.join(' ');
}

async function aiIntro(settings, r, base) {
  const numbers = new Set();
  for (const m of base.matchAll(/\d+(?:[.,]\d+)*/g)) numbers.add(m[0]).add(m[0].replace(/,/g, ''));
  const { data, provider, model } = await aiJson(
    settings,
    `You write the short introduction of an Indian real-estate search page. Rewrite the draft so it reads naturally for buyers and tenants. Keep every number exactly as in the draft; add no new facts, numbers, landmarks or claims; no superlatives; no emojis. ${UNTRUSTED_RULE} Respond with JSON only.`,
    `Return {"intro": string of 60-140 words}.\nPage heading: ${r.h1}\n${asData('draft', base)}`,
    { maxTokens: 600 }
  );
  const f = { ownerDescription: base, amenities: [], title: r.h1, nearby: {} };
  const vetted = vetAi(data, f, numbers, '', { intro: [50, 160] });
  return { intro: vetted.ok.intro, rejected: vetted.rejected, provider, model };
}

async function landingLinks(r) {
  const act = r.landing.listingType;
  const placeSlugs = [r.landing.place];
  const candidates = await SeoMeta.find({ kind: 'landing', indexable: true, path: { $ne: r.path }, $or: [{ 'landing.place': { $in: placeSlugs } }, { 'landing.parentPlace': r.landing.place }] })
    .select('path h1 landing')
    .sort({ 'landing.real': -1 })
    .limit(30)
    .lean();
  const links = [];
  if (r.parentPath) links.push({ path: r.parentPath, anchor: r.parentPath.slice(1).replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()), reason: 'broader page' });
  const other = landingPath({ ...r.landing, listingType: act === 'rent' ? 'sale' : 'rent' });
  for (const c of candidates) {
    const why = c.path === other ? 'sale/rent counterpart' : c.landing?.place === r.landing.place ? 'same place' : 'locality inside';
    links.push({ path: c.path, anchor: c.h1, reason: why });
  }
  return links.filter((l, i, a) => a.findIndex((x) => x.path === l.path) === i).slice(0, 12);
}

/** Get or create the SEO record for a landing slug (no generation). */
export async function ensureLandingMeta(slug) {
  const path = `/${slug}`;
  const key = landingKey(path);
  let meta = await SeoMeta.findOne({ key });
  if (!meta) {
    try {
      meta = await SeoMeta.create({ key, kind: 'landing', path, status: 'pending' });
    } catch {
      meta = await SeoMeta.findOne({ key });
    }
  }
  return meta;
}

/** Generate SEO for one location / category page. */
export async function generateForLanding(slug, { settings, force = false, again = false, useAi = true, research = true, by = null, reason = 'auto' }) {
  const r = await resolveLanding(slug, settings);
  if (r.status !== 200) {
    await SeoMeta.updateOne({ key: landingKey(`/${slug}`) }, { $set: { status: 'removed', indexable: false, robots: 'noindex,follow', noindexReason: 'Page no longer exists' } });
    return { gone: true };
  }
  const meta = await ensureLandingMeta(slug);
  const parentPlace = r.crumbs.length > 1 ? r.crumbs[r.crumbs.length - 2].slug : '';
  const landing = { ...r.landing, real: r.real, total: r.total, parentPlace, hasReady: r.stats.ready > 0, hasNewProjects: r.stats.projects > 0 };
  const statsKey = { real: r.real, total: r.total, min: r.stats.minPrice, max: r.stats.maxPrice, med: r.stats.medianPrice, loc: r.stats.localities.map((l) => l.key), idx: r.indexable };
  const hash = factsHash(statsKey, settings.aiProvider, settings.keywordProvider);
  if (!force && !again && meta.inputHash === hash && meta.generatedAt) return { meta, changed: [], skipped: 'unchanged' };

  const keywords = research ? await researchKeywords(meta, { facts: landing, candidates: landingCandidates(landing), settings, useAi }) : meta.keywords;
  const site = siteUrl();
  const count = r.total;
  const titleBase = [`${r.h1} – ${count} Listings`, r.h1].find((t) => t.length <= 60) || clip(r.h1, 60);
  const title = `${titleBase} | ${BRAND}`.length <= 60 ? `${titleBase} | ${BRAND}` : titleBase;
  const s = r.stats;
  const priceRange = s.count > 1 && s.minPrice !== s.maxPrice ? ` from ${shortPrice(s.minPrice)} to ${shortPrice(s.maxPrice)}` : '';
  const metaDescription = fits(
    [
      sentence(`Browse ${count} ${landingNoun(r.landing, count)} ${r.landing.listingType === 'rent' ? 'for rent' : 'for sale'} in ${r.label}${priceRange}`),
      s.ready ? sentence(`${s.ready} ready to move`) : '',
      'Compare photos, price per sq ft and RERA status on nookdoor.',
    ],
    160
  );
  let intro = landingIntro(r);
  let engine = 'heuristic';
  let provider = '';
  let model = '';
  let rejected = [];
  if (useAi && aiConfig(settings) && r.indexable) {
    try {
      const ai = await aiIntro(settings, r, intro);
      if (ai.intro) ({ intro, provider, model } = { intro: ai.intro, provider: ai.provider, model: ai.model });
      engine = ai.intro ? 'ai' : 'heuristic';
      rejected = ai.rejected;
    } catch (err) {
      rejected = [{ field: '*', why: err.message }];
    }
  }
  const locked = new Set(force ? [] : meta.locked || []);
  const pick = async (k, value, extras) => (locked.has(k) ? plainOf(meta[k]) : extras ? uniquify(meta, k, value, extras) : value);
  const final = { title: await pick('title', title, [r.label]), metaDescription: await pick('metaDescription', metaDescription, [r.label]), h1: await pick('h1', r.h1), intro: await pick('intro', intro) };
  const crumbs = landingCrumbs({ ...r, h1: final.h1 });
  const items = s.sample.map((it) => ({ name: it.name, path: propertyPath(it) }));
  const headings = [{ level: 2, text: `${final.h1}: listings` }, ...(s.localities.length > 1 ? [{ level: 2, text: `Localities in ${r.label}` }] : [])];
  const next = {
    ...final,
    headings,
    canonical: `${site}${r.path}`,
    og: { title: final.h1, description: final.metaDescription, image: '' },
    twitter: { card: 'summary', title: final.h1, description: final.metaDescription, image: '' },
    keywords,
    jsonLd: landingGraph({ site, path: r.path, title: final.title, description: final.metaDescription, crumbs, items }),
    path: r.path,
    landing,
    indexable: r.indexable,
    noindexReason: r.reason,
    inputHash: hash,
    slug: landingSlug(r.landing),
  };
  meta.landing = landing; // links below look at sibling records
  next.internalLinks = await landingLinks({ ...r, path: r.path });
  return save(meta, next, { engine, provider, model, reason, rejected, by, settings, force });
}

/**
 * After an admin edit: rebuild what is derived from the edited fields (JSON-LD, Open Graph and
 * Twitter text unless those were edited too), then re-check. Other generated fields stay as they are.
 */
export async function rebuildDerived(meta, settings) {
  const site = siteUrl();
  const locked = new Set(meta.locked || []);
  if (meta.kind === 'property' && meta.refId) {
    const property = await Property.findById(meta.refId).populate('project', 'name slug');
    if (property) {
      const f = propertyFacts(property);
      const crumbs = listingCrumbs(await placesOf(property), f, meta.h1, meta.path);
      meta.jsonLd = listingGraph(f, { site, path: meta.path, title: meta.title, description: meta.metaDescription, h1: meta.h1, images: plainOf(meta.images), crumbs, faq: plainOf(meta.faq) });
    }
  } else if (meta.kind === 'landing') {
    const r = await resolveLanding(meta.path.slice(1), settings);
    if (r.status === 200) {
      const items = r.stats.sample.map((it) => ({ name: it.name, path: propertyPath(it) }));
      meta.jsonLd = landingGraph({ site, path: r.path, title: meta.title, description: meta.metaDescription, crumbs: landingCrumbs({ ...r, h1: meta.h1 || r.h1 }), items });
    }
  }
  const og = plainOf(meta.og) || {};
  const tw = plainOf(meta.twitter) || {};
  if (!locked.has('og')) meta.og = { ...og, title: meta.h1 || meta.title, description: meta.metaDescription };
  if (!locked.has('twitter')) meta.twitter = { ...tw, title: meta.h1 || meta.title, description: meta.metaDescription };
  return reanalyze(meta);
}

/** What a landing page shows: published SEO when there is one, otherwise the rule-based text. */
export async function landingView(slug, settings) {
  const r = await resolveLanding(slug, settings);
  if (r.status !== 200) return r;
  const meta = await SeoMeta.findOne({ key: landingKey(r.path) }).lean();
  const pub = meta?.status === 'published' ? meta : null;
  const l = r.landing;
  return {
    status: 200,
    path: r.path,
    h1: pub?.h1 || r.h1,
    intro: pub?.intro || landingIntro(r),
    title: pub?.title || `${r.h1} | ${BRAND}`,
    metaDescription: pub?.metaDescription || `Browse ${r.total} ${landingNoun(l, r.total)} ${l.listingType === 'rent' ? 'for rent' : 'for sale'} in ${r.label} on nookdoor.`,
    canonical: `${siteUrl()}${r.path}`,
    robots: r.indexable ? 'index,follow' : 'noindex,follow',
    indexable: r.indexable,
    reason: r.reason,
    total: r.total,
    real: r.real,
    breadcrumbs: landingCrumbs({ ...r, h1: pub?.h1 || r.h1 }),
    links: pub?.internalLinks || [],
    jsonLd: pub?.jsonLd || landingGraph({ site: siteUrl(), path: r.path, title: r.h1, description: '', crumbs: landingCrumbs(r) }),
    // Search filters for the listings shown on the page.
    params: {
      listingType: l.listingType,
      location: l.place,
      ...(l.propertyType === 'commercial' ? { commercial: '1' } : l.propertyType ? { propertyType: l.propertyType } : {}),
      ...(l.bedrooms ? { bedrooms: String(l.bedrooms), bedroomsExact: '1' } : {}),
    },
  };
}

/** Re-check an existing record without regenerating (after an admin edit, or from the audit). */
export async function reanalyze(meta) {
  let facts = null;
  if (meta.kind === 'property' && meta.refId) {
    const p = await Property.findById(meta.refId).lean();
    if (p) facts = propertyFacts(p);
  }
  const check = await checkMeta(meta, { facts });
  meta.issues = check.issues;
  meta.score = check.score;
  meta.errorCount = check.errors;
  meta.analyzedAt = new Date();
  await meta.save();
  return meta;
}
