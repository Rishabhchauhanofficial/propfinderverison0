import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useExplore } from '../hooks/useExplore.js';
import { placeLandingPath, typePagePath } from '../utils/landing.js';

/*
 * Header menus: For Buyers, For Tenants, For Sellers, Services, News & Guide.
 * Links follow the visitor's nearest city with listings (useExplore) and fall back to nationwide pages.
 * Desktop: opens on hover or click. Narrow screens: the same menus stack as an accordion in the drawer.
 */
const TYPE_WORDS = { apartment: 'flats', 'independent-house': 'houses', 'builder-floor': 'builder-floors', plot: 'plots', villa: 'villas', commercial: 'commercial-property' };
const TYPES = [
  ['apartment', 'Flats', '🏢'],
  ['independent-house', 'Houses', '🏠'],
  ['builder-floor', 'Builder floors', '🏘️'],
  ['plot', 'Plots', '📐'],
  ['villa', 'Villas', '🏡'],
  ['commercial', 'Commercial properties', '🏬'],
];

function buildMenus(x) {
  const slug = x?.near?.slug;
  const city = x?.near?.name;
  const typeLink = (t, deal) => (slug ? `/${TYPE_WORDS[t]}-for-${deal}-in-${slug}` : typePagePath(t, deal));
  const bhkLink = (n, word, deal) => (slug ? `/${n}-bhk-${word}-for-${deal}-in-${slug}` : `/${word}-for-${deal}?bedrooms=${n}`);
  const areas = (deal) => (x?.localities || []).map((l) => ({ label: l.name, to: l.path.replace(/-for-(sale|rent)-in-/, `-for-${deal}-in-`) }));
  const inCity = city ? ` in ${city}` : '';

  return [
    {
      key: 'buy',
      label: 'For Buyers',
      types: TYPES.map(([t, label, icon]) => ({ label, icon, to: typeLink(t, 'sale') })),
      columns: [
        { title: 'Popular areas', links: areas('sale') },
        { title: 'Search by BHK', links: [[1, 'flats'], [2, 'flats'], [3, 'flats'], [4, 'flats'], [2, 'houses'], [3, 'houses']].map(([n, w]) => ({ label: `${n} BHK ${w === 'flats' ? 'flats' : 'houses'}${inCity}`, to: bhkLink(n, w, 'sale') })) },
        {
          title: 'Popular searches',
          links: [
            { label: 'All properties for sale', to: '/buy' },
            { label: 'Flats by owners', to: '/flats-for-sale?postedBy=owner' },
            { label: 'Under-construction flats', to: '/flats-for-sale?constructionStatus=under-construction' },
            { label: 'Ready to move-in homes', to: '/buy?constructionStatus=ready' },
            { label: 'RERA-verified listings', to: '/buy?reraVerified=1' },
            { label: 'New residential projects', to: '/projects' },
          ],
        },
      ],
    },
    {
      key: 'rent',
      label: 'For Tenants',
      types: TYPES.filter(([t]) => t !== 'plot').map(([t, label, icon]) => ({ label, icon, to: typeLink(t, 'rent') })),
      columns: [
        { title: 'Popular areas', links: areas('rent') },
        { title: 'Search by BHK', links: [[1, 'flats'], [2, 'flats'], [3, 'flats'], [1, 'houses'], [2, 'houses']].map(([n, w]) => ({ label: `${n} BHK ${w}${inCity}`, to: bhkLink(n, w, 'rent') })) },
        {
          title: 'Popular searches',
          links: [
            { label: 'All properties for rent', to: '/rent' },
            { label: 'Flats for rent by owners', to: '/flats-for-rent?postedBy=owner' },
            { label: 'Houses for rent by owners', to: '/houses-for-rent?postedBy=owner' },
            { label: 'Fully furnished flats', to: '/flats-for-rent?furnishing=furnished' },
            { label: 'Semi-furnished flats', to: '/flats-for-rent?furnishing=semi-furnished' },
            { label: 'Unfurnished flats', to: '/flats-for-rent?furnishing=unfurnished' },
          ],
        },
      ],
    },
    {
      key: 'sell',
      label: 'For Sellers',
      small: true,
      columns: [
        {
          title: 'List with nookdoor',
          links: [
            { label: 'Owners', sub: 'Sell or rent easily, free', to: '/post' },
            { label: 'Agents & brokers', sub: 'List and grow your business', to: '/register?role=agent' },
            { label: 'Developers', sub: 'Launch projects with RERA details', to: '/register?role=builder' },
            ...(slug ? [{ label: `Sell property in ${city}`, sub: 'Asking prices and how to sell', to: `/sell-property-in-${slug}` }] : []),
          ],
        },
      ],
    },
    {
      key: 'services',
      label: 'Services',
      small: true,
      columns: [
        { title: 'Home loans', links: [{ label: 'Home loan eligibility', to: '/home-loans' }, { label: 'EMI calculator', to: '/home-loans/emi-calculator' }] },
        { title: 'Tools', links: [{ label: 'Property value calculator', to: '/property-value-calculator' }, { label: 'Rent receipt generator', to: '/rent-receipt-generator' }, { label: 'Compare properties', to: '/compare' }, { label: 'AI property assistant', to: '/assistant' }] },
      ],
    },
    {
      key: 'guide',
      label: 'News & Guide',
      small: true,
      columns: [
        {
          title: 'Property market guide',
          links: [
            { label: 'Buying guide', sub: 'RERA & legal checklist before you pay', to: '/rera' },
            { label: 'How our scores work', sub: 'Prices, nearby places and data sources', to: '/methodology' },
            ...(slug ? [{ label: `${city} overview`, sub: 'Localities, prices and listings', to: placeLandingPath(slug) }] : []),
            { label: 'New projects', sub: 'Launches and under-construction homes', to: '/projects' },
          ],
        },
      ],
    },
  ];
}

export default function NavMenus({ active }) {
  const x = useExplore();
  const menus = buildMenus(x);
  const [open, setOpen] = useState('');
  const timer = useRef(null);
  const ref = useRef(null);
  const location = useLocation();

  useEffect(() => setOpen(''), [location.pathname, location.search]);
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && setOpen('');
    const onDown = (e) => ref.current && !ref.current.contains(e.target) && setOpen('');
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
      clearTimeout(timer.current);
    };
  }, []);

  // Hover only where there is a real pointer; touch and the narrow drawer use clicks.
  const hoverable = () => window.matchMedia('(hover: hover) and (min-width: 1181px)').matches;
  const enter = (key) => {
    if (!hoverable()) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(key), 80);
  };
  const leave = () => {
    if (!hoverable()) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(''), 160);
  };

  return (
    <div className="mnav" ref={ref}>
      {menus.map((m) => (
        <div key={m.key} className={`mnav__item${open === m.key ? ' is-open' : ''}`} onMouseEnter={() => enter(m.key)} onMouseLeave={leave}>
          <button type="button" className={`mnav__trigger${active === m.key ? ' active' : ''}`} aria-expanded={open === m.key} aria-current={active === m.key ? 'page' : undefined} onClick={() => setOpen((o) => (o === m.key ? '' : m.key))}>
            {m.label}
            <span className="mnav__caret" aria-hidden="true" />
          </button>
          {open === m.key && (
            <div className={`mnav__panel${m.small ? ' mnav__panel--small' : ''}`}>
              {m.types && (
                <div className="mnav__types">
                  <span className="mnav__title">Property type</span>
                  {m.types.map((t) => (
                    <Link key={t.label} to={t.to} className="mnav__type"><span aria-hidden="true">{t.icon}</span>{t.label}</Link>
                  ))}
                </div>
              )}
              {m.columns.filter((c) => c.links.length).map((c) => (
                <div key={c.title} className="mnav__col">
                  <span className="mnav__title">{c.title}</span>
                  {c.links.map((l) => (
                    <Link key={l.to + l.label} to={l.to} className={`mnav__link${l.sub ? ' mnav__link--sub' : ''}`}>
                      {l.label}
                      {l.sub && <small>{l.sub}</small>}
                    </Link>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
