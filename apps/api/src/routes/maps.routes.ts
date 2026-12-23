/**
 * SafePune — Maps Router
 * ======================
 * Mounts all map-related routes under /api/maps.
 * Each route has its own rate limiter tuned to expected traffic patterns.
 *
 * Mount in app.js:
 *   const mapsRoutes = require('./routes/mapsRoutes');
 *   app.use('/api/maps', mapsRoutes);
 */

'use strict';

const express    = require('express');
const rateLimit  = require('express-rate-limit');
const ctrl       = require('../controllers/mapsController');

const router = express.Router();

// ── Rate limiters (Redis-backed in production via express-rate-limit + ioredis) ──

/** Geocoding: 60 req/min per IP — calls external Google API so keep tight */
const geocodeLimiter = rateLimit({
  windowMs:         60 * 1000,
  max:              60,
  standardHeaders:  true,
  legacyHeaders:    false,
  message:          { success: false, error: { code: 'RATE_LIMITED', message: 'Too many geocoding requests. Retry in 60 seconds.' } },
});

/** Search: 120 req/min — autocomplete fires on every keystroke */
const searchLimiter = rateLimit({
  windowMs:         60 * 1000,
  max:              120,
  standardHeaders:  true,
  legacyHeaders:    false,
  message:          { success: false, error: { code: 'RATE_LIMITED', message: 'Search rate limit exceeded.' } },
});

/** Score: 200 req/min — hot path (map pan/zoom fires many score requests) */
const scoreLimiter = rateLimit({
  windowMs:         60 * 1000,
  max:              200,
  standardHeaders:  true,
  legacyHeaders:    false,
  message:          { success: false, error: { code: 'RATE_LIMITED', message: 'Score rate limit exceeded.' } },
});

/** Heatmap: 60 req/min — heavy server computation */
const heatmapLimiter = rateLimit({
  windowMs:         60 * 1000,
  max:              60,
  standardHeaders:  true,
  legacyHeaders:    false,
  message:          { success: false, error: { code: 'RATE_LIMITED', message: 'Heatmap rate limit exceeded.' } },
});

/** General: 100 req/min for lower-traffic endpoints */
const generalLimiter = rateLimit({
  windowMs:         60 * 1000,
  max:              100,
  standardHeaders:  true,
  legacyHeaders:    false,
  message:          { success: false, error: { code: 'RATE_LIMITED', message: 'Rate limit exceeded. Retry shortly.' } },
});

// ── Async error wrapper ───────────────────────────────────────────────────────
// Catches async errors and passes them to Express error handler.
const wrap = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

// ── Routes ────────────────────────────────────────────────────────────────────

/**
 * POST /api/maps/geocode
 * Body: { address: string }
 * Convert a free-text Pune address into lat/lng + safety score.
 */
router.post('/geocode', geocodeLimiter, wrap(ctrl.geocodeAddress));

/**
 * GET /api/maps/search?q=FC+Road&limit=6
 * Full-text location search with inline safety score badges.
 */
router.get('/search', searchLimiter, wrap(ctrl.searchLocations));

/**
 * GET /api/maps/score?lat=18.52&lng=73.85&hour=21
 * Safety score for any lat/lng, optionally at a specific hour.
 */
router.get('/score', scoreLimiter, wrap(ctrl.getScoreForCoordinates));

/**
 * GET /api/maps/heatmap?type=harassment&days=30
 * GeoJSON incident point cloud for the HeatmapLayer overlay.
 */
router.get('/heatmap', heatmapLimiter, wrap(ctrl.getHeatmapData));

/**
 * GET /api/maps/alternatives?lat=18.51&lng=73.85&radiusKm=2&minScore=61
 * Safer nearby alternatives panel.
 */
router.get('/alternatives', generalLimiter, wrap(ctrl.getSaferAlternatives));

/**
 * GET /api/maps/emergency-services?lat=18.52&lng=73.85&radiusKm=3&type=all
 * Nearest police stations + hospitals for the emergency overlay.
 */
router.get('/emergency-services', generalLimiter, wrap(ctrl.getEmergencyServices));

module.exports = router;