import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { errorMessage, getLandingPage, getLocation, getSeoHead, listProperties, saveSearch } from '../api/client.js';
import { useExplore } from '../hooks/useExplore.js';
import FilterSidebar from '../components/FilterSidebar.jsx';
import PropertyCard from '../components/PropertyCard.jsx';
import MapView from '../components/MapView.jsx';
import SearchBox from '../components/SearchBox.jsx';
import { EmptyState, ErrorState, GridSkeleton, SHOW_DEMO_LABELS } from '../components/ui.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useChat } from '../context/ChatContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { SORT_OPTIONS } from '../utils/constants.js';
import { formatINR, labelize, propertyId } from '../utils/format.js';
import { COMMERCIAL_GROUP, placeLandingPath, searchUrl } from '../utils/landing.js';

const PAGE_SIZE = 12;
const FILTER_KEYS = [
  'propertyType', 'minPrice', 'maxPrice', 'bedrooms', 'city', 'locality', 'q', 'pinCode', 'near', 'radiusKm', 'sort', 'minArea', 'maxArea', 'areaType',
  'furnishing', 'constructionStatus', 'possessionBy', 'maxAge', 'reraVerified', 'verified', 'postedBy', 'developer', 'amenities', 'minPpsf', 'maxPpsf',
  'nearMetroKm', 'nearSchoolKm', 'nearHospitalKm', 'excludeDemo', 'project',
];

const PRESETS = {
  buy: { title: 'Properties for sale', listingType: 'sale' },
  rent: { title: 'Properties for rent', listingType: 'rent' },
  commercial: { title: 'Commercial properties', commercial: '1' },
  all: { title: 'Properties' },
};

function parseFilters(sp, preset, defaults = {}) {
  const page = parseInt(sp.get('page') || '1', 10);
  const out = { listingType: sp.get('listingType') === 'rent' ? 'rent' : sp.get('listingType') === 'sale' ? 'sale' : preset.listingType || 'sale' };
  // A location / category page fixes some filters (type, BHK) unless the visitor changes them.
  for (const k of FILTER_KEYS) out[k] = sp.get(k) || defaults[k] || '';
  out.radiusKm = out.radiusKm || '5';
  out.sort = out.sort || (out.q ? 'relevance' : 'newest');
  out.page = page > 0 ? page : 1;
  return out;
}

function pageWindow(page, pages) {
  const keep = [1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages);
  const sorted = [...new Set(keep)].sort((a, b) => a - b);
  const out = [];
  sorted.forEach((n, i) => {
    if (i > 0 && n - sorted[i - 1] > 1) out.push('…');
    out.push(n);
  });
  return out;
}

function Pager({ page, pages, onChange }) {
  if (pages <= 1) return null;
  return (
    <nav className="pager" aria-label="Pagination">
      <button type="button" className="pager__btn" disabled={page <= 1} onClick={() => onChange(page - 1)}>Previous</button>
      {pageWindow(page, pages).map((n, i) =>
        n === '…' ? <span key={`gap-${i}`} className="pager__gap">…</span> : (
          <button key={n} type="button" className={`pager__btn${n === page ? ' is-active' : ''}`} aria-current={n === page ? 'page' : undefined} onClick={() => onChange(n)}>{n}</button>
        )
      )}
      <button type="button" className="pager__btn" disabled={page >= pages} onClick={() => onChange(page + 1)}>Next</button>
    </nav>
  );
}

export default function SearchPage({ mode = 'all', landing = '', typePage = null }) {
  const preset = PRESETS[mode] || PRESETS.all;
  const [searchParams, setSearchParams] = useSearchParams();
  const queryKey = searchParams.toString();
  // Location / category page (/3-bhk-flats-for-sale-in-noida): heading, intro and fixed filters from the server.
  const [landingView, setLandingView] = useState(null);
  const landingParams = landingView?.params;
  // Filters the address itself sets: type and BHK on /3-bhk-flats-for-sale-in-noida, type on /villas-for-sale.
  const defaults = useMemo(() => {
    if (landingParams) {
      const { location, commercial, bedroomsExact, ...rest } = landingParams; // eslint-disable-line no-unused-vars
      return commercial ? { ...rest, propertyType: COMMERCIAL_GROUP.join(',') } : rest;
    }
    return typePage ? { propertyType: typePage.propertyType } : undefined;
  }, [landingParams, typePage]);
  const filters = useMemo(() => parseFilters(new URLSearchParams(queryKey), preset, defaults), [queryKey, preset, defaults]);
  const { user } = useAuth();
  const toast = useToast();
  const { place } = useParams();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [placeInfo, setPlaceInfo] = useState(null);
  // Approximate visitor location (from the network): with no place or filters chosen, nearest first.
  const here = useExplore()?.here;
  const fromKey = here ? `${here.lat},${here.lng}` : '';

  // Buy / rent searches keep SEO-friendly addresses (see searchUrl); a location page once its filters are known.
  const seoUrls = (mode === 'buy' || mode === 'rent') && !place && (!landing || Boolean(landingParams));
  const urlContext = useMemo(() => (landingParams ? { place: landingParams.location, bhk: landingParams.bedrooms || '' } : {}), [landingParams]);
  // The current filters as the address states them: query values plus what the path fixes.
  const pageState = useCallback(() => {
    const sp = new URLSearchParams(queryKey);
    const state = Object.fromEntries(sp);
    for (const [k, v] of Object.entries(defaults || {})) if (v && !sp.has(k)) state[k] = v;
    state.listingType = sp.get('listingType') || preset.listingType || 'sale';
    return state;
  }, [queryKey, defaults, preset]);

  useEffect(() => {
    setPlaceInfo(null);
    if (!place) return undefined;
    let live = true;
    getLocation(place)
      .then((d) => {
        if (!live) return;
        // An alias (/buy/gurgaon) moves to the place's own address (/buy/gurugram).
        if (d.redirect) navigate(`/${mode === 'rent' ? 'rent' : 'buy'}/${d.redirect}${window.location.search}`, { replace: true });
        else setPlaceInfo(d);
      })
      .catch(() => live && setPlaceInfo({ missing: true }));
    return () => {
      live = false;
    };
  }, [place, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setLandingView(null);
    if (!landing) return undefined;
    let live = true;
    getLandingPage(landing)
      .then((d) => {
        if (!live) return;
        if (d.redirect) navigate(d.redirect + window.location.search, { replace: true });
        else setLandingView(d);
      })
      .catch(() => live && setLandingView({ missing: true }));
    return () => {
      live = false;
    };
  }, [landing]); // eslint-disable-line react-hooks/exhaustive-deps

  // Type pages (/villas-for-sale) are indexable only with enough real listings; the server decides.
  const [typeRobots, setTypeRobots] = useState('');
  useEffect(() => {
    setTypeRobots('');
    if (!typePage) return undefined;
    let live = true;
    getSeoHead(typePage.canonicalPath)
      .then((h) => live && setTypeRobots(/name="robots" content="([^"]+)"/.exec(h.tags || '')?.[1] || ''))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [typePage]);

  const [result, setResult] = useState({ status: 'loading', items: [], total: 0, pages: 1, facets: null, error: '' });
  const [reloadKey, setReloadKey] = useState(0);
  const [view, setView] = useState('list');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [nearState, setNearState] = useState({ status: 'idle', error: '' });
  const [quick, setQuick] = useState(filters.q);

  useEffect(() => setQuick(filters.q), [filters.q]);

  useEffect(() => {
    let cancelled = false;
    if (landing && !landingParams) return undefined; // wait for the page's filters
    const f = parseFilters(new URLSearchParams(queryKey), preset, defaults);
    setResult((r) => ({ ...r, status: 'loading', error: '' }));
    const params = { ...f, radiusKm: f.near ? f.radiusKm : '', limit: PAGE_SIZE };
    if (place) params.location = place;
    if (landingParams) {
      params.location = landingParams.location;
      // Exact BHK only while the visitor keeps the page's own BHK.
      if (landingParams.bedroomsExact && params.bedrooms === landingParams.bedrooms) params.bedroomsExact = '1';
    }
    // Nearest to the visitor first: by default on an open search, or when picked from the sort menu.
    const urlSort = new URLSearchParams(queryKey).get('sort');
    const open = !place && !landing && !typePage && !f.city && !f.locality && !f.pinCode && !f.q && !urlSort;
    if (fromKey && !f.near && (urlSort === 'nearest' || open)) {
      params.from = fromKey;
      delete params.sort;
    } else if (urlSort === 'nearest') delete params.sort;
    if (preset.commercial) params.commercial = '1';
    if (mode === 'commercial' && !new URLSearchParams(queryKey).get('listingType')) delete params.listingType;
    listProperties(params)
      .then((data) => !cancelled && setResult({ status: 'ready', items: data.items ?? [], total: data.total ?? 0, pages: data.pages ?? 1, facets: data.facets ?? null, sort: data.sort, error: '' }))
      .catch((err) => !cancelled && setResult((r) => ({ ...r, status: 'error', items: [], error: errorMessage(err) })));
    return () => {
      cancelled = true;
    };
  }, [queryKey, reloadKey, preset, mode, place, fromKey, landing, landingParams, defaults, typePage]);

  const updateParams = useCallback(
    (patch, { keepPage = false } = {}) => {
      // Buy / rent search: the whole filter state decides the address (/villas-for-rent?bedrooms=3).
      if (seoUrls) {
        const state = { ...pageState(), ...patch };
        if (!keepPage) delete state.page;
        navigate(searchUrl(state, urlContext));
        return;
      }
      if (place && 'listingType' in patch) {
        const next = new URLSearchParams(window.location.search);
        next.delete('listingType');
        next.delete('page');
        navigate(`/${patch.listingType === 'rent' ? 'rent' : 'buy'}/${place}${next.toString() ? `?${next}` : ''}`);
        return;
      }
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        Object.entries(patch).forEach(([key, value]) => {
          if (value === '' || value === null || value === undefined) next.delete(key);
          else next.set(key, String(value));
        });
        // Every commercial type ticked on /commercial is the same as none.
        const types = (next.get('propertyType') || '').split(',').filter(Boolean);
        if (mode === 'commercial' && types.length === COMMERCIAL_GROUP.length && COMMERCIAL_GROUP.every((t) => types.includes(t))) next.delete('propertyType');
        if (!keepPage) next.delete('page');
        return next;
      });
    },
    [setSearchParams, seoUrls, pageState, urlContext, place, mode, navigate]
  );

  // Any other spelling of the same search moves to its address: /buy?propertyType=villa → /villas-for-sale,
  // /rent?listingType=sale → /buy, every type ticked → no type filter.
  useEffect(() => {
    if (!seoUrls) return;
    const target = searchUrl(pageState(), urlContext);
    if (target !== pathname + (queryKey ? `?${queryKey}` : '')) navigate(target, { replace: true });
  }, [queryKey, pathname, seoUrls, pageState, urlContext]); // eslint-disable-line react-hooks/exhaustive-deps

  function resetAll() {
    setNearState({ status: 'idle', error: '' });
    if (seoUrls) return navigate(filters.listingType === 'rent' ? '/rent' : '/buy');
    setSearchParams(new URLSearchParams(mode === 'commercial' || place ? {} : { listingType: filters.listingType }));
  }

  function handleNearMe() {
    if (!navigator.geolocation) return setNearState({ status: 'error', error: 'Location is not supported in this browser.' });
    setNearState({ status: 'locating', error: '' });
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setNearState({ status: 'idle', error: '' });
        updateParams({ near: `${pos.coords.latitude.toFixed(5)},${pos.coords.longitude.toFixed(5)}`, radiusKm: '5', sort: '' });
      },
      () => setNearState({ status: 'error', error: 'Location permission was denied or unavailable.' }),
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 }
    );
  }

  async function handleSave() {
    if (!user) {
      toast.show('Sign in to save searches and get notified about new matches.', 'info');
      return;
    }
    const params = Object.fromEntries([...new URLSearchParams(queryKey)].filter(([k]) => !['page', 'sort', 'near', 'radiusKm'].includes(k)));
    if (mode === 'commercial') params.commercial = '1';
    if (!params.listingType && mode !== 'commercial') params.listingType = filters.listingType;
    try {
      await saveSearch({ params });
      toast.show('Search saved. Find it under Saved.', 'success');
    } catch (err) {
      toast.show(errorMessage(err), 'error');
    }
  }

  const isRent = filters.listingType === 'rent';
const placeName = placeInfo?.location
    ? [...(placeInfo.breadcrumb || [])].reverse().filter((c) => ['locality', 'city', 'town', 'state'].includes(c.type)).slice(0, 2).map((c) => c.name).join(', ')
    : '';
  const where = placeName || [filters.locality, filters.city].filter(Boolean).join(', ');
  const heading = typePage ? `${typePage.label} for ${typePage.listingType === 'rent' ? 'rent' : 'sale'}` : mode === 'commercial' ? 'Commercial properties' : isRent ? 'Properties for rent' : 'Properties for sale';
  const title = landingView?.h1 || `${heading}${where ? ` in ${where}` : ''}`;
  const cities = result.facets?.cities ?? [];

  // Tell the assistant what is on screen, so "which of these…" and follow-ups use these results.
  const { setPageContext } = useChat();
  const chatKey = result.status === 'ready' ? `${pathname}|${title}|${result.items.map((p) => propertyId(p)).join(',')}` : '';
  useEffect(() => {
    if (!chatKey) return;
    const crumb = (type) => placeInfo?.breadcrumb?.find((c) => c.type === type)?.name || '';
    setPageContext({
      path: pathname,
      kind: 'search',
      title,
      filters: {
        listingType: filters.listingType,
        city: filters.city || crumb('city'),
        locality: filters.locality || crumb('locality'),
        propertyType: filters.propertyType,
        commercial: mode === 'commercial' ? '1' : '',
        bedrooms: filters.bedrooms,
        minPrice: filters.minPrice,
        maxPrice: filters.maxPrice,
      },
      itemIds: result.items.slice(0, 12).map((p) => propertyId(p)),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatKey]);
  useEffect(() => () => setPageContext(null), [setPageContext]);

  const activeChips = [
    filters.city && { key: 'city', label: `City: ${filters.city}`, clear: { city: '', locality: '' } },
    filters.locality && { key: 'locality', label: filters.locality, clear: { locality: '' } },
    filters.propertyType && { key: 'type', label: filters.propertyType.split(',').map(labelize).join(', '), clear: { propertyType: '' } },
    filters.bedrooms && { key: 'bhk', label: `${filters.bedrooms.split(',').join('/')} BHK`, clear: { bedrooms: '' } },
    (filters.minPrice || filters.maxPrice) && { key: 'price', label: `${filters.minPrice ? formatINR(filters.minPrice) : 'Any'} – ${filters.maxPrice ? formatINR(filters.maxPrice) : 'Any'}`, clear: { minPrice: '', maxPrice: '' } },
    filters.q && { key: 'q', label: `"${filters.q}"`, clear: { q: '' } },
    filters.constructionStatus && { key: 'cs', label: labelize(filters.constructionStatus), clear: { constructionStatus: '' } },
    filters.furnishing && { key: 'furn', label: filters.furnishing.split(',').map(labelize).join(', '), clear: { furnishing: '' } },
    filters.reraVerified && { key: 'rera', label: 'RERA verified', clear: { reraVerified: '' } },
    filters.verified && { key: 'ver', label: 'Checked listings', clear: { verified: '' } },
    filters.postedBy && { key: 'pb', label: `By ${filters.postedBy}`, clear: { postedBy: '' } },
    filters.developer && { key: 'dev', label: filters.developer, clear: { developer: '' } },
    filters.amenities && { key: 'am', label: `${filters.amenities.split(',').length} amenities`, clear: { amenities: '' } },
    (filters.minArea || filters.maxArea) && { key: 'area', label: `${filters.minArea || 0}–${filters.maxArea || '∞'} sq ft`, clear: { minArea: '', maxArea: '' } },
    (filters.minPpsf || filters.maxPpsf) && { key: 'ppsf', label: `₹${filters.minPpsf || 0}–${filters.maxPpsf || '∞'}/sq ft`, clear: { minPpsf: '', maxPpsf: '' } },
    filters.nearMetroKm && { key: 'metro', label: `Metro ≤ ${filters.nearMetroKm} km`, clear: { nearMetroKm: '' } },
    filters.nearSchoolKm && { key: 'school', label: `School ≤ ${filters.nearSchoolKm} km`, clear: { nearSchoolKm: '' } },
    filters.nearHospitalKm && { key: 'hosp', label: `Hospital ≤ ${filters.nearHospitalKm} km`, clear: { nearHospitalKm: '' } },
    SHOW_DEMO_LABELS && filters.excludeDemo && { key: 'demo', label: 'No demo', clear: { excludeDemo: '' } },
    filters.near && { key: 'near', label: `Near you (${filters.radiusKm} km)`, clear: { near: '', radiusKm: '' } },
  ].filter(Boolean);

  if (placeInfo?.missing || landingView?.missing) {
    return (
      <div className="container section">
        <Helmet><title>Place not found | nookdoor</title><meta name="robots" content="noindex" /></Helmet>
        <EmptyState icon="📍" title="We don't know this place yet" action={<Link className="btn btn--primary" to={mode === 'rent' ? '/rent' : '/buy'}>Browse all listings</Link>}>
          Try searching by city or locality instead.
        </EmptyState>
      </div>
    );
  }

  const loading = result.status === 'loading';
  const failed = result.status === 'error';
  const empty = !loading && !failed && result.items.length === 0;

  return (
    <div className="search-page">
      {landingView?.h1 ? (
        <Helmet>
          <title>{filters.page > 1 ? landingView.title.replace(/ \| nookdoor$/, ` – Page ${filters.page} | nookdoor`) : landingView.title}</title>
          <meta name="description" content={landingView.metaDescription} />
          <link rel="canonical" href={filters.page > 1 ? `${landingView.canonical}?page=${filters.page}` : landingView.canonical} />
          <meta name="robots" content={[...searchParams.keys()].some((k) => k !== 'page') ? 'noindex,follow' : landingView.robots} />
          <meta property="og:title" content={landingView.h1} />
          <meta property="og:description" content={landingView.metaDescription} />
          <meta property="og:type" content="website" />
          {landingView.jsonLd && <script type="application/ld+json">{JSON.stringify(landingView.jsonLd)}</script>}
        </Helmet>
      ) : (
        <Helmet>
          <title>{`${title} | nookdoor`}</title>
          <meta name="description" content={`Browse ${result.total} ${title.toLowerCase()} on nookdoor with AI price analysis, RERA status and locality insights.`} />
          {/* /buy/<place> lists the same as the place's own page */}
          {place && placeInfo?.location && <link rel="canonical" href={`${window.location.origin}${placeLandingPath(placeInfo.location.slug, isRent ? 'rent' : 'sale')}`} />}
          {typePage && <link rel="canonical" href={`${window.location.origin}${typePage.canonicalPath}`} />}
          {typePage && ([...searchParams.keys()].some((k) => k !== 'page') ? <meta name="robots" content="noindex,follow" /> : typeRobots && <meta name="robots" content={typeRobots} />)}
        </Helmet>
      )}

      <div className="search-top">
        <div className="container">
          <form className="search-top__form" role="search" onSubmit={(e) => { e.preventDefault(); updateParams({ q: quick.trim() }); }}>
            <SearchBox
              value={quick}
              onChange={setQuick}
              className="input"
              placeholder="Search city, locality, PIN code, project or developer"
              onPick={(it) => {
                if (it.href) window.location.assign(it.href);
                else updateParams({ q: '', city: '', locality: '', pinCode: '', developer: '', ...it.params });
                setQuick('');
              }}
              onSubmit={(v) => updateParams({ q: v.trim() })}
            />
            <button type="submit" className="btn btn--accent">Search</button>
          </form>
        </div>
      </div>

      <div className="container search-layout">
        <FilterSidebar
          filters={filters}
          facets={result.facets}
          onChange={(patch) => updateParams(patch)}
          onReset={resetAll}
          onNearMe={handleNearMe}
          onClearNear={() => { setNearState({ status: 'idle', error: '' }); updateParams({ near: '', radiusKm: '' }); }}
          nearStatus={nearState.status}
          nearError={nearState.error}
          open={sidebarOpen}
          onClose={() => setSidebarOpen(false)}
          mode={mode}
        />

        <section className="results" aria-live="polite">
          <div className="results__head">
            <div>
              {landingView?.breadcrumbs?.length > 1 && (
                <nav className="breadcrumbs" aria-label="Breadcrumb">
                  {landingView.breadcrumbs.slice(0, -1).map((c) => (
                    <span key={c.path}><Link to={c.path}>{c.name}</Link><span aria-hidden="true"> / </span></span>
                  ))}
                </nav>
              )}
              <h1 className="results__title">{title}</h1>
              {landingView?.intro && filters.page === 1 && <p className="results__intro small muted">{landingView.intro}</p>}
              <p className="results__count">{loading && result.items.length === 0 ? 'Searching…' : `${result.total.toLocaleString('en-IN')} properties found`}</p>
              {result.sort === 'nearest' && here && <p className="small muted">Nearest to {here.city || 'your area'} first · approximate, worked out from your network</p>}
            </div>

            <div className="results__controls">
              <button type="button" className="btn btn--outline btn--sm filters-toggle" onClick={() => setSidebarOpen(true)}>
                Filters{activeChips.length ? ` (${activeChips.length})` : ''}
              </button>
              <button type="button" className="btn btn--outline btn--sm" onClick={handleSave}>☆ Save search</button>
              <label className="sr-only" htmlFor="sort-select">Sort results</label>
              <select id="sort-select" className="select select--sm" value={result.sort === 'nearest' ? 'nearest' : filters.sort} onChange={(e) => updateParams({ sort: e.target.value })}>
                {filters.near && <option value="">Nearest first</option>}
                {SORT_OPTIONS.filter((s) => (s.value !== 'relevance' || filters.q) && (s.value !== 'nearest' || here)).map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
              <div className="seg seg--sm" role="group" aria-label="Result view">
                <button type="button" className={`seg__btn${view === 'list' ? ' is-active' : ''}`} aria-pressed={view === 'list'} onClick={() => setView('list')}>List</button>
                <button type="button" className={`seg__btn${view === 'map' ? ' is-active' : ''}`} aria-pressed={view === 'map'} onClick={() => setView('map')}>Map</button>
              </div>
            </div>
          </div>

          {cities.length > 1 && !filters.city && (
            <div className="chip-row chip-row--scroll" aria-label="Filter by city">
              {cities.map((c) => (
                <button key={c.city} type="button" className="chip" onClick={() => updateParams({ city: c.city })}>
                  {c.city} <span className="chip__count">{c.count}</span>
                </button>
              ))}
            </div>
          )}

          {activeChips.length > 0 && (
            <div className="active-chips">
              {activeChips.map((chip) => (
                <button key={chip.key} type="button" className="active-chip" onClick={() => updateParams(chip.clear)}>
                  {chip.label} <span aria-hidden="true">×</span>
                  <span className="sr-only">Remove filter</span>
                </button>
              ))}
              <button type="button" className="link-btn" onClick={resetAll}>Clear all</button>
            </div>
          )}

          {loading && result.items.length === 0 && <GridSkeleton count={6} />}
          {failed && <ErrorState message={result.error} onRetry={() => setReloadKey((k) => k + 1)} />}

          {empty && (
            <EmptyState title="No properties match these filters" action={<><button type="button" className="btn btn--primary" onClick={resetAll}>Reset filters</button><button type="button" className="btn btn--outline" onClick={handleSave}>Save search & get alerts</button></>}>
              Try a higher budget, remove a filter or search a nearby locality.
            </EmptyState>
          )}

          {view === 'map' ? (
            result.items.length > 0 && (
              <>
                <MapView properties={result.items} height={600} />
                <p className="muted small">The map shows listings on this page of results.</p>
              </>
            )
          ) : (
            result.items.length > 0 && (
              <div className={`results-grid${loading ? ' is-stale' : ''}`}>
                {result.items.map((p) => <PropertyCard key={propertyId(p)} property={p} />)}
              </div>
            )
          )}

          <Pager page={filters.page} pages={result.pages} onChange={(n) => { updateParams({ page: n }, { keepPage: true }); window.scrollTo({ top: 0, behavior: 'smooth' }); }} />

          {mode === 'buy' && (
            <p className="small muted" style={{ marginTop: 16 }}>Looking for new launches? See <Link to="/projects">new projects</Link> with RERA details.</p>
          )}
        </section>
      </div>
    </div>
  );
}
