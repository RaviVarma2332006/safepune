/**
 * SafePune — Locations repository (locations + their stored safety_scores)
 */

import { db } from '@/lib/db';
import type { Bounds, TimeWindow } from '@/lib/geo';

export interface LocationRow {
  id:                     string;
  name:                   string;
  ward_name:              string | null;
  lat:                    number;
  lng:                    number;
  lighting_coverage_pct:  number | null;
  population_density:     number | null;
  public_transport_score: number | null;
}

export interface LocationWithDistance extends LocationRow {
  distance_m: number;
}

const COLUMNS = `l.id, l.name, l.ward_name, l.lat, l.lng,
  l.lighting_coverage_pct, l.population_density, l.public_transport_score`;

async function findById(id: string): Promise<LocationRow | null> {
  const result = await db.query<LocationRow>(`SELECT ${COLUMNS} FROM locations l WHERE l.id = $1`, [id]);
  return result.rows[0] ?? null;
}

/** Locations within radiusM of a point, nearest first. excludeId skips one location. */
async function findWithinRadius(
  lat: number, lng: number, radiusM: number, limit: number, excludeId: string | null = null,
): Promise<LocationWithDistance[]> {
  const result = await db.query<LocationWithDistance>(
    `WITH pt AS (SELECT ST_SetSRID(ST_MakePoint($2, $1), 4326) AS g)
     SELECT ${COLUMNS}, ROUND(ST_Distance(l.geom::geography, pt.g::geography))::float8 AS distance_m
       FROM locations l, pt
      WHERE ST_DWithin(l.geom, pt.g, $3::float8 / 100000.0 * 1.2)
        AND ST_DWithin(l.geom::geography, pt.g::geography, $3::float8)
        AND ($5::uuid IS NULL OR l.id <> $5::uuid)
      ORDER BY l.geom <-> pt.g
      LIMIT $4`,
    [lat, lng, radiusM, limit, excludeId],
  );
  return result.rows;
}

async function findNearest(lat: number, lng: number, maxM: number): Promise<LocationWithDistance | null> {
  return (await findWithinRadius(lat, lng, maxM, 1))[0] ?? null;
}

async function findInBounds(bounds: Bounds, limit: number): Promise<LocationRow[]> {
  const result = await db.query<LocationRow>(
    `SELECT ${COLUMNS}
       FROM locations l
      WHERE l.geom && ST_MakeEnvelope($4, $2, $3, $1, 4326)
      ORDER BY l.name
      LIMIT $5`,
    [bounds.north, bounds.south, bounds.east, bounds.west, limit],
  );
  return result.rows;
}

export interface LocationSearchRow extends LocationRow {
  rank: number;
}

/** Escape LIKE metacharacters so user text matches literally. */
function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * Seeded locations whose name / Marathi name / ward match `q`:
 * prefix > substring > trigram similarity (pg_trgm, GIN index on name).
 */
async function searchByName(q: string, limit: number): Promise<LocationSearchRow[]> {
  const esc = likeEscape(q);
  const result = await db.query<LocationSearchRow>(
    `SELECT ${COLUMNS},
            (CASE WHEN l.name ILIKE $2 THEN 3
                  WHEN l.name ILIKE $3 OR l.ward_name ILIKE $3 OR l.name_mr ILIKE $3 THEN 2
                  ELSE 0 END
             + GREATEST(similarity(l.name, $1), similarity(COALESCE(l.ward_name, ''), $1)))::float8 AS rank
       FROM locations l
      WHERE l.name ILIKE $3 OR l.ward_name ILIKE $3 OR l.name_mr ILIKE $3
         OR similarity(l.name, $1) > 0.3 OR similarity(COALESCE(l.ward_name, ''), $1) > 0.3
      ORDER BY rank DESC, l.name
      LIMIT $4`,
    [q, `${esc}%`, `%${esc}%`, limit],
  );
  return result.rows;
}

export interface StoredScoreRow {
  location_id:               string;
  time_window:               TimeWindow | 'overall';
  score:                     number;
  computed_at:               Date;
  valid_until:               Date;
  time_multiplier:           number | null;
  factor_harassment:         number | null;
  factor_assault:            number | null;
  factor_crime:              number | null;
  factor_trafficking:        number | null;
  factor_lighting:           number | null;
  factor_police_proximity:   number | null;
  factor_user_reports:       number | null;
  factor_transport:          number | null;
  factor_density:            number | null;
  factor_hospital_proximity: number | null;
}

/**
 * The current stored score for a location: the requested time window if it
 * exists, else 'overall', else whatever window exists. Expired rows are
 * returned too (the caller flags staleness); these are a fallback only.
 */
async function findStoredScore(locationId: string, timeWindow: TimeWindow): Promise<StoredScoreRow | null> {
  const result = await db.query<StoredScoreRow>(
    `SELECT location_id, time_window::text AS time_window, score::float8 AS score,
            computed_at, valid_until, time_multiplier::float8 AS time_multiplier,
            factor_harassment::float8 AS factor_harassment, factor_assault::float8 AS factor_assault,
            factor_crime::float8 AS factor_crime, factor_trafficking::float8 AS factor_trafficking,
            factor_lighting::float8 AS factor_lighting,
            factor_police_proximity::float8 AS factor_police_proximity,
            factor_user_reports::float8 AS factor_user_reports, factor_transport::float8 AS factor_transport,
            factor_density::float8 AS factor_density,
            factor_hospital_proximity::float8 AS factor_hospital_proximity
       FROM safety_scores
      WHERE location_id = $1 AND is_current
      ORDER BY (time_window::text = $2) DESC, (time_window = 'overall') DESC, computed_at DESC
      LIMIT 1`,
    [locationId, timeWindow],
  );
  return result.rows[0] ?? null;
}

export const locationsRepository = {
  findById,
  findWithinRadius,
  findNearest,
  findInBounds,
  searchByName,
  findStoredScore,
} as const;
