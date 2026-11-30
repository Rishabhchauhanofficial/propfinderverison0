import { Router } from 'express';
import { listLocalities, resolveLocality } from '../controllers/localityController.js';

const router = Router();

router.get('/', listLocalities);
router.get('/resolve/:city/:locality', resolveLocality);

export default router;
