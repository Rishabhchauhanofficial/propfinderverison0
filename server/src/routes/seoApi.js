// SEO API: public helpers under /api/seo, management under /api/admin/seo (admins only).
import { Router } from 'express';
import requireAuth, { requireRole } from '../middleware/auth.js';
import { writeLimiter } from '../middleware/rateLimit.js';
import * as seo from '../controllers/seoController.js';

const router = Router();
const adminOnly = [requireAuth, requireRole('admin')];

/* public */
router.get('/seo/head', seo.head);
router.get('/seo/landing/:slug', seo.landing);
router.get('/seo/sell/:slug', seo.sell);
router.get('/seo/config', seo.publicConfig);
router.post('/seo/vitals', writeLimiter, seo.vitals);
router.get('/seo/google/callback', seo.oauthCallback);

/* admin */
const a = (method, path, ...handlers) => router[method](`/admin/seo${path}`, ...adminOnly, ...handlers);
a('get', '/overview', seo.overview);
a('get', '/pages', seo.pages);
a('get', '/pages/:id', seo.pageDetail);
a('put', '/pages/:id', seo.updatePage);
a('post', '/pages/:id/generate', seo.generatePage);
a('post', '/pages/:id/keywords', seo.researchPage);
a('post', '/pages/:id/analyze', seo.analyzePage);
a('post', '/pages/:id/approve', seo.approvePage);
a('post', '/pages/:id/inspect', seo.inspectPage);
a('post', '/pages/:id/apply-slug', seo.applySlug);
a('post', '/listings/:propertyId/record', seo.recordForListing);
a('post', '/bulk', seo.bulk);

a('get', '/keywords', seo.keywords);
a('post', '/keywords', seo.addKeyword);
a('patch', '/keywords/:id', seo.updateKeyword);
a('delete', '/keywords/:id', seo.removeKeyword);
a('post', '/keywords/metrics', seo.refreshKeywordMetrics);

a('post', '/audit', seo.runAuditNow);
a('get', '/audit', seo.auditReport);
a('get', '/recommendations', seo.recommendations);
a('post', '/recommendations', seo.generateRecommendations);
a('post', '/recommendations/:id/apply', seo.applyRec);
a('post', '/recommendations/:id/dismiss', seo.dismissRec);

a('get', '/search-console', seo.searchConsole);
a('get', '/analytics', seo.analytics);
a('get', '/indexing', seo.indexing);
a('post', '/sitemap/submit', seo.submitSitemapNow);
a('post', '/sync/:what', seo.syncNow);
a('get', '/vitals', seo.webVitals);
a('post', '/pagespeed', seo.pageSpeed);

a('get', '/visibility', seo.visibility);
a('post', '/visibility/check', seo.runVisibility);
a('post', '/keyword-ideas', seo.keywordIdeasHandler);
a('post', '/trends', seo.trendsHandler);
a('post', '/rank-check', seo.runRankCheck);
a('get', '/ranks', seo.ranks);

a('get', '/redirects', seo.redirects);
a('post', '/redirects', seo.saveRedirect);
a('delete', '/redirects/:id', seo.deleteRedirect);

a('get', '/settings', seo.settings);
a('put', '/settings', seo.saveSettings);
a('post', '/providers/test', seo.testProvider);
a('get', '/google/auth-url', seo.googleAuth);
a('post', '/google/disconnect', seo.googleDisconnect);
a('get', '/google/sites', seo.googleSites);
a('get', '/google/ga4-properties', seo.googleGa4);
a('get', '/jobs', seo.jobs);
a('post', '/jobs/:id/retry', seo.retryJob);

export default router;
