import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import NavMenus from './NavMenus.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { getNotifications, markNotificationsRead } from '../api/client.js';
import { formatDate, labelize } from '../utils/format.js';
import { LISTER_ROLES } from '../utils/constants.js';
import Logo from './Logo.jsx';

function Notifications() {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState({ items: [], unread: 0 });
  const ref = useRef(null);
  const location = useLocation();

  const load = () => getNotifications().then(setData).catch(() => {});
  useEffect(() => {
    load();
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => setOpen(false), [location.pathname]);
  useEffect(() => {
    const onDown = (e) => ref.current && !ref.current.contains(e.target) && setOpen(false);
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  async function toggle() {
    const next = !open;
    setOpen(next);
    if (next && data.unread) {
      await markNotificationsRead().catch(() => {});
      setData((d) => ({ ...d, unread: 0 }));
    }
  }

  return (
    <div className="notif" ref={ref}>
      <button type="button" className="icon-btn icon-btn--nav" aria-label={`Notifications${data.unread ? `, ${data.unread} unread` : ''}`} aria-expanded={open} onClick={toggle}>
        🔔{data.unread > 0 && <span className="notif__dot">{data.unread > 9 ? '9+' : data.unread}</span>}
      </button>
      {open && (
        <div className="notif__panel" role="menu">
          <strong className="notif__title">Notifications</strong>
          {data.items.length === 0 && <p className="muted small">You're all caught up.</p>}
          <ul>
            {data.items.slice(0, 12).map((n) => (
              <li key={n._id} className={n.read ? '' : 'is-unread'}>
                {n.link ? <Link to={n.link}>{n.title}</Link> : <span>{n.title}</span>}
                {n.body && <p className="small muted">{n.body}</p>}
                <span className="tiny muted">{formatDate(n.createdAt)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export default function Navbar() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [menuOpen, setMenuOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const userMenuRef = useRef(null);

  useEffect(() => {
    setMenuOpen(false);
    setUserOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    function onPointerDown(e) {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target)) setUserOpen(false);
    }
    const onScroll = () => setScrolled(window.scrollY > 8);
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  async function handleLogout() {
    setUserOpen(false);
    await logout();
    navigate('/', { replace: true });
  }

  // Buy / Rent stay lit on their category and location pages too (/villas-for-rent, /flats-for-sale-in-noida, /buy/noida).
  const deal = /^\/rent(\/|$)|^\/[a-z0-9-]+-for-rent(-in-[a-z0-9-]+)?$/.test(location.pathname) ? 'rent' : /^\/buy(\/|$)|^\/[a-z0-9-]+-for-sale(-in-[a-z0-9-]+)?$/.test(location.pathname) ? 'buy' : '';

  const initial = (user?.name || '?').trim().charAt(0).toUpperCase();
  const isLister = user && LISTER_ROLES.includes(user.role);

  return (
    <header className={`navbar${scrolled ? ' is-scrolled' : ''}`}>
      <a href="#main" className="skip-link">Skip to content</a>
      <div className="container navbar__inner">
        <Link to="/" className="brand" aria-label="nookdoor home">
          <Logo size={46} />
        </Link>

        <nav className={`navbar__links navbar__links--menus${menuOpen ? ' is-open' : ''}`} aria-label="Primary">
          <NavMenus active={deal} />
          <Link to="/post" className="navbar__drawer-only">Post property <span className="navbar__free">FREE</span></Link>
        </nav>

        <div className="navbar__actions">
          <Link to="/post" className="navbar__post">
            Post Property <span className="navbar__free">FREE</span>
          </Link>

          {user && <Notifications />}

          {user ? (
            <div className="user-menu" ref={userMenuRef}>
              <button
                type="button"
                className="user-menu__btn"
                aria-haspopup="menu"
                aria-expanded={userOpen}
                onClick={() => setUserOpen((o) => !o)}
              >
                <span className="avatar" aria-hidden="true">{initial}</span>
                <span className="user-menu__name">{user.name}</span>
                <span className="user-menu__caret" aria-hidden="true" />
              </button>

              {userOpen && (
                <div className="user-menu__dropdown" role="menu">
                  <span className="user-menu__role">{labelize(user.role)}</span>
                  <Link role="menuitem" to="/dashboard">{isLister ? 'Dashboard' : 'My activity'}</Link>
                  <Link role="menuitem" to="/saved">Saved & shortlists</Link>
                  <Link role="menuitem" to="/compare">Compare</Link>
                  {isLister && <Link role="menuitem" to="/post">Post a property</Link>}
                  {user.role === 'admin' && <Link role="menuitem" to="/admin">Admin console</Link>}
                  <Link role="menuitem" to="/profile">Profile & settings</Link>
                  <button type="button" role="menuitem" onClick={handleLogout}>
                    Logout
                  </button>
                </div>
              )}
            </div>
          ) : (
            <>
              <Link to="/login" className="btn btn--ghost btn--sm">Login</Link>
              <Link to="/register" className="btn btn--primary btn--sm hide-xs">Register</Link>
            </>
          )}

          <button
            type="button"
            className="navbar__toggle"
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((o) => !o)}
          >
            <span />
            <span />
            <span />
          </button>
        </div>
      </div>
    </header>
  );
}
