-- =============================================================================
-- SafePune: Table 4 of 7 — crime_records
-- Description : Aggregated historical crime statistics sourced from NCRB,
--               Pune Police FIR data, and PMC open data. Stored at
--               ward/month granularity — no individual PII. This is the
--               primary input to the safety score engine's crime factor.
-- Run order   : 4 (no foreign key dependencies — ward is denormalised)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Enum types
-- -----------------------------------------------------------------------------
DO $$ BEGIN
  CREATE TYPE crime_type AS ENUM (
    'harassment',
    'stalking',
    'assault',
    'rape',
    'robbery',
    'theft',
    'molestation',
    'murder',
    'kidnapping',
    'trafficking',
    'domestic_violence',
    'eve_teasing',
    'other'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE crime_data_source AS ENUM (
    'ncrb',
    'pune_police',
    'pmc',
    'maharashtra_scr',
    'manual',
    'ngo_partner'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- -----------------------------------------------------------------------------
-- 2. Main table
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS crime_records (
  id                   UUID          PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Geography (denormalised for query performance — no JOIN to locations needed)
  ward_name            VARCHAR(100)  NOT NULL,
  ward_number          SMALLINT,

  -- Approximate centroid of the ward (used for spatial proximity queries)
  lat                  DOUBLE PRECISION,
  lng                  DOUBLE PRECISION,
  geom                 GEOMETRY(Point, 4326),          -- Ward centroid

  -- Time period
  year                 SMALLINT      NOT NULL,
  month                SMALLINT      NOT NULL,          -- 1-12

  -- Crime classification
  crime_type           crime_type    NOT NULL,
  case_count           INTEGER       NOT NULL DEFAULT 0,

  -- Severity weight applied during scoring (higher = worse impact on score)
  -- Default weights by type are enforced at application layer but stored here
  -- for auditability and potential override by city admin.
  severity_weight      NUMERIC(4,2)  NOT NULL DEFAULT 1.00,

  -- Source
  source               crime_data_source NOT NULL,
  source_reference     TEXT,                           -- URL or file reference

  -- Quality flags
  is_verified          BOOLEAN       NOT NULL DEFAULT FALSE,
  is_estimated         BOOLEAN       NOT NULL DEFAULT FALSE, -- TRUE for interpolated data

  -- Audit
  imported_at          TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ   NOT NULL DEFAULT NOW(),

  -- Constraints
  CONSTRAINT cr_month_range   CHECK (month  BETWEEN 1 AND 12),
  CONSTRAINT cr_year_range    CHECK (year   BETWEEN 2010 AND 2030),
  CONSTRAINT cr_count_positive CHECK (case_count >= 0),
  CONSTRAINT cr_weight_range   CHECK (severity_weight BETWEEN 0.1 AND 10.0),

  -- Prevent duplicate imports of the same data point
  CONSTRAINT cr_unique_ward_period_type_source
    UNIQUE (ward_name, year, month, crime_type, source)
);

-- -----------------------------------------------------------------------------
-- 3. updated_at trigger
-- -----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS set_crime_records_updated_at ON crime_records;
CREATE TRIGGER set_crime_records_updated_at
  BEFORE UPDATE ON crime_records
  FOR EACH ROW EXECUTE FUNCTION trigger_set_updated_at();

-- -----------------------------------------------------------------------------
-- 4. Indexes
-- -----------------------------------------------------------------------------

-- Spatial index on ward centroid (used when scoring engine joins crime data
-- to a user-queried coordinate)
CREATE INDEX IF NOT EXISTS cr_geom_idx
  ON crime_records USING GIST (geom)
  WHERE geom IS NOT NULL;

-- Primary query pattern: crime counts for a ward in a date range
CREATE INDEX IF NOT EXISTS cr_ward_period_idx
  ON crime_records (ward_name, year, month);

-- Filter by crime type for type-specific heatmap layers
CREATE INDEX IF NOT EXISTS cr_crime_type_idx
  ON crime_records (crime_type);

-- Scoring engine reads only verified records
CREATE INDEX IF NOT EXISTS cr_verified_idx
  ON crime_records (is_verified)
  WHERE is_verified = TRUE;

-- Compound: the most common scoring query —
-- "verified records for this ward in the last 12 months"
CREATE INDEX IF NOT EXISTS cr_ward_year_verified_idx
  ON crime_records (ward_name, year, is_verified);

-- Source tracking for pipeline deduplication
CREATE INDEX IF NOT EXISTS cr_source_idx
  ON crime_records (source, imported_at DESC);

-- -----------------------------------------------------------------------------
-- 5. Helper view: aggregated crime score per ward per year
-- -----------------------------------------------------------------------------
-- Pre-aggregates the weighted crime total used by the scoring engine.
-- Refreshed via a scheduled job after each data import.

CREATE OR REPLACE VIEW v_ward_crime_summary AS
SELECT
  ward_name,
  year,
  SUM(case_count)                                        AS total_cases,
  SUM(case_count * severity_weight)                      AS weighted_total,
  SUM(CASE WHEN crime_type IN ('harassment','eve_teasing','stalking','molestation')
           THEN case_count * severity_weight ELSE 0 END) AS women_specific_weighted,
  SUM(CASE WHEN crime_type IN ('assault','rape','murder','kidnapping')
           THEN case_count * severity_weight ELSE 0 END) AS violent_weighted,
  COUNT(DISTINCT crime_type)                             AS crime_types_count,
  MAX(imported_at)                                       AS last_import
FROM crime_records
WHERE is_verified = TRUE
GROUP BY ward_name, year;

-- -----------------------------------------------------------------------------
-- 6. Sample data — realistic ward-level crime counts for Pune
-- -----------------------------------------------------------------------------
-- Data is synthetic but statistically plausible based on publicly available
-- NCRB Maharashtra state reports. Not real case-level data.

INSERT INTO crime_records (
  ward_name, ward_number, lat, lng, geom,
  year, month, crime_type, case_count,
  severity_weight, source, is_verified
) VALUES

  -- ======================== Shivajinagar (medium risk) ========================
  ('Shivajinagar', 12, 18.5308, 73.8474, ST_SetSRID(ST_MakePoint(73.8474, 18.5308), 4326),
   2024,  1, 'harassment',       3, 2.00, 'pune_police', TRUE),
  ('Shivajinagar', 12, 18.5308, 73.8474, ST_SetSRID(ST_MakePoint(73.8474, 18.5308), 4326),
   2024,  1, 'theft',            7, 1.00, 'pune_police', TRUE),
  ('Shivajinagar', 12, 18.5308, 73.8474, ST_SetSRID(ST_MakePoint(73.8474, 18.5308), 4326),
   2024,  1, 'assault',         2, 1.50, 'pune_police', TRUE),
  ('Shivajinagar', 12, 18.5308, 73.8474, ST_SetSRID(ST_MakePoint(73.8474, 18.5308), 4326),
   2024,  2, 'harassment',       4, 2.00, 'pune_police', TRUE),
  ('Shivajinagar', 12, 18.5308, 73.8474, ST_SetSRID(ST_MakePoint(73.8474, 18.5308), 4326),
   2024,  2, 'theft',            9, 1.00, 'pune_police', TRUE),
  ('Shivajinagar', 12, 18.5308, 73.8474, ST_SetSRID(ST_MakePoint(73.8474, 18.5308), 4326),
   2024,  3, 'harassment',       2, 2.00, 'pune_police', TRUE),
  ('Shivajinagar', 12, 18.5308, 73.8474, ST_SetSRID(ST_MakePoint(73.8474, 18.5308), 4326),
   2024,  3, 'eve_teasing',      5, 1.80, 'pune_police', TRUE),
  ('Shivajinagar', 12, 18.5308, 73.8474, ST_SetSRID(ST_MakePoint(73.8474, 18.5308), 4326),
   2024,  4, 'robbery',         3, 1.50, 'pune_police', TRUE),
  ('Shivajinagar', 12, 18.5308, 73.8474, ST_SetSRID(ST_MakePoint(73.8474, 18.5308), 4326),
   2023, 12, 'harassment',       6, 2.00, 'ncrb',        TRUE),
  ('Shivajinagar', 12, 18.5308, 73.8474, ST_SetSRID(ST_MakePoint(73.8474, 18.5308), 4326),
   2023, 12, 'assault',          4, 1.50, 'ncrb',        TRUE),

  -- ======================== Budhwar Peth (high risk) ==========================
  ('Budhwar Peth', 2, 18.5147, 73.8553, ST_SetSRID(ST_MakePoint(73.8553, 18.5147), 4326),
   2024,  1, 'harassment',      14, 2.00, 'pune_police', TRUE),
  ('Budhwar Peth', 2, 18.5147, 73.8553, ST_SetSRID(ST_MakePoint(73.8553, 18.5147), 4326),
   2024,  1, 'trafficking',      3, 4.00, 'pune_police', TRUE),
  ('Budhwar Peth', 2, 18.5147, 73.8553, ST_SetSRID(ST_MakePoint(73.8553, 18.5147), 4326),
   2024,  1, 'assault',         8, 1.50, 'pune_police', TRUE),
  ('Budhwar Peth', 2, 18.5147, 73.8553, ST_SetSRID(ST_MakePoint(73.8553, 18.5147), 4326),
   2024,  1, 'robbery',         11, 1.50, 'pune_police', TRUE),
  ('Budhwar Peth', 2, 18.5147, 73.8553, ST_SetSRID(ST_MakePoint(73.8553, 18.5147), 4326),
   2024,  2, 'harassment',      12, 2.00, 'pune_police', TRUE),
  ('Budhwar Peth', 2, 18.5147, 73.8553, ST_SetSRID(ST_MakePoint(73.8553, 18.5147), 4326),
   2024,  2, 'molestation',      6, 2.50, 'pune_police', TRUE),
  ('Budhwar Peth', 2, 18.5147, 73.8553, ST_SetSRID(ST_MakePoint(73.8553, 18.5147), 4326),
   2024,  3, 'rape',             2, 5.00, 'pune_police', TRUE),
  ('Budhwar Peth', 2, 18.5147, 73.8553, ST_SetSRID(ST_MakePoint(73.8553, 18.5147), 4326),
   2024,  3, 'trafficking',      2, 4.00, 'pune_police', TRUE),
  ('Budhwar Peth', 2, 18.5147, 73.8553, ST_SetSRID(ST_MakePoint(73.8553, 18.5147), 4326),
   2023, 12, 'harassment',      18, 2.00, 'ncrb',        TRUE),

  -- ======================== Kothrud (safe) ====================================
  ('Kothrud', 22, 18.5074, 73.8077, ST_SetSRID(ST_MakePoint(73.8077, 18.5074), 4326),
   2024,  1, 'theft',            3, 1.00, 'pune_police', TRUE),
  ('Kothrud', 22, 18.5074, 73.8077, ST_SetSRID(ST_MakePoint(73.8077, 18.5074), 4326),
   2024,  1, 'harassment',       1, 2.00, 'pune_police', TRUE),
  ('Kothrud', 22, 18.5074, 73.8077, ST_SetSRID(ST_MakePoint(73.8077, 18.5074), 4326),
   2024,  2, 'theft',            2, 1.00, 'pune_police', TRUE),
  ('Kothrud', 22, 18.5074, 73.8077, ST_SetSRID(ST_MakePoint(73.8077, 18.5074), 4326),
   2024,  3, 'harassment',       1, 2.00, 'pune_police', TRUE),
  ('Kothrud', 22, 18.5074, 73.8077, ST_SetSRID(ST_MakePoint(73.8077, 18.5074), 4326),
   2024,  3, 'robbery',          1, 1.50, 'pune_police', TRUE),

  -- ======================== Aundh (safe) ======================================
  ('Aundh', 18, 18.5583, 73.8080, ST_SetSRID(ST_MakePoint(73.8080, 18.5583), 4326),
   2024,  1, 'theft',            2, 1.00, 'pune_police', TRUE),
  ('Aundh', 18, 18.5583, 73.8080, ST_SetSRID(ST_MakePoint(73.8080, 18.5583), 4326),
   2024,  1, 'harassment',       1, 2.00, 'pune_police', TRUE),
  ('Aundh', 18, 18.5583, 73.8080, ST_SetSRID(ST_MakePoint(73.8080, 18.5583), 4326),
   2024,  2, 'eve_teasing',      2, 1.80, 'pune_police', TRUE),
  ('Aundh', 18, 18.5583, 73.8080, ST_SetSRID(ST_MakePoint(73.8080, 18.5583), 4326),
   2023, 12, 'theft',            3, 1.00, 'ncrb',        TRUE),

  -- ======================== Hadapsar (moderate) ===============================
  ('Hadapsar', 32, 18.5018, 73.9265, ST_SetSRID(ST_MakePoint(73.9265, 18.5018), 4326),
   2024,  1, 'harassment',       6, 2.00, 'pune_police', TRUE),
  ('Hadapsar', 32, 18.5018, 73.9265, ST_SetSRID(ST_MakePoint(73.9265, 18.5018), 4326),
   2024,  1, 'theft',            9, 1.00, 'pune_police', TRUE),
  ('Hadapsar', 32, 18.5018, 73.9265, ST_SetSRID(ST_MakePoint(73.9265, 18.5018), 4326),
   2024,  1, 'assault',          4, 1.50, 'pune_police', TRUE),
  ('Hadapsar', 32, 18.5018, 73.9265, ST_SetSRID(ST_MakePoint(73.9265, 18.5018), 4326),
   2024,  2, 'robbery',          5, 1.50, 'pune_police', TRUE),
  ('Hadapsar', 32, 18.5018, 73.9265, ST_SetSRID(ST_MakePoint(73.9265, 18.5018), 4326),
   2024,  3, 'molestation',      3, 2.50, 'pune_police', TRUE),
  ('Hadapsar', 32, 18.5018, 73.9265, ST_SetSRID(ST_MakePoint(73.9265, 18.5018), 4326),
   2023, 12, 'harassment',       8, 2.00, 'ncrb',        TRUE),

  -- ======================== Koregaon Park (low-moderate) ======================
  ('Koregaon Park', 6, 18.5426, 73.8907, ST_SetSRID(ST_MakePoint(73.8907, 18.5426), 4326),
   2024,  1, 'theft',            5, 1.00, 'pune_police', TRUE),
  ('Koregaon Park', 6, 18.5426, 73.8907, ST_SetSRID(ST_MakePoint(73.8907, 18.5426), 4326),
   2024,  1, 'harassment',       2, 2.00, 'pune_police', TRUE),
  ('Koregaon Park', 6, 18.5426, 73.8907, ST_SetSRID(ST_MakePoint(73.8907, 18.5426), 4326),
   2024,  2, 'assault',          1, 1.50, 'pune_police', TRUE),
  ('Koregaon Park', 6, 18.5426, 73.8907, ST_SetSRID(ST_MakePoint(73.8907, 18.5426), 4326),
   2024,  2, 'robbery',          3, 1.50, 'pune_police', TRUE)

ON CONFLICT (ward_name, year, month, crime_type, source) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 7. Verification
-- -----------------------------------------------------------------------------
-- SELECT ward_name, SUM(case_count) AS total FROM crime_records GROUP BY ward_name ORDER BY total DESC;
-- SELECT * FROM v_ward_crime_summary ORDER BY weighted_total DESC LIMIT 5;
-- SELECT crime_type, SUM(case_count) FROM crime_records GROUP BY crime_type ORDER BY SUM(case_count) DESC;