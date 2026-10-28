import { Link } from 'react-router-dom';
import { useExplore } from '../hooks/useExplore.js';

/** One column of links that follow the listings (see server/src/services/exploreService.js). */
function LinkColumn({ heading, items, inline = false }) {
  if (!items?.length) return null;
  return (
    <div>
      <h4 className="footer__heading">{heading}</h4>
      <ul className={`footer__list${inline ? ' footer__list--inline' : ''}`}>
        {items.map((it) => (
          <li key={it.path}>
            <Link to={it.path} title={it.count ? `${it.count} listing${it.count === 1 ? '' : 's'}` : undefined}>{it.label}</Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/*
 * Places, localities, projects and fresh listings near the visitor's approximate location
 * (from the network, no permission prompt). Only places that have listings appear, so a new
 * listing in Agra adds Agra here.
 */
function NearbyLinks() {
  const x = useExplore();
  if (!x || (!x.cities?.length && !x.fresh?.length)) return null;
  const near = x.near?.name;
  return (
    <div className="container footer__nearby">
      <LinkColumn heading={near ? `Property near ${near}` : 'Property by city'} items={x.cities} />
      <LinkColumn heading={near ? `Popular localities near ${near}` : 'Popular localities'} items={x.localities} />
      <LinkColumn heading="New projects" items={x.projects} />
      <LinkColumn heading="Fresh listings" items={x.fresh} />
    </div>
  );
}

export default function Footer() {
  const year = new Date().getFullYear();

  return (
    <footer className="footer">
      <div className="container footer__grid footer__grid--3">
        <div>
          <div className="brand brand--light">
            <span className="brand__mark" aria-hidden="true">PF</span>
            <span className="brand__name">PropFinder</span>
          </div>
          <p className="footer__blurb">
            Property search with the evidence attached: nearby facilities, price vs comparable listings, RERA status and moderated reviews.
          </p>
        </div>

        <div>
          <h4 className="footer__heading">Explore</h4>
          <ul className="footer__list">
            <li><Link to="/buy">Buy</Link></li>
            <li><Link to="/rent">Rent</Link></li>
            <li><Link to="/commercial">Commercial</Link></li>
            <li><Link to="/projects">New projects</Link></li>
            <li><Link to="/assistant">AI assistant</Link></li>
          </ul>
        </div>

        <div>
          <h4 className="footer__heading">Trust & help</h4>
          <ul className="footer__list">
            <li><Link to="/methodology">How scores work</Link></li>
            <li><Link to="/rera">RERA & legal checklist</Link></li>
            <li><Link to="/post">Post property free</Link></li>
            <li><Link to="/contact">Contact & support</Link></li>
          </ul>
        </div>

      </div>

      <NearbyLinks />

      <div className="container footer__bottom">
        <span>© {year} PropFinder.</span>
        <span className="footer__legal">
          AI scores are estimates, not legal, financial or investment advice. Map data © OpenStreetMap contributors.
        </span>
      </div>
    </footer>
  );
}
