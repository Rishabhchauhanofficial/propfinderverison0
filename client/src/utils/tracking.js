import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { onCLS, onFCP, onINP, onLCP, onTTFB } from 'web-vitals';
import { getSeoConfig } from '../api/client.js';

/*
 * Google Analytics 4 (only when an admin has set a measurement ID in SEO → Settings) and
 * Core Web Vitals from real visitors (sent to our own API, no third party).
 */

let ready = null;

function loadGa(id) {
  if (!id || window.gtag) return;
  window.dataLayer = window.dataLayer || [];
  window.gtag = function gtag() {
    window.dataLayer.push(arguments);
  };
  window.gtag('js', new Date());
  // Page views are sent on route changes below; the SPA would otherwise only report the first page.
  window.gtag('config', id, { send_page_view: false });
  const s = document.createElement('script');
  s.async = true;
  s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`;
  document.head.appendChild(s);
}

function config() {
  if (!ready) {
    ready = getSeoConfig()
      .then((c) => {
        loadGa(c.ga4MeasurementId);
        return c;
      })
      .catch(() => ({}));
  }
  return ready;
}

/** A GA4 event, e.g. trackEvent('generate_lead', { property_id }). No-op without GA. */
export function trackEvent(name, params = {}) {
  config().then(() => window.gtag?.('event', name, params));
}

let vitalsStarted = false;
function startVitals() {
  if (vitalsStarted || !import.meta.env.PROD) return;
  vitalsStarted = true;
  const device = window.matchMedia?.('(max-width: 768px)').matches ? 'mobile' : 'desktop';
  const queue = [];
  const flush = () => {
    if (!queue.length) return;
    const body = JSON.stringify(queue.splice(0));
    const blob = new Blob([body], { type: 'application/json' });
    if (!navigator.sendBeacon?.('/api/seo/vitals', blob)) fetch('/api/seo/vitals', { method: 'POST', body, headers: { 'content-type': 'application/json' }, keepalive: true }).catch(() => {});
  };
  const report = (m) => queue.push({ name: m.name, value: m.value, path: window.location.pathname, device });
  [onLCP, onCLS, onINP, onFCP, onTTFB].forEach((fn) => fn(report));
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush());
}

/** Page view per route change (after the page has set its title). */
export function usePageTracking() {
  const { pathname, search } = useLocation();
  useEffect(() => {
    startVitals();
    const t = setTimeout(() => {
      config().then(() => window.gtag?.('event', 'page_view', { page_location: window.location.href, page_path: pathname + search, page_title: document.title }));
    }, 300);
    return () => clearTimeout(t);
  }, [pathname, search]);
}
