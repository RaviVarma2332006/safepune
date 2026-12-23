/**
 * SafePune — Emergency services repository (police_stations, hospitals)
 * ======================================================================
 * Radius search = ST_DWithin (index prefilter in degrees + exact geography
 * metres). Ordering = KNN (`geom <-> pt`, GIST index) to pick candidates,
 * then exact geography distance for the final order and distance_m.
 */

import { db } from '@/lib/db';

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

export const emergencyRepository = {
  findPoliceStations,
  findHospitals,
  nearestPoliceStation,
  nearestHospital,
} as const;
