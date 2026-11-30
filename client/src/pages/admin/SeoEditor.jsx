import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { errorMessage, seoAdmin } from '../../api/client.js';
import { useToast } from '../../context/ToastContext.jsx';
import { Modal } from '../../components/ui.jsx';
import { formatDate, labelize } from '../../utils/format.js';

export function Score({ value }) {
  if (value === null || value === undefined) return <span className="seo-score badge--muted">—</span>;
  return <span className={`seo-score seo-score--${value >= 80 ? 'good' : value >= 60 ? 'warn' : 'bad'}`}>{value}</span>;
}

/** Google result preview. Titles are cut near 60 characters and descriptions near 160, as Google usually does. */
export function SerpPreview({ url, title, description }) {
  const t = title.length > 60 ? `${title.slice(0, 58).trimEnd()}…` : title;
  const d = description.length > 160 ? `${description.slice(0, 157).trimEnd()}…` : description;
  let crumb = url;
  try {
    const u = new URL(url);
    crumb = `${u.host} › ${u.pathname.split('/').filter(Boolean).join(' › ')}`;
  } catch {
    /* relative URL */
  }
  return (
    <div className="serp" aria-label="Google search result preview">
      <div className="serp__url">{crumb}</div>
      <div className="serp__title">{t || 'No title'}</div>
      <div className="serp__desc">{d || 'No meta description'}</div>
    </div>
  );
}

const Count = ({ value, max }) => <span className={`seo-count${value.length > max ? ' is-over' : ''}`}>{value.length}/{max}</span>;
const Locked = ({ on }) => (on ? <span className="seo-locked" title="Edited by an admin: automatic regeneration keeps it">locked</span> : null);
const list = (s) => s.split(/\n|,/).map((x) => x.trim()).filter(Boolean);

const SECTIONS = [['content', 'Content'], ['keywords', 'Keywords'], ['preview', 'Preview & schema'], ['issues', 'Issues'], ['history', 'History']];

export default function SeoEditor({ id, onClose, onSaved }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const [tab, setTab] = useState('content');
  const [busy, setBusy] = useState('');
  const [kw, setKw] = useState({ keyword: '', type: 'secondary' });

  const load = () =>
    seoAdmin
      .page(id)
      .then((d) => {
        setData(d);
        const m = d.meta;
        setForm({
          title: m.title || '',
          metaDescription: m.metaDescription || '',
          h1: m.h1 || '',
          description: m.description || '',
          intro: m.intro || '',
          canonical: m.canonical || '',
          robots: m.robots || 'index,follow',
          headings: (m.headings || []).map((h) => `${h.level === 3 ? '### ' : '## '}${h.text}`).join('\n'),
          faq: (m.faq || []).map((f) => `${f.q}\n${f.a}`).join('\n\n'),
          images: m.images || [],
          ogTitle: m.og?.title || '',
          ogDescription: m.og?.description || '',
          primary: m.keywords?.primary || '',
          secondary: (m.keywords?.secondary || []).join(', '),
          longTail: (m.keywords?.longTail || []).join(', '),
        });
      })
      .catch((err) => toast.show(errorMessage(err), 'error'));
  useEffect(() => {
    if (id) load();
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (label, fn, ok) => {
    setBusy(label);
    try {
      const r = await fn();
      if (ok) toast.show(typeof ok === 'function' ? ok(r) : ok, 'success');
      await load();
      onSaved?.();
      return r;
    } catch (err) {
      toast.show(errorMessage(err), 'error');
      return null;
    } finally {
      setBusy('');
    }
  };

  const save = (draft = false) => {
    const m = data.meta;
    const body = { draft };
    const put = (k, v, cur) => {
      if (JSON.stringify(v) !== JSON.stringify(cur)) body[k] = v;
    };
    put('title', form.title, m.title || '');
    put('metaDescription', form.metaDescription, m.metaDescription || '');
    put('h1', form.h1, m.h1 || '');
    put('description', form.description, m.description || '');
    put('intro', form.intro, m.intro || '');
    put('canonical', form.canonical, m.canonical || '');
    put('robots', form.robots, m.robots || 'index,follow');
    const headings = form.headings.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => ({ level: l.startsWith('###') ? 3 : 2, text: l.replace(/^#+\s*/, '') }));
    put('headings', headings, (m.headings || []).map(({ level, text }) => ({ level, text })));
    const faq = form.faq.split(/\n\s*\n/).map((b) => b.trim().split('\n')).filter((x) => x.length >= 2).map(([q, ...a]) => ({ q: q.trim(), a: a.join(' ').trim() }));
    put('faq', faq, (m.faq || []).map(({ q, a }) => ({ q, a })));
    put('images', form.images, m.images || []);
    if (form.ogTitle !== (m.og?.title || '') || form.ogDescription !== (m.og?.description || '')) body.og = { title: form.ogTitle, description: form.ogDescription };
    const keywords = { primary: form.primary, secondary: list(form.secondary), longTail: list(form.longTail), location: m.keywords?.location || [] };
    put('keywords', keywords, { primary: m.keywords?.primary || '', secondary: m.keywords?.secondary || [], longTail: m.keywords?.longTail || [], location: m.keywords?.location || [] });
    return run('save', () => seoAdmin.savePage(id, body), (r) => (r.changed.length ? `Saved: ${r.changed.join(', ')}. These fields are now locked against automatic regeneration.` : 'Nothing changed.'));
  };

  const m = data?.meta;
  const locked = new Set(m?.locked || []);
  const url = m ? `${data.site}${m.path}` : '';
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  return (
    <Modal
      open={Boolean(id)}
      size="lg"
      title={m ? `SEO: ${m.path}` : 'SEO'}
      onClose={onClose}
      footer={
        m && (
          <>
            <button type="button" className="btn btn--ghost" disabled={Boolean(busy)} onClick={() => run('gen', () => seoAdmin.generate(id), (r) => `Generated${r.changed.length ? `: ${r.changed.join(', ')}` : ' (no changes)'}${r.rejected?.length ? ` · AI fields rejected: ${r.rejected.map((x) => x.field).join(', ')}` : ''}`)}>
              {busy === 'gen' ? 'Generating…' : 'Regenerate (keep edits)'}
            </button>
            <button type="button" className="btn btn--ghost" disabled={Boolean(busy)} onClick={() => window.confirm('Regenerate everything and discard admin edits on this page?') && run('force', () => seoAdmin.generate(id, { force: true }), 'Regenerated; admin edits were replaced.')}>Regenerate all</button>
            <button type="button" className="btn btn--outline" disabled={Boolean(busy)} onClick={() => save(true)}>Save as draft</button>
            <button type="button" className="btn btn--primary" disabled={Boolean(busy)} onClick={() => save(false)}>{busy === 'save' ? 'Saving…' : 'Save & publish'}</button>
          </>
        )
      }
    >
      {!m || !form ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          <p className="small">
            <Link to={m.path} target="_blank" rel="noopener">{url}</Link> · <Score value={m.score} /> · {labelize(m.status)} · {m.indexable ? 'indexable' : `noindex (${m.noindexReason})`} · index status: {labelize(m.index?.status || 'unknown')}
            {m.generatedAt && <> · generated {formatDate(m.generatedAt)} ({m.source}{m.provider ? `, ${m.provider}` : ''})</>}
          </p>
          <div className="seo-nav" role="tablist">
            {SECTIONS.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={`chip${tab === k ? ' is-active' : ''}`} onClick={() => setTab(k)}>{l}{k === 'issues' && data.issues.length ? ` (${data.issues.length})` : ''}</button>)}
          </div>

          {tab === 'content' && (
            <div className="form-grid">
              <label className="form-field form-field--full"><span className="form-field__label">SEO title <Count value={form.title} max={60} /><Locked on={locked.has('title')} /></span><input className="input" value={form.title} onChange={set('title')} /></label>
              <label className="form-field form-field--full"><span className="form-field__label">Meta description <Count value={form.metaDescription} max={160} /><Locked on={locked.has('metaDescription')} /></span><textarea className="textarea" rows={3} value={form.metaDescription} onChange={set('metaDescription')} /></label>
              <label className="form-field form-field--full"><span className="form-field__label">H1 heading<Locked on={locked.has('h1')} /></span><input className="input" value={form.h1} onChange={set('h1')} /></label>
              {m.kind === 'landing' ? (
                <label className="form-field form-field--full"><span className="form-field__label">Introduction (shown under the H1)<Locked on={locked.has('intro')} /></span><textarea className="textarea" rows={5} value={form.intro} onChange={set('intro')} /></label>
              ) : (
                <>
                  <label className="form-field form-field--full"><span className="form-field__label">SEO description (not shown on the listing; the lister's own text stays)<Locked on={locked.has('description')} /></span><textarea className="textarea" rows={6} value={form.description} onChange={set('description')} /></label>
                  <label className="form-field form-field--full"><span className="form-field__label">FAQ (shown on the listing; question line, answer line, blank line between)<Locked on={locked.has('faq')} /></span><textarea className="textarea" rows={6} value={form.faq} onChange={set('faq')} /></label>
                </>
              )}
              <label className="form-field form-field--full"><span className="form-field__label">Heading outline (## H2, ### H3)<Locked on={locked.has('headings')} /></span><textarea className="textarea" rows={4} value={form.headings} onChange={set('headings')} /></label>
              <label className="form-field"><span className="form-field__label">Open Graph title<Locked on={locked.has('og')} /></span><input className="input" value={form.ogTitle} onChange={set('ogTitle')} /></label>
              <label className="form-field"><span className="form-field__label">Open Graph description</span><input className="input" value={form.ogDescription} onChange={set('ogDescription')} /></label>
              <label className="form-field"><span className="form-field__label">Canonical URL<Locked on={locked.has('canonical')} /></span><input className="input" value={form.canonical} onChange={set('canonical')} /></label>
              <label className="form-field"><span className="form-field__label">Robots<Locked on={locked.has('robots')} /></span>
                <select className="select" value={form.robots} onChange={set('robots')}>{['index,follow', 'noindex,follow', 'noindex,nofollow'].map((r) => <option key={r}>{r}</option>)}</select>
              </label>
              {form.images.length > 0 && (
                <div className="form-field form-field--full">
                  <span className="form-field__label">Image alt text<Locked on={locked.has('images')} /></span>
                  {form.images.map((img, i) => (
                    <div key={img.url} className="toolbar" style={{ marginBottom: 6 }}>
                      <img src={img.url} alt="" width={56} height={40} style={{ objectFit: 'cover', borderRadius: 6 }} />
                      <input className="input" value={img.alt} aria-label={`Alt text for photo ${i + 1}`} onChange={(e) => setForm({ ...form, images: form.images.map((x, j) => (j === i ? { ...x, alt: e.target.value } : x)) })} />
                    </div>
                  ))}
                </div>
              )}
              {m.kind === 'property' && m.slug && !m.path.endsWith(`/${m.slug}`) && (
                <div className="form-field form-field--full">
                  <span className="form-field__label">Suggested address</span>
                  <p className="small">…/{m.slug}-{m.path.split('-').pop()} <button type="button" className="btn btn--outline btn--sm" disabled={Boolean(busy)} onClick={() => window.confirm('Change this listing’s address? The old address will permanently redirect (301) to the new one.') && run('slug', () => seoAdmin.applySlug(id), (r) => `Moved to ${r.to}; ${r.from} now redirects.`)}>Use this address</button></p>
                </div>
              )}
            </div>
          )}

          {tab === 'keywords' && (
            <>
              <div className="form-grid">
                <label className="form-field form-field--full"><span className="form-field__label">Primary keyword<Locked on={locked.has('keywords')} /></span><input className="input" value={form.primary} onChange={set('primary')} /></label>
                <label className="form-field"><span className="form-field__label">Secondary (comma separated)</span><textarea className="textarea" rows={3} value={form.secondary} onChange={set('secondary')} /></label>
                <label className="form-field"><span className="form-field__label">Long-tail (comma separated)</span><textarea className="textarea" rows={3} value={form.longTail} onChange={set('longTail')} /></label>
              </div>
              <div className="toolbar">
                <button type="button" className="btn btn--outline btn--sm" disabled={Boolean(busy)} onClick={() => run('kw', () => seoAdmin.research(id), 'Keywords researched.')}>{busy === 'kw' ? 'Researching…' : 'Regenerate keywords'}</button>
                <button type="button" className="btn btn--ghost btn--sm" disabled={Boolean(busy)} onClick={() => run('kw', () => seoAdmin.research(id, { refreshMetrics: true }), 'Keywords and metrics refreshed.')}>Refresh metrics</button>
                <input className="input" placeholder="Add a target keyword" value={kw.keyword} onChange={(e) => setKw({ ...kw, keyword: e.target.value })} />
                <select className="select select--sm" value={kw.type} onChange={(e) => setKw({ ...kw, type: e.target.value })}>{['primary', 'secondary', 'long-tail', 'location'].map((t) => <option key={t} value={t}>{labelize(t)}</option>)}</select>
                <button type="button" className="btn btn--primary btn--sm" disabled={!kw.keyword.trim() || Boolean(busy)} onClick={() => run('add', () => seoAdmin.addKeyword({ pageId: id, ...kw }), 'Keyword added.').then(() => setKw({ keyword: '', type: 'secondary' }))}>Add</button>
              </div>
              <KeywordTable rows={data.keywords} onChange={load} />
              {data.research[0] && <p className="tiny muted">Last research {formatDate(data.research[0].createdAt)}: {data.research[0].candidates} candidates, metrics from {data.research[0].provider === 'none' ? 'no provider' : data.research[0].provider} ({data.research[0].metricsReturned} returned){data.research[0].error ? ` · ${data.research[0].error}` : ''}.</p>}
            </>
          )}

          {tab === 'preview' && (
            <>
              <h3 className="small">Google result (approximate)</h3>
              <SerpPreview url={url} title={form.title} description={form.metaDescription} />
              <h3 className="small" style={{ marginTop: 16 }}>Structured data (JSON-LD, built from the listing facts)</h3>
              <p className="tiny muted">Test it with Google’s Rich Results Test after publishing. FAQ markup is valid but Google only shows FAQ rich results for some government and health sites.</p>
              <pre className="code-block" style={{ maxHeight: 320, overflow: 'auto', fontSize: 12 }}>{JSON.stringify(m.jsonLd, null, 2)}</pre>
              {m.internalLinks?.length > 0 && (
                <>
                  <h3 className="small">Internal links</h3>
                  <ul className="small">{m.internalLinks.map((l) => <li key={l.path}><Link to={l.path}>{l.anchor}</Link> <span className="tiny muted">({l.reason})</span></li>)}</ul>
                </>
              )}
            </>
          )}

          {tab === 'issues' && (
            <>
              <div className="toolbar">
                <button type="button" className="btn btn--outline btn--sm" disabled={Boolean(busy)} onClick={() => run('an', () => seoAdmin.analyze(id), 'Re-analysed.')}>{busy === 'an' ? 'Analysing…' : 'Re-analyse'}</button>
                {m.status !== 'published' && <button type="button" className="btn btn--primary btn--sm" disabled={Boolean(busy)} onClick={() => run('ap', () => seoAdmin.approve(id), 'Approved and published.')}>Approve & publish</button>}
                <button type="button" className="btn btn--ghost btn--sm" disabled={Boolean(busy)} onClick={() => run('in', () => seoAdmin.inspect(id), (r) => `Google: ${r.inspection.verdict || 'checked'} – ${r.inspection.coverageState || ''}`)}>Check indexing (Search Console)</button>
              </div>
              {m.issues.length === 0 && data.issues.length === 0 ? <p className="small">No issues found.</p> : (
                <ul className="small">
                  {[...m.issues, ...data.issues.filter((i) => !m.issues.some((x) => x.code === i.code))].map((i) => (
                    <li key={`${i.code}${i.detail || ''}${i.message}`}><span className={`badge badge--sm badge--${i.severity === 'error' ? 'bad' : i.severity === 'warning' ? 'warn' : 'muted'}`}>{i.severity}</span> {i.message}{i.fix && <div className="tiny muted">{i.fix}</div>}</li>
                  ))}
                </ul>
              )}
              {data.recommendations.length > 0 && <h3 className="small">Recommendations</h3>}
              {data.recommendations.map((r) => <Recommendation key={r._id} rec={r} onDone={load} />)}
              {data.inspections.length > 0 && (
                <>
                  <h3 className="small">URL Inspection history</h3>
                  <ul className="tiny">{data.inspections.map((x) => <li key={x._id}>{formatDate(x.createdAt)}: {x.error || `${x.verdict} · ${x.coverageState}${x.googleCanonical && x.googleCanonical !== x.userCanonical ? ` · Google chose ${x.googleCanonical}` : ''}`}</li>)}</ul>
                </>
              )}
            </>
          )}

          {tab === 'history' && (
            <ul className="small">
              {data.history.map((h) => (
                <li key={h._id}>{formatDate(h.createdAt)} · {h.engine}{h.provider ? ` (${h.provider})` : ''}{h.by ? ` by ${h.by.name}` : ''} · {h.reason} · changed {h.changed.join(', ') || 'nothing'}{h.rejected?.length ? ` · AI rejected: ${h.rejected.map((r) => `${r.field} (${r.why})`).join('; ')}` : ''}</li>
              ))}
              {!data.history.length && <li>No changes yet.</li>}
            </ul>
          )}
        </>
      )}
    </Modal>
  );
}

const metricCell = (m, k) => (m && m[k] !== null && m[k] !== undefined ? (typeof m[k] === 'number' ? m[k].toLocaleString('en-IN') : m[k]) : '—');

export function KeywordTable({ rows, onChange, showPage = false }) {
  const toast = useToast();
  const act = async (fn, ok) => {
    try {
      await fn();
      if (ok) toast.show(ok, 'success');
      onChange?.();
    } catch (err) {
      toast.show(errorMessage(err), 'error');
    }
  };
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>Keyword</th>{showPage && <th>Page</th>}<th>Type</th><th>Intent</th><th>Volume</th><th>Difficulty</th><th>Competition</th><th>Position</th><th>Source</th><th /></tr></thead>
        <tbody>
          {rows.map((k) => (
            <tr key={k._id}>
              <td className="seo-cell">{k.keyword}{k.targeted && <span className="badge badge--good badge--sm" style={{ marginLeft: 6 }}>target</span>}</td>
              {showPage && <td className="seo-cell small"><Link to={k.path}>{k.path}</Link></td>}
              <td className="small">{labelize(k.type)}</td>
              <td className="small">{labelize(k.intent)}</td>
              <td className="small">{metricCell(k.metrics, 'volume')}</td>
              <td className="small">{metricCell(k.metrics, 'difficulty')}</td>
              <td className="small">{metricCell(k.metrics, 'competition')}</td>
              <td className="small" title={k.impressions ? `${k.impressions} impressions, ${k.clicks} clicks (Search Console)` : 'No Search Console data'}>{k.position ? k.position.toFixed(1) : '—'}</td>
              <td className="tiny muted">{k.origin}{k.metrics ? ` · ${k.metrics.source}, ${formatDate(k.metrics.fetchedAt)}` : ''}</td>
              <td className="nowrap">
                <button type="button" className="link-btn tiny" onClick={() => act(() => seoAdmin.updateKeyword(k._id, { targeted: !k.targeted }), k.targeted ? 'Untargeted.' : 'Marked as target.')}>{k.targeted ? 'Untarget' : 'Target'}</button>{' '}
                {k.type !== 'primary' && <button type="button" className="link-btn tiny" onClick={() => act(() => seoAdmin.updateKeyword(k._id, { type: 'primary', targeted: true }), 'Set as primary target.')}>Make primary</button>}{' '}
                <button type="button" className="link-btn tiny" onClick={() => act(() => seoAdmin.removeKeyword(k._id), 'Removed.')}>Remove</button>
              </td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={showPage ? 10 : 9} className="muted">No keywords yet.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

export function Recommendation({ rec, onDone }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const s = rec.suggestion;
  const act = async (fn, ok) => {
    setBusy(true);
    try {
      await fn();
      toast.show(ok, 'success');
      onDone?.();
    } catch (err) {
      toast.show(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="panel" style={{ padding: 12, marginBottom: 8 }}>
      <div className="small"><span className={`badge badge--sm badge--${rec.severity === 'high' ? 'bad' : rec.severity === 'medium' ? 'warn' : 'muted'}`}>{rec.severity}</span> {rec.source === 'ai' && <span className="badge badge--sm badge--muted">AI</span>} {rec.message}</div>
      {rec.path && <div className="tiny muted"><Link to={rec.path}>{rec.path}</Link></div>}
      {s?.field === 'snippet' && <div className="tiny">Title → “{s.value.title}”<br />Description → “{s.value.metaDescription}”</div>}
      {s?.field && s.field !== 'snippet' && <div className="tiny">{labelize(s.field)} → “{String(s.value)}”</div>}
      {s?.action === 'regenerate' && <div className="tiny">Regenerates: {s.fields.join(', ')}</div>}
      <div className="toolbar" style={{ margin: '8px 0 0' }}>
        {s && <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={() => act(() => seoAdmin.applyRecommendation(rec._id), 'Applied.')}>Apply</button>}
        <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => act(() => seoAdmin.dismissRecommendation(rec._id), 'Dismissed.')}>Dismiss</button>
      </div>
    </div>
  );
}
