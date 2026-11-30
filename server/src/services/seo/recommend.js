/*
 * Recommendations: specific, evidence-based suggestions an admin can apply with one click.
 * Evidence comes from the page's own SEO record and from synced Search Console data; nothing is
 * guessed. Suggested titles use only words already true of the page (its title, H1, keywords,
 * description), so applying one cannot make the page misleading.
 *
 * A suggestion is either { field, value } (set that field and lock it) or
 * { action: 'regenerate', fields } (regenerate those fields from the facts).
 */
import Property from '../../models/Property.js';
import { SearchConsoleRow, SeoGeneration, SeoIssue, SeoMeta, SeoRecommendation } from '../../models/seo.js';
import { generateForLanding, generateForProperty, reanalyze, vetAi } from './generate.js';
import { propertyFacts } from './facts.js';
import { aiConfig, aiJson } from './ai.js';
import { asData, UNTRUSTED_RULE } from '../llmService.js';
import { getSettings } from './settings.js';

const STOP = new Set(['a', 'an', 'the', 'in', 'on', 'for', 'of', 'and', 'with', 'at', 'to', 'near', 'is', 'sale', 'rent']);
const words = (s) => String(s || '').toLowerCase().match(/[a-z0-9]+/g) || [];
const UPPER = new Set(['bhk', 'rera', 'dlf']);
const LOWER = new Set(['in', 'for', 'of', 'and', 'near', 'on', 'to', 'with', 'sq', 'ft']);
const titleCase = (q) => q.split(' ').map((w, i) => (UPPER.has(w) ? w.toUpperCase() : i && LOWER.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
const clip = (s, n) => (s.length <= n ? s : s.slice(0, s.lastIndexOf(' ', n)).replace(/[|–\s-]+$/, ''));
const covers = (title, q) => {
  const need = words(q).filter((w) => !STOP.has(w));
  const have = new Set(words(title));
  return need.length ? need.filter((w) => have.has(w)).length / need.length : 1;
};

/** True when every meaningful word of the query is already true of the page. */
function consistent(meta, q) {
  const text = new Set(words([meta.title, meta.h1, meta.metaDescription, meta.description, meta.intro, meta.keywords?.primary, ...(meta.keywords?.secondary || [])].join(' ')));
  return words(q).filter((w) => !STOP.has(w)).every((w) => text.has(w) || text.has(w.replace(/s$/, '')) || text.has(`${w}s`));
}

function queryTitle(meta, q) {
  const rest = (meta.title || '').split(' | ').slice(1).filter((x) => !/nookdoor|propfinder/i.test(x));
  const base = titleCase(q);
  return [`${base} | ${rest[0] || ''} | nookdoor`, `${base} | nookdoor`, base].map((t) => t.replace(/ \|\s+\|/g, ' |')).find((t) => t.length <= 60) || clip(base, 60);
}

async function topQueries(meta, limit = 5) {
  if (!meta.gsc?.to) return [];
  const from = new Date(new Date(meta.gsc.to).getTime() - 27 * 86400000).toISOString().slice(0, 10);
  return SearchConsoleRow.aggregate([
    { $match: { metaKey: meta.key, query: { $ne: '' }, date: { $gte: from, $lte: meta.gsc.to } } },
    { $group: { _id: '$query', clicks: { $sum: '$clicks' }, impressions: { $sum: '$impressions' }, posW: { $sum: { $multiply: ['$position', '$impressions'] } } } },
    { $project: { clicks: 1, impressions: 1, position: { $cond: ['$impressions', { $divide: ['$posW', '$impressions'] }, null] } } },
    { $sort: { impressions: -1 } },
    { $limit: limit },
  ]);
}

/** Rule-based recommendations for one page: [{ code, severity, message, evidence, suggestion }]. */
export async function rulesFor(meta) {
  const out = [];
  const g = meta.gsc || {};
  const desc = meta.metaDescription || '';
  if (desc && desc.length < 110) out.push({ code: 'meta-short', severity: 'medium', message: `The meta description is ${desc.length} characters; 120-160 shows more in search results.`, evidence: { length: desc.length }, suggestion: { action: 'regenerate', fields: ['metaDescription'] } });
  const place = [meta.landing?.placeName];
  if (meta.kind === 'property' && meta.refId) {
    const p = await Property.findById(meta.refId).select('locality city').lean();
    if (p) place.push(p.locality, p.city);
  }
  const placeWords = place.filter(Boolean).flatMap(words);
  if (meta.title && placeWords.length && !placeWords.some((w) => words(meta.title).includes(w))) {
    out.push({ code: 'title-no-location', severity: 'high', message: 'The title does not mention the locality or city people search for.', evidence: { title: meta.title }, suggestion: { action: 'regenerate', fields: ['title'] } });
  }
  if (meta.kind === 'property' && (meta.internalLinks || []).length < 2) out.push({ code: 'few-internal-links', severity: 'low', message: 'This listing links to fewer than two related pages (locality, city or similar listings).', evidence: { links: (meta.internalLinks || []).length }, suggestion: { action: 'regenerate', fields: ['internalLinks'] } });
  if (meta.kind === 'landing' && meta.indexable && words(meta.intro).length < 40) out.push({ code: 'thin-intro', severity: 'medium', message: 'The page introduction is short; a fuller one helps people and search engines.', evidence: { words: words(meta.intro).length }, suggestion: { action: 'regenerate', fields: ['intro'] } });
  const dup = await SeoIssue.findOne({ metaKey: meta.key, code: 'duplicate-content', status: 'open' }).lean();
  if (dup) out.push({ code: 'duplicate-description', severity: 'medium', message: `${dup.message}. Ask the lister to describe this property in their own words.`, evidence: { issue: dup.message }, suggestion: null });

  const queries = await topQueries(meta);
  const top = queries.find((q) => consistent(meta, q._id));
  if (g.impressions >= 100 && g.ctr < 0.02 && g.position && g.position <= 10) {
    out.push({
      code: 'low-ctr',
      severity: 'high',
      message: `${g.impressions} impressions but a ${(g.ctr * 100).toFixed(1)}% click-through rate at position ${g.position.toFixed(1)} (last 28 days). A title that matches what people search may get more clicks.`,
      evidence: { impressions: g.impressions, clicks: g.clicks, ctr: g.ctr, position: g.position, topQueries: queries.map((q) => q._id) },
      suggestion: top ? { field: 'title', value: queryTitle(meta, top._id) } : { action: 'regenerate', fields: ['title', 'metaDescription'] },
    });
  }
  if (g.impressions >= 50 && g.position >= 8 && g.position <= 20) {
    out.push({
      code: 'striking-distance',
      severity: 'medium',
      message: `Average position ${g.position.toFixed(1)} with ${g.impressions} impressions: close to page one. Working the main query into the title and description can help.`,
      evidence: { impressions: g.impressions, position: g.position, topQueries: queries.map((q) => q._id) },
      suggestion: top && covers(meta.title, top._id) < 0.6 ? { field: 'title', value: queryTitle(meta, top._id) } : null,
    });
  }
  const missed = queries.find((q) => q.impressions >= 30 && covers(meta.title, q._id) < 0.6 && consistent(meta, q._id));
  if (missed && !out.some((r) => r.suggestion?.field === 'title')) {
    out.push({ code: 'query-not-in-title', severity: 'medium', message: `People find this page with “${missed._id}” (${missed.impressions} impressions), which the title does not say.`, evidence: { query: missed._id, impressions: missed.impressions, position: missed.position }, suggestion: { field: 'title', value: queryTitle(meta, missed._id) } });
  }
  return out;
}

/** AI version for pages with Search Console data: a new title + description grounded in the real queries. */
async function aiSuggestion(settings, meta) {
  const queries = await topQueries(meta, 8);
  if (!queries.length) return null;
  let facts = { ownerDescription: [meta.description, meta.intro].join(' '), amenities: [], title: `${meta.title} ${meta.h1}`, nearby: {} };
  if (meta.kind === 'property') {
    const p = await Property.findById(meta.refId).lean();
    if (!p) return null;
    facts = propertyFacts(p);
  }
  const allowed = new Set();
  for (const m of JSON.stringify(facts).matchAll(/\d+(?:[.,]\d+)*/g)) allowed.add(m[0]).add(m[0].replace(/,/g, ''));
  const { data, provider } = await aiJson(
    settings,
    `You improve the search snippet of one Indian real-estate page using the real Google queries it already appears for. Use only the facts; no new numbers, places or claims; no superlatives; no emojis. ${UNTRUSTED_RULE} Respond with JSON only.`,
    `Return {"title": string 45-60 chars, "metaDescription": string 120-160 chars, "why": string up to 200 chars}.\n` +
      `Current title: ${meta.title}\nCurrent description: ${meta.metaDescription}\n` +
      `${asData('search console queries (clicks, impressions, position)', queries.map((q) => [q._id, q.clicks, q.impressions, Number(q.position?.toFixed(1))]))}\n${asData('facts', facts)}`,
    { maxTokens: 500 }
  );
  const vetted = vetAi(data, facts, allowed, '', { title: [30, 60], metaDescription: [110, 160] });
  if (!vetted.ok.title && !vetted.ok.metaDescription) return null;
  return {
    code: 'ai-snippet',
    severity: 'medium',
    message: `AI suggestion based on ${queries.length} real search queries: ${String(data.why || '').slice(0, 200)}`,
    evidence: { queries: queries.map((q) => q._id), provider, rejected: vetted.rejected },
    suggestion: { field: 'snippet', value: { title: vetted.ok.title || meta.title, metaDescription: vetted.ok.metaDescription || meta.metaDescription } },
    source: 'ai',
  };
}

/** Refresh recommendations for all pages (or the given keys). Dismissed ones stay dismissed. */
export async function refreshRecommendations({ keys = null, useAi = true } = {}) {
  const settings = await getSettings();
  const metas = await SeoMeta.find({ status: { $in: ['published', 'needs-review'] }, ...(keys ? { key: { $in: keys } } : {}) }).limit(5000);
  let made = 0;
  for (const meta of metas) {
    const recs = await rulesFor(meta);
    if (useAi && aiConfig(settings) && (meta.gsc?.impressions || 0) >= 50) {
      try {
        const ai = await aiSuggestion(settings, meta);
        if (ai) recs.push(ai);
      } catch (err) {
        console.warn(`[seo] AI recommendation failed for ${meta.path}: ${err.message}`);
      }
    }
    const codes = recs.map((r) => r.code);
    await SeoRecommendation.deleteMany({ metaKey: meta.key, status: 'open', code: { $nin: codes } });
    for (const r of recs) {
      const prev = await SeoRecommendation.findOne({ metaKey: meta.key, code: r.code }).select('status').lean();
      if (prev?.status === 'dismissed') continue;
      await SeoRecommendation.updateOne(
        { metaKey: meta.key, code: r.code },
        { $set: { path: meta.path, severity: r.severity, message: r.message, evidence: r.evidence, suggestion: r.suggestion || null, source: r.source || 'rule', status: 'open', appliedAt: null, appliedBy: null } },
        { upsert: true }
      );
      made += 1;
    }
  }
  return { pages: metas.length, recommendations: made };
}

/** Apply one recommendation (admin approved it). */
export async function applyRecommendation(id, userId) {
  const rec = await SeoRecommendation.findById(id);
  if (!rec || rec.status !== 'open') throw Object.assign(new Error('Recommendation not found or already handled'), { status: 404 });
  const meta = await SeoMeta.findOne({ key: rec.metaKey });
  if (!meta) throw Object.assign(new Error('The page no longer exists'), { status: 404 });
  const s = rec.suggestion || {};
  if (s.action === 'regenerate') {
    meta.locked = (meta.locked || []).filter((f) => !s.fields.includes(f));
    await meta.save();
    const settings = await getSettings();
    const opts = { settings, again: true, by: userId, reason: `recommendation ${rec.code}` };
    if (meta.kind === 'property') await generateForProperty(meta.refId, opts);
    else if (meta.kind === 'landing') await generateForLanding(meta.path.slice(1), opts);
  } else if (s.field) {
    const values = s.field === 'snippet' ? s.value : { [s.field]: s.value };
    const before = Object.fromEntries(Object.keys(values).map((k) => [k, meta[k]]));
    Object.assign(meta, values);
    meta.locked = [...new Set([...(meta.locked || []), ...Object.keys(values)])];
    meta.source = 'mixed';
    await reanalyze(meta);
    await SeoGeneration.create({ metaKey: meta.key, engine: 'recommendation', reason: rec.code, changed: Object.keys(values), before, after: values, score: meta.score, by: userId });
  } else {
    throw Object.assign(new Error('This recommendation has nothing to apply automatically.'), { status: 400 });
  }
  rec.status = 'applied';
  rec.appliedBy = userId;
  rec.appliedAt = new Date();
  await rec.save();
  return { recommendation: rec.toObject(), meta: (await SeoMeta.findOne({ key: rec.metaKey }).lean()) };
}
