/**
 * SafePune — Maps Service
 * =======================
 * Business logic layer for all map-related operations.
 * Integrates with:
 *   - Google Maps Geocoding API  (address → coordinates)
 *   - Google Maps Places API     (location autocomplete)
 *   - PostgreSQL + PostGIS       (spatial queries for incidents, scores, POI)
 *   - SafePune scoring algorithm (live score computation on cache miss)
 *
 * Redis caching is applied to every expensive operation:
 *   - Geocoding results:    TTL 24h   (addresses don't change)
 *   - Safety scores:        TTL 5min  (frequent updates expected)
 *   - Heatmap data:         TTL 60s   (near-real-time freshness)
 *   - Alternatives:         TTL 5min
 *   - Emergency services:   TTL 24h   (static reference data)
 *
 * Environment variables required:
 *   GOOGLE_MAPS_SERVER_KEY  — server-side key (never exposed to browser)
 *   DATABASE_URL            — PostgreSQL connection string
 *   REDIS_URL               — Redis connection string
 */

'use strict';

const axios = require('axios');
const { computeSafetyScore } = require('../../algorithm/safetyScore');

// ── Google Maps API base URL ──────────────────────────────────────────────────
const GMAPS_BASE = 'https://maps.googleapis.com/maps/api';
const GMAPS_KEY  = process.env.GOOGLE_MAPS_SERVER_KEY;

// ── Mock DB/Redis (replace with real pg Pool + ioredis in production) ─────────
// In production: const db    = require('../lib/db');
//                const redis = require('../lib/redis');
// For this file we declare the interfaces and mock the implementations
// so the service is runnable without a live database during development.

const db = {
  query: async (sql, params) => {
    // Replace with: return pool.query(sql, params);
    console.log('[DB QUERY]', sql.substring(0, 80), params);
    return { rows: [] };
  },
};

const cache = {
  get: async (key) => null,          // Replace with: redis.get(key)
  set: async (key, val, ttl) => {},  // Replace with: redis.setex(key, ttl, val)
};

// ── Haversine distance helper (km) ────────────────────────────────────────────
function haversineKm(lat1, lng1, lat2, lng2) {
  const R  = 6371;
  const dL = ((lat2 - lat1) * Math.PI) / 180;
  const dN = ((lng2 - lng1) * Math.PI) / 180;
  const a  =
    Math.sin(dL / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
    Math.cos((lat2 * Math.PI) / 180) *
    Math.sin(dN / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ── Score colour helper ────────────────────────────────────────────────────────
function scoreToColor(score) {
  if (score >= 81) return '#0F6E56';
  if (score >= 61) return '#1D9E75';
  if (score >= 31) return '#EF9F27';
  return '#E24B4A';
}

function scoreToCategory(score) {
  if (score >= 81) return 'Very Safe';
  if (score >= 61) return 'Safe';
  if (score >= 31) return 'Moderate Risk';
  return 'High Risk';
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. GEOCODE ADDRESS
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Convert an address string into lat/lng using Google Geocoding API.
 * Result is enriched with the nearest SafePune location and its safety score.
 *
 * @param {string} address
 * @returns {Promise<GeocodedLocation|null>}
 */
async function geocodeAddress(address) {
  const cacheKey = `geocode:${address.toLowerCase().replace(/\s+/g, '_')}`;
  const cached   = await cache.get(cacheKey);
  if (cached) return JSON.parse(cached);

  const response = await axios.get(`${GMAPS_BASE}/geocode/json`, {
    params: {
      address: `${address}, Pune, Maharashtra, India`,
      key:     GMAPS_KEY,
      region:  'in',
      bounds:  '18.43,73.73|18.63,73.99',  // Pune bounding box bias
    },
    timeout: 5000,
  });

  const results = response.data?.results;
  if (!results || results.length === 0) return null;

  const top      = results[0];
  const location = top.geometry.location;
  const lat      = location.lat;
  const lng      = location.lng;

  // Enrich with score
  const scoreData = await getScoreForCoordinates(lat, lng, new Date().getHours());

  const result = {
    address:       top.formatted_address,
    lat,
    lng,
    placeId:       top.place_id,
    types:         top.types,
    score:         scoreData.score,
    category:      scoreData.category,
    color:         scoreData.color,
    validUntil:    scoreData.validUntil,
  };

  await cache.set(cacheKey, JSON.stringify(result), 86400); // 24h TTL
  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. SEARCH LOCATIONS
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Search for Pune locations matching a query string.
 * Combines SafePune database full-text search with Google Places Autocomplete.
 * Returns results enriched with current safety scores.
 *
 * @param {string} query
 * @param {number} limit
 * @returns {Promise<SearchResult[]>}
 */
async function searchLocations(query, limit) {
  // 1. Search SafePune's own locations table first (PostGIS + trigram)
  const dbResults = await db.query(
    `
    SELECT
      l.id,
      l.name,
      l.name_mr,
      l.ward_name,
      l.lat,
      l.lng,
      l.location_type,
      ss.score,
      ss.category,
      ss.valid_until
    FROM locations l
    LEFT JOIN safety_scores ss
      ON ss.location_id = l.id
      AND ss.time_window = 'overall'
      AND ss.is_current = TRUE
    WHERE
      l.name ILIKE $1
      OR l.name_mr ILIKE $1
      OR l.ward_name ILIKE $1
    ORDER BY
      similarity(l.name, $2) DESC,
      ss.score DESC NULLS LAST
    LIMIT $3
    `,
    [`%${query}%`, query, limit]
  );

  // 2. If we have enough DB results, return them directly
  if (dbResults.rows.length >= limit) {
    return dbResults.rows.map(formatDbLocation);
  }

  // 3. Supplement with Google Places Autocomplete for broader coverage
  const remaining = limit - dbResults.rows.length;
  const placesResults = await searchGooglePlaces(query, remaining);

  // 4. Merge, deduplicate, and enrich Google results with SafePune scores
  const enrichedPlaces = await Promise.all(
    placesResults.map(async (place) => {
      const scoreData = await getScoreForCoordinates(place.lat, place.lng, new Date().getHours());
      return { ...place, ...scoreData };
    })
  );

  return [...dbResults.rows.map(formatDbLocation), ...enrichedPlaces];
}

/**
 * Call Google Places Autocomplete restricted to Pune.
 */
async function searchGooglePlaces(query, limit) {
  try {
    const response = await axios.get(`${GMAPS_BASE}/place/autocomplete/json`, {
      params: {
        input:        query,
        key:          GMAPS_KEY,
        components:   'country:in',
        location:     '18.5204,73.8567',  // Pune centre
        radius:       25000,              // 25km radius
        language:     'en',
        types:        'geocode|establishment',
      },
      timeout: 4000,
    });

    const predictions = response.data?.predictions?.slice(0, limit) || [];

    // Fetch full details (lat/lng) for each prediction
    const detailed = await Promise.all(
      predictions.map(async (pred) => {
        try {
          const detail = await axios.get(`${GMAPS_BASE}/place/details/json`, {
            params: {
              place_id: pred.place_id,
              fields:   'geometry,name,formatted_address',
              key:      GMAPS_KEY,
            },
            timeout: 3000,
          });
          const loc = detail.data?.result?.geometry?.location;
          if (!loc) return null;
          return {
            id:          pred.place_id,
            name:        pred.structured_formatting.main_text,
            fullAddress: pred.description,
            lat:         loc.lat,
            lng:         loc.lng,
            source:      'google',
          };
        } catch {
          return null;
        }
      })
    );

    return detailed.filter(Boolean);
  } catch (err) {
    console.error('[mapsService] Google Places error:', err.message);
    return [];
  }
}

function formatDbLocation(row) {
  return {
    id:           row.id,
    name:         row.name,
    nameMr:       row.name_mr,
    wardName:     row.ward_name,
    lat:          parseFloat(row.lat),
    lng:          parseFloat(row.lng),
    locationType: row.location_type,
    score:        row.score ? parseInt(row.score, 10) : null,
    category:     row.category || null,
    color:        row.score ? scoreToColor(parseInt(row.score, 10)) : '#888888',
    validUntil:   row.valid_until,
    source:       'safepune',
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. GET SCORE FOR COORDINATES
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Fetch or compute the safety score for a given lat/lng at a given hour.
 * Cache hit: return Redis-cached score.
 * Cache miss: query database for factors → run scoring algorithm → cache.
 *
 * @param {number} lat
 * @param {number} lng
 * @param {number} hourOfDay
 * @returns {Promise<ScoreResult>}
 */
async function getScoreForCoordinates(lat, lng, hourOfDay) {
  // Geohash-7 precision (~150m × 150m cells) used as cache key
  const geohash  = simpleGeohash(lat, lng, 5);
  const window   = getTimeWindow(hourOfDay);
  const cacheKey = `score:${geohash}:${window}`;

  const cached = await cache.get(cacheKey);
  if (cached) return JSON.parse(cached);

  // Find the nearest named location and its cached DB score
  const dbScore = await db.query(
    `
    SELECT
      l.id, l.name, l.ward_name, l.lat, l.lng,
      l.lighting_coverage_pct, l.public_transport_score, l.population_density,
      ss.score, ss.category, ss.contributing_factors, ss.valid_until,
      (SELECT COUNT(*) FROM harassment_reports hr
        WHERE ST_DWithin(hr.geom::geography,
          ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography, 500)
        AND hr.is_verified = TRUE
        AND hr.occurred_at > NOW() - INTERVAL '90 days') AS recent_harassment,
      (SELECT COUNT(*) FROM user_reports ur
        WHERE ST_DWithin(ur.geom::geography,
          ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography, 500)
        AND ur.status = 'verified'
        AND ur.occurred_at > NOW() - INTERVAL '30 days') AS recent_user_reports,
      (SELECT MIN(ST_Distance(ps.geom::geography,
          ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography)) / 1000
        FROM police_stations ps) AS police_km,
      (SELECT MIN(ST_Distance(h.geom::geography,
          ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography)) / 1000
        FROM hospitals h
        WHERE h.has_emergency_ward = TRUE) AS hospital_km
    FROM locations l
    LEFT JOIN safety_scores ss
      ON ss.location_id = l.id
      AND ss.time_window = $3
      AND ss.is_current = TRUE
    ORDER BY l.geom <-> ST_SetSRID(ST_MakePoint($2, $1), 4326)
    LIMIT 1
    `,
    [lat, lng, window]
  );

  const row = dbScore.rows[0];

  // If we have a fresh cached DB score, return it
  if (row?.score && row?.valid_until && new Date(row.valid_until) > new Date()) {
    const result = buildScoreResult(row, lat, lng, hourOfDay);
    await cache.set(cacheKey, JSON.stringify(result), 300); // 5-min TTL
    return result;
  }

  // Otherwise compute live with the scoring algorithm
  const algoResult = computeSafetyScore({
    crimeCount:          0, // Would come from db query in production
    harassmentCases:     parseInt(row?.recent_harassment || 0, 10),
    traffickingCases:    0,
    assaultReports:      0,
    userReports:         parseInt(row?.recent_user_reports || 0, 10),
    lightingScore:       row?.lighting_coverage_pct || 50,
    populationDensity:   row?.population_density || 8000,
    policeDistanceKm:    parseFloat(row?.police_km || 2.0),
    hospitalDistanceKm:  parseFloat(row?.hospital_km || 4.0),
    transportScore:      row?.public_transport_score || 5,
    hourOfDay,
  });

  const result = {
    lat, lng,
    nearestLocation: row ? { id: row.id, name: row.name, wardName: row.ward_name } : null,
    score:           algoResult.score,
    category:        algoResult.category,
    color:           algoResult.color,
    advice:          algoResult.advice,
    timeWindow:      window,
    timeMultiplier:  algoResult.timeMultiplier,
    isNight:         algoResult.isNight,
    factors:         algoResult.factors,
    validUntil:      new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    source:          'computed',
    modelVersion:    algoResult.modelVersion,
  };

  await cache.set(cacheKey, JSON.stringify(result), 300);
  return result;
}

function buildScoreResult(row, lat, lng, hourOfDay) {
  const score = parseInt(row.score, 10);
  return {
    lat, lng,
    nearestLocation: { id: row.id, name: row.name, wardName: row.ward_name },
    score,
    category:       scoreToCategory(score),
    color:          scoreToColor(score),
    timeWindow:     getTimeWindow(hourOfDay),
    factors:        row.contributing_factors || {},
    validUntil:     row.valid_until,
    source:         'database',
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. HEATMAP DATA
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Returns verified incident points as GeoJSON FeatureCollection.
 * Each feature has a `weight` property used by Google Maps HeatmapLayer.
 * Weight = severity_weight × recency_factor (exponential decay, 30-day halflife).
 *
 * @param {string} type  - Incident type filter
 * @param {number} days  - Lookback window in days
 * @returns {Promise<GeoJSONFeatureCollection>}
 */
async function getHeatmapData(type, days) {
  const cacheKey = `heatmap:${type}:${days}`;
  const cached   = await cache.get(cacheKey);
  if (cached) return JSON.parse(cached);

  const typeFilter = type === 'all' ? '' : `AND ur.report_type = '${type}'`;

  // Combine user_reports and harassment_reports into a single point set
  const result = await db.query(
    `
    SELECT
      ST_X(ur.geom) AS lng,
      ST_Y(ur.geom) AS lat,
      ur.severity::float AS severity,
      EXTRACT(EPOCH FROM (NOW() - ur.occurred_at)) / 86400 AS days_ago,
      'user_report' AS source_type
    FROM user_reports ur
    WHERE ur.status = 'verified'
      AND ur.occurred_at > NOW() - ($1 || ' days')::INTERVAL
      ${typeFilter}

    UNION ALL

    SELECT
      ST_X(hr.geom) AS lng,
      ST_Y(hr.geom) AS lat,
      3.0 AS severity,
      EXTRACT(EPOCH FROM (NOW() - hr.occurred_at)) / 86400 AS days_ago,
      'harassment' AS source_type
    FROM harassment_reports hr
    WHERE hr.is_verified = TRUE
      AND hr.occurred_at > NOW() - ($1 || ' days')::INTERVAL
    `,
    [days]
  );

  // Build GeoJSON with recency-weighted intensity
  const features = result.rows.map((row) => {
    // Exponential recency decay: weight halves every 30 days
    const recencyFactor = Math.exp(-row.days_ago / 30);
    const weight        = parseFloat(row.severity) * recencyFactor;

    return {
      type: 'Feature',
      geometry: {
        type:        'Point',
        coordinates: [parseFloat(row.lng), parseFloat(row.lat)],
      },
      properties: {
        weight:     Math.round(weight * 100) / 100,
        sourceType: row.source_type,
      },
    };
  });

  const geoJSON = {
    type:           'FeatureCollection',
    features,
    metadata: {
      type,
      days,
      count:        features.length,
      generatedAt:  new Date().toISOString(),
    },
  };

  await cache.set(cacheKey, JSON.stringify(geoJSON), 60); // 60-second TTL
  return geoJSON;
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. SAFER ALTERNATIVES
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Find named locations within radiusKm that have a safety score >= minScore
 * and are safer than the queried point. Returns up to 4 alternatives.
 *
 * @param {number} lat
 * @param {number} lng
 * @param {number} radiusKm
 * @param {number} minScore
 * @returns {Promise<Alternative[]>}
 */
async function getSaferAlternatives(lat, lng, radiusKm, minScore) {
  const cacheKey = `alt:${lat.toFixed(3)}:${lng.toFixed(3)}:${radiusKm}:${minScore}`;
  const cached   = await cache.get(cacheKey);
  if (cached) return JSON.parse(cached);

  const radiusMetres = radiusKm * 1000;

  const result = await db.query(
    `
    SELECT
      l.id,
      l.name,
      l.name_mr,
      l.ward_name,
      l.lat,
      l.lng,
      ss.score,
      ss.category,
      ST_Distance(
        l.geom::geography,
        ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography
      ) / 1000 AS distance_km,
      DEGREES(ST_Azimuth(
        ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography,
        l.geom::geography
      )) AS bearing_degrees
    FROM locations l
    JOIN safety_scores ss
      ON ss.location_id = l.id
      AND ss.time_window = 'overall'
      AND ss.is_current = TRUE
    WHERE
      ST_DWithin(
        l.geom::geography,
        ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography,
        $3
      )
      AND ss.score >= $4
      -- Exclude the point itself (within 50m)
      AND ST_Distance(
        l.geom::geography,
        ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography
      ) > 50
    ORDER BY ss.score DESC
    LIMIT 4
    `,
    [lat, lng, radiusMetres, minScore]
  );

  const alternatives = result.rows.map((row) => ({
    id:            row.id,
    name:          row.name,
    nameMr:        row.name_mr,
    wardName:      row.ward_name,
    lat:           parseFloat(row.lat),
    lng:           parseFloat(row.lng),
    score:         parseInt(row.score, 10),
    category:      row.category,
    color:         scoreToColor(parseInt(row.score, 10)),
    distanceKm:    Math.round(parseFloat(row.distance_km) * 10) / 10,
    bearingDegrees: Math.round(parseFloat(row.bearing_degrees)),
  }));

  await cache.set(cacheKey, JSON.stringify(alternatives), 300);
  return alternatives;
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. EMERGENCY SERVICES
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Find police stations and hospitals within radiusKm of a coordinate.
 *
 * @param {number} lat
 * @param {number} lng
 * @param {number} radiusKm
 * @param {string} type - 'all' | 'police' | 'hospital'
 * @returns {Promise<EmergencyServices>}
 */
async function getEmergencyServices(lat, lng, radiusKm, type) {
  const cacheKey = `emergency:${lat.toFixed(3)}:${lng.toFixed(3)}:${radiusKm}:${type}`;
  const cached   = await cache.get(cacheKey);
  if (cached) return JSON.parse(cached);

  const radiusMetres = radiusKm * 1000;
  const services     = { policeStations: [], hospitals: [] };

  if (type === 'all' || type === 'police') {
    const ps = await db.query(
      `
      SELECT
        id, name, phone_primary, women_helpdesk, is_24hr, erss_linked,
        lat, lng,
        ST_Distance(
          geom::geography,
          ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography
        ) / 1000 AS distance_km
      FROM police_stations
      WHERE ST_DWithin(
        geom::geography,
        ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography,
        $3
      )
      ORDER BY distance_km
      LIMIT 5
      `,
      [lat, lng, radiusMetres]
    );
    services.policeStations = ps.rows.map((r) => ({
      id:            r.id,
      name:          r.name,
      phone:         r.phone_primary,
      womensHelpdesk: r.women_helpdesk,
      is24hr:        r.is_24hr,
      erssLinked:    r.erss_linked,
      lat:           parseFloat(r.lat),
      lng:           parseFloat(r.lng),
      distanceKm:    Math.round(parseFloat(r.distance_km) * 10) / 10,
      etaMinutes:    Math.ceil(parseFloat(r.distance_km) / 0.4 * 60), // ~24km/h ETA
    }));
  }

  if (type === 'all' || type === 'hospital') {
    const hosp = await db.query(
      `
      SELECT
        id, name, phone_emergency, has_emergency_ward, has_women_ward, is_24hr,
        lat, lng,
        ST_Distance(
          geom::geography,
          ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography
        ) / 1000 AS distance_km
      FROM hospitals
      WHERE ST_DWithin(
        geom::geography,
        ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography,
        $3
      )
      ORDER BY distance_km
      LIMIT 5
      `,
      [lat, lng, radiusMetres]
    );
    services.hospitals = hosp.rows.map((r) => ({
      id:               r.id,
      name:             r.name,
      phone:            r.phone_emergency,
      hasEmergencyWard: r.has_emergency_ward,
      hasWomensWard:    r.has_women_ward,
      is24hr:           r.is_24hr,
      lat:              parseFloat(r.lat),
      lng:              parseFloat(r.lng),
      distanceKm:       Math.round(parseFloat(r.distance_km) * 10) / 10,
    }));
  }

  await cache.set(cacheKey, JSON.stringify(services), 86400); // 24h TTL
  return services;
}

// ─────────────────────────────────────────────────────────────────────────────
// INTERNAL HELPERS
// ─────────────────────────────────────────────────────────────────────────────

function getTimeWindow(hour) {
  if (hour >= 6  && hour <= 11) return 'morning';
  if (hour >= 12 && hour <= 16) return 'afternoon';
  if (hour >= 17 && hour <= 20) return 'evening';
  return 'night';
}

/**
 * Dead-simple geohash approximation for cache key generation.
 * For production, use the `ngeohash` npm package instead.
 */
function simpleGeohash(lat, lng, precision) {
  const factor = Math.pow(10, precision);
  return `${Math.round(lat * factor)}_${Math.round(lng * factor)}`;
}

module.exports = {
  geocodeAddress,
  searchLocations,
  getScoreForCoordinates,
  getHeatmapData,
  getSaferAlternatives,
  getEmergencyServices,
};