/**
 * SafePune — /api/v1/scores router (public reads, D4). Wiring only.
 */

import express from 'express';

import { ipRateLimit } from '@/lib/rate-limit';
import { getScore, getViewportScores } from '@/controllers/scores.controller';

const router = express.Router();

const scoreLimiter = ipRateLimit({
  windowMs: 60 * 1000, max: 120, message: 'Too many score requests. Try again in a minute.',
});
const viewportLimiter = ipRateLimit({
  windowMs: 60 * 1000, max: 30, message: 'Too many map refreshes. Try again in a minute.',
});

router.get('/viewport', viewportLimiter, getViewportScores);
router.get('/',         scoreLimiter,    getScore);

export default router;
