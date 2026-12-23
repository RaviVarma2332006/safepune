/**
 * SafePune — /api/v1/maps router (public reads, D4). Wiring only.
 * No search / autocomplete / place details: search stays client-side (D12).
 */

import express from 'express';

import { ipRateLimit } from '@/lib/rate-limit';
import { getAlternatives, getEmergencyServices, getHeatmap } from '@/controllers/maps.controller';

const router = express.Router();

const mapsLimiter = ipRateLimit({
  windowMs: 60 * 1000, max: 60, message: 'Too many map requests. Try again in a minute.',
});

router.get('/emergency-services', mapsLimiter, getEmergencyServices);
router.get('/heatmap',            mapsLimiter, getHeatmap);
router.get('/alternatives',       mapsLimiter, getAlternatives);

export default router;
