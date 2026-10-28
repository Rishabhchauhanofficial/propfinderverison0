// Automatic RERA check: decision rules, and a full run against a local fake state portal in headless Chrome.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startServer, sampleListing } from './helpers.mjs';

process.env.RERA_MIN_GAP_MS = '0';
const auto = await import('../src/services/reraAutoCheck.js');
const { setPortalOverride } = await import('../src/services/reraPortals.js');
const { sameName } = await import('../src/services/reraService.js');
const { ReraRecord } = await import('../src/models/index.js');

/* ---------------- fake portal ---------------- */

const REGISTRY = {
  'RERA-GRG-100-2024': ['ACME HEIGHTS', 'ACME HOMES PRIVATE LIMITED', '31/12/2030', 'Registered'],
  'RERA-GRG-200-2020': ['OLD TOWERS', 'ACME HOMES PRIVATE LIMITED', '30/04/2023', 'Lapsed'],
};
const page = (body) => `<!doctype html><html><head><title>Fake RERA</title></head><body>${body}</body></html>`;
const portal = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  res.setHeader('content-type', 'text/html');
  if (url.pathname === '/search') {
    return res.end(page(`<h1>Search registered projects</h1><form action="/results"><label for="reg">Registration number</label><input id="reg" name="q"><button id="go" type="submit">Search</button></form><a href="https://evil.example/phish">Elsewhere</a>`));
  }
  if (url.pathname === '/results') {
    const hit = REGISTRY[String(url.searchParams.get('q') || '').trim().toUpperCase()];
    if (!hit) return res.end(page('<p>No records found</p>'));
    return res.end(
      page(`<table><thead><tr><th>Registration Number</th><th>Project Name</th><th>Promoter</th><th>Registration Up-to</th><th>Status</th></tr></thead>
      <tbody><tr><td>${url.searchParams.get('q')}</td><td>${hit[0]}</td><td>${hit[1]}</td><td>${hit[2]}</td><td>${hit[3]}</td></tr></tbody></table>`)
    );
  }
  if (url.pathname === '/captcha') return res.end(page('<input id="reg"><img id="captchaImg" src="/c.png" width="80" height="30"><input name="captcha">'));
  res.statusCode = 404;
  res.end('nope');
});

let t;
let base;
let builder;
let admin;
const hasBrowser = Boolean(auto.browserPath());

before(async () => {
  await new Promise((r) => portal.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${portal.address().port}`;
  t = await startServer();
  [builder, admin] = await Promise.all([t.login('builder@propfinder.in'), t.login('admin@propfinder.in')]);
});
after(async () => {
  setPortalOverride('HR', null);
  auto.setReraLlm(null);
  await auto.stopAutoChecks();
  await t.stop();
  portal.close();
});

/* ---------------- rules (no browser) ---------------- */

test('RERA auto-check: page reading and decision rules', () => {
  assert.ok(auto.numberOnPage('RC/REP/HARERA/GGM/415/2020', 'Cert no: RC / REP / HARERA / GGM / 415 / 2020 dated'));
  assert.ok(!auto.numberOnPage('RERA-GRG-741-2020', 'RERA-GRG-741-2021'));
  assert.ok(!auto.numberOnPage('ABC', 'ABC'), 'too short to be trusted');
  assert.ok(auto.saysNoResults('No matching records found'));
  assert.ok(auto.saysNoResults('Search Record\nNo Records Found'));
  assert.ok(!auto.saysNoResults('Registered Projects'));
  assert.equal(auto.parsePortalDate('30/04/2024').toISOString().slice(0, 10), '2024-04-30');
  assert.equal(auto.parsePortalDate('GGM/415 DATED 09.10.2020').toISOString().slice(0, 10), '2020-10-09');

  const cols = auto.officialFromColumns({ 'Project Name': 'FORTUNE CITY', Builder: 'M/S AXIS INFRABUILD PVT LTD', 'Registration Up-to': '27/07/2029' });
  assert.equal(cols.projectName, 'FORTUNE CITY');
  assert.equal(cols.promoterName, 'M/S AXIS INFRABUILD PVT LTD');
  assert.equal(cols.validUntil.getUTCFullYear(), 2029);
  assert.ok(sameName('M/S AXIS INFRABUILD PVT LTD', 'Axis Infrabuild Pvt Ltd'));
  assert.ok(sameName('102 EDEN ESTATE', 'Eden Estate'));
  assert.ok(!sameName('FORTUNE CITY', 'DLF Camellias'));

  const at = new Date('2026-10-29T06:00:00Z');
  const found = (official, excerpt = '') => ({ outcome: 'found', at, official: { registrationStatus: '', ...official }, excerpt });
  const future = new Date('2029-07-27');
  assert.equal(auto.decide(found({ projectName: 'FORTUNE CITY', validUntil: future }), { projectName: 'Fortune City' }).status, 'verified');
  assert.equal(auto.decide(found({ projectName: 'FORTUNE CITY' }), { projectName: 'DLF Camellias' }).status, 'mismatch');
  assert.equal(auto.decide(found({ projectName: 'FORTUNE CITY' }), {}).status, 'found-needs-review', 'nothing from the listing to compare');
  assert.equal(auto.decide(found({ projectName: 'X', validUntil: new Date('2024-04-30') }), { projectName: 'X' }).status, 'found-needs-review', 'expired');
  assert.equal(auto.decide(found({ projectName: 'X' }, 'Lapsed Project'), { projectName: 'X' }).status, 'found-needs-review', 'lapsed');
  assert.equal(auto.decide({ outcome: 'not-found', at }, {}).status, 'not-found');
  assert.equal(auto.decide({ outcome: 'needs-human', at }, {}), null, 'a CAPTCHA or outage changes nothing');
});

test('RERA auto-check: demo numbers and CAPTCHA portals are never searched', async () => {
  assert.equal((await auto.searchPortal({ code: 'UP', number: 'UPRERAPRJDEMO0001' })).outcome, 'skipped');
  const tg = await auto.searchPortal({ code: 'TG', number: 'P02400001234' });
  assert.equal(tg.outcome, 'needs-human');
  assert.match(tg.reason, /CAPTCHA/);
});

/* ---------------- full run in a browser ---------------- */

async function listingWith(number, over = {}) {
  const created = await t.api('/api/properties', {
    method: 'POST',
    token: builder,
    body: sampleListing({ title: `Auto RERA ${number}`, constructionStatus: 'under-construction', developerName: 'Acme Homes Pvt Ltd', rera: { number, projectName: 'Acme Heights' }, ...over }),
  });
  assert.equal(created.status, 201);
  const record = await ReraRecord.findOne({ property: created.data.id });
  assert.equal(record.state, 'HR', 'Gurugram → Haryana via the location tree');
  return { pid: created.data.id, record };
}

test('RERA auto-check: verified, mismatch, not found and CAPTCHA on a fake portal', { skip: !hasBrowser && 'no Chrome/Edge installed' }, async () => {
  setPortalOverride('HR', { urls: [`${base}/search`], domains: ['127.0.0.1'], recipe: { input: '#reg', submit: '#go' } });

  const ok = await listingWith('RERA-GRG-100-2024');
  let r = await auto.checkRecord(ok.record._id);
  assert.equal(r.autoCheck.outcome, 'found');
  assert.equal(r.autoCheck.engine, 'recipe');
  assert.equal(r.status, 'verified');
  assert.equal(r.method, 'automated');
  assert.equal(r.official.projectName, 'ACME HEIGHTS');
  assert.ok(r.autoCheck.screenshot.startsWith('/api/files/rera-'));
  assert.ok(r.autoCheck.nextAt > new Date(Date.now() + 20 * 86400000), 're-checked next month');
  const pub = await t.api(`/api/rera/properties/${ok.pid}`);
  assert.equal(pub.data.status, 'verified');
  assert.equal(pub.data.method, 'automated');
  assert.equal((await t.api(r.autoCheck.screenshot, { token: builder, raw: true })).status, 403, 'screenshots are for admins');
  assert.equal((await t.api(r.autoCheck.screenshot, { token: admin, raw: true })).status, 200);

  const wrong = await listingWith('RERA-GRG-100-2024', { title: 'Wrong name', rera: { number: 'RERA-GRG-100-2024', projectName: 'Grand Palms' } });
  r = await auto.checkRecord(wrong.record._id);
  assert.equal(r.status, 'mismatch');
  assert.match(r.discrepancies[0], /Grand Palms/);

  const lapsed = await listingWith('RERA-GRG-200-2020', { rera: { number: 'RERA-GRG-200-2020', projectName: 'Old Towers' } });
  assert.equal((await auto.checkRecord(lapsed.record._id)).status, 'found-needs-review');

  const missing = await listingWith('RERA-GRG-999-2099');
  r = await auto.checkRecord(missing.record._id);
  assert.equal(r.status, 'not-found');
  assert.match(r.statusNote, /typos/);

  // A person's decision is kept; the disagreement is flagged instead.
  await t.api(`/api/admin/rera/${missing.record._id}`, {
    method: 'PUT',
    token: admin,
    body: { status: 'verified', official: { projectName: 'Acme Heights', promoterName: 'Acme Homes Pvt Ltd', sourceUrl: 'https://haryanarera.gov.in/x' } },
  });
  r = await auto.checkRecord(missing.record._id);
  assert.equal(r.status, 'verified');
  assert.equal(r.autoCheck.disagrees, true);

  setPortalOverride('HR', { urls: [`${base}/captcha`], domains: ['127.0.0.1'], recipe: { input: '#reg' } });
  const cap = await listingWith('RERA-GRG-100-2024', { title: 'Captcha one' });
  r = await auto.checkRecord(cap.record._id);
  assert.equal(r.autoCheck.outcome, 'needs-human');
  assert.equal(r.status, 'not-verified', 'unchanged');
  assert.ok(r.autoCheck.nextAt, 'retried later');
});

test('RERA auto-check: AI navigator can only type the number, and invented names are dropped', { skip: !hasBrowser && 'no Chrome/Edge installed' }, async () => {
  setPortalOverride('HR', { urls: [`${base}/search`], domains: ['127.0.0.1'] }); // no recipe → AI navigator
  const seen = [];
  auto.setReraLlm(async (system, messages) => {
    const content = messages[0].content;
    seen.push(content);
    if (/navigat|operate a web browser/i.test(system)) {
      const snap = JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1));
      if (/Search registered projects/.test(snap.text)) {
        const typed = seen.filter((c) => /Search registered/.test(c)).length;
        const input = snap.controls.find((c) => c.tag === 'input');
        const offsite = snap.controls.find((c) => c.label === 'Elsewhere');
        const button = snap.controls.find((c) => c.label === 'Search');
        if (typed === 1) return JSON.stringify({ action: 'type', index: input.index });
        if (typed === 2) return JSON.stringify({ action: 'click', index: offsite.index }); // blocked: off the portal
        return JSON.stringify({ action: 'click', index: button.index });
      }
      return JSON.stringify({ action: 'done' });
    }
    // Reader: one real name, one invented.
    return JSON.stringify({ projectName: 'ACME HEIGHTS', promoterName: 'Made Up Builders Ltd', validUntil: '2030-12-31' });
  });
  const { record } = await listingWith('RERA-GRG-100-2024', { title: 'AI path' });
  const r = await auto.checkRecord(record._id);
  auto.setReraLlm(null);
  assert.equal(r.autoCheck.engine, 'ai');
  assert.equal(r.autoCheck.outcome, 'found');
  assert.ok(seen.every((c) => c.includes('<untrusted')), 'page content is passed as untrusted data');
  assert.ok(!r.autoCheck.sourceUrl.includes('evil.example'), 'the browser never left the portal');
  // The table gives the real promoter; the invented one is not on the page and is ignored.
  assert.equal(r.official.promoterName, 'ACME HOMES PRIVATE LIMITED');
  assert.equal(r.status, 'verified');
});
