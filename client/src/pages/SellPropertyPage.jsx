import { Link, Navigate } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { getSellPage } from '../api/client.js';
import { useAsync } from '../hooks/useUi.js';
import { ErrorState } from '../components/ui.jsx';
import NotFoundPage from './NotFoundPage.jsx';
import '../components/tools/tools.css';

/** /sell-property-in-<place>: how to sell on nookdoor there, with the place's asking prices. */
export default function SellPropertyPage({ slug }) {
  const res = useAsync(() => getSellPage(slug), [slug]);
  if (res.httpStatus === 404) return <NotFoundPage />;
  if (res.status === 'error') return <div className="container section"><ErrorState message="This page could not be loaded." onRetry={res.reload} /></div>;
  const v = res.data;
  if (!v) return <div className="container section"><p className="muted">Loading…</p></div>;
  if (v.redirect) return <Navigate to={v.redirect} replace />;
  const s = v.stats;

  return (
    <>
      <Helmet>
        <title>{v.title}</title>
        <meta name="description" content={v.description} />
        <meta name="robots" content={v.indexable ? 'index,follow' : 'noindex,follow'} />
        <link rel="canonical" href={`${window.location.origin}${v.path}`} />
        <script type="application/ld+json">{JSON.stringify(v.jsonLd)}</script>
      </Helmet>
      <section className="tool-hero">
        <div className="container">
          <nav className="crumbs" aria-label="Breadcrumb">
            {v.crumbs.map((c, i) => (
              <span key={c.path}>{i > 0 && ' › '}{i < v.crumbs.length - 1 ? <Link to={c.path}>{c.name}</Link> : c.name}</span>
            ))}
          </nav>
          <h1>{v.h1}</h1>
          <p>Post your flat, house, plot or shop free and reach buyers searching in {v.label}.</p>
          <p><Link className="btn btn--accent btn--lg" to="/post">Post property free</Link></p>
        </div>
      </section>

      <div className="container tool-main">
        <section className="tool-card">
          <h2>{v.label} on nookdoor today</h2>
          <div className="tool-grid">
            <div className="tool-tile"><strong className="result-big">{s.sale}</strong><span>properties for sale</span></div>
            <div className="tool-tile"><strong className="result-big">{s.rent}</strong><span>properties for rent</span></div>
            <div className="tool-tile">
              <strong className="result-big">{s.medianPpsf ? `₹${s.medianPpsf.toLocaleString('en-IN')}` : '—'}</strong>
              <span>{s.medianPpsf ? `median asking price per sq ft (${s.sampleSize} listings)` : 'too few listings for a typical price yet'}</span>
            </div>
          </div>
          <p className="tiny muted">Asking prices set by owners and agents, not registered sale prices.</p>
        </section>

        <section className="tool-card">
          <h2>How to sell in {v.label}</h2>
          <ol className="steps">
            <li><strong>Create a free account</strong>Sign up as an owner, agent or builder.</li>
            <li><strong>Post the property</strong>Choose Sell, then add the price, built-up and carpet area, exact location, photos and documents. A 360° tour helps buyers shortlist you.</li>
            <li><strong>Price it right</strong>Compare with similar homes using the <Link to="/property-value-calculator">property value calculator</Link>.</li>
            <li><strong>Answer buyers</strong>Enquiries and site-visit requests arrive in your dashboard as leads, so your number stays private.</li>
          </ol>
        </section>

        <section className="tool-card">
          <h2>Questions sellers ask</h2>
          <div className="qa">
            {v.faq.map((f) => (
              <details key={f.q}>
                <summary>{f.q}</summary>
                <p>{f.a}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="tool-card">
          <h2>More for {v.label}</h2>
          <ul>
            {v.links.map((l) => <li key={l.href}><Link to={l.href}>{l.label}</Link></li>)}
          </ul>
        </section>
      </div>
    </>
  );
}
