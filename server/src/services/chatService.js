/*
 * Real-estate assistant: retrieve, then answer.
 *
 * 1. Parse the message into an intent + search filters (deterministic).
 * 2. Retrieve real records: listings (searchService), intelligence reports
 *    for referenced properties, RERA summaries, knowledge-base articles, and
 *    — for listers — their own listings and leads.
 * 3. Answer. With an LLM configured, the model writes the reply from the
 *    retrieved data only (wrapped as untrusted data). Without one, templated
 *    answers are built from the same data. Either way the cards, citations
 *    and suggestions come from the retrieval step, not from the model.
 */
import Property, { COMMERCIAL_TYPES } from '../models/Property.js';
import { Lead } from '../models/index.js';
import { LISTER_ROLES } from '../models/User.js';
import { search, toCard, CARD_PROJECTION } from './searchService.js';
import { buildReport } from './analysisService.js';
import { searchKnowledge } from '../data/knowledge.js';
import { llmEnabled, stream as llmStream, asData, UNTRUSTED_RULE } from './llmService.js';
import { formatINR, propertyTypeLabel } from '../utils/format.js';
import { isId } from '../utils/http.js';
import { propertyPath } from '../utils/slug.js';

const CITY_ALIASES = { gurgaon: 'Gurugram', bangalore: 'Bengaluru', bombay: 'Mumbai', 'new delhi': 'Delhi', poona: 'Pune' };

const TYPE_WORDS = [
  [/\bbuilder[\s-]?floor/, 'builder-floor'],
  [/\bvilla/, 'villa'],
  [/\b(independent house|house|kothi|bungalow)\b/, 'independent-house'],
  [/\b(plots?|lands?)\b/, 'plot'],
  [/\b(office|co-?working)\b/, 'office'],
  [/\b(shop|showroom|retail)\b/, 'retail-shop'],
  [/\b(commercial)\b/, 'commercial'],
  [/\b(flat|apartment)s?\b/, 'apartment'],
];

/* ---------------- parsing ---------------- */

export function parseMoney(text) {
  const out = [];
  const rx = /(₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)\s*(crores?|cr|lakhs?|lacs?|lac|l|k|thousand)\b/gi;
  let m;
  while ((m = rx.exec(text))) {
    const n = Number(m[2]);
    const unit = m[3].toLowerCase();
    const mult = unit.startsWith('cr') ? 1e7 : unit.startsWith('l') ? 1e5 : 1e3;
    out.push({ value: Math.round(n * mult), index: m.index, raw: m[0] });
  }
  return out;
}

function parseBudget(text) {
  const t = text.toLowerCase();
  const amounts = parseMoney(t);
  if (!amounts.length) return {};
  if (amounts.length >= 2 && /\b(between|from)\b|\d\s*(-|to)\s*₹?\s*\d/.test(t)) {
    const [a, b] = amounts.map((x) => x.value).sort((x, y) => x - y);
    return { minPrice: a, maxPrice: b };
  }
  const first = amounts[0];
  const before = t.slice(Math.max(0, first.index - 20), first.index);
  if (/(above|over|more than|minimum|min|at least|starting)\s*$/.test(before)) return { minPrice: first.value };
  return { maxPrice: first.value };
}

export function parseQuery(message, { cities = [], localities = [] } = {}) {
  const t = ` ${String(message || '').toLowerCase()} `;
  const params = {};

  if (/\b(rent|rental|lease|tenant|pg|on rent|to let)\b/.test(t) && !/\brental yield|rental income|rent out\b/.test(t)) params.listingType = 'rent';
  else if (/\b(buy|purchase|sale|for sale|invest)\b/.test(t)) params.listingType = 'sale';

  const bhk = t.match(/(\d)\s*-?\s*(bhk|bed|bedroom)/);
  if (bhk) params.bedrooms = bhk[1];

  for (const [rx, type] of TYPE_WORDS) {
    if (rx.test(t)) {
      params.propertyType = type;
      break;
    }
  }

  for (const [alias, city] of Object.entries(CITY_ALIASES)) if (t.includes(` ${alias}`)) params.city = city;
  if (!params.city) {
    const hit = cities.find((c) => t.includes(` ${c.toLowerCase()}`));
    if (hit) params.city = hit;
  }
  const loc = [...localities]
    .sort((a, b) => b.locality.length - a.locality.length)
    .find((l) => t.includes(l.locality.toLowerCase()) && (!params.city || l.city === params.city));
  if (loc) {
    params.locality = loc.locality;
    params.city = params.city || loc.city;
  }

  Object.assign(params, parseBudget(t));
  if (/\bready[\s-]to[\s-]move|ready possession\b/.test(t)) params.constructionStatus = 'ready';
  if (/\bunder[\s-]construction\b/.test(t)) params.constructionStatus = 'under-construction';
  if (/\bfurnished\b/.test(t) && !/\b(semi|un)[\s-]?furnished\b/.test(t)) params.furnishing = 'furnished';
  if (/\bnear (a |the )?metro\b|metro connectivity|close to metro/.test(t)) params.nearMetroKm = 1.5;
  if (/\brera\b.*\bverified\b/.test(t)) params.reraVerified = '1';
  return params;
}

export function detectIntent(message, role) {
  const t = String(message || '').toLowerCase();
  const lister = LISTER_ROLES.includes(role);
  if (lister && /\bmy (leads?|enquir|inquir)/.test(t)) return 'my-leads';
  if (lister && /\bmatching buyers?|buyers? (for|matching)/.test(t)) return 'matching-buyers';
  if (lister && /\bmy (listings?|properties)\b/.test(t)) return 'my-listings';
  if (/\b(360|virtual tour|panoramas?|photo ?spheres?|3d tour)\b|360°/.test(t)) return 'tour-help';
  if (/\b(commercial|shops?|offices?|retail)\b/.test(t) && /\b(residential|private|flats?|apartments?|homes?|house|villas?)\b/.test(t) && /\b(or|vs\.?|versus|better|best|which|should)\b/.test(t)) return 'advice';
  if (/\bwhich (type of |kind of )?(property|investment)\b|\bshould i (buy|invest)\b|\b(best|good|right) (property|investment) (to|for) (buy|invest)|\bwhere (should i|to) invest\b|\b(buy|invest) (in )?(commercial|residential)\b/.test(t)) return 'advice';
  if (/\b(rent receipts?|hra|property value|valuation|value calculator|how much is my (flat|house|home|property) worth)\b/.test(t)) return 'tools';
  if (/\b(loan eligib|eligible for|how much (home )?loan|loan can i get)\b/.test(t)) return 'finance';
  if (/\b(help me )?(list|post|sell|rent out|advertise) (my|a) (property|flat|house|home|plot|shop|office)/.test(t) || /\blist my\b/.test(t)) return 'list-property';
  if (/\b(site visit|arrange (a )?visit|schedule (a )?visit|book (a )?visit|see the (property|flat)|contact (the )?(agent|owner))\b/.test(t)) return 'site-visit';
  if (/\bcompare|which (of these|one) (is|has)|better (for|metro|connect)|vs\.?\b/.test(t)) return 'compare';
  if (/\brera\b/.test(t) && /\b(this|project|verified|registered|status|registration)\b/.test(t)) return 'rera';
  if (/\b(school|college|education)s?\b/.test(t)) return 'schools';
  if (/\b(hospital|clinic|healthcare|doctor)s?\b/.test(t)) return 'healthcare';
  if (/\b(metro|commute|connectivity|station|airport|transport)\b/.test(t) && !/\b(find|show|search)\b/.test(t)) return 'connectivity';
  if (/\b(over ?priced|priced (higher|lower|fairly)|fair price|price (fair|compar)|similar (nearby )?listings|market price|worth)\b/.test(t)) return 'price';
  if (/\b(emi|yield|rental income|return on|roi)\b/.test(t)) return 'finance';
  if (/\breviews?|ratings?\b/.test(t)) return 'reviews';
  if (/\b(find|show|search|looking for|want|need|suggest|recommend|options?|available)\b/.test(t) || /\d\s*bhk/.test(t)) return 'search';
  return 'general';
}

/* ---------------- retrieval helpers ---------------- */

async function directory() {
  const [cities, locs] = await Promise.all([
    Property.distinct('city', { status: 'active' }),
    Property.aggregate([{ $match: { status: 'active' } }, { $group: { _id: { city: '$city', locality: '$locality' } } }]),
  ]);
  return { cities, localities: locs.map((l) => ({ city: l._id.city, locality: l._id.locality })) };
}

const cardOf = (p) => ({
  id: String(p._id || p.id),
  slug: p.slug,
  path: p.path || propertyPath(p),
  title: p.title,
  price: p.price,
  listingType: p.listingType,
  propertyType: p.propertyType,
  bedrooms: p.bedrooms,
  areaSqft: p.areaSqft,
  city: p.city,
  locality: p.locality,
  image: p.images?.[0] || null,
  isDemo: Boolean(p.isDemo),
  reraStatus: p.rera?.status || 'not-provided',
});

async function loadProperties(ids) {
  const valid = [...new Set(ids.filter(isId))].slice(0, 4);
  if (!valid.length) return [];
  const docs = await Property.find({ _id: { $in: valid }, status: { $in: ['active', 'sold', 'rented'] } }).select(CARD_PROJECTION).lean();
  return valid.map((id) => docs.find((d) => String(d._id) === id)).filter(Boolean);
}

function locationFacts(report, keys) {
  if (!report?.nearby?.categories) return { status: report?.nearby?.status || 'unavailable', message: report?.nearby?.message };
  const out = { status: 'ok', provider: report.nearby.attribution?.text, distanceMethod: report.nearby.distanceMethod, categories: {} };
  for (const k of keys) {
    const c = report.nearby.categories[k];
    if (!c) continue;
    out.categories[k] = {
      label: report.nearby.meta?.[k]?.label || k,
      countWithinRadius: c.count,
      radiusKm: report.nearby.meta?.[k]?.radiusKm,
      nearest: c.nearest.slice(0, 4).map((p) => ({ name: p.name, distanceKm: p.distanceKm, driveMinutes: p.driveMinutes ?? null, rating: p.rating ?? null, ratingSource: p.ratingSource ?? null })),
    };
  }
  return out;
}

const scoreOf = (report, key) => report?.scores?.find((s) => s.key === key);

/* ---------------- answer templates (no LLM) ---------------- */

function money(p) {
  return `${formatINR(p.price)}${p.listingType === 'rent' ? '/month' : ''}`;
}

function templateAnswer(intent, ctx) {
  const { params, results, props, reports, kb, role } = ctx;
  const lines = [];
  const nameOf = (p) => `**${p.title}** (${money(p)})`;

  switch (intent) {
    case 'search': {
      const what = [params.constructionStatus && (params.constructionStatus === 'ready' ? 'ready-to-move' : 'under-construction'), params.bedrooms && `${params.bedrooms}+ BHK`, params.propertyType && propertyTypeLabel(params.propertyType).toLowerCase(), params.listingType === 'rent' ? 'for rent' : params.listingType === 'sale' ? 'for sale' : '', params.locality || params.city ? `in ${[params.locality, params.city].filter(Boolean).join(', ')}` : '', params.maxPrice ? `under ${formatINR(params.maxPrice)}` : '', params.minPrice ? `above ${formatINR(params.minPrice)}` : ''].filter(Boolean).join(' ');
      if (!results.total) {
        lines.push(`I couldn't find any active listings ${what ? `matching "${what}"` : 'for that search'} on nookdoor right now.`);
        lines.push('Try widening the budget, removing the BHK filter or checking a nearby locality. You can also save this search to be notified when a match is posted.');
      } else {
        lines.push(`I found ${results.total} active listing${results.total === 1 ? '' : 's'} ${what}. Here are the top ${results.items.length}:`);
        for (const p of results.items) lines.push(`- ${nameOf(p)} — ${p.areaSqft} sq ft, ${p.locality}${p.isDemo && process.env.SHOW_DEMO_LABELS === 'on' ? ' _(demo listing)_' : ''}`);
        if (process.env.SHOW_DEMO_LABELS === 'on' && results.items.some((p) => p.isDemo)) lines.push('\nListings marked demo are sample data, not real properties.');
      }
      break;
    }
    case 'compare': {
      if (props.length < 2) {
        lines.push('To compare, add at least two properties to your compare list (the ⇄ button on a listing) or ask from a property page after adding another.');
        break;
      }
      lines.push(`Comparing ${props.length} properties on the data we have:`);
      for (const p of props) {
        const r = reports[String(p._id)];
        const metro = r?.nearby?.categories?.metro;
        const conn = scoreOf(r, 'connectivity');
        const price = r?.price?.position;
        lines.push(
          `- ${nameOf(p)}: ` +
            [
              metro ? (metro.nearestKm != null ? `nearest metro ${metro.nearestKm} km (straight line)` : 'no metro station found within 5 km') : 'metro data unavailable',
              conn?.value != null ? `connectivity score ${conn.value}/100` : null,
              price && price.verdict !== 'insufficient-data' ? `${price.deltaPct > 0 ? '+' : ''}${price.deltaPct}% vs comparable ₹/sq ft` : 'too few comparables for a price verdict',
              r?.overall?.value != null ? `overall ${r.overall.value}/100 (${r.overall.confidence} confidence)` : null,
            ]
              .filter(Boolean)
              .join('; ')
        );
      }
      lines.push('\nWhich one is "better" depends on your priorities — use the Compare page to weight affordability, commute, family needs or rental potential.');
      break;
    }
    case 'rera': {
      if (!props.length) {
        lines.push('Open a property page and ask again, or tell me which listing you mean. In general:');
        if (kb[0]) lines.push(kb[0].body);
        break;
      }
      for (const p of props) {
        const r = reports[String(p._id)]?.rera;
        if (!r) continue;
        lines.push(`${nameOf(p)}: **${r.label}**.`);
        if (r.registrationNumber) lines.push(`Registration number on the listing: ${r.registrationNumber}${r.authority ? ` (${r.authority.authority})` : ''}.`);
        if (r.lastVerifiedAt) lines.push(`Last checked: ${new Date(r.lastVerifiedAt).toISOString().slice(0, 10)} by ${r.method === 'official-api' ? 'an official data feed' : 'manual review against the official portal'}.`);
        if (r.discrepancies?.length) lines.push(`Discrepancies: ${r.discrepancies.join(' ')}`);
        lines.push(r.disclaimer);
      }
      break;
    }
    case 'schools':
    case 'healthcare':
    case 'connectivity': {
      const keys = { schools: ['school', 'college'], healthcare: ['hospital', 'clinic', 'pharmacy'], connectivity: ['metro', 'railway', 'bus_stop', 'airport', 'major_road'] }[intent];
      if (!props.length) {
        lines.push('Open a property page (or tell me which listing) and I can list the nearby facilities from map data.');
        break;
      }
      for (const p of props) {
        const facts = locationFacts(reports[String(p._id)], keys);
        lines.push(`${nameOf(p)}:`);
        if (facts.status !== 'ok') {
          lines.push(`Nearby-facility data is unavailable (${facts.message || facts.status}).`);
          continue;
        }
        for (const c of Object.values(facts.categories)) {
          if (!c.nearest.length) {
            lines.push(`- ${c.label}: none found within ${c.radiusKm} km in the map data.`);
            continue;
          }
          lines.push(`- ${c.label} (${c.countWithinRadius} within ${c.radiusKm} km): ${c.nearest.slice(0, 3).map((n) => `${n.name} ${n.distanceKm} km${n.driveMinutes != null ? ` (~${n.driveMinutes} min drive)` : ''}`).join('; ')}`);
        }
        lines.push(`Distances are straight-line from ${facts.provider || 'map data'}; actual travel distance is longer.${intent === 'schools' ? ' Map data does not tell us school quality or board — check those directly.' : ''}`);
      }
      break;
    }
    case 'price': {
      if (!props.length) {
        lines.push('Open the property page and ask again so I can compare it with similar listings.');
        break;
      }
      for (const p of props) {
        const pos = reports[String(p._id)]?.price?.position;
        const comps = reports[String(p._id)]?.price?.comparables;
        if (!pos || pos.verdict === 'insufficient-data') {
          lines.push(`${nameOf(p)}: there are only ${pos?.sampleSize ?? 0} comparable active listings, which is too few for a fair comparison.`);
        } else {
          lines.push(`${nameOf(p)} asks ₹${pos.thisPerSqft.toLocaleString('en-IN')}/sq ft. The median of ${pos.sampleSize} comparable listings (${comps.scope.toLowerCase()}) is ₹${pos.medianPerSqft.toLocaleString('en-IN')}/sq ft, so it is **${pos.verdict.replace('-', ' ')}** (${pos.deltaPct > 0 ? '+' : ''}${pos.deltaPct}%).`);
          if (comps.demoCount) lines.push(`${comps.demoCount} of those comparables are demo listings, so treat this as illustrative.`);
        }
      }
      lines.push('These are asking prices on nookdoor, not registered sale prices.');
      break;
    }
    case 'finance': {
      const p = props[0];
      if (ctx.loan) {
        lines.push(ctx.loan.text);
      } else if (p) {
        const rental = reports[String(p._id)]?.rental;
        if (rental?.grossYieldPct != null) lines.push(`${nameOf(p)}: estimated rent ${formatINR(rental.estimateMonthly)}/month from ${rental.sampleSize} comparable rental listings, i.e. a gross yield of about ${rental.grossYieldPct}%. ${rental.note}`);
        else lines.push(`${nameOf(p)}: ${rental?.note || rental?.reason || 'not enough rental data to estimate yield.'}`);
      }
      if (kb[0] && !lines.length) lines.push(kb[0].body);
      break;
    }
    case 'reviews': {
      lines.push(props.length ? 'Reviews for this property are shown in the Reviews section of the page, with rating distributions and dates. Reviewer relationships (resident, tenant) are self-declared unless marked verified.' : 'Open a property, project or locality page to see its moderated reviews.');
      break;
    }
    case 'site-visit':
      lines.push(props.length ? `I can send a site-visit request for ${nameOf(props[0])} to the lister. Pick a date and time below.${role ? '' : ' You will need to sign in first.'}` : 'Open the property you are interested in and ask again, and I can send a visit request to the lister.');
      break;
    case 'list-property':
      lines.push(kb[0]?.body || 'Use "Post property" to create a listing.');
      break;
    case 'knowledge':
      lines.push(kb[0]?.body || 'That depends on your situation and state rules; tell me a little more and I will help.');
      break;
    case 'tour-help':
    case 'site-help':
    case 'tools':
      lines.push(ctx.helpText || kb[0]?.body || 'Tell me what you would like to do on nookdoor and I will walk you through it.');
      break;
    case 'advice': {
      const art = searchKnowledge('commercial or residential', 1)[0];
      if (art) lines.push(art.body);
      const where = ctx.adviceWhere ? ` ${ctx.adviceWhere}` : '';
      const { commercial, residential } = ctx.advice || {};
      if (commercial?.items.length || residential?.items.length) {
        lines.push(`\nOn nookdoor${where} right now:`);
        if (residential?.items.length) lines.push(`- **Residential:** ${residential.total} for sale, e.g. ${residential.items.map((x) => `${x.title} (${money(x)})`).join('; ')}`);
        if (commercial?.items.length) lines.push(`- **Commercial:** ${commercial.total} for sale, e.g. ${commercial.items.map((x) => `${x.title} (${money(x)})`).join('; ')}`);
        if (!commercial?.items.length) lines.push('- No commercial listings for sale here yet; save a search to hear about new ones.');
        if (!residential?.items.length) lines.push('- No residential listings for sale here yet.');
      }
      lines.push('\nTell me your budget, city and whether you want to live in it or earn rent, and I will narrow it down.');
      break;
    }
    case 'my-listings':
    case 'my-leads':
    case 'matching-buyers':
      lines.push(ctx.realtorText);
      break;
    default:
      if (kb.length) {
        lines.push(kb[0].body);
      } else {
        lines.push('I can search nookdoor listings ("2 BHK in Pune under ₹80 lakh"), compare properties, explain RERA status, list nearby schools and hospitals for a property, calculate EMI and loan eligibility, guide you through posting a property or adding a 360° tour, and answer general buying and renting questions. What would you like to do?');
      }
  }
  return lines.join('\n');
}

/* ---------------- realtor tools ---------------- */

async function realtorData(intent, userId) {
  if (intent === 'my-listings') {
    const docs = await Property.find({ owner: userId }).select('title status views leadsCount price listingType slug').sort({ updatedAt: -1 }).limit(10).lean();
    const text = docs.length
      ? `You have ${docs.length} listing(s):\n${docs.map((d) => `- **${d.title}** — ${d.status}, ${d.views} views, ${d.leadsCount || 0} leads`).join('\n')}`
      : 'You have no listings yet. Use "Post property" to create one.';
    return { text, data: docs };
  }
  const leads = await Lead.find({ listingOwner: userId }).populate('property', 'title price locality city bedrooms listingType').sort({ createdAt: -1 }).limit(20).lean();
  if (intent === 'my-leads') {
    const open = leads.filter((l) => !['won', 'lost'].includes(l.status));
    return {
      text: leads.length
        ? `You have ${open.length} open lead(s) out of ${leads.length} recent:\n${open.slice(0, 8).map((l) => `- ${l.name} — ${l.property?.title || 'listing'} — status: ${l.status}${l.requirements?.budgetMax ? `, budget ${formatINR(l.requirements.budgetMax)}` : ''}`).join('\n')}\nManage them in Dashboard → Leads.`
        : 'No leads yet. Leads appear here when buyers contact you or request a site visit.',
      data: leads.map((l) => ({ name: l.name, status: l.status, property: l.property?.title, requirements: l.requirements })),
    };
  }
  // matching-buyers: leads whose stated requirements fit another of the lister's active listings.
  const mine = await Property.find({ owner: userId, status: 'active' }).select('title price bedrooms listingType').lean();
  const matches = [];
  for (const l of leads) {
    for (const p of mine) {
      if (String(p._id) === String(l.property?._id)) continue;
      const budgetOk = !l.requirements?.budgetMax || p.price <= l.requirements.budgetMax * 1.05;
      const bedsOk = !l.requirements?.bedrooms || p.bedrooms >= l.requirements.bedrooms;
      const typeOk = !l.property || l.property.listingType === p.listingType;
      if (budgetOk && bedsOk && typeOk && (l.requirements?.budgetMax || l.requirements?.bedrooms)) matches.push({ lead: l.name, listing: p.title });
    }
  }
  return {
    text: matches.length
      ? `These enquirers may also fit your other listings (based only on requirements they shared with you):\n${matches.slice(0, 8).map((m) => `- ${m.lead} → ${m.listing}`).join('\n')}`
      : 'No matches found between your leads’ stated requirements and your other active listings.',
    data: matches,
  };
}

/* ---------------- loans, site help, links ---------------- */

const DEFAULT_RATE = 8.5;
// RBI loan-to-value caps for housing loans.
const maxLtv = (price) => (price <= 30e5 ? 0.9 : price <= 75e5 ? 0.8 : 0.75);
const emiOf = (principal, annualPct, months) => {
  const r = annualPct / 1200;
  return r ? (principal * r * (1 + r) ** months) / ((1 + r) ** months - 1) : principal / months;
};
const rupee = (n) => `₹${Math.round(n).toLocaleString('en-IN')}`;
// Highest property price a loan covers once the LTV cap is applied.
const priceForLoan = (loan) => [0.75, 0.8, 0.9].map((l) => loan / l).find((p) => maxLtv(p) === loan / p) || loan / 0.8;

/**
 * EMI or loan-eligibility maths from a chat message: "EMI for 50 lakh at 8.6% for 20 years",
 * "how much loan can I get with 1 lakh salary". `prop` (the open listing) supplies the price
 * when no amount is given. Returns { kind, text } or null when the message has nothing to work with.
 */
export function loanMaths(message, prop) {
  const t = String(message || '').toLowerCase();
  const rateM = t.match(/(\d+(?:\.\d+)?)\s*(%|percent)/);
  const rate = rateM ? Number(rateM[1]) : DEFAULT_RATE;
  if (!(rate > 0 && rate < 30)) return null;
  const yearsM = t.match(/(\d+)\s*(years?|yrs?)/);
  const years = yearsM ? Math.min(40, Math.max(1, Number(yearsM[1]))) : 20;
  const n = years * 12;
  const rateText = rateM ? `${rate}%` : `${rate}% (an example rate; use the one your bank offers)`;
  const amounts = parseMoney(t);

  if (/\b(eligib\w*|how much (home )?loan|loan can i get|salary|income|earn\w*)\b/.test(t) && !/\bemi (for|of|on)\b/.test(t)) {
    let income = amounts[0]?.value;
    if (!income) {
      const m = t.match(/(salary|income|earn\w*)\D{0,15}(\d[\d,]{3,})/);
      if (m) income = Number(m[2].replace(/,/g, ''));
    }
    if (!income) return { kind: 'eligibility', text: 'Tell me your monthly take-home income (and any EMIs you already pay), e.g. "How much loan can I get with a ₹1 lakh salary?", and I will work it out.' };
    if (/\b(per annum|p\.?a\.?|lpa|a year|per year|yearly|annual\w*|ctc)\b/.test(t)) income /= 12;
    const maxEmi = income * 0.5;
    const loan = maxEmi / emiOf(1, rate, n);
    return {
      kind: 'eligibility',
      text: [
        `With a monthly income of **${rupee(income)}**, banks usually allow total EMIs of up to about half of it, i.e. **${rupee(maxEmi)}/month** (less any EMIs you already pay).`,
        `- At ${rateText} for ${years} years, that supports a home loan of about **${formatINR(loan)}**.`,
        `- Banks lend 75–90% of the property value, so this fits homes up to about **${formatINR(priceForLoan(loan))}**; keep the down payment plus 6–8% for stamp duty and registration ready.`,
        'Your bank decides the final amount after checking your credit score, age and job.',
      ].join('\n'),
    };
  }

  let principal = 0;
  let price = 0;
  const near = (a) => t.slice(Math.max(0, a.index - 25), a.index + a.raw.length + 12);
  const loanAmt = amounts.find((a) => /loan|borrow/.test(near(a)));
  if (loanAmt) principal = loanAmt.value;
  else if (amounts[0] && /\b(price|cost|worth|property|flat|house|home|apartment|villa|plot|buy\w*)\b/.test(t)) price = amounts[0].value;
  else if (amounts[0]) principal = amounts[0].value;
  else if (prop?.listingType === 'sale' && prop.price) price = prop.price;
  if (price) principal = Math.floor((price * maxLtv(price)) / 1e5) * 1e5;
  if (!principal) {
    return { kind: 'emi', text: 'Tell me the loan amount (or the property price), the interest rate and the tenure, e.g. "EMI for a ₹50 lakh loan at 8.5% for 20 years", and I will calculate it. Or open a property for sale and ask "what is the EMI?".' };
  }
  const emi = emiOf(principal, rate, n);
  const fromProp = !amounts.length && price;
  return {
    kind: 'emi',
    text: [
      `For a loan of **${formatINR(principal)}**${price ? ` (${Math.round(maxLtv(price) * 100)}% of ${fromProp ? 'this property’s price, ' : 'a '}${formatINR(price)}${fromProp ? '' : ' price'}, the most banks lend at that price)` : ''} at ${rateText} for ${years} years:`,
      `- Monthly EMI: **${rupee(emi)}**`,
      `- Total interest: ${formatINR(emi * n - principal)}`,
      `- Total payable: ${formatINR(emi * n)}`,
      ...(price ? [`- Down payment: at least ${formatINR(price - principal)}, plus stamp duty and registration`] : []),
    ].join('\n'),
  };
}

const TOUR_STEPS =
  'Then: (1) click "Add a room" and upload one panorama per room: use your phone camera’s Panorama mode and turn a full circle, or upload a 2:1 photo sphere (JPG, PNG or WebP, up to 25 MB); (2) name the room; (3) click a doorway in a room to place an arrow to the next room; (4) click Publish. Photos that show a phone number are refused.';

async function tourHelp(user, page) {
  if (page?.kind === 'tour-editor') {
    return { text: `You are already in the 360° tour editor for this listing. ${TOUR_STEPS.replace('Then: ', '')}`, actions: [] };
  }
  if (!user) {
    return {
      text: `To add a 360° tour, first sign in with the account you posted the property from. Open Dashboard → My listings and click "360° Tour" on the listing. ${TOUR_STEPS}`,
      actions: [{ type: 'link', label: 'Sign in', href: '/login?redirect=%2Fdashboard' }],
    };
  }
  if (!LISTER_ROLES.includes(user.role)) {
    return {
      text: `You are signed in as a ${user.role}. A 360° tour is added to a property you list, so first post the property: the Post property page lets you switch your account to owner, agent or builder. Once it is posted, open Dashboard → My listings and click "360° Tour". ${TOUR_STEPS}`,
      actions: [{ type: 'link', label: 'Post a property', href: '/post' }],
    };
  }
  const mine = await Property.find({ owner: user.id, status: { $ne: 'archived' } }).select('title hasVirtualTour status').sort({ updatedAt: -1 }).limit(6).lean();
  if (!mine.length) {
    return {
      text: `You are signed in${user.name ? ` as ${user.name.split(' ')[0]}` : ''}, but you have no listings yet. Post the property first, then open Dashboard → My listings and click "360° Tour". ${TOUR_STEPS}`,
      actions: [{ type: 'link', label: 'Post a property', href: '/post' }],
    };
  }
  return {
    text: `You are signed in${user.name ? ` as ${user.name.split(' ')[0]}` : ''}. Pick the listing below to open its 360° tour editor. ${TOUR_STEPS}`,
    actions: mine.map((p) => ({ type: 'link', label: `${p.hasVirtualTour ? 'Edit' : 'Add'} 360° tour: ${p.title}`, href: `/dashboard/properties/${p._id}/tour` })),
  };
}

// Guides whose steps need a signed-in account.
const SIGN_IN_GUIDES = new Set(['guide-post-property', 'guide-edit-listing', 'guide-leads', 'guide-contact-lister']);

function siteHelp(guide, user) {
  const lead = SIGN_IN_GUIDES.has(guide.id) ? (user ? `You are signed in${user.name ? ` as ${user.name.split(' ')[0]}` : ''}, so you can go straight ahead. ` : 'You will need to sign in first. ') : '';
  return { text: lead + guide.body, actions: (guide.links || []).map((l) => ({ type: 'link', ...l })) };
}

// nookdoor pages the model may link to (relative paths only).
const SITE_PAGES = ['/buy', '/rent', '/commercial', '/projects', '/post', '/dashboard', '/saved', '/compare', '/home-loans', '/home-loans/emi-calculator', '/property-value-calculator', '/rent-receipt-generator', '/rera', '/methodology', '/contact', '/profile', '/login', '/register'];

/** Removes links and web addresses for other sites; links to nookdoor pages stay. */
export function stripExternalLinks(text) {
  const own = (s) => /nookdoor/i.test(s);
  return String(text || '')
    .replace(/\[([^\]]+)\]\(([^)]*)\)/g, (m, label, href) => (/^\/(?!\/)/.test(href) ? m : label))
    .replace(/\bhttps?:\/\/[^\s)\]]+/gi, (u) => (own(u) ? u : ''))
    .replace(/\bwww\.[^\s)\]]+/gi, (u) => (own(u) ? u : ''))
    .replace(/\b[a-z0-9-]+(\.[a-z0-9-]+)*\.(gov\.in|nic\.in)\b/gi, 'the official government website')
    .replace(/\b[a-z0-9-]+\.(com|in|co\.in|org|net|io)\b/gi, (d) => (own(d) ? d : ''))
    .replace(/\(\s*\)/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([.,;:])/g, '$1');
}

/* ---------------- main entry ---------------- */

const SUGGESTIONS = {
  search: ['Show only RERA-verified listings', 'Which of these has better metro connectivity?', 'What should I verify before paying a booking amount?'],
  compare: ['Which is better for a family?', 'Which has better rental potential?', 'Is either priced above similar listings?'],
  rera: ['What does RERA verification not cover?', 'Which documents should I ask for?', 'Are there good schools within 3 km?'],
  schools: ['Are there hospitals nearby?', 'How is the metro connectivity?', 'Is this priced fairly?'],
  healthcare: ['Are there good schools within 3 km?', 'How far is the nearest metro?', 'Arrange a site visit'],
  connectivity: ['Are there good schools within 3 km?', 'Is this priced higher than similar listings?', 'Arrange a site visit'],
  price: ['What is the rental yield?', 'What is the EMI for this property?', 'Is the RERA registration verified?'],
  finance: ['How much loan can I get with ₹1 lakh salary?', 'EMI for ₹50 lakh at 8.5% for 20 years', 'Explain stamp duty'],
  advice: ['Show commercial shops for sale', 'Show 2 BHK flats for sale', 'What rental yield do shops give?'],
  'tour-help': ['How do I take a good panorama?', 'Help me post a property', 'How do I see my leads?'],
  'site-help': ['Help me post a property', 'How do I add a 360° tour?', 'How do I compare properties?'],
  tools: ['Calculate my EMI', 'How much loan can I get?', 'Help me post a property'],
  knowledge: ['What should I verify before paying a booking amount?', 'Explain stamp duty', 'Show plots for sale'],
  general: ['Find a 3 BHK flat in Gurugram under ₹1.2 crore', 'Should I buy commercial or residential property?', 'How do I add a 360° tour to my listing?'],
};

const PAGE_SUGGESTIONS = {
  property: ['What is the EMI for this property?', 'Is this priced fairly?', 'Are there good schools within 3 km?'],
  search: ['Which of these is the best value?', 'Show only ready-to-move homes', 'Should I buy commercial or residential?'],
  'tour-editor': ['How do I take a good panorama?', 'How do I place arrows between rooms?', 'Why was my photo refused?'],
  post: ['What photos should I add?', 'Do I need a RERA number?', 'How do I add a 360° tour?'],
  dashboard: ['Show my leads', 'How do I add a 360° tour?', 'How do I pause a listing?'],
  tools: ['How much loan can I get with ₹1 lakh salary?', 'EMI for ₹50 lakh at 8.5% for 20 years', 'What documents do banks need?'],
};

const RESIDENTIAL_TYPES = 'apartment,villa,independent-house,builder-floor';

/**
 * Handles one user turn. `emit(event, data)` streams to the client.
 * `page` = { kind, title, filters, itemIds } describes the screen the user is on; `locate` is a
 * function returning the visitor's approximate location (only called when needed). Returns { text, cards, actions, citations, suggestions, source }.
 */
export async function answer({ message, history = [], propertyId, compareIds = [], lastCardIds = [], user, page = null, locate = null }, emit) {
  const role = user?.role || null;
  let intent = detectIntent(message, role);
  // "How do I compare / save / post…" asks how to use nookdoor, not to do it right now.
  if (!['tour-help', 'finance', 'advice', 'my-leads', 'my-listings', 'matching-buyers'].includes(intent) && /^\s*(how (do|can|to|should)|where (do|can|is)|steps to|is there a way to)\b/i.test(message) && searchKnowledge(message, 1)[0]?.guide) {
    intent = 'site-help';
  }
  // A general question ("can I buy farm land?", "what is freehold?") gets an answer, not a listing search.
  const isQuestion = /^\s*(can|could|should|shall|is|are|am|do|does|did|what|why|how|when|which|who|whom|explain|tell me|difference|meaning of)\b|\?\s*$/i.test(message);
  const wantsListings = /\b(find|show|search|looking for|list|available|options?|suggest|recommend|near me)\b|\d\s*bhk/i.test(message);
  if (/\b(agri\w*|farm(ing)?|kheti|krishi)\b[\s\w]{0,12}\b(land|plot|zameen)\b|\bfarm ?houses?\b|\bfarmland\b/i.test(message)) intent = 'knowledge';
  else if (['general', 'search'].includes(intent) && isQuestion && !wantsListings) {
    const top = searchKnowledge(message, 1)[0];
    if (top && !top.guide) intent = 'knowledge';
  }
  // A vague question on a task screen is about that screen.
  if (page?.kind === 'tour-editor' && ['general', 'site-help'].includes(intent)) intent = 'tour-help';
  if (page?.kind === 'post' && intent === 'general') intent = 'list-property';
  const dir = await directory();
  const params = parseQuery(message, dir);
  const onSearchPage = page?.kind === 'search';
  const pageIds = onSearchPage ? (page.itemIds || []).filter(isId) : [];

  // On a results page, a follow-up without its own place or type keeps the page's filters.
  if (onSearchPage && page.filters && ['search', 'advice', 'general'].includes(intent)) {
    for (const k of ['listingType', 'city', 'locality', 'propertyType', 'commercial']) {
      if (params[k] == null && page.filters[k] && !(k === 'locality' && params.city)) params[k] = page.filters[k];
    }
  }

  const ctx = { message, intent, params, role, results: { total: 0, items: [] }, props: [], reports: {}, kb: [], realtorText: '' };
  const citations = [];
  let cards = [];
  const actions = [];

  // Which properties does the user mean?
  let refIds = [];
  const recent = lastCardIds.length ? lastCardIds : pageIds;
  if (intent === 'compare') refIds = compareIds.length >= 2 ? compareIds : [propertyId, ...compareIds, ...(onSearchPage && /\bthese\b/i.test(message) ? pageIds : recent)].filter(Boolean);
  else if (['rera', 'schools', 'healthcare', 'connectivity', 'price', 'finance', 'reviews', 'site-visit'].includes(intent)) refIds = propertyId ? [propertyId] : intent === 'finance' ? [] : recent.slice(0, 1);
  ctx.props = await loadProperties(refIds);

  if (intent === 'search' || (intent === 'general' && Object.keys(params).length >= 2)) {
    intent = ctx.intent = 'search';
    ctx.results = await search({ ...params, limit: 5, sort: params.maxPrice ? 'price_desc' : undefined }, { withFacets: false });
    cards = ctx.results.items.map(cardOf);
    const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
    actions.push({ type: 'link', label: `See all ${ctx.results.total} results`, href: `/search?${qs}` });
    citations.push({ type: 'search', label: `nookdoor listings search (${ctx.results.total} matches)`, href: `/search?${qs}` });
  }

  if (intent === 'advice') {
    const base = { listingType: 'sale', limit: 3 };
    for (const k of ['city', 'locality', 'maxPrice', 'minPrice']) if (params[k]) base[k] = params[k];
    const here = !base.city && locate ? await locate().catch(() => null) : null;
    if (here?.lat != null) base.from = `${here.lat},${here.lng}`;
    const [commercial, residential] = await Promise.all([
      search({ ...base, commercial: '1' }, { withFacets: false }),
      search({ ...base, propertyType: params.propertyType && !COMMERCIAL_TYPES.includes(params.propertyType) ? params.propertyType : RESIDENTIAL_TYPES }, { withFacets: false }),
    ]);
    ctx.advice = { commercial, residential };
    ctx.adviceWhere = base.city ? `in ${[base.locality, base.city].filter(Boolean).join(', ')}` : base.from ? 'near you' : '';
    cards = [...residential.items, ...commercial.items].map(cardOf);
    actions.push({ type: 'link', label: 'Commercial property for sale', href: `/search?${new URLSearchParams({ listingType: 'sale', commercial: '1', ...(base.city ? { city: base.city } : {}) })}` });
    actions.push({ type: 'link', label: 'Homes for sale', href: `/search?${new URLSearchParams({ listingType: 'sale', propertyType: RESIDENTIAL_TYPES, ...(base.city ? { city: base.city } : {}) })}` });
  }

  if (intent === 'finance' && /\b(emi|loans?|eligib\w*|salary|income|instal\w*)\b/i.test(message)) {
    ctx.loan = loanMaths(message, ctx.props[0]);
    if (ctx.loan) {
      actions.push(ctx.loan.kind === 'eligibility' ? { type: 'link', label: 'Home loan eligibility calculator', href: '/home-loans' } : { type: 'link', label: 'Open the EMI calculator', href: '/home-loans/emi-calculator' });
    }
  }

  // Intelligence reports for referenced properties (cached; may call map providers once).
  if (ctx.props.length && intent !== 'site-visit' && !ctx.loan) {
    const reports = await Promise.all(ctx.props.map((p) => buildReport(p).catch(() => null)));
    ctx.props.forEach((p, i) => {
      if (reports[i]) ctx.reports[String(p._id)] = reports[i];
    });
    if (reports.some((r) => r?.nearby?.attribution) && ['schools', 'healthcare', 'connectivity', 'compare'].includes(intent)) {
      citations.push({ type: 'source', label: reports.find((r) => r?.nearby?.attribution).nearby.attribution.text });
    }
  }
  for (const p of ctx.props) {
    cards.push(cardOf(p));
    citations.push({ type: 'property', label: p.title, href: propertyPath(p) });
  }
  if (intent === 'compare' && ctx.props.length >= 2) actions.push({ type: 'link', label: 'Open side-by-side comparison', href: `/compare?ids=${ctx.props.map((p) => p._id).join(',')}` });
  if (intent === 'site-visit' && ctx.props[0]) actions.push({ type: 'site-visit', propertyId: String(ctx.props[0]._id), requiresAuth: !user });
  if (intent === 'list-property') actions.push({ type: 'link', label: 'Post a property', href: '/post' });

  if (['my-listings', 'my-leads', 'matching-buyers'].includes(intent)) {
    const r = await realtorData(intent, user.id || user._id);
    ctx.realtorText = r.text;
    ctx.realtorData = r.data;
    actions.push({ type: 'link', label: 'Open dashboard', href: '/dashboard' });
  }

  ctx.kb = searchKnowledge(message, 2);
  if (intent === 'list-property' && !ctx.kb.length) ctx.kb = searchKnowledge('list my property', 1);
  // A how-to question about the site itself.
  if (intent === 'general' && ctx.kb[0]?.guide) intent = ctx.intent = 'site-help';
  if (intent === 'tour-help') {
    const h = await tourHelp(user, page);
    ctx.helpText = h.text;
    actions.push(...h.actions);
  } else if (intent === 'site-help' || intent === 'tools') {
    const guide = ctx.kb.find((a) => a.guide) || searchKnowledge(intent === 'tools' ? 'property value rent receipt' : message, 1)[0];
    if (guide?.guide) {
      const h = siteHelp(guide, user);
      ctx.helpText = h.text;
      actions.push(...h.actions);
    }
  }
  for (const a of ctx.kb) citations.push({ type: 'kb', label: a.title, id: a.id });

  const suggestions = (intent === 'general' && PAGE_SUGGESTIONS[page?.kind]) || SUGGESTIONS[ctx.intent] || SUGGESTIONS.general;
  emit('meta', { intent: ctx.intent, cards: cards.slice(0, 6), actions, citations, suggestions });

  const fallbackText = templateAnswer(ctx.intent, ctx);
  if (!llmEnabled()) {
    for (const chunk of fallbackText.match(/[\s\S]{1,60}/g) || []) emit('delta', { text: chunk });
    return { text: fallbackText, cards, actions, citations, suggestions, source: 'rules' };
  }

  const listingFacts = (p) => ({ ...cardOf(p), image: undefined, pricePerSqft: p.pricePerSqft });
  const retrieved = {
    intent: ctx.intent,
    user: user ? { signedIn: true, firstName: String(user.name || '').split(' ')[0], role: user.role } : { signedIn: false },
    page: page ? { kind: page.kind, title: page.title, filters: page.filters } : { kind: 'unknown' },
    searchFilters: ctx.intent === 'search' ? params : undefined,
    searchResults: ctx.intent === 'search' ? { total: ctx.results.total, items: ctx.results.items.map(listingFacts) } : undefined,
    advice: ctx.advice
      ? { area: ctx.adviceWhere || 'all of India', residentialForSale: { total: ctx.advice.residential.total, items: ctx.advice.residential.items.map(listingFacts) }, commercialForSale: { total: ctx.advice.commercial.total, items: ctx.advice.commercial.items.map(listingFacts) } }
      : undefined,
    loanCalculation: ctx.loan?.text,
    properties: ctx.props.map((p) => {
      const r = ctx.reports[String(p._id)];
      return {
        ...listingFacts(p),
        constructionStatus: p.constructionStatus,
        furnishing: p.furnishing,
        overall: r?.overall ? { value: r.overall.value, confidence: r.overall.confidence } : null,
        scores: r?.scores?.map((s) => ({ label: s.label, value: s.value, confidence: s.confidence, explanation: s.explanation })),
        price: r?.price?.position,
        comparablesBasis: r?.price ? `${r.price.comparables.n} active listings (asking prices); ${r.price.comparables.demoCount} demo` : null,
        rental: r?.rental,
        rera: r?.rera ? { status: r.rera.status, label: r.rera.label, number: r.rera.registrationNumber, authority: r.rera.authority?.authority, discrepancies: r.rera.discrepancies, lastVerifiedAt: r.rera.lastVerifiedAt } : null,
        nearby: r ? locationFacts(r, ['school', 'college', 'hospital', 'clinic', 'metro', 'railway', 'bus_stop', 'airport', 'supermarket', 'park']) : null,
      };
    }),
    realtor: ctx.realtorData,
    siteHelp: ctx.helpText,
    knowledge: ctx.kb.map((a) => ({ title: a.title, body: a.body })),
    buttonsShownUnderReply: actions.filter((a) => a.type === 'link').map((a) => a.label),
    draftAnswer: fallbackText,
  };

  const system = [
    'You are the nookdoor Assistant, the built-in helper on nookdoor, an Indian website for buying, renting and selling homes, plots and commercial property. Reply like a friendly, knowledgeable property adviser in a normal chat.',
    'Always give a useful answer. For general real-estate questions (buying and renting process, home loans, taxes, legal checks, investment, commercial vs residential, area terms, vastu, moving) answer from your own knowledge, practical for India. When the retrieved data has knowledge articles, they are checked by nookdoor: base your answer on them and never contradict them (state rules, who may buy, tax rates); add your own knowledge only where they are silent.',
    'For facts about nookdoor itself (its listings, prices, availability, projects, RERA status, nearby places, reviews, the user’s account and listings) use ONLY the retrieved data. Never invent listings, prices or numbers. If nothing relevant was retrieved, say so and suggest a next step on nookdoor, such as widening the search or saving a search.',
    'When listings were retrieved (searchResults, advice, properties), recommend them by name and price and say why each fits; property cards appear under your reply. For "commercial or residential" questions, explain the trade-offs for the user’s goal, then point to the residential and commercial nookdoor listings in the data.',
    'When loanCalculation is present, use its figures exactly; do not recalculate. When siteHelp is present, follow its steps exactly and do not invent buttons or screens. Mention buttonsShownUnderReply instead of writing paths when helpful.',
    'Use the user and page context: greet a signed-in user by first name only when natural; if a task needs sign-in and user.signedIn is false, say that first. On a property page, answer about that property. On a search page, refer to the listings the user is viewing. In the tour editor or on the post page, give step-by-step help for that screen.',
    `Talk only about nookdoor. Never mention, recommend or link to any other website, app, property portal, broker or bank website, and never write a URL or web address. For official checks say “the state RERA authority” or “your state’s registration department” without an address. You may link nookdoor pages as markdown links using only these paths: ${SITE_PAGES.join(', ')}.`,
    'Describe nookdoor only with features in siteHelp, knowledge or this prompt (search, property reports, RERA checks, EMI and loan tools, compare, saved searches, posting listings, 360° tours, this assistant). Never promise things such as zero brokerage, guaranteed listings, best prices or legal help, and never describe nookdoor’s listings in general as "verified": only individual listings marked "Checked by nookdoor" or with RERA registration verified are.',
    'If a question is not about property, homes, money for a home or nookdoor, say briefly that you help with property and nookdoor, and offer an example question.',
    'Say "RERA registration verified" only when the status is "verified"; never say "RERA approved". RERA registration does not prove title. For legal, tax or financial questions add a one-line caveat to confirm with a qualified professional. Do not call one property best for everyone; tie recommendations to the user’s stated needs.',
    `Use ₹ and lakh/crore. Be concise: under 170 words unless listing results or steps. Use short markdown bullets and **bold** key numbers. ${process.env.SHOW_DEMO_LABELS === 'on' ? 'Listings flagged isDemo are sample data — say so if you mention them. ' : ''}`,
    UNTRUSTED_RULE,
  ].join('\n');

  const turns = history.slice(-8).map((m) => ({ role: m.role, content: String(m.content).slice(0, 1500) }));
  const messages = [...turns, { role: 'user', content: `${message}\n\n${asData('retrieved-data', retrieved)}` }];

  try {
    const raw = await llmStream(system, messages, (d) => emit('delta', { text: d }), { maxTokens: 1500, prefer: process.env.AI_CHAT_PROVIDER || 'gemini' });
    const text = stripExternalLinks(raw);
    if (text !== raw) emit('delta', { text, replace: true });
    return { text, cards, actions, citations, suggestions, source: 'llm' };
  } catch (err) {
    console.warn('[chat] LLM unavailable, sending rule-based answer:', err.message);
    const partial = stripExternalLinks(err.partial || '');
    const text = partial ? `${partial}\n\n${fallbackText}` : fallbackText;
    emit('delta', { text, replace: true });
    return { text, cards, actions, citations, suggestions, source: 'rules-fallback' };
  }
}

export { toCard };
