/**
 * SafePune — Maps Controller
 * ==========================
 * Handles all Google Maps-related API endpoints:
 *
 *   POST /api/maps/geocode            → Convert address text to lat/lng
 *   GET  /api/maps/search             → Location search with live safety scores
 *   GET  /api/maps/score              → Safety score for a coordinate pair
 *   GET  /api/maps/heatmap            → Verified incident points for heatmap layer
 *   GET  /api/maps/alternatives       → Safer nearby locations
 *   GET  /api/maps/emergency-services → Police stations + hospitals near a point
 *
 * All coordinate inputs are validated against the Pune bounding box.
 * All responses use the SafePune envelope: { success, data, error }.
 */

'use strict';

const mapsService = require('../services/mapsService');

// Pune city bounding box (WGS-84)
const PUNE_BOUNDS = {
  minLat: 18.43, maxLat: 18.63,
  minLng: 73.73, maxLng: 73.99,
};

function isInPune(lat, lng) {
  return (
    lat >= PUNE_BOUNDS.minLat && lat <= PUNE_BOUNDS.maxLat &&
    lng >= PUNE_BOUNDS.minLng && lng <= PUNE_BOUNDS.maxLng
  );
}

function ok(res, data, status = 200) {
  return res.status(status).json({ success: true, data });
}

function fail(res, message, code = 'ERROR', status = 400) {
  return res.status(status).json({ success: false, error: { code, message } });
}

/**
 * POST /api/maps/geocode
 * Body: { address: string }
 * Converts an address string into lat/lng + nearest SafePune location + score.
 */
async function geocodeAddress(req, res) {
  const { address } = req.body;
  if (!address || typeof address !== 'string' || address.trim().length < 3)
    return fail(res, 'address must be at least 3 characters', 'INVALID_ADDRESS', 422);

  const result = await mapsService.geocodeAddress(address.trim());
  if (!result) return fail(res, 'No results found for this address in Pune', 'NOT_FOUND', 404);
  if (!isInPune(result.lat, result.lng))
    return fail(res, 'Address is outside Pune city limits', 'OUT_OF_BOUNDS', 422);

  return ok(res, result);
}

/**
 * GET /api/maps/search
 * Query: q=string, limit=1-10
 * Full-text location search with inline safety scores for autocomplete.
 */
async function searchLocations(req, res) {
  const { q, limit = 6 } = req.query;
  if (!q || q.trim().length < 2)
    return fail(res, 'Query must be at least 2 characters', 'QUERY_TOO_SHORT', 422);

  const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 6, 1), 10);
  const results = await mapsService.searchLocations(q.trim(), parsedLimit);
  return ok(res, { results, query: q.trim(), count: results.length });
}

/**
 * GET /api/maps/score
 * Query: lat, lng, hour (0-23, defaults to current hour)
 * Returns the safety score and full factor breakdown for a coordinate pair.
 */
async function getScoreForCoordinates(req, res) {
  const { lat, lng, hour } = req.query;
  const parsedLat = parseFloat(lat);
  const parsedLng = parseFloat(lng);

  if (isNaN(parsedLat) || isNaN(parsedLng))
    return fail(res, 'lat and lng must be valid numbers', 'INVALID_COORDINATES', 422);
  if (!isInPune(parsedLat, parsedLng))
    return fail(res, 'Coordinates are outside Pune city limits', 'OUT_OF_BOUNDS', 422);

  const hourOfDay = hour !== undefined
    ? Math.min(Math.max(parseInt(hour, 10), 0), 23)
    : new Date().getHours();

  const score = await mapsService.getScoreForCoordinates(parsedLat, parsedLng, hourOfDay);
  return ok(res, score);
}

/**
 * GET /api/maps/heatmap
 * Query: type (all|harassment|assault|theft), days (1-365, default 30)
 * Returns verified incident points as GeoJSON weighted for HeatmapLayer.
 */
async function getHeatmapData(req, res) {
  const { type = 'all', days = 30 } = req.query;
  const validTypes = ['all', 'harassment', 'assault', 'theft', 'stalking', 'other'];
  if (!validTypes.includes(type))
    return fail(res, `type must be one of: ${validTypes.join(', ')}`, 'INVALID_TYPE', 422);

  const parsedDays = Math.min(Math.max(parseInt(days, 10) || 30, 1), 365);
  const data = await mapsService.getHeatmapData(type, parsedDays);
  return ok(res, data);
}

/**
 * GET /api/maps/alternatives
 * Query: lat, lng, radiusKm (0.5-5), minScore (default 61)
 * Returns up to 4 safer nearby locations ranked by score delta.
 */
async function getSaferAlternatives(req, res) {
  const { lat, lng, radiusKm = 2, minScore = 61 } = req.query;
  const parsedLat = parseFloat(lat);
  const parsedLng = parseFloat(lng);

  if (isNaN(parsedLat) || isNaN(parsedLng))
    return fail(res, 'lat and lng must be valid numbers', 'INVALID_COORDINATES', 422);
  if (!isInPune(parsedLat, parsedLng))
    return fail(res, 'Coordinates are outside Pune city limits', 'OUT_OF_BOUNDS', 422);

  const radius = Math.min(Math.max(parseFloat(radiusKm) || 2, 0.5), 5);
  const minSc  = Math.min(Math.max(parseInt(minScore, 10) || 61, 0), 100);
  const alternatives = await mapsService.getSaferAlternatives(parsedLat, parsedLng, radius, minSc);
  return ok(res, { alternatives, count: alternatives.length });
}

/**
 * GET /api/maps/emergency-services
 * Query: lat, lng, radiusKm (default 3), type (all|police|hospital)
 * Returns nearest police stations and hospitals.
 */
async function getEmergencyServices(req, res) {
  const { lat, lng, radiusKm = 3, type = 'all' } = req.query;
  const parsedLat = parseFloat(lat);
  const parsedLng = parseFloat(lng);

  if (isNaN(parsedLat) || isNaN(parsedLng))
    return fail(res, 'lat and lng must be valid numbers', 'INVALID_COORDINATES', 422);
  if (!isInPune(parsedLat, parsedLng))
    return fail(res, 'Coordinates are outside Pune city limits', 'OUT_OF_BOUNDS', 422);

  const radius = Math.min(Math.max(parseFloat(radiusKm) || 3, 0.5), 20);
  const services = await mapsService.getEmergencyServices(parsedLat, parsedLng, radius, type);
  return ok(res, services);
}

module.exports = {
  geocodeAddress, searchLocations, getScoreForCoordinates,
  getHeatmapData, getSaferAlternatives, getEmergencyServices,
};