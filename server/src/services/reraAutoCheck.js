/*
 * Automatic RERA check: open the state's official portal in a headless browser, search the
 * registration number, read the result and update the record.
 *
 *   1. Search. A per-state recipe (reraPortals.js) when its selectors still exist; otherwise
 *      the AI navigator picks fields and buttons step by step; without an AI key, a simple
 *      heuristic looks for a registration-number box.
 *   2. Read. If the number appears on the page, the matching row (and its "View" page, when
 *      there is one) is read by the AI into project, promoter, status and dates. Without a
 *      key only the row text is kept.
 *   3. Decide, in code, never by the model:
 *        - the number must appear verbatim on the government page;
 *        - names the model returns must also appear on the page, or they are dropped;
 *        - "verified" also needs a name from the listing that matches the official record.
 *      A portal that clearly says "no records" gives "not found". A CAPTCHA, login, outage or
 *      unclear page leaves the status alone and sends the record to the admin queue.
 *   4. A decision a person already made is never overwritten: the result is stored next to
 *      it and flagged if it disagrees.
 *
 * The AI may only type the registration number (nothing else), click and pick options, and the
 * browser cannot leave the portal's domains. Page content is passed to the model as untrusted
 * data. CAPTCHAs are never solved. Checks run one at a time with a pause between hits on the
 * same portal.
 */
/* global document, location */ // used inside page.evaluate (runs in the browser)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Property from '../models/Property.js';
import { Project, ReraRecord } from '../models/index.js';
import { STATUS_LABELS, authorityFor, computeDiscrepancies } from './reraService.js';
import { portalFor } from './reraPortals.js';
import { UNTRUSTED_RULE, asData, complete, llmEnabled, parseJsonObject } from './llmService.js';
import { notify } from './notificationService.js';
import { PRIVATE_DIR } from '../controllers/uploadController.js';
import { propertyPath } from '../utils/slug.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROFILE_DIR = path.resolve(__dirname, '../../.tmp/chrome-rera');

const TIMEOUT_MS = Number(process.env.RERA_CHECK_TIMEOUT_MS) || 120000;
const minGapMs = () => Number(process.env.RERA_MIN_GAP_MS ?? 15000);
const RECHECK_DAYS = Number(process.env.RERA_RECHECK_DAYS) || 30;
const MAX_ATTEMPTS = 3;
const MAX_STEPS = 8;

export const autoCheckEnabled = () => process.env.RERA_AUTO_CHECK !== 'off';

const BROWSERS = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

export function browserPath() {
  return [process.env.CHROME_PATH, ...BROWSERS].find((p) => p && fs.existsSync(p)) || null;
}

/* ---------------- text helpers (pure, unit-tested) ---------------- */

const squash = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** True when the registration number appears on the page, ignoring spaces and punctuation. */
export function numberOnPage(number, text) {
  const n = squash(number);
  return n.length >= 6 && squash(text).includes(n);
}

const NO_RESULTS = /\bno\s+(matching\s+)?(records?|data|results?|projects?|entries)\s+(were\s+)?(found|available)\b|\b0\s+records?\b|\bno\s+such\s+(project|record)\b/i;
export const saysNoResults = (text) => NO_RESULTS.test(String(text || ''));

const LAPSED = /\b(lapsed|revoked|de-?registered|abeyance|expired|cancelled|suspended)\b/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const istDate = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/** "30/04/2024", "09.10.2020", "2024-04-30" → Date (Indian portals write day first). */
export function parsePortalDate(v) {
  const s = String(v || '');
  const dmy = s.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/);
  if (dmy) return new Date(Date.UTC(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1])));
  const iso = s.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  return iso ? new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]))) : null;
}

/** Read the official fields from a results-table row using its column headings (no AI needed). */
export function officialFromColumns(columns = {}) {
  const out = {};
  for (const [head, value] of Object.entries(columns || {})) {
    const h = head.toLowerCase();
    if (!value) continue;
    if (!out.projectName && /project\s*name|name of (the )?project|^project$/.test(h)) out.projectName = value;
    else if (!out.promoterName && /promoter|builder|developer/.test(h)) out.promoterName = value;
    else if (!out.registrationStatus && /status/.test(h)) out.registrationStatus = value;
    else if (!out.validUntil && /valid|up-?to|expir/.test(h)) out.validUntil = parsePortalDate(value);
    else if (!out.declaredCompletion && /complet|possession/.test(h)) out.declaredCompletion = parsePortalDate(value);
    else if (!out.registeredOn && /(regist|approv).*date|date of (regist|approv)/.test(h)) out.registeredOn = parsePortalDate(value);
  }
  return out;
}

/** Keep only what the page itself supports, so a model can't invent a match. */
function checkedOfficial(raw = {}, pageText = '') {
  const onPage = (v) => (v && squash(pageText).includes(squash(v)) ? String(v).trim().slice(0, 200) : '');
  const date = (v) => {
    const d = v ? new Date(v) : null;
    return d && !Number.isNaN(d.getTime()) && d.getFullYear() >= 2016 && d.getFullYear() <= 2060 ? d : null;
  };
  return {
    projectName: onPage(raw.projectName),
    promoterName: onPage(raw.promoterName),
    registrationStatus: onPage(raw.registrationStatus),
    registeredOn: date(raw.registeredOn),
    validUntil: date(raw.validUntil),
    declaredCompletion: date(raw.declaredCompletion),
  };
}

/**
 * Turn a search result into a status. Returns null when the result can't decide anything
 * (CAPTCHA, outage, unclear page), so the status is left as it was.
 */
export function decide(result, submitted = {}) {
  const portal = result.portalName || 'the state RERA portal';
  const on = istDate(result.at || Date.now());
  if (result.outcome === 'not-found') {
    return {
      status: 'not-found',
      discrepancies: [],
      note: `An automatic search of ${portal} on ${on} found no project with this number. Check it for typos; a missing result alone does not mean the project is unregistered.`,
    };
  }
  if (result.outcome !== 'found') return null;

  const o = result.official || {};
  // Names or a possession date that contradict the record → mismatch.
  const discrepancies = computeDiscrepancies(submitted, { ...o, validUntil: null });
  // Lapsed or expired → a person should check for an extension.
  const warnings = [];
  const lapsed = (String(o.registrationStatus || '').match(LAPSED) || String(result.excerpt || '').match(LAPSED))?.[0];
  if (lapsed) warnings.push(`The official portal marks this registration as "${lapsed.toLowerCase()}".`);
  else if (o.validUntil && new Date(o.validUntil) < new Date(result.at || Date.now())) {
    warnings.push(`The registration was valid up to ${istDate(o.validUntil)} on the official portal; check whether it was extended.`);
  }
  if (discrepancies.length) {
    return { status: 'mismatch', discrepancies: [...discrepancies, ...warnings], note: `Automatic check on ${on}: ${discrepancies[0]}` };
  }
  if (warnings.length) return { status: 'found-needs-review', discrepancies: warnings, note: `Automatic check on ${on}: ${warnings[0]}` };
  const compared = (o.projectName && submitted.projectName) || (o.promoterName && submitted.promoterName);
  if (!compared) {
    return {
      status: 'found-needs-review',
      discrepancies,
      note: o.projectName
        ? `The number is registered on ${portal} (project "${o.projectName}"), but the listing gives no project or builder name to match it against.`
        : `The number appears on ${portal}, but the project details could not be read automatically.`,
    };
  }
  return { status: 'verified', discrepancies, note: `Automatically checked against ${portal} on ${on}.` };
}

/* ---------------- browser ---------------- */

let browserPromise = null;

async function browser() {
  if (!browserPromise) {
    const executablePath = browserPath();
    if (!executablePath) throw Object.assign(new Error('No Chrome or Edge found on the server. Install one or set CHROME_PATH.'), { kind: 'unavailable' });
    const { default: puppeteer } = await import('puppeteer-core');
    fs.mkdirSync(PROFILE_DIR, { recursive: true });
    browserPromise = puppeteer
      .launch({ executablePath, headless: true, userDataDir: PROFILE_DIR, args: ['--no-first-run', '--no-default-browser-check'] })
      .catch((err) => {
        browserPromise = null;
        throw err;
      });
  }
  return browserPromise;
}

const lastHit = new Map();
async function politeGoto(page, url) {
  const host = new URL(url).hostname;
  const wait = (lastHit.get(host) || 0) + minGapMs() - Date.now();
  if (wait > 0) await sleep(wait);
  lastHit.set(host, Date.now());
  await page.goto(url, { waitUntil: 'networkidle2', timeout: 45000 });
}

async function settle(page) {
  await Promise.race([page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 20000 }).catch(() => {}), sleep(3000)]);
  await page.waitForNetworkIdle({ idleTime: 500, timeout: 15000 }).catch(() => {});
  await sleep(800);
}

const pageText = (page) => page.evaluate(() => document.body?.innerText || '').then((t) => t.replace(/[ \t]+/g, ' ').slice(0, 60000));

const hasCaptcha = (page) =>
  page.evaluate(() => {
    const visible = (el) => el && (el.offsetParent || el.tagName === 'IFRAME');
    const sel = 'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], input[name*="captcha" i], input[id*="captcha" i], img[src*="captcha" i], img[id*="captcha" i]';
    return [...document.querySelectorAll(sel)].some(visible);
  });

/** Visible controls, each tagged data-pf=<index> so the navigator can refer to them. */
const snapshot = (page) =>
  page.evaluate(() => {
    const items = [];
    for (const el of document.querySelectorAll('input, select, textarea, button, a')) {
      el.removeAttribute('data-pf');
      if (!el.offsetParent || el.type === 'hidden' || items.length >= 80) continue;
      const label = (el.labels?.[0]?.innerText || el.getAttribute('aria-label') || el.placeholder || el.innerText || el.value || el.name || el.id || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
      if (!label && el.tagName !== 'INPUT') continue;
      el.setAttribute('data-pf', String(items.length));
      items.push({
        index: items.length,
        tag: el.tagName.toLowerCase(),
        type: el.type || '',
        label,
        ...(el.tagName === 'SELECT' ? { options: [...el.options].slice(0, 40).map((o) => o.text.trim()) } : {}),
      });
    }
    return { url: location.href, title: document.title, controls: items, text: (document.body?.innerText || '').replace(/\s+\n/g, '\n').slice(0, 4000) };
  });

async function typeNumber(page, handle, number) {
  await handle.click({ clickCount: 3 });
  await handle.evaluate((el) => {
    el.value = '';
  });
  await handle.type(number, { delay: 30 });
}

async function clickHandle(page, handle) {
  // Stay in this tab: links and forms that open a new window are opened here instead.
  await handle.evaluate((el) => {
    el.removeAttribute('target');
    el.form?.removeAttribute('target');
  });
  await handle.click();
  await settle(page);
  // A link off the portal is blocked and leaves Chrome's error page; go back to where we were.
  if (page.url().startsWith('chrome-error:') || (page.pfAllowed && !page.pfAllowed(page.url()))) {
    await page.goBack({ waitUntil: 'networkidle2', timeout: 20000 }).catch(() => {});
    return false;
  }
  return true;
}

/* ---------------- search strategies ---------------- */

async function searchWithRecipe(page, recipe, number) {
  const input = await page.$(recipe.input);
  if (!input) return false;
  await typeNumber(page, input, number);
  if (recipe.submit) {
    const btn = await page.$(recipe.submit);
    if (btn) await clickHandle(page, btn);
    else await Promise.all([input.press('Enter'), settle(page)]);
  } else {
    await sleep(recipe.waitMs || 2000);
  }
  return true;
}

async function searchWithHeuristic(page, number) {
  const snap = await snapshot(page);
  const fields = snap.controls.filter((c) => c.tag === 'input' && /^(text|search|)$/.test(c.type));
  const field = fields.find((c) => /regist|rera|certif|reg\.?\s*no/i.test(c.label)) || fields.find((c) => /project|search/i.test(c.label));
  if (!field) return false;
  await typeNumber(page, await page.$(`[data-pf="${field.index}"]`), number);
  const btn = snap.controls.find((c) => c.index > field.index && (c.tag === 'button' || /submit|button/.test(c.type)) && /search|go|submit|find/i.test(c.label));
  if (btn) await clickHandle(page, await page.$(`[data-pf="${btn.index}"]`));
  else await Promise.all([page.keyboard.press('Enter'), settle(page)]);
  return true;
}

const NAVIGATOR_PROMPT = `You operate a web browser on an official Indian state RERA portal to look up one project registration number.
Reply with one JSON object only:
{"action": "type" | "click" | "select" | "done" | "captcha" | "give_up", "index": <control index>, "option": "<option text, for select>", "reason": "<short>"}
- type: put the registration number into the control at index. You cannot type anything else.
- click: click the control at index (a search button, a "registered projects" link, a tab).
- select: choose an option of a select control.
- done: the page now shows the search result for the number, or says no record was found.
- captcha: the search needs a CAPTCHA, an OTP or a login.
- give_up: this site has no way to search projects by registration number.
Prefer a field for the registration or certificate number, then the search button.
${UNTRUSTED_RULE}`;

async function searchWithAi(page, number, llm, steps) {
  for (let i = 0; i < MAX_STEPS; i += 1) {
    const snap = await snapshot(page);
    const reply = await llm(NAVIGATOR_PROMPT, [
      {
        role: 'user',
        content: `Registration number: ${number}\nSteps so far: ${steps.length ? steps.join(' → ') : 'none'}\n\n${asData('portal page', snap)}`,
      },
    ]);
    const a = parseJsonObject(reply);
    steps.push(`${a.action}${a.index !== undefined ? ` #${a.index}` : ''}${a.reason ? ` (${String(a.reason).slice(0, 60)})` : ''}`);
    if (a.action === 'done') return 'done';
    if (a.action === 'captcha' || a.action === 'give_up') return a.action;
    const handle = Number.isInteger(a.index) ? await page.$(`[data-pf="${a.index}"]`) : null;
    if (!handle) continue;
    if (a.action === 'type') await typeNumber(page, handle, number);
    else if (a.action === 'click') {
      if (!(await clickHandle(page, handle))) steps.push('blocked: that link leaves the official portal');
    }
    else if (a.action === 'select') {
      await handle.evaluate((el, text) => {
        const opt = [...el.options].find((o) => o.text.trim() === text);
        if (opt) {
          el.value = opt.value;
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }, String(a.option || ''));
      await settle(page);
    }
  }
  return 'out-of-steps';
}

/* ---------------- reading the result ---------------- */

/** The smallest table row / list item / block containing the number, and its links. */
const matchingRow = (page, number) =>
  page.evaluate((n) => {
    const squash = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const target = squash(n);
    // Prefer a table row or list item; a bare cell holding only the number tells us nothing.
    let best = null;
    for (const sel of ['tr', 'li, dl, article', 'div, section']) {
      for (const el of document.querySelectorAll(sel)) {
        const t = el.innerText || '';
        if (!el.offsetParent || t.length < target.length + 30 || !squash(t).includes(target)) continue;
        if (!best || t.length < best.innerText.length) best = el;
      }
      if (best) break;
    }
    if (!best) return null;
    const links = [...best.querySelectorAll('a, button')]
      .filter((a) => /view|detail|more|certificate/i.test(a.innerText || a.value || ''))
      .map((a, i) => {
        a.setAttribute('data-pf-row', String(i));
        return { index: i, label: (a.innerText || a.value || '').trim().slice(0, 40) };
      });
    // A table row: pair each cell with its column heading.
    const columns = {};
    if (best.tagName === 'TR') {
      const table = best.closest('table');
      const headRow = table?.tHead?.rows?.[table.tHead.rows.length - 1] || [...(table?.rows || [])].find((r) => r.querySelector('th'));
      const heads = headRow ? [...headRow.cells].map((c) => c.innerText.replace(/\s+/g, ' ').trim()) : [];
      [...best.cells].forEach((c, i) => {
        if (heads[i]) columns[heads[i]] = c.innerText.replace(/\s+/g, ' ').trim().slice(0, 200);
      });
    }
    return { text: best.innerText.replace(/\s+/g, ' ').trim().slice(0, 3000), links, columns };
  }, number);

const READER_PROMPT = `You read a search result from an official Indian state RERA portal.
Return one JSON object only, using only facts shown on the page, with "" or null for anything not shown:
{"projectName": "", "promoterName": "", "registrationStatus": "", "registeredOn": "YYYY-MM-DD", "validUntil": "YYYY-MM-DD", "declaredCompletion": "YYYY-MM-DD", "location": ""}
Copy names exactly as written. registrationStatus is the word the portal uses (e.g. Registered, Lapsed, Revoked). Dates on these portals are usually DD/MM/YYYY.
${UNTRUSTED_RULE}`;

async function readOfficial(llm, number, text) {
  const reply = await llm(READER_PROMPT, [{ role: 'user', content: `Registration number searched: ${number}\n\n${asData('portal result', text.slice(0, 12000))}` }]);
  return parseJsonObject(reply);
}

/* ---------------- one check ---------------- */

let llmImpl = null;
/** Tests replace the model. Pass null to restore the configured provider. */
export function setReraLlm(fn) {
  llmImpl = fn;
}
const activeLlm = () => llmImpl || (llmEnabled() ? (system, messages) => complete(system, messages, { maxTokens: 600, json: true }) : null);

/**
 * Search one number on its state portal. Never throws; returns
 * { outcome: found | not-found | needs-human | skipped, reason, official, excerpt, sourceUrl, screenshot, engine, steps }.
 */
export async function searchPortal({ code, number, screenshotName }) {
  const at = new Date();
  const portal = portalFor(code, number);
  const authority = authorityFor(code);
  const base = { at, portalName: authority?.authority || portal?.urls?.[0] || code, steps: [], engine: '' };
  if (/DEMO/i.test(number)) return { ...base, outcome: 'skipped', reason: 'Demo registration number; not looked up.' };
  if (!portal) return { ...base, outcome: 'needs-human', reason: `No RERA portal is known for state "${code}". Check the state on the listing.` };
  if (portal.captcha) return { ...base, outcome: 'needs-human', reason: `${base.portalName} asks for a CAPTCHA, so this check has to be done by a person.`, sourceUrl: portal.urls[0] };

  const llm = activeLlm();
  let page;
  const run = async () => {
    const b = await browser();
    page = await b.newPage();
    page.on('dialog', (d) => d.dismiss().catch(() => {}));
    const allowed = (url) => {
      try {
        const host = new URL(url).hostname;
        return portal.domains.some((d) => host === d || host.endsWith(`.${d}`));
      } catch {
        return false;
      }
    };
    page.pfAllowed = allowed;
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (req.isInterceptResolutionHandled()) return;
      // Sub-resources (scripts, CDN fonts) may come from anywhere; page navigations may not.
      if (req.isNavigationRequest() && req.frame() === page.mainFrame() && !allowed(req.url())) req.abort('blockedbyclient');
      else req.continue();
    });

    let last = { outcome: 'needs-human', reason: 'The portal did not show a result for this number.' };
    for (const url of portal.urls) {
      try {
        await politeGoto(page, url);
      } catch (err) {
        last = { outcome: 'needs-human', reason: `Could not open ${url}: ${err.message}` };
        continue;
      }
      if (await hasCaptcha(page)) {
        last = { outcome: 'needs-human', reason: `${base.portalName} asks for a CAPTCHA, so this check has to be done by a person.`, sourceUrl: url };
        continue;
      }
      let searched = false;
      if (portal.recipe) {
        searched = await searchWithRecipe(page, portal.recipe, number);
        if (searched) base.engine = 'recipe';
      }
      if (!searched && llm) {
        base.engine = 'ai';
        const how = await searchWithAi(page, number, llm, base.steps);
        if (how === 'captcha') {
          last = { outcome: 'needs-human', reason: `${base.portalName} needs a CAPTCHA or login for this search.`, sourceUrl: page.url() };
          continue;
        }
        searched = how === 'done';
        if (!searched) last = { outcome: 'needs-human', reason: `The AI could not find a way to search by number on ${url} (${how}).` };
      }
      if (!searched && !llm) {
        searched = await searchWithHeuristic(page, number);
        if (searched) base.engine = 'heuristic';
        else last = { outcome: 'needs-human', reason: `No registration-number search box found on ${url}. Add an AI key or a recipe for this state.` };
      }
      if (!searched) continue;
      if (await hasCaptcha(page)) {
        last = { outcome: 'needs-human', reason: `${base.portalName} asked for a CAPTCHA after the search.`, sourceUrl: page.url() };
        continue;
      }

      const text = await pageText(page);
      if (!numberOnPage(number, text)) {
        last = saysNoResults(text)
          ? { outcome: 'not-found', reason: `${url} reports no record for this number.`, sourceUrl: page.url() }
          : { outcome: 'needs-human', reason: `The result page on ${url} did not clearly show this number or say "no records".`, sourceUrl: page.url() };
        continue; // the next authority (Haryana has two) may have it
      }

      // Found. Read the matching row, then its "View" page if the row alone isn't enough.
      const row = await matchingRow(page, number);
      let excerpt = row?.text || '';
      let sourceUrl = page.url();
      let official = checkedOfficial(officialFromColumns(row?.columns), excerpt);
      if (llm) {
        const read = checkedOfficial(await readOfficial(llm, number, excerpt || text), excerpt || text);
        official = Object.fromEntries(Object.entries(read).map(([k, v]) => [k, official[k] || v]));
        if ((!official.projectName || !official.promoterName) && row?.links?.length) {
          const link = await page.$('[data-pf-row="0"]');
          if (link) {
            await clickHandle(page, link);
            const detail = await pageText(page);
            if (numberOnPage(number, detail)) {
              const more = checkedOfficial(await readOfficial(llm, number, detail), detail);
              official = Object.fromEntries(Object.entries(official).map(([k, v]) => [k, v || more[k]]));
              excerpt = `${excerpt}\n---\n${detail.slice(0, 2000)}`;
              sourceUrl = page.url();
            }
          }
        }
      }
      return { outcome: 'found', reason: `Found on ${url}.`, official, excerpt: excerpt.slice(0, 4000), sourceUrl };
    }
    return last;
  };

  let result;
  try {
    result = await Promise.race([
      run(),
      sleep(TIMEOUT_MS).then(() => ({ outcome: 'needs-human', reason: `The portal took longer than ${Math.round(TIMEOUT_MS / 1000)}s.` })),
    ]);
  } catch (err) {
    result = { outcome: 'needs-human', reason: err.kind === 'unavailable' ? err.message : `Automatic check failed: ${err.message}` };
  }
  if (page && screenshotName) {
    try {
      await page.screenshot({ path: path.join(PRIVATE_DIR, screenshotName), fullPage: false });
      result.screenshot = `/api/files/${screenshotName}`;
    } catch {
      /* page may already be gone */
    }
  }
  await page?.close().catch(() => {});
  return { ...base, ...result };
}

/* ---------------- applying a result to the record ---------------- */

async function submittedFor(record) {
  const s = { ...(record.submitted?.toObject?.() || record.submitted || {}) };
  if (!s.projectName && record.project) s.projectName = (await Project.findById(record.project).select('name').lean())?.name || '';
  if (!s.promoterName && record.project) s.promoterName = (await Project.findById(record.project).select('developerName').lean())?.developerName || '';
  return s;
}

function nextCheck(outcome, attempts) {
  const now = Date.now();
  if (outcome === 'skipped') return null;
  if (outcome === 'needs-human') return attempts < MAX_ATTEMPTS ? new Date(now + attempts * 6 * 3600 * 1000) : null;
  return new Date(now + RECHECK_DAYS * 86400 * 1000);
}

/** Run the check for one record and save what it found. Returns the updated record. */
export async function checkRecord(recordId) {
  const record = await ReraRecord.findById(recordId);
  if (!record) return null;
  const attempts = (record.autoCheck?.attempts || 0) + 1;
  const result = await searchPortal({ code: record.state, number: record.registrationNumber, screenshotName: `rera-${record._id}-${Date.now()}.png` });
  const decision = decide(result, await submittedFor(record));

  const previousShot = record.autoCheck?.screenshot;
  const humanDecided = record.method === 'manual-review' && record.status !== 'not-verified';
  record.autoCheck = {
    outcome: result.outcome,
    reason: result.reason || '',
    at: result.at,
    engine: result.engine || '',
    steps: result.steps || [],
    sourceUrl: result.sourceUrl || '',
    screenshot: result.screenshot || '',
    excerpt: result.excerpt || '',
    official: result.official || {},
    suggestedStatus: decision?.status || '',
    disagrees: Boolean(humanDecided && decision && decision.status !== record.status),
    attempts: decision ? 0 : attempts,
    nextAt: nextCheck(result.outcome, attempts),
  };

  const changed = decision && !humanDecided && decision.status !== record.status;
  if (decision && !humanDecided) {
    record.status = decision.status;
    record.statusNote = decision.note;
    record.method = 'automated';
    record.lastVerifiedAt = result.at;
    record.verifiedBy = null;
    record.discrepancies = decision.discrepancies;
    if (result.outcome === 'found') record.official = { ...result.official, sourceUrl: result.sourceUrl || '' };
    if (changed) record.history.push({ status: decision.status, note: `Automatic check: ${decision.note}`, by: null });
  }
  await record.save();

  if (previousShot && previousShot !== record.autoCheck.screenshot) {
    fs.rm(path.join(PRIVATE_DIR, path.basename(previousShot)), { force: true }, () => {});
  }
  if (changed && record.project && !record.property) {
    await Project.updateOne({ _id: record.project }, { $set: { 'rera.status': record.status } });
  }
  if (changed && record.property) {
    const p = await Property.findByIdAndUpdate(record.property, { $set: { 'rera.status': record.status } }, { new: true });
    if (p) {
      await notify(p.owner, {
        type: 'rera',
        title: `RERA check: ${STATUS_LABELS[record.status]}`,
        body: `${p.title} — ${record.statusNote}`,
        link: `${propertyPath(p)}#rera`,
      });
    }
  }
  return record;
}

/* ---------------- queue and schedule ---------------- */

let chain = Promise.resolve();
const queued = new Map();

/** Queue a check (one runs at a time). Resolves with the updated record. */
export function queueCheck(recordId) {
  const id = String(recordId);
  if (queued.has(id)) return queued.get(id);
  const job = chain.then(() => checkRecord(id));
  chain = job.catch((err) => console.warn('[rera] check failed:', err.message));
  const done = job.finally(() => queued.delete(id));
  queued.set(id, done);
  return done;
}

let timer = null;

async function sweep() {
  const due = await ReraRecord.find({ 'autoCheck.nextAt': { $ne: null, $lte: new Date() } }).select('_id').limit(20).lean();
  for (const r of due) queueCheck(r._id).catch(() => {});
}

/** Start the background schedule: new numbers, retries and the monthly re-check. */
export function startAutoChecks() {
  if (!autoCheckEnabled() || timer) return;
  const path0 = browserPath();
  console.log(path0 ? `[rera] automatic checks on (browser: ${path0}, AI ${activeLlm() ? 'on' : 'off'})` : '[rera] automatic checks need Chrome or Edge; set CHROME_PATH');
  setTimeout(() => sweep().catch(() => {}), 10000).unref();
  timer = setInterval(() => sweep().catch(() => {}), 10 * 60 * 1000);
  timer.unref();
}

export async function stopAutoChecks() {
  clearInterval(timer);
  timer = null;
  const b = browserPromise;
  browserPromise = null;
  if (b) await (await b.catch(() => null))?.close().catch(() => {});
}
