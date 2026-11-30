import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { admin, errorMessage, seoAdmin } from '../../api/client.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useAsync } from '../../hooks/useUi.js';
import { formatDate } from '../../utils/format.js';
import SeoEditor from './SeoEditor.jsx';

/*
 * Admin → SEO & AI. Four parts:
 *   AI visibility     does Gemini / Claude / ChatGPT (with web search) use nookdoor for a question?
 *   Keyword research  ideas for a place or a listing, with the page meant to rank, Google Trends,
 *                     and "add to listing" so the listing's SEO targets them
 *   Rank tracker      Search Console positions (free) and live Google / Bing checks (DataForSEO)
 *   Connections       DataForSEO login and Google Search Console
 */
const PARTS = [
  ['ai', 'AI visibility'],
  ['keywords', 'Keyword research'],
  ['ranks', 'Rank tracker'],
  ['connect', 'Connections'],
];
const ENGINE_LABEL = { gemini: 'Gemini', claude: 'Claude', chatgpt: 'ChatGPT', google: 'Google', bing: 'Bing' };

function useRun() {
  const toast = useToast();
  const [busy, setBusy] = useState('');
  const run = async (name, fn, ok) => {
    setBusy(name);
    try {
      const r = await fn();
      if (ok) toast.show(ok, 'success');
      return r;
    } catch (err) {
      toast.show(errorMessage(err), 'error');
      return null;
    } finally {
      setBusy('');
    }
  };
  return [busy, run];
}

const Check = ({ ok }) => <span className={ok ? 'text-good' : 'text-bad'} aria-label={ok ? 'done' : 'not yet'}>{ok ? '✓' : '✗'}</span>;

/* ---------------- AI visibility ---------------- */

function AiVisibility() {
  const res = useAsync(seoAdmin.visibility, []);
  const [busy, run] = useRun();
  const [queries, setQueries] = useState('');
  const [engines, setEngines] = useState([]);
  const [open, setOpen] = useState('');
  const d = res.data;

  useEffect(() => {
    if (!d) return;
    setEngines((e) => (e.length ? e : d.engines.filter((x) => x.ready).map((x) => x.engine)));
    setQueries((q) => q || d.suggestions.slice(0, 3).join('\n'));
  }, [d]);

  if (res.status === 'loading' && !d) return <p className="muted">Loading…</p>;
  if (res.status === 'error') return <p className="alert alert--error">{res.error}</p>;
  const list = queries.split('\n').map((q) => q.trim()).filter(Boolean);

  return (
    <>
      <section className="panel">
        <h3 className="report__h">Ready to be found</h3>
        <ul className="seo-checklist">
          {d.checklist.map((c) => (
            <li key={c.key}>
              <Check ok={c.ok} /> {c.href ? <a href={c.href} target="_blank" rel="noreferrer">{c.label}</a> : c.label}
              {c.note && <div className="tiny muted">{c.note}</div>}
            </li>
          ))}
        </ul>
        <p className="tiny muted">
          No one can guarantee a place in Google or in an AI answer. These are the things that let them find, read and trust the site; positions then depend on content, reviews and links from other sites over time.
        </p>
      </section>

      <section className="panel">
        <h3 className="report__h">Ask the AI assistants</h3>
        <p className="small muted">Each question is put to the assistant with web search on, as the apps answer people, and we record the sources it used. Each run is a paid search call on the provider's side.</p>
        <div className="form-grid">
          <label>
            Questions (one per line, up to 5)
            <textarea className="input" rows={4} value={queries} onChange={(e) => setQueries(e.target.value)} />
          </label>
          <div>
            <span className="small">Assistants</span>
            {d.engines.map((e) => (
              <label key={e.engine} className="check">
                <input type="checkbox" disabled={!e.ready} checked={engines.includes(e.engine)} onChange={(ev) => setEngines((x) => (ev.target.checked ? [...x, e.engine] : x.filter((y) => y !== e.engine)))} />
                {ENGINE_LABEL[e.engine]} <span className="tiny muted">{e.ready ? e.model : `add ${e.needs} to server/.env`}</span>
              </label>
            ))}
          </div>
        </div>
        <div className="chip-row">
          {d.suggestions.map((s) => (
            <button key={s} type="button" className="chip" onClick={() => setQueries((q) => (q.includes(s) ? q : `${q.trim()}\n${s}`.trim()))}>+ {s}</button>
          ))}
        </div>
        <button type="button" className="btn btn--primary" disabled={!!busy || !list.length || !engines.length} onClick={async () => (await run('ask', () => seoAdmin.runVisibility({ queries: list.slice(0, 5), engines }), 'Checks finished.')) && res.reload()}>
          {busy === 'ask' ? 'Asking… (up to a minute per question)' : `Run ${Math.min(list.length, 5) * engines.length} checks`}
        </button>
      </section>

      <section className="panel">
        <h3 className="report__h">Results</h3>
        {!d.items.length && <p className="muted small">No checks yet.</p>}
        {d.items.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Question</th><th>Assistant</th><th>Latest</th><th>Cited in runs</th><th>Sources it used</th><th>Checked</th></tr></thead>
              <tbody>
                {d.items.map((r) => {
                  const k = `${r.query}|${r.engine}`;
                  const l = r.latest;
                  return (
                    <tr key={k}>
                      <td className="small">{r.query}</td>
                      <td className="small">{ENGINE_LABEL[r.engine]}</td>
                      <td className="small">
                        {l.error ? <span className="text-bad" title={l.error}>Error: {l.error.slice(0, 80)}</span> : l.cited ? <strong className="text-good">Cited (#{l.citedRank})</strong> : l.mentioned ? <span>Mentioned</span> : <span className="muted">Not used</span>}
                      </td>
                      <td className="small">{r.runs ? `${r.cited} of ${r.runs}` : '—'}</td>
                      <td className="small">
                        {(l.sources || []).slice(0, 4).map((s) => s.domain).join(', ') || '—'}
                        {l.answer && (
                          <>
                            {' '}<button type="button" className="link-btn tiny" onClick={() => setOpen(open === k ? '' : k)}>{open === k ? 'Hide answer' : 'Answer'}</button>
                            {open === k && <p className="tiny seo-answer">{l.answer}</p>}
                          </>
                        )}
                      </td>
                      <td className="tiny muted">{formatDate(l.createdAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {d.competitors.length > 0 && (
          <p className="small"><strong>Sites the assistants rely on most:</strong> {d.competitors.map((c) => `${c.domain} (${c.count})`).join(', ')}</p>
        )}
      </section>
    </>
  );
}

/* ---------------- keyword research ---------------- */

function Sparkline({ values }) {
  if (!values.length) return null;
  const max = Math.max(1, ...values);
  const pts = values.map((v, i) => `${(i / Math.max(1, values.length - 1)) * 120},${30 - (v / max) * 28}`).join(' ');
  return <svg width="120" height="32" viewBox="0 0 120 32" aria-hidden="true"><polyline points={pts} fill="none" stroke="var(--c-primary)" strokeWidth="1.6" /></svg>;
}

function ListingPicker({ value, onChange }) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState([]);
  useEffect(() => {
    if (q.trim().length < 2) return undefined;
    const t = setTimeout(() => admin.listings({ q, status: 'active', limit: 8 }).then((r) => setItems(r.items || [])).catch(() => setItems([])), 300);
    return () => clearTimeout(t);
  }, [q]);
  if (value) {
    return (
      <div className="small">
        Listing: <strong>{value.title}</strong> <button type="button" className="link-btn tiny" onClick={() => onChange(null)}>Change</button>
      </div>
    );
  }
  return (
    <div className="picker">
      <input className="input" placeholder="Search a listing (title, city, locality)" value={q} onChange={(e) => setQ(e.target.value)} />
      {q.trim().length >= 2 && items.length > 0 && (
        <ul className="picker__list">
          {items.map((p) => <li key={p._id}><button type="button" onClick={() => { onChange(p); setQ(''); }}>{p.title} <span className="tiny muted">{p.locality}, {p.city}</span></button></li>)}
        </ul>
      )}
    </div>
  );
}

function KeywordResearch() {
  const toast = useToast();
  const [busy, run] = useRun();
  const [seed, setSeed] = useState('');
  const [listing, setListing] = useState(null);
  const [data, setData] = useState(null);
  const [picked, setPicked] = useState([]);
  const [trend, setTrend] = useState(null);
  const [editor, setEditor] = useState(null);

  const research = async () => {
    const r = await run('ideas', () => seoAdmin.keywordIdeas({ seed, propertyId: listing?._id }));
    if (r) {
      setData(r);
      setPicked([]);
      setTrend(null);
    }
  };
  const toggle = (k) => setPicked((x) => (x.includes(k) ? x.filter((y) => y !== k) : [...x, k]));

  const addToListing = async (asPrimary) => {
    const rec = await run('add', () => seoAdmin.recordForListing(listing._id));
    if (!rec) return;
    let n = 0;
    for (const [i, keyword] of picked.entries()) {
      try {
        await seoAdmin.addKeyword({ pageId: rec.id, keyword, type: asPrimary && i === 0 ? 'primary' : 'secondary', targeted: true });
        n += 1;
      } catch (err) {
        toast.show(`${keyword}: ${errorMessage(err)}`, 'error');
      }
    }
    toast.show(`${n} keyword${n === 1 ? '' : 's'} added to “${listing.title}”. Regenerate its SEO to use them.`, 'success');
  };

  const openEditor = async () => {
    const rec = await run('editor', () => seoAdmin.recordForListing(listing._id));
    if (rec) setEditor(rec.id);
  };

  return (
    <>
      <section className="panel">
        <h3 className="report__h">Find keywords</h3>
        <p className="small muted">Type what people search, such as “property in Delhi” or “flats in Noida”, and/or pick a listing. Each idea shows the nookdoor page meant to rank for it.</p>
        <div className="form-grid">
          <label>
            Seed keyword
            <input className="input" value={seed} placeholder="buy property in delhi" onChange={(e) => setSeed(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && research()} />
          </label>
          <div>
            <span className="small">For a listing (optional)</span>
            <ListingPicker value={listing} onChange={setListing} />
          </div>
        </div>
        <button type="button" className="btn btn--primary" disabled={!!busy || (!seed.trim() && !listing)} onClick={research}>{busy === 'ideas' ? 'Researching…' : 'Get keyword ideas'}</button>
      </section>

      {data && (
        <section className="panel">
          <h3 className="report__h">{data.ideas.length} ideas{data.place ? ` for ${data.place.name} (${data.place.listings} listings)` : ''}</h3>
          {data.note && <p className="small muted">{data.note}</p>}
          <div className="toolbar">
            <span className="small">{picked.length} selected</span>
            <button type="button" className="btn btn--outline btn--sm" disabled={!picked.length || picked.length > 5 || !!busy} onClick={async () => setTrend(await run('trend', () => seoAdmin.trends(picked)))}>Google Trends (up to 5)</button>
            <a className="btn btn--ghost btn--sm" href={`https://trends.google.com/trends/explore?geo=IN&date=today%2012-m&q=${(picked.length ? picked : data.ideas.slice(0, 5).map((i) => i.keyword)).slice(0, 5).map(encodeURIComponent).join(',')}`} target="_blank" rel="noreferrer">Open in Google Trends ↗</a>
            <button type="button" className="btn btn--outline btn--sm" disabled={!picked.length || !!busy} onClick={() => run('rank', () => seoAdmin.rankCheck({ keywords: picked.slice(0, 10), engines: ['google', 'bing'] }), 'Ranks checked: see Rank tracker.')}>Check Google & Bing rank</button>
            {listing && (
              <>
                <button type="button" className="btn btn--primary btn--sm" disabled={!picked.length || !!busy} onClick={() => addToListing(false)}>Add to listing</button>
                <button type="button" className="btn btn--outline btn--sm" disabled={!picked.length || !!busy} onClick={() => addToListing(true)} title="The first selected keyword becomes the primary one">Add (first as primary)</button>
                <button type="button" className="btn btn--ghost btn--sm" disabled={!!busy} onClick={openEditor}>Edit listing SEO</button>
              </>
            )}
          </div>

          {trend && (
            <div className="seo-trend">
              {trend.note && <p className="small muted">{trend.note}</p>}
              {trend.summary?.map((s, i) => (
                <div key={s.keyword} className="seo-trend__row">
                  <span className="small">{s.keyword}</span>
                  <Sparkline values={trend.points.map((p) => Number(p.values?.[i]) || 0)} />
                  <span className="tiny">avg {s.average}{s.change != null && <> · <span className={s.change >= 0 ? 'text-good' : 'text-bad'}>{s.change >= 0 ? '▲' : '▼'} {Math.abs(s.change)}%</span> last 3 months</>}</span>
                </div>
              ))}
              <a className="tiny" href={trend.url} target="_blank" rel="noreferrer">See on Google Trends ↗</a>
            </div>
          )}

          <div className="table-wrap">
            <table className="table">
              <thead><tr><th /><th>Keyword</th><th>Intent</th><th>Searches / month</th><th>Difficulty</th><th>Page that should rank</th></tr></thead>
              <tbody>
                {data.ideas.map((i) => (
                  <tr key={i.keyword}>
                    <td><input type="checkbox" aria-label={`Select ${i.keyword}`} checked={picked.includes(i.keyword)} onChange={() => toggle(i.keyword)} /></td>
                    <td className="small">{i.keyword}{i.source === 'listing' && <span className="tiny muted"> · listing</span>}</td>
                    <td className="tiny">{i.intent}</td>
                    <td className="small">{i.volume != null ? i.volume.toLocaleString('en-IN') : '—'}</td>
                    <td className="small">{i.difficulty != null ? i.difficulty : '—'}</td>
                    <td className="tiny">{i.page ? <Link to={i.page}>{i.page}</Link> : <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {editor && <SeoEditor id={editor} onClose={() => setEditor(null)} onSaved={() => {}} />}
    </>
  );
}

/* ---------------- rank tracker ---------------- */

function Movement({ now, before }) {
  if (now == null || before == null || now === before) return null;
  const up = now < before;
  return <span className={up ? 'text-good' : 'text-bad'}> {up ? '▲' : '▼'}{Math.abs(before - now)}</span>;
}

function RankTracker() {
  const res = useAsync(seoAdmin.ranks, []);
  const [busy, run] = useRun();
  const [picked, setPicked] = useState([]);
  const [extra, setExtra] = useState('');
  const d = res.data;
  if (res.status === 'loading' && !d) return <p className="muted">Loading…</p>;
  if (res.status === 'error') return <p className="alert alert--error">{res.error}</p>;
  const pos = (r) => (r ? (r.position != null ? `#${r.position}` : 'not in top 100') : '—');
  const toCheck = [...picked, ...extra.split('\n').map((k) => k.trim()).filter(Boolean)].slice(0, 10);

  return (
    <section className="panel">
      <h3 className="report__h">Where nookdoor ranks</h3>
      <p className="small muted">
        Search Console shows Google's own average position for searches that already show the site (free; connect it under Connections). Live checks look up today's Google and Bing results for India through DataForSEO{d.dataforseo ? '' : ' (not connected yet)'}. Site address: <strong>{d.host}</strong>.
      </p>
      <div className="form-grid">
        <label>
          Keywords to check (one per line)
          <textarea className="input" rows={3} value={extra} placeholder="buy property in delhi" onChange={(e) => setExtra(e.target.value)} />
        </label>
        <div>
          <button type="button" className="btn btn--primary" disabled={!toCheck.length || !!busy || !d.dataforseo} onClick={async () => (await run('check', () => seoAdmin.rankCheck({ keywords: toCheck, engines: ['google', 'bing'] }), 'Ranks checked.')) && res.reload()}>
            {busy === 'check' ? 'Checking…' : `Check ${toCheck.length || ''} on Google & Bing`}
          </button>
          {!d.dataforseo && <p className="tiny muted">Add a DataForSEO login under Connections to check live ranks.</p>}
        </div>
      </div>
      {!d.items.length && <p className="muted small">No tracked keywords yet. Add keywords to listings in Keyword research, or connect Search Console.</p>}
      {d.items.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th /><th>Keyword</th><th>Search Console</th><th>Google (live)</th><th>Bing (live)</th><th>Page</th></tr></thead>
            <tbody>
              {d.items.map((r) => (
                <tr key={r.keyword}>
                  <td><input type="checkbox" aria-label={`Select ${r.keyword}`} checked={picked.includes(r.keyword)} onChange={() => setPicked((x) => (x.includes(r.keyword) ? x.filter((y) => y !== r.keyword) : [...x, r.keyword]))} /></td>
                  <td className="small">{r.keyword}</td>
                  <td className="small">{r.gscPosition != null ? `#${Math.round(r.gscPosition * 10) / 10}` : '—'}{r.impressions ? <div className="tiny muted">{r.clicks} clicks · {r.impressions} views</div> : null}</td>
                  <td className="small" title={r.google?.top?.slice(0, 3).map((t) => `#${t.rank} ${t.domain}`).join('\n')}>{pos(r.google)}<Movement now={r.google?.position} before={r.google?.previous} /></td>
                  <td className="small" title={r.bing?.top?.slice(0, 3).map((t) => `#${t.rank} ${t.domain}`).join('\n')}>{pos(r.bing)}<Movement now={r.bing?.position} before={r.bing?.previous} /></td>
                  <td className="tiny">{r.pages.slice(0, 2).map((p) => (p.startsWith('/') ? <div key={p}><Link to={p}>{p}</Link></div> : null))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/* ---------------- connections ---------------- */

function Connections() {
  const res = useAsync(seoAdmin.settings, []);
  const [busy, run] = useRun();
  const [dfs, setDfs] = useState({ login: '', password: '' });
  const [sites, setSites] = useState(null);
  const s = res.data;
  if (res.status === 'loading' && !s) return <p className="muted">Loading…</p>;
  if (res.status === 'error') return <p className="alert alert--error">{res.error}</p>;
  const set = (name) => s.secrets?.[name];

  return (
    <>
      <section className="panel">
        <h3 className="report__h">Google Search Console</h3>
        <p className="small muted">Free. Gives Google's real positions, clicks and indexing for the site. Needs the site live on its domain and verified in Search Console.</p>
        {set('googleRefreshToken')?.set ? (
          <>
            <p className="small">Connected{s.google?.email ? ` as ${s.google.email}` : ''}. Property: <strong>{s.google?.gscSite || 'not chosen'}</strong></p>
            <button type="button" className="btn btn--outline btn--sm" disabled={!!busy} onClick={async () => setSites(await run('sites', () => seoAdmin.googleSites()))}>Choose property</button>
            {sites?.sites?.length > 0 && (
              <select className="select" defaultValue="" onChange={(e) => e.target.value && run('save', () => seoAdmin.saveSettings({ google: { gscSite: e.target.value } }), 'Search Console property saved.').then(res.reload)}>
                <option value="">Pick a property…</option>
                {sites.sites.map((x) => <option key={x.siteUrl} value={x.siteUrl}>{x.siteUrl}</option>)}
              </select>
            )}
          </>
        ) : (
          <button type="button" className="btn btn--primary btn--sm" disabled={!!busy} onClick={async () => { const r = await run('auth', () => seoAdmin.googleAuthUrl()); if (r?.url) window.location.href = r.url; }}>Connect Google</button>
        )}
      </section>

      <section className="panel">
        <h3 className="report__h">DataForSEO</h3>
        <p className="small muted">Paid per request (no monthly fee). Adds search volumes, keyword difficulty, Google Trends and live Google / Bing rank checks. Sign up at dataforseo.com and copy the API login and password from its dashboard.</p>
        <p className="small">Status: {set('dataforseoLogin')?.set ? <strong className="text-good">connected ({set('dataforseoLogin').hint || 'saved'})</strong> : <span className="muted">not connected</span>}</p>
        <div className="form-grid">
          <label>API login<input className="input" autoComplete="off" value={dfs.login} onChange={(e) => setDfs({ ...dfs, login: e.target.value })} /></label>
          <label>API password<input className="input" type="password" autoComplete="new-password" value={dfs.password} onChange={(e) => setDfs({ ...dfs, password: e.target.value })} /></label>
        </div>
        <button type="button" className="btn btn--primary btn--sm" disabled={!dfs.login || !dfs.password || !!busy} onClick={async () => { if (await run('dfs', () => seoAdmin.saveSettings({ keywordProvider: 'dataforseo', secrets: { dataforseoLogin: dfs.login, dataforseoPassword: dfs.password } }), 'DataForSEO saved.')) { setDfs({ login: '', password: '' }); res.reload(); } }}>Save</button>
        {set('dataforseoLogin')?.set && <button type="button" className="btn btn--ghost btn--sm" disabled={!!busy} onClick={() => run('test', () => seoAdmin.testProvider('keywords'), 'DataForSEO works.')}>Test</button>}
      </section>

      <section className="panel">
        <h3 className="report__h">AI assistants</h3>
        <p className="small muted">The visibility checks use the keys in server/.env: GEMINI_API_KEY (Gemini), ANTHROPIC_API_KEY (Claude), OPENAI_API_KEY (ChatGPT). Restart the server after adding one.</p>
      </section>
    </>
  );
}

export default function SeoConsole() {
  const [part, setPart] = useState('ai');
  const C = { ai: AiVisibility, keywords: KeywordResearch, ranks: RankTracker, connect: Connections }[part];
  return (
    <div className="seo-console">
      <div className="seg seg--tabs" role="tablist" aria-label="SEO and AI tools">
        {PARTS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={part === k} className={`seg__btn${part === k ? ' is-active' : ''}`} onClick={() => setPart(k)}>{label}</button>
        ))}
      </div>
      <C />
    </div>
  );
}
