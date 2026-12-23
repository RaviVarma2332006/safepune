/**
 * SafePune — /api/v1/maps router (public reads, D4). Wiring only.
 * Search and reverse geocoding are server-side (OpenStreetMap; D12 overridden).
 */

import express from 'express';

import { ipRateLimit } from '@/lib/rate-limit';
import {
  getAlternatives,
  getEmergencyServices,
  getHeatmap,
  reverseGeocode,
  searchPlaces,
} from '@/controllers/maps.controller';

const router = express.Router();

const mapsLimiter = ipRateLimit({
  windowMs: 60 * 1000, max: 60, message: 'Too many map requests. Try again in a minute.',
});

// Typing fires a request per debounced keystroke; cached answers are cheap.
const searchLimiter = ipRateLimit({
  windowMs: 60 * 1000, max: 60, message: 'Too many searches. Try again in a minute.',
});

router.get('/emergency-services', mapsLimiter, getEmergencyServices);
router.get('/search',             searchLimiter, searchPlaces);
router.get('/reverse',            searchLimiter, reverseGeocode);
router.get('/heatmap',            mapsLimiter, getHeatmap);
router.get('/alternatives',       mapsLimiter, getAlternatives);

export default router;
