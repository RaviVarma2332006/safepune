/**
 * SafePune — Emergency services repository (police_stations, hospitals)
 * ======================================================================
 * Radius search = ST_DWithin (index prefilter in degrees + exact geography
 * metres). Ordering = KNN (`geom <-> pt`, GIST index) to pick candidates,
 * then exact geography distance for the final order and distance_m.
 */

import { db } from '@/lib/db';
import type { Bounds } from '@/lib/geo';

export interface PoliceStationRow {
  id:              string;
  name:            string;
  address:         string | null;
  ward_name:       string | null;
  lat:             number;
  lng:             number;
  phone_primary:   string | null;
  phone_secondary: string | null;
  is_24hr:         boolean;
  women_helpdesk:  boolean;
  distance_m:      number;
}

export interface HospitalRow {
  id:                 string;
  name:               string;
  hospital_type:      string;
  address:            string | null;
  ward_name:          string | null;
  lat:                number;
  lng:                number;
  phone_emergency:    string | null;
  phone_general:      string | null;
  is_24hr:            boolean;
  has_emergency_ward: boolean;
  has_women_ward:     boolean;
  distance_m:         number;
}

const POLICE_COLUMNS = `id, name, address, ward_name, lat, lng, phone_primary, phone_secondary,
  is_24hr, women_helpdesk`;
const HOSPITAL_COLUMNS = `id, name, hospital_type::text AS hospital_type, address, ward_name, lat, lng,
  phone_emergency, phone_general, is_24hr, has_emergency_ward, has_women_ward`;

/**
 * radiusM = null → no radius limit (nearest N anywhere).
 * KNN picks limit × 3 candidates, exact distance orders them.
 */
function nearestQuery(table: 'police_stations' | 'hospitals', columns: string): string {
  return `WITH pt AS (SELECT ST_SetSRID(ST_MakePoint($2, $1), 4326) AS g),
          candidates AS (
            SELECT ${columns}, t.geom
              FROM ${table} t, pt
             WHERE $3::float8 IS NULL
                OR (ST_DWithin(t.geom, pt.g, $3::float8 / 100000.0 * 1.2)
                    AND ST_DWithin(t.geom::geography, pt.g::geography, $3::float8))
             ORDER BY t.geom <-> pt.g
             LIMIT $4::int * 3
          )
          SELECT c.*, ROUND(ST_Distance(c.geom::geography, pt.g::geography))::float8 AS distance_m
            FROM candidates c, pt
           ORDER BY distance_m
           LIMIT $4`;
}

const POLICE_SQL   = nearestQuery('police_stations', POLICE_COLUMNS);
const HOSPITAL_SQL = nearestQuery('hospitals', HOSPITAL_COLUMNS);

/** Everything inside a box, nearest to ($1 lat, $2 lng) first; `total` ignores the limit. */
function inBoundsQuery(table: 'police_stations' | 'hospitals', columns: string): string {
  return `WITH pt AS (SELECT ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography AS g)
          SELECT ${columns},
                 ROUND(ST_Distance(t.geom::geography, pt.g))::float8 AS distance_m,
                 COUNT(*) OVER ()::int AS total
            FROM ${table} t, pt
           WHERE t.geom && ST_MakeEnvelope($3, $4, $5, $6, 4326)
           ORDER BY distance_m, id
           LIMIT $7`;
}

const POLICE_BOUNDS_SQL   = inBoundsQuery('police_stations', POLICE_COLUMNS);
const HOSPITAL_BOUNDS_SQL = inBoundsQuery('hospitals', HOSPITAL_COLUMNS);

export interface InBounds<T> { rows: T[]; total: number }

async function queryInBounds<T extends object>(
  sql: string, centre: { lat: number; lng: number }, b: Bounds, limit: number,
): Promise<InBounds<T>> {
  const { rows } = await db.query<T & { total: number }>(
    sql, [centre.lat, centre.lng, b.west, b.south, b.east, b.north, limit],
  );
  return { rows, total: rows[0]?.total ?? 0 };
}

const policeInBounds = (centre: { lat: number; lng: number }, b: Bounds, limit: number) =>
  queryInBounds<PoliceStationRow>(POLICE_BOUNDS_SQL, centre, b, limit);

const hospitalsInBounds = (centre: { lat: number; lng: number }, b: Bounds, limit: number) =>
  queryInBounds<HospitalRow>(HOSPITAL_BOUNDS_SQL, centre, b, limit);

function stripGeom<T>(rows: (T & { geom?: unknown })[]): T[] {
  return rows.map(({ geom: _geom, ...rest }) => rest as T);
}

async function findPoliceStations(lat: number, lng: number, radiusM: number | null, limit: number): Promise<PoliceStationRow[]> {
  const result = await db.query<PoliceStationRow & { geom: unknown }>(POLICE_SQL, [lat, lng, radiusM, limit]);
  return stripGeom<PoliceStationRow>(result.rows);
}

async function findHospitals(lat: number, lng: number, radiusM: number | null, limit: number): Promise<HospitalRow[]> {
  const result = await db.query<HospitalRow & { geom: unknown }>(HOSPITAL_SQL, [lat, lng, radiusM, limit]);
  return stripGeom<HospitalRow>(result.rows);
}

async function nearestPoliceStation(lat: number, lng: number): Promise<PoliceStationRow | null> {
  return (await findPoliceStations(lat, lng, null, 1))[0] ?? null;
}

async function nearestHospital(lat: number, lng: number): Promise<HospitalRow | null> {
  return (await findHospitals(lat, lng, null, 1))[0] ?? null;
}

/**
 * Police stations and hospitals within `radiusM` of a path (a LineString
 * built from parallel lat/lng arrays). Geography distance, GIST prefilter.
 */
async function countNearPath(
  lats: readonly number[], lngs: readonly number[], radiusM: number,
): Promise<{ police: Array<{ name: string; distance_m: number }>; hospitals: Array<{ name: string; distance_m: number }> }> {
  if (lats.length < 2) return { police: [], hospitals: [] };
  const { rows } = await db.query<{ kind: 'police' | 'hospital'; name: string; distance_m: number }>(
    `WITH line AS (
       SELECT ST_SetSRID(ST_MakeLine(ARRAY(
                SELECT ST_MakePoint(t.lng, t.lat)
                  FROM unnest($1::float8[], $2::float8[]) WITH ORDINALITY AS t(lat, lng, ord)
                 ORDER BY t.ord)), 4326) AS g
     )
     SELECT 'police'::text AS kind, p.name, ROUND(ST_Distance(p.geom::geography, line.g::geography))::int AS distance_m
       FROM police_stations p, line
      WHERE ST_DWithin(p.geom::geography, line.g::geography, $3)
     UNION ALL
     SELECT 'hospital', h.name, ROUND(ST_Distance(h.geom::geography, line.g::geography))::int
       FROM hospitals h, line
      WHERE ST_DWithin(h.geom::geography, line.g::geography, $3)
     ORDER BY distance_m`,
    [lats, lngs, radiusM],
  );
  return {
    police:    rows.filter((r) => r.kind === 'police').map(({ name, distance_m }) => ({ name, distance_m })),
    hospitals: rows.filter((r) => r.kind === 'hospital').map(({ name, distance_m }) => ({ name, distance_m })),
  };
}

export const emergencyRepository = {
  countNearPath,
  findPoliceStations,
  findHospitals,
  policeInBounds,
  hospitalsInBounds,
  nearestPoliceStation,
  nearestHospital,
} as const;
