import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { errorMessage, getLocalities, getStats, listProjects, listProperties } from '../api/client.js';
import SearchBox from '../components/SearchBox.jsx';
import { ErrorState, Reveal, Skeleton } from '../components/ui.jsx';
import { useChat } from '../context/ChatContext.jsx';
import { useExplore } from '../hooks/useExplore.js';
import { PROPERTY_TYPES } from '../utils/constants.js';
import { formatArea, formatINR, labelize, propertyId, propertyPath } from '../utils/format.js';
import { typePagePath } from '../utils/landing.js';
import { localityPath } from '../utils/slug.js';
import './home.css';

const TABS = [
  { key: 'buy', label: 'Buy', path: '/buy', title: 'Properties to buy in' },
  { key: 'rent', label: 'Rent', path: '/rent', title: 'Properties for rent in' },
  { key: 'commercial', label: 'Commercial', path: '/commercial', title: 'Commercial spaces in' },
  { key: 'projects', label: 'New projects', path: '/projects', title: 'New projects in' },
  { key: 'plots', label: 'Plots', path: '/buy', type: 'plot', title: 'Plots for sale in' },
];

const TYPE_TILES = [
  { value: 'apartment', label: 'Apartments', icon: '🏢' },
  { value: 'independent-house', label: 'Houses', icon: '🏠' },
  { value: 'villa', label: 'Villas', icon: '🏡' },
  { value: 'builder-floor', label: 'Builder floors', icon: '🏘️' },
  { value: 'plot', label: 'Plots / Land', icon: '📐' },
  { value: 'office', label: 'Offices', icon: '💼' },
  { value: 'retail-shop', label: 'Shops', icon: '🏬' },
  { value: 'commercial', label: 'Commercial', icon: '🏗️' },
];

const toList = (data) => (Array.isArray(data) ? data : data?.items ?? []);
const plus = (n) => (n > 0 ? `${n.toLocaleString('en-IN')}+` : '');

/** Horizontal row of cards with previous/next buttons (swipe on touch screens). */
function Rail({ children, label }) {
  const ref = useRef(null);
  const [edges, setEdges] = useState({ start: true, end: false });
  const update = () => {
    const el = ref.current;
    if (el) setEdges({ start: el.scrollLeft < 8, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 8 });
  };
  useEffect(update, [children]);
  const move = (dir) => ref.current?.scrollBy({ left: dir * ref.current.clientWidth * 0.9, behavior: 'smooth' });
  return (
    <div className="rail">
      {!edges.start && <button type="button" className="rail__btn rail__btn--prev" aria-label={`Previous ${label}`} onClick={() => move(-1)}>‹</button>}
      <div className="rail__track" ref={ref} onScroll={update}>{children}</div>
      {!edges.end && <button type="button" className="rail__btn rail__btn--next" aria-label={`More ${label}`} onClick={() => move(1)}>›</button>}
    </div>
  );
}

function ListingTile({ p }) {
  const href = propertyPath(p);
  const what = [p.bedrooms ? `${p.bedrooms} BHK` : '', labelize(p.propertyType)].filter(Boolean).join(' ');
  return (
    <article className="hl-card">
      <Link to={href} className="hl-card__img" aria-label={p.title}>
        {p.images?.[0] ? <img src={p.images[0]} alt="" loading="lazy" decoding="async" width="320" height="200" /> : <span className="hl-card__ph">No photo</span>}
        <span className="hl-card__deal">{p.listingType === 'rent' ? 'Rent' : 'Sale'}</span>
        {p.hasVirtualTour && <span className="hl-card__tour">360°</span>}
      </Link>
      <div className="hl-card__body">
        <Link to={href} className="hl-card__title">{p.title}</Link>
        <span className="hl-card__meta">{what}{p.areaSqft ? ` · ${formatArea(p.areaSqft)}` : ''}</span>
        <span className="hl-card__meta">{[p.locality, p.city].filter(Boolean).join(', ')}</span>
        <strong className="hl-card__price">{formatINR(p.price, p.listingType)}</strong>
        <Link to={`${href}#contact`} className="btn btn--outline btn--sm hl-card__cta">Contact</Link>
      </div>
    </article>
  );
}

function ProjectTile({ p }) {
  return (
    <Link to={`/projects/${p.slug}`} className="hp-card">
      <span className="hp-card__img" style={p.images?.[0] ? { backgroundImage: `url("${p.images[0]}")` } : undefined} aria-hidden="true" />
      <span className="hp-card__body">
        <strong className="hp-card__name">{p.name}</strong>
        <span className="hp-card__dev">by {p.developerName}</span>
        <span className="hp-card__meta">{p.configurations?.length ? `${p.configurations.join(', ')} Apartments` : labelize(p.status)}</span>
        <span className="hp-card__meta">{p.locality}, {p.city}</span>
        <span className="hp-card__price">{p.priceFrom ? `${formatINR(p.priceFrom)} – ${formatINR(p.priceTo)}` : 'Price on request'}</span>
      </span>
    </Link>
  );
}

const TileSkeletons = ({ n = 4, className, h }) => Array.from({ length: n }, (_, i) => <Skeleton key={i} className={className} w="" h={h} r={12} />);

export default function HomePage() {
  const navigate = useNavigate();
  const { ask } = useChat();
  const [tab, setTab] = useState('buy');
  const [propertyType, setPropertyType] = useState('');
  const [query, setQuery] = useState('');

  const [stats, setStats] = useState(null);
  const explore = useExplore();
  const [localities, setLocalities] = useState([]);
  const [listings, setListings] = useState({ status: 'loading', items: [], error: '' });
  const [projects, setProjects] = useState({ status: 'loading', items: [] });

  useEffect(() => {
    let cancelled = false;
    const set = (fn) => (v) => !cancelled && fn(v);
    getStats().then(set(setStats)).catch(() => {});
    getLocalities().then(set((d) => setLocalities(toList(d).slice(0, 12)))).catch(() => {});
    listProperties({ sort: 'newest', limit: 12 })
      .then(set((d) => setListings({ status: 'ready', items: toList(d), error: '' })))
      .catch(set((err) => setListings({ status: 'error', items: [], error: errorMessage(err) })));
    listProjects({ limit: 6 })
      .then(set((d) => setProjects({ status: 'ready', items: d.items || [] })))
      .catch(set(() => setProjects({ status: 'ready', items: [] })));
    return () => {
      cancelled = true;
    };
  }, []);

  const active = TABS.find((t) => t.key === tab);
  const city = explore?.near?.name || 'India';
  const chips = explore?.localities?.length
    ? explore.localities.map((l) => ({ name: l.name, path: l.path }))
    : localities.slice(0, 6).map((l) => ({ name: l.locality, path: localityPath(l.city, l.locality) }));

  function go(extra = {}) {
    const params = new URLSearchParams();
    const type = active.type || propertyType;
    if (type) params.set('propertyType', type);
    for (const [k, v] of Object.entries(extra)) if (v) params.set(k, v);
    navigate(`${active.path}${params.toString() ? `?${params}` : ''}`);
  }

  function handleSearch(e) {
    e?.preventDefault();
    if (tab === 'projects') return navigate(`/projects${query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ''}`);
    return go({ q: query.trim() });
  }

  const typeOptions = PROPERTY_TYPES.filter((t) => (tab === 'commercial' ? ['commercial', 'office', 'retail-shop'].includes(t.value) : true));

  return (
    <>
      <Helmet>
        <title>nookdoor — Buy, Rent & Verify Property in India with AI Insights</title>
        <meta name="description" content="Search homes, plots, offices and new projects across India. Every listing gets an AI property report with nearby schools, metro, hospitals, price vs comparable listings and RERA status." />
      </Helmet>

      <section className="hh">
        <div className="hh__art" aria-hidden="true" />
        <div className="container hh__inner">
          <h1 className="hh__title">{active.title} {city}</h1>
          <p className="hh__sub">
            {stats?.listings ? <><strong>{plus(stats.listings)}</strong> listings</> : 'Listings'}
            {stats?.verifiedRera ? <> · <strong>{plus(stats.verifiedRera)}</strong> RERA verified</> : ' with RERA status and AI property reports'}
          </p>

          <form className="hh__search" onSubmit={handleSearch} role="search">
            <div className="hh__tabs" role="tablist" aria-label="Search type">
              {TABS.map((t) => (
                <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className={`hh__tab${tab === t.key ? ' is-active' : ''}`} onClick={() => { setTab(t.key); setPropertyType(''); }}>
                  {t.label}
                </button>
              ))}
            </div>
            <div className="hh__fields">
              <div className="hh__query">
                <span className="hh__icon" aria-hidden="true">⌕</span>
                <span className="sr-only">City, locality, PIN code or project</span>
                <SearchBox
                  value={query}
                  onChange={setQuery}
                  placeholder="Search for locality, landmark, project or builder"
                  onPick={(it) => (it.href ? navigate(it.href) : go(it.params))}
                  onSubmit={() => handleSearch()}
                />
              </div>
              {!['projects', 'plots'].includes(tab) && (
                <label className="hh__type">
                  <span className="sr-only">Property type</span>
                  <select className="select" value={propertyType} onChange={(e) => setPropertyType(e.target.value)}>
                    <option value="">All types</option>
                    {typeOptions.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </select>
                </label>
              )}
              <button type="submit" className="btn btn--primary hh__go">Search</button>
            </div>
          </form>

          {chips.length > 0 && (
            <div className="hh__chips">
              <span className="hh__chips-label">📍 Popular localities</span>
              <div className="hh__chips-row">
                {chips.map((c) => <Link key={c.path} to={c.path} className="hh__chip">{c.name} ›</Link>)}
              </div>
            </div>
          )}

          <p className="hh__owner">
            Are you a property owner? <Link to="/post">Sell / Rent for FREE</Link>
          </p>
        </div>
      </section>

      {(projects.status === 'loading' || projects.items.length > 0) && (
        <section className="container section">
          <Reveal className="hsec__head">
            <div>
              <h2 className="hsec__title">High-demand projects to invest now</h2>
              <p className="hsec__sub">New launches and under-construction projects with RERA details</p>
            </div>
            <Link to="/projects" className="hsec__all">See all projects ›</Link>
          </Reveal>
          <div className="hp-grid">
            {projects.status === 'loading' ? <TileSkeletons n={3} className="hp-card" h={132} /> : projects.items.map((p) => <ProjectTile key={p.id || p._id} p={p} />)}
          </div>
        </section>
      )}

      <section className="container section">
        <Reveal className="hsec__head">
          <div>
            <h2 className="hsec__title">Newly-added properties</h2>
            <p className="hsec__sub">Fresh listings to check out</p>
          </div>
          <Link to="/buy" className="hsec__all">See all ›</Link>
        </Reveal>
        {listings.status === 'error' && <ErrorState message={listings.error} />}
        {listings.status === 'ready' && listings.items.length === 0 && <p className="muted">No listings yet. Be the first to <Link to="/post">post a property</Link>.</p>}
        <Rail label="properties">
          {listings.status === 'loading' ? <TileSkeletons n={5} className="hl-card" h={320} /> : listings.items.map((p) => <ListingTile key={String(propertyId(p))} p={p} />)}
        </Rail>
      </section>

      <section className="container section">
        <Reveal className="hsec__head">
          <div>
            <h2 className="hsec__title">Explore by property type</h2>
            <p className="hsec__sub">Flats, houses, plots and commercial spaces</p>
          </div>
        </Reveal>
        <Rail label="property types">
          {TYPE_TILES.map((t) => (
            <Link key={t.value} to={typePagePath(t.value)} className="ht-tile">
              <span className="ht-tile__icon" aria-hidden="true">{t.icon}</span>
              <span className="ht-tile__label">{t.label}</span>
            </Link>
          ))}
        </Rail>
      </section>

      {localities.length > 0 && (
        <section className="container section">
          <Reveal className="hsec__head">
            <div>
              <h2 className="hsec__title">Popular localities</h2>
              <p className="hsec__sub">Prices, nearby facilities and listings by locality</p>
            </div>
          </Reveal>
          <Rail label="localities">
            {localities.map((l) => (
              <Link key={`${l.city}-${l.locality}`} to={localityPath(l.city, l.locality)} className="hloc">
                <span className="hloc__img" style={l.sampleImage ? { backgroundImage: `url("${l.sampleImage}")` } : undefined} aria-hidden="true" />
                <span className="hloc__body">
                  <strong>{l.locality}</strong>
                  <span>{l.city} · {l.count} listings</span>
                </span>
              </Link>
            ))}
          </Rail>
        </section>
      )}

      <section className="container section">
        <h2 className="hsec__title">Have a property to sell?</h2>
        <div className="hsell">
          <span className="hsell__art hsell__art--l" aria-hidden="true">🔑</span>
          <div className="hsell__body">
            <p>List your property &amp; connect with buyers and tenants faster</p>
            <Link to="/post" className="btn btn--outline hsell__btn">Sell your property</Link>
          </div>
          <span className="hsell__art hsell__art--r" aria-hidden="true">🏡</span>
        </div>
      </section>

      <section className="container section">
        <Reveal className="hsec__head">
          <div>
            <h2 className="hsec__title">Research and insights</h2>
            <p className="hsec__sub">Evidence, not hype: check a property before you visit</p>
          </div>
        </Reveal>
        <div className="hin-grid">
          <Link to="/methodology" className="hin">
            <span className="hin__icon" aria-hidden="true">📊</span>
            <strong>Price vs comparables ›</strong>
            <span>Asking price per sq ft against similar listings</span>
          </Link>
          <Link to="/rera" className="hin">
            <span className="hin__icon" aria-hidden="true">🛡️</span>
            <strong>RERA check ›</strong>
            <span>Registration checked against the state authority</span>
          </Link>
          <Link to={localities[0] ? localityPath(localities[0].city, localities[0].locality) : '/buy'} className="hin">
            <span className="hin__icon" aria-hidden="true">🗺️</span>
            <strong>Locality guides ›</strong>
            <span>Schools, hospitals and metro near every listing</span>
          </Link>
          <button type="button" className="hin" onClick={() => ask('What should I check before paying a booking amount?')}>
            <span className="hin__icon" aria-hidden="true">💬</span>
            <strong>Ask nookdoor AI ›</strong>
            <span>Answers from real listings and RERA data</span>
          </button>
        </div>
      </section>

      <section className="hlinks">
        <div className="container">
          <h2 className="hsec__title">Browse top links to search your home</h2>
          <div className="hlinks__grid">
            <div>
              <h3>Property for sale</h3>
              <ul>
                {TYPE_TILES.slice(0, 5).map((t) => <li key={t.value}><Link to={typePagePath(t.value)}>{t.label} for sale</Link></li>)}
              </ul>
            </div>
            <div>
              <h3>Property for rent</h3>
              <ul>
                {TYPE_TILES.filter((t) => t.value !== 'plot').slice(0, 5).map((t) => <li key={t.value}><Link to={typePagePath(t.value, 'rent')}>{t.label} for rent</Link></li>)}
              </ul>
            </div>
            {explore?.cities?.length > 0 && (
              <div>
                <h3>Popular cities</h3>
                <ul>
                  {explore.cities.map((c) => <li key={c.path}><Link to={c.path}>{c.label}</Link></li>)}
                </ul>
              </div>
            )}
          </div>
        </div>
      </section>
    </>
  );
}
