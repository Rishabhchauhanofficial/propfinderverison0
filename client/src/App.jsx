import { Suspense, lazy, useEffect } from 'react';
import { Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';

import Navbar from './components/Navbar.jsx';
import Footer from './components/Footer.jsx';
import Protected from './components/Protected.jsx';
import CompareTray from './components/CompareTray.jsx';
import ChatWidget from './components/chat/ChatWidget.jsx';
import Loader from './components/Loader.jsx';
import { ErrorBoundary } from './components/ui.jsx';

import HomePage from './pages/HomePage.jsx';
import SearchPage from './pages/SearchPage.jsx';
import PropertyDetailPage from './pages/PropertyDetailPage.jsx';
import AuthPage from './pages/AuthPage.jsx';
import NotFoundPage from './pages/NotFoundPage.jsx';
import { parseLandingSlug, parseTypeSlug } from './utils/landing.js';
import { usePageTracking } from './utils/tracking.js';

// Heavier, less-visited pages are code-split.
const PostPropertyPage = lazy(() => import('./pages/PostPropertyPage.jsx'));
const EditPropertyPage = lazy(() => import('./pages/EditPropertyPage.jsx'));
const DashboardPage = lazy(() => import('./pages/DashboardPage.jsx'));
const TourEditorPage = lazy(() => import('./pages/TourEditorPage.jsx'));
const SellPropertyPage = lazy(() => import('./pages/SellPropertyPage.jsx'));
const tools = () => import('./pages/ToolsPages.jsx');
const HomeLoansPage = lazy(() => tools().then((m) => ({ default: m.HomeLoansPage })));
const EmiCalculatorPage = lazy(() => tools().then((m) => ({ default: m.EmiCalculatorPage })));
const PropertyValuePage = lazy(() => tools().then((m) => ({ default: m.PropertyValuePage })));
const RentReceiptPage = lazy(() => tools().then((m) => ({ default: m.RentReceiptPage })));
const AdminPage = lazy(() => import('./pages/AdminPage.jsx'));
const LocalityPage = lazy(() => import('./pages/LocalityPage.jsx'));
const ComparePage = lazy(() => import('./pages/ComparePage.jsx'));
const SavedPage = lazy(() => import('./pages/SavedPage.jsx'));
const ProfilePage = lazy(() => import('./pages/ProfilePage.jsx'));
const ProjectsPage = lazy(() => import('./pages/ProjectsPage.jsx').then((m) => ({ default: m.ProjectsPage })));
const ProjectDetailPage = lazy(() => import('./pages/ProjectsPage.jsx').then((m) => ({ default: m.ProjectDetailPage })));
const info = (name) => lazy(() => import('./pages/InfoPages.jsx').then((m) => ({ default: m[name] })));
const AssistantPage = info('AssistantPage');
const ForgotPasswordPage = info('ForgotPasswordPage');
const ResetPasswordPage = info('ResetPasswordPage');
const ContactPage = info('ContactPage');
const MethodologyPage = info('MethodologyPage');
const ReraInfoPage = info('ReraInfoPage');

// Reset scroll position on every route change (not on query-string changes).
function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

// Addresses that are the same page (an old link redirected to its readable form) keep one key,
// so the redirect doesn't remount the page and load it twice.
const pageKey = (pathname) => {
  if (pathname.startsWith('/compare')) return '/compare';
  const m = pathname.match(/^\/(?:property|property-in-[a-z0-9-]+)\/([^/]+)$/);
  return m ? `/property/${m[1]}` : pathname;
};

function PageTransition({ children }) {
  const { pathname } = useLocation();
  return (
    <div key={pageKey(pathname)} className="page-enter">
      {children}
    </div>
  );
}

const guard = (el, roles) => <Protected roles={roles}>{el}</Protected>;

/**
 * Property page for /property-in-<state>-<city>/<slug> and the old /property/<slug> (which redirects).
 * Both routes use this same component so the redirect keeps the loaded page instead of reloading it.
 * Any other two-part path is a 404.
 */
function PropertyRoute() {
  const { place } = useParams();
  if (place !== undefined && !/^property-in-[a-z0-9-]+$/.test(place)) return <NotFoundPage />;
  return <PropertyDetailPage />;
}

/** /property-for-sale-in-noida, /3-bhk-flats-for-sale-in-sector-62-noida: listings for a place and type. */
function LandingRoute() {
  const { landing } = useParams();
  if (/^sell-property-in-[a-z0-9-]+$/.test(landing)) return <SellPropertyPage key={landing} slug={landing} />;
  const type = parseTypeSlug(landing);
  if (type) {
    if (`/${landing}` !== type.canonicalPath) return <Navigate to={type.canonicalPath + window.location.search} replace />;
    return <SearchPage key={landing} mode={type.listingType === 'rent' ? 'rent' : 'buy'} typePage={type} />;
  }
  const parsed = parseLandingSlug(landing);
  if (!parsed) return <NotFoundPage />;
  return <SearchPage mode={parsed.listingType === 'rent' ? 'rent' : 'buy'} landing={landing} />;
}

export default function App() {
  usePageTracking();
  return (
    <div className="app">
      <ScrollToTop />
      <Navbar />

      <main className="app__main" id="main">
        <ErrorBoundary>
          <Suspense fallback={<div className="container section"><Loader label="Loading…" /></div>}>
            <PageTransition>
              <Routes>
                <Route path="/" element={<HomePage />} />
                <Route path="/buy" element={<SearchPage mode="buy" />} />
                <Route path="/rent" element={<SearchPage mode="rent" />} />
                {/* /buy/kanpur, /rent/sector-137-noida: a place from the location tree */}
                <Route path="/buy/:place" element={<SearchPage mode="buy" />} />
                <Route path="/rent/:place" element={<SearchPage mode="rent" />} />
                <Route path="/commercial" element={<SearchPage mode="commercial" />} />
                {/* Category pages are flat; /commercial/<anything> is not an address we use. */}
                <Route path="/commercial/*" element={<Navigate to="/commercial" replace />} />
                <Route path="/search" element={<SearchPage mode="all" />} />
                <Route path="/projects" element={<ProjectsPage />} />
                <Route path="/projects/:slug" element={<ProjectDetailPage />} />
                <Route path="/property/:id" element={<PropertyRoute />} />
                {/* /property-in-<state>-<city>/<slug>; React Router can't match a partial segment, so check the prefix here */}
                <Route path="/:place/:id" element={<PropertyRoute />} />
                <Route path="/property/:id/edit" element={guard(<EditPropertyPage />)} />
                <Route path="/post" element={guard(<PostPropertyPage />)} />
                <Route path="/dashboard" element={guard(<DashboardPage />)} />
                <Route path="/dashboard/properties/:id/tour" element={guard(<TourEditorPage />)} />
                <Route path="/admin" element={guard(<AdminPage />, ['admin'])} />
                <Route path="/saved" element={guard(<SavedPage />)} />
                <Route path="/profile" element={guard(<ProfilePage />)} />
                <Route path="/compare" element={<ComparePage />} />
                <Route path="/compare/:pair" element={<ComparePage />} />
                <Route path="/assistant" element={<AssistantPage />} />
                <Route path="/locality/:city/:locality" element={<LocalityPage />} />
                <Route path="/methodology" element={<MethodologyPage />} />
                <Route path="/rera" element={<ReraInfoPage />} />
                <Route path="/contact" element={<ContactPage />} />
                <Route path="/home-loans" element={<HomeLoansPage />} />
                <Route path="/home-loans/emi-calculator" element={<EmiCalculatorPage />} />
                <Route path="/emi-calculator" element={<Navigate to="/home-loans/emi-calculator" replace />} />
                <Route path="/property-value-calculator" element={<PropertyValuePage />} />
                <Route path="/rent-receipt-generator" element={<RentReceiptPage />} />
                <Route path="/login" element={<AuthPage mode="login" />} />
                <Route path="/register" element={<AuthPage mode="register" />} />
                <Route path="/forgot-password" element={<ForgotPasswordPage />} />
                <Route path="/reset-password" element={<ResetPasswordPage />} />
                {/* Location and category pages; anything else on one segment is a 404 */}
                <Route path="/:landing" element={<LandingRoute />} />
                <Route path="*" element={<NotFoundPage />} />
              </Routes>
            </PageTransition>
          </Suspense>
        </ErrorBoundary>
      </main>

      <Footer />
      <CompareTray />
      <ChatWidget />
    </div>
  );
}
