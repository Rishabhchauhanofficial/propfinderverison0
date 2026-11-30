/* global document */
/*
 * SEO audit. Checks every SEO record (titles, descriptions, H1, canonical, robots, image alt,
 * structured data, keyword stuffing, duplicates) and the site as a whole:
 *   - listings with no SEO record yet
 *   - near-duplicate listing descriptions (same city, 5-word shingles, Jaccard ≥ 0.8)
 *   - robots.txt rules that block indexable pages or the API the pages render from
 *   - redirect chains, loops and redirects to missing pages
 *   - internal links that lead to 404 / 410 pages
 *   - rendered pages (headless Chrome, when available): number of H1s, images without alt,
 *     canonical and robots tags and JSON-LD as the browser sees them, broken links on the page
 * Results are stored as SeoIssue rows (open until a later run no longer finds them).
 */
import puppeteer from 'puppeteer-core';
import Property from '../../models/Property.js';
import { Redirect, SeoAuditRun, SeoIssue, SeoMeta } from '../../models/seo.js';
import { propertyPath } from '../../utils/slug.js';
import { browserPath } from '../reraAutoCheck.js';
import { reanalyze, ensurePropertyMeta } from './generate.js';
import { resolvePage } from './render.js';
import { siteUrl } from './settings.js';
import { robotsTxt } from '../../routes/seo.js';

const RENDER_LIMIT = () => Number(process.env.SEO_AUDIT_RENDER_LIMIT ?? 20);

const FIXES = {
  'title-missing': 'Generate SEO for this page, or write a title in the editor.',
  'title-short': 'Add the property type, locality and city to the title.',
  'title-long': 'Shorten the title to about 60 characters; put the keyword first.',
  'title-keyword': 'Use the primary keyword (or its main words) in the title.',
  'title-duplicate': 'Make the title unique: add a distinguishing fact such as area, floor or price.',
  'meta-missing': 'Generate SEO or write a 120-160 character description.',
  'meta-short': 'Expand the description to 120-160 characters with real listing details.',
  'meta-long': 'Shorten the description to under 160 characters.',
  'meta-duplicate': 'Rewrite the description so it describes this page only.',
  'h1-missing': 'Add an H1 heading.',
  'multiple-h1': 'Keep one H1 per page; turn the others into H2.',
  'canonical-missing': 'Regenerate SEO so the canonical URL is set.',
  'canonical-mismatch': 'Point the canonical at this page, or noindex the page if it is a duplicate.',
  'image-alt-missing': 'Regenerate SEO to add alt text, or write it in the editor.',
  'schema-invalid': 'Regenerate SEO to rebuild the structured data from the listing facts.',
  'keyword-stuffing': 'Rewrite so the keyword appears once or twice, naturally.',
  'thin-content': 'Ask the lister for a fuller description (at least 30 words), or add listings to the page.',
  'duplicate-content': 'Ask the lister(s) to write a description specific to each property.',
  'seo-missing': 'Run “Generate AI SEO” for these listings (or wait for the automation).',
  'robots-blocks-page': 'Remove or narrow the robots.txt rule (SEO → Settings).',
  'robots-blocks-api': 'Do not disallow /api/: pages load their content from it, so Google would see empty pages.',
  'robots-blocks-all': 'Remove “Disallow: /” unless you mean to hide the whole site.',
  'redirect-chain': 'Point the first redirect straight at the final address.',
  'redirect-loop': 'Delete one of the redirects in the loop.',
  'redirect-broken': 'Point the redirect at a page that exists, or delete it.',
  'broken-link': 'Fix or remove the link; regenerating SEO refreshes suggested links.',
  'rendered-noindex': 'The page renders a noindex tag but should be indexable; check the page template.',
  'rendered-canonical': 'The rendered canonical differs from the expected one; check the page template.',
  'schema-parse': 'The JSON-LD on the rendered page does not parse; regenerate SEO.',
  'stale-path': 'The listing moved; regenerate SEO to update its address (a 301 redirect is already in place).',
  noindex: 'Expected for demo, inactive or thin pages. Nothing to do unless this page should rank.',
};

/* ---------------- robots.txt ---------------- */

/** Rules that apply to Googlebot: [{ allow, path }] from the * or googlebot groups. */
export function robotsRules(text) {
  const rules = [];
  let agents = [];
  let inRules = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^(user-agent|allow|disallow)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const k = m[1].toLowerCase();
    if (k === 'user-agent') {
      if (inRules) agents = [];
      agents.push(m[2].toLowerCase());
      inRules = false;
    } else {
      inRules = true;
      if (agents.some((a) => a === '*' || a === 'googlebot') && m[2]) rules.push({ allow: k === 'allow', path: m[2] });
    }
  }
  return rules;
}

const ruleRegex = (p) => new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$')}`);

/** True when robots rules block the path (longest match wins; Allow wins a tie). */
export function robotsBlocks(rules, path) {
  let best = null;
  for (const r of rules) {
    if (!ruleRegex(r.path).test(path)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
  }
  return Boolean(best && !best.allow);
}

/* ---------------- duplicate descriptions ---------------- */

const shingles = (text) => {
  const w = String(text).toLowerCase().match(/[a-z0-9]+/g) || [];
  const s = new Set();
  for (let i = 0; i + 5 <= w.length; i += 1) s.add(w.slice(i, i + 5).join(' '));
  return s;
};
const jaccard = (a, b) => {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter += 1;
  return inter / (a.size + b.size - inter);
};

export async function duplicateDescriptions({ threshold = 0.8 } = {}) {
  const rows = await Property.find({ status: 'active' }).select('city description slug placeSlug title').lean();
  const byCity = new Map();
  for (const r of rows) if ((r.description || '').split(/\s+/).length >= 25) byCity.set(r.city, [...(byCity.get(r.city) || []), { ...r, sh: shingles(r.description) }]);
  const pairs = [];
  for (const list of byCity.values()) {
    for (let i = 0; i < list.length && i < 3000; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const sim = jaccard(list[i].sh, list[j].sh);
        if (sim >= threshold) pairs.push({ a: list[i], b: list[j], sim });
      }
    }
  }
  return pairs;
}

/* ---------------- rendered pages ---------------- */

async function renderedChecks(pages, push) {
  const exe = browserPath();
  if (process.env.SEO_AUDIT_RENDER === 'off' || RENDER_LIMIT() <= 0) return { rendered: 0, note: 'Rendered checks are turned off' };
  if (!exe) return { rendered: 0, note: 'Rendered checks skipped: no Chrome or Edge found (set CHROME_PATH)' };
  const site = siteUrl();
  let browser;
  let rendered = 0;
  const links = new Map(); // href → first page that links to it
  try {
    browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ['--no-first-run', '--disable-extensions'] });
    const tab = await browser.newPage();
    await tab.setUserAgent('Mozilla/5.0 (compatible; nookdoorSEOAudit/1.0)');
    for (const m of pages.slice(0, RENDER_LIMIT())) {
      try {
        await tab.goto(`${site}${m.path}`, { waitUntil: 'networkidle2', timeout: 30000 });
        await new Promise((r) => setTimeout(r, 500));
        const d = await tab.evaluate(() => {
          const q = (s) => [...document.querySelectorAll(s)];
          return {
            h1: q('h1').length,
            noAlt: q('main img').filter((i) => !i.getAttribute('alt')).length,
            canonical: q('link[rel="canonical"]').map((l) => l.href),
            robots: q('meta[name="robots"]').map((x) => x.content),
            ld: q('script[type="application/ld+json"]').map((s) => s.textContent),
            links: q('a[href]').map((a) => a.getAttribute('href')).filter((h) => h.startsWith('/') && !h.startsWith('//')),
          };
        });
        rendered += 1;
        const issue = (severity, code, message, detail = '') => push({ metaKey: m.key, path: m.path, severity, code, message, detail });
        if (d.h1 === 0) issue('error', 'h1-missing', 'The rendered page has no H1');
        if (d.h1 > 1) issue('warning', 'multiple-h1', `The rendered page has ${d.h1} H1 headings`);
        if (d.noAlt) issue('warning', 'image-alt-missing', `${d.noAlt} rendered image(s) without alt text`, 'rendered');
        if (!d.canonical.length) issue('error', 'canonical-missing', 'The rendered page has no canonical link', 'rendered');
        else if (m.indexable && d.canonical[d.canonical.length - 1] !== `${site}${m.path}`) issue('warning', 'rendered-canonical', `Rendered canonical: ${d.canonical[d.canonical.length - 1]}`);
        if (m.indexable && d.robots.some((r) => /noindex/i.test(r))) issue('error', 'rendered-noindex', 'The page renders a noindex robots tag');
        for (const s of d.ld) {
          try {
            JSON.parse(s);
          } catch {
            issue('error', 'schema-parse', 'A JSON-LD block does not parse');
          }
        }
        for (const h of d.links.slice(0, 200)) if (!links.has(h.split('#')[0])) links.set(h.split('#')[0], m);
      } catch (err) {
        push({ metaKey: m.key, path: m.path, severity: 'warning', code: 'render-failed', message: `Could not open the page: ${err.message.slice(0, 120)}` });
      }
    }
  } finally {
    await browser?.close().catch(() => {});
  }
  for (const [href, m] of [...links].slice(0, 400)) {
    const r = await resolvePage(href);
    if (r.status === 404 || r.status === 410) push({ metaKey: m.key, path: m.path, severity: 'error', code: 'broken-link', message: `Links to ${href}, which returns ${r.status}`, detail: href });
  }
  return { rendered, note: '' };
}

/* ---------------- run ---------------- */

export async function runAudit({ by = null } = {}) {
  const started = Date.now();
  const found = [];
  const push = (i) => found.push({ detail: '', fix: FIXES[i.code] || '', ...i });

  // Every listing gets a record, so nothing is skipped.
  const known = new Set((await SeoMeta.find({ kind: 'property' }).select('refId').lean()).map((m) => String(m.refId)));
  const listings = await Property.find({}).select('_id slug placeSlug status').lean();
  for (const p of listings) if (!known.has(String(p._id))) await ensurePropertyMeta(p);

  const metas = await SeoMeta.find({ status: { $ne: 'removed' } });
  const pathOf = new Map(listings.map((p) => [String(p._id), propertyPath(p)]));
  const missing = [];
  for (const m of metas) {
    if (m.kind === 'property' && !m.generatedAt) {
      missing.push(m);
      continue;
    }
    if (m.kind === 'property' && pathOf.get(String(m.refId)) && pathOf.get(String(m.refId)) !== m.path) push({ metaKey: m.key, path: m.path, severity: 'warning', code: 'stale-path', message: `Listing now lives at ${pathOf.get(String(m.refId))}` });
    await reanalyze(m);
    for (const i of m.issues) push({ metaKey: m.key, path: m.path, severity: i.severity, code: i.code, message: i.message, detail: i.field || '' });
  }
  if (missing.length) push({ metaKey: '', path: '', severity: 'warning', code: 'seo-missing', message: `${missing.length} listing(s) have no generated SEO yet` });

  for (const { a, b, sim } of await duplicateDescriptions()) {
    for (const [x, y] of [[a, b], [b, a]]) push({ metaKey: `property:${x._id}`, path: propertyPath(x), severity: 'warning', code: 'duplicate-content', message: `Description is ${Math.round(sim * 100)}% the same as “${y.title}” (${propertyPath(y)})`, detail: String(y._id) });
  }

  const rules = robotsRules(await robotsTxt());
  if (robotsBlocks(rules, '/') && robotsBlocks(rules, '/buy')) push({ metaKey: '', path: '/robots.txt', severity: 'error', code: 'robots-blocks-all', message: 'robots.txt blocks the whole site' });
  if (robotsBlocks(rules, '/api/properties')) push({ metaKey: '', path: '/robots.txt', severity: 'error', code: 'robots-blocks-api', message: 'robots.txt blocks /api/, which pages need to render' });
  for (const m of metas.filter((x) => x.indexable)) {
    if (robotsBlocks(rules, m.path)) push({ metaKey: m.key, path: m.path, severity: 'error', code: 'robots-blocks-page', message: 'robots.txt blocks this indexable page' });
  }

  const redirects = await Redirect.find({}).lean();
  const from = new Map(redirects.map((r) => [r.from, r]));
  for (const r of redirects) {
    const seen = new Set([r.from]);
    let cur = r;
    let hops = 0;
    while (from.has(cur.to) && hops < 10) {
      if (seen.has(cur.to)) {
        push({ metaKey: '', path: r.from, severity: 'error', code: 'redirect-loop', message: `${r.from} redirects in a loop`, detail: r.from });
        break;
      }
      seen.add(cur.to);
      cur = from.get(cur.to);
      hops += 1;
    }
    if (hops && !seen.has(cur.to)) push({ metaKey: '', path: r.from, severity: 'warning', code: 'redirect-chain', message: `${r.from} takes ${hops + 1} redirects to reach ${cur.to}`, detail: r.from });
    if (!from.has(r.to)) {
      const target = await resolvePage(r.to);
      if (target.status === 404 || target.status === 410) push({ metaKey: '', path: r.from, severity: 'error', code: 'redirect-broken', message: `${r.from} redirects to ${r.to}, which returns ${target.status}`, detail: r.from });
    }
  }

  // Suggested internal links must lead somewhere.
  const checked = new Map();
  for (const m of metas) {
    for (const l of m.internalLinks || []) {
      if (!checked.has(l.path)) checked.set(l.path, (await resolvePage(l.path)).status);
      const st = checked.get(l.path);
      if (st === 404 || st === 410) push({ metaKey: m.key, path: m.path, severity: 'error', code: 'broken-link', message: `Suggested link ${l.path} returns ${st}`, detail: l.path });
    }
  }

  const sample = metas.filter((m) => m.indexable || m.kind === 'landing').sort((a, b) => (b.gsc?.impressions || 0) - (a.gsc?.impressions || 0));
  const renderedResult = await renderedChecks(sample, push);

  // Save: upsert what was found, resolve what is gone.
  const now = new Date();
  const dedup = new Map(found.map((i) => [`${i.metaKey}|${i.code}|${i.detail}`, i]));
  const ops = [...dedup.values()].map((i) => ({
    updateOne: {
      filter: { metaKey: i.metaKey, code: i.code, detail: i.detail },
      update: { $set: { path: i.path, severity: i.severity, message: i.message, fix: i.fix, status: 'open', lastSeen: now, resolvedAt: null }, $setOnInsert: { firstSeen: now } },
      upsert: true,
    },
  }));
  if (ops.length) await SeoIssue.bulkWrite(ops, { ordered: false });
  await SeoIssue.updateMany({ status: 'open', lastSeen: { $lt: now } }, { $set: { status: 'resolved', resolvedAt: now } });

  const count = (s) => [...dedup.values()].filter((i) => i.severity === s).length;
  const run = await SeoAuditRun.create({ pages: metas.length, rendered: renderedResult.rendered, renderedNote: renderedResult.note, errorCount: count('error'), warningCount: count('warning'), noticeCount: count('notice'), ms: Date.now() - started, by });
  return run.toObject();
}
