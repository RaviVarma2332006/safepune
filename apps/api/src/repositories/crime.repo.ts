/**
 * SafePune — Crime & incident repository
 * =======================================
 * SQL over crime_records (ward-month aggregates with a point geometry) and
 * user_reports. Parameterised queries only.
 *
 * Spatial pattern used throughout:
 *   ST_DWithin(geom, pt, <degrees>)                      ← GIST-index prefilter
 *   AND ST_DWithin(geom::geography, pt::geography, <m>)  ← exact metres
 * The degree radius is metres / 100 000 × 1.2, which over-covers Pune's
 * latitude (1° lat ≈ 111 km, 1° lng ≈ 105.6 km at 18.5°N).
 */

import { db } from '@/lib/db';
import type { Bounds } from '@/lib/geo';

/** crime_type values grouped into the algorithm's four count inputs. */
export const CRIME_GROUPS = Object.freeze({
  harassment:  ['harassment', 'stalking', 'eve_teasing', 'molestation'],
  assault:     ['assault', 'rape', 'domestic_violence', 'kidnapping', 'murder'],
  trafficking: ['trafficking'],
  general:     ['theft', 'robbery', 'other'],
});

/** Heatmap chip → crime_type values. `all` = no filter. */
export const HEATMAP_TYPE_GROUPS = Object.freeze({
  harassment: ['harassment', 'eve_teasing', 'molestation'],
  assault:    ['assault', 'rape', 'domestic_violence', 'kidnapping', 'murder'],
  theft:      ['theft', 'robbery'],
  stalking:   ['stalking'],
});

export const SYNTHETIC_REFERENCE_PREFIX = 'SYNTHETIC DEMO DATA';

export interface NearbyCrimeAggregate {
  /** Recency-weighted case counts per algorithm input. */
  harassment:    number;
  assault:       number;
  trafficking:   number;
  general:       number;
  /** Raw (unweighted) totals, for data_basis. */
  records:       number;
  cases:         number;
  sampleRecords: number;
}

interface NearbyCrimeRow {
  harassment: string | null; assault: string | null; trafficking: string | null; general: string | null;
  records: string; cases: string | null; sample_records: string;
}

/**
 * Sum crime cases within radiusM of a point over the last `months` calendar
 * months (current month included). Each record is weighted by
 * 0.5 ^ (months_ago / halfLifeMonths) — recent incidents count more.
 */
async function aggregateNearby(
  lat: number, lng: number, radiusM: number, months: number, halfLifeMonths: number,
): Promise<NearbyCrimeAggregate> {
  const result = await db.query<NearbyCrimeRow>(
    `WITH pt AS (SELECT ST_SetSRID(ST_MakePoint($2, $1), 4326) AS g),
     recs AS (
       SELECT cr.crime_type::text AS crime_type,
              cr.case_count,
              ((date_part('year', now()) * 12 + date_part('month', now()))
                - (cr.year * 12 + GREATEST(cr.month, 1)))::float8 AS months_ago,
              COALESCE(cr.source_reference LIKE $9 || '%', FALSE) AS synthetic
         FROM crime_records cr, pt
        WHERE cr.geom IS NOT NULL
          AND ST_DWithin(cr.geom, pt.g, $3::float8 / 100000.0 * 1.2)
          AND ST_DWithin(cr.geom::geography, pt.g::geography, $3::float8)
          AND make_date(cr.year, GREATEST(cr.month, 1), 1)
                >= (date_trunc('month', now()) - make_interval(months => $4::int - 1))::date
     )
     SELECT
       SUM(case_count * power(0.5, months_ago / $5::float8)) FILTER (WHERE crime_type = ANY($6::text[])) AS harassment,
       SUM(case_count * power(0.5, months_ago / $5::float8)) FILTER (WHERE crime_type = ANY($7::text[])) AS assault,
       SUM(case_count * power(0.5, months_ago / $5::float8)) FILTER (WHERE crime_type = 'trafficking')    AS trafficking,
       SUM(case_count * power(0.5, months_ago / $5::float8)) FILTER (WHERE crime_type = ANY($8::text[])) AS general,
       COUNT(*)                                AS records,
       SUM(case_count)                         AS cases,
       COUNT(*) FILTER (WHERE synthetic)       AS sample_records
     FROM recs`,
    [lat, lng, radiusM, months, halfLifeMonths,
     CRIME_GROUPS.harassment, CRIME_GROUPS.assault, CRIME_GROUPS.general, SYNTHETIC_REFERENCE_PREFIX],
  );
  const r = result.rows[0];
  return {
    harassment:    Number(r.harassment ?? 0),
    assault:       Number(r.assault ?? 0),
    trafficking:   Number(r.trafficking ?? 0),
    general:       Number(r.general ?? 0),
    records:       Number(r.records),
    cases:         Number(r.cases ?? 0),
    sampleRecords: Number(r.sample_records),
  };
}

/** Non-rejected community reports within radiusM created in the last `months` months. */
async function countUserReportsNearby(lat: number, lng: number, radiusM: number, months: number): Promise<number> {
  const result = await db.query<{ n: string }>(
    `WITH pt AS (SELECT ST_SetSRID(ST_MakePoint($2, $1), 4326) AS g)
     SELECT COUNT(*) AS n
       FROM user_reports ur, pt
      WHERE ur.status <> 'rejected'
        AND ST_DWithin(ur.geom, pt.g, $3::float8 / 100000.0 * 1.2)
        AND ST_DWithin(ur.geom::geography, pt.g::geography, $3::float8)
        AND ur.occurred_at >= now() - make_interval(months => $4::int)`,
    [lat, lng, radiusM, months],
  );
  return Number(result.rows[0].n);
}

export interface HeatmapPointRow {
  lat:       number;
  lng:       number;
  weight:    number;
  cases:     number;
  synthetic: boolean;
}

/**
 * Severity-weighted crime points, aggregated on a 4-decimal (~11 m) grid.
 * types = null → every crime type. bounds = null → all of Pune.
 */
async function heatmapPoints(
  types: readonly string[] | null, months: number, bounds: Bounds | null, limit: number,
): Promise<HeatmapPointRow[]> {
  const result = await db.query<{ lat: number; lng: number; weight: string; cases: string; synthetic: boolean }>(
    `SELECT ROUND(cr.lat::numeric, 4)::float8                         AS lat,
            ROUND(cr.lng::numeric, 4)::float8                         AS lng,
            SUM(cr.case_count * cr.severity_weight)                   AS weight,
            SUM(cr.case_count)                                        AS cases,
            BOOL_OR(COALESCE(cr.source_reference LIKE $8 || '%', FALSE)) AS synthetic
       FROM crime_records cr
      WHERE cr.geom IS NOT NULL
        AND ($1::text[] IS NULL OR cr.crime_type::text = ANY($1::text[]))
        AND make_date(cr.year, GREATEST(cr.month, 1), 1)
              >= (date_trunc('month', now()) - make_interval(months => $2::int - 1))::date
        AND ($3::float8 IS NULL
             OR cr.geom && ST_MakeEnvelope($6::float8, $4::float8, $5::float8, $3::float8, 4326))
      GROUP BY 1, 2
     HAVING SUM(cr.case_count) > 0
      ORDER BY weight DESC
      LIMIT $7`,
    [types, months, bounds?.north ?? null, bounds?.south ?? null, bounds?.east ?? null, bounds?.west ?? null,
     limit, SYNTHETIC_REFERENCE_PREFIX],
  );
  return result.rows.map((r) => ({
    lat: r.lat, lng: r.lng, weight: Number(r.weight), cases: Number(r.cases), synthetic: r.synthetic,
  }));
}

export const crimeRepository = {
  aggregateNearby,
  countUserReportsNearby,
  heatmapPoints,
} as const;
