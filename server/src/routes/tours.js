import { Router } from 'express';
import requireAuth, { optionalAuth } from '../middleware/auth.js';
import { tourViewLimiter, writeLimiter } from '../middleware/rateLimit.js';
import { addHotspot, addScene, countView, createTour, deleteHotspot, deleteScene, getTour, updateScene, updateTour } from '../controllers/tourController.js';

// 360° virtual tours (mounted at /api).
const router = Router();

router.get('/properties/:propertyId/tour', optionalAuth, getTour);
router.post('/properties/:propertyId/tour', requireAuth, writeLimiter, createTour);
router.patch('/tours/:tourId', requireAuth, writeLimiter, updateTour);
router.post('/tours/:tourId/scenes', requireAuth, writeLimiter, addScene);
router.patch('/tours/:tourId/scenes/:sceneId', requireAuth, writeLimiter, updateScene);
router.delete('/tours/:tourId/scenes/:sceneId', requireAuth, writeLimiter, deleteScene);
router.post('/tours/:tourId/scenes/:sceneId/hotspots', requireAuth, writeLimiter, addHotspot);
router.delete('/tours/:tourId/scenes/:sceneId/hotspots/:hotspotId', requireAuth, writeLimiter, deleteHotspot);
router.post('/tours/:tourId/view', tourViewLimiter, countView);

export default router;
