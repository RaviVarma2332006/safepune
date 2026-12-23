-- =============================================================================
-- FILE: database/migrations/003_create_locations.sql
-- SafePune — Locations migration
-- =============================================================================
-- Creates:
--   ENUM type   : location_type
--   TABLES      : locations, crime_records, trafficking_cases
--   INDEXES     : 14 spatial (GIST), B-tree, covering, and GIN indexes
--   TRIGGER     : set_updated_at() applied to locations table
--   CONSTRAINTS : Pune bounding box CHECK, PostGIS geometry generated column
--   FUNCTION    : pune_bounds_check() reusable bounding box validator
--
-- Prerequisites:
--   001_enable_extensions.sql  (postgis, uuid-ossp, pg_trgm)
--   002_create_users.sql        (set_updated_at trigger function)
--
-- PostGIS note:
--   The geom column is a GENERATED ALWAYS AS column that derives the
--   PostGIS Point from the lat/lng columns. This guarantees geom is always
--   consistent with lat/lng without requiring the application to compute it.
--
-- Bounding box:
--   Pune city limits: lat 18.43–18.63, lng 73.73–73.99
--   All geometry is stored in SRID 4326 (WGS-84 decimal degrees)
--   Distance queries use ::geography cast for accurate metre-based results
-- =============================================================================

-- -----------------------------------------------------------------------------
-- SECTION 1 — ENUM TYPE: location_type
-- Classifies what kind of place a locations row represents.
-- Controls which map layers and search results the row appears in.
-- -----------------------------------------------------------------------------

DO $$ BEGIN
    CREATE TYPE location_type AS ENUM (
        'ward',           -- PMC administrative ward boundary
        'neighbourhood',  -- Named neighbourhood within a ward
        'landmark',       -- Named point of interest (college, market, temple)
        'junction',       -- Road junction / intersection
        'transit_hub'     -- Bus stand, metro station, railway station
    );
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'Type location_type already exists — skipping';
END $$;

-- -----------------------------------------------------------------------------
-- SECTION 2 — ENUM TYPE: crime_data_source
-- Tracks the provenance of every crime_records row for data quality auditing.
-- -----------------------------------------------------------------------------

DO $$ BEGIN
    CREATE TYPE crime_data_source AS ENUM (
        'ncrb',         -- National Crime Records Bureau annual report
        'pune_police',  -- Pune Police Commissionerate (RTI / MOU data)
        'pmc',          -- Pune Municipal Corporation open data
        'ngo',          -- NGO-supplied verified data
        'manual'        -- Entered manually by city_admin or moderator
    );
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'Type crime_data_source already exists — skipping';
END $$;

-- -----------------------------------------------------------------------------
-- SECTION 3 — ENUM TYPE: crime_type
-- Categories match NCRB classification scheme so data can be joined
-- directly with NCRB CSV imports without remapping.
-- -----------------------------------------------------------------------------

DO $$ BEGIN
    CREATE TYPE crime_type AS ENUM (
        'harassment',        -- Eve-teasing, verbal / non-verbal sexual harassment
        'stalking',          -- Physical or digital stalking
        'assault',           -- Physical assault, battery
        'molestation',       -- Sexual molestation (POCSO / IPC 354)
        'robbery',           -- Robbery with or without weapon
        'theft',             -- Theft without confrontation
        'trafficking',       -- Human trafficking (covered in detail in trafficking_cases)
        'murder',            -- Homicide
        'domestic_violence', -- Domestic violence / dowry harassment
        'other'              -- Catch-all for IPC sections not listed above
    );
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'Type crime_type already exists — skipping';
END $$;

-- -----------------------------------------------------------------------------
-- SECTION 4 — FUNCTION: pune_bounds_check(lat, lng)
-- Reusable bounding box validator for the Pune city limits.
-- Referenced by CHECK constraints on both locations and incident tables.
-- Defined as IMMUTABLE so PostgreSQL can inline it in CHECK constraints
-- and the query planner can use constraint exclusion.
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION pune_bounds_check(p_lat DOUBLE PRECISION, p_lng DOUBLE PRECISION)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
    SELECT
        p_lat BETWEEN 18.43 AND 18.63
        AND p_lng BETWEEN 73.73 AND 73.99;
$$;

COMMENT ON FUNCTION pune_bounds_check(DOUBLE PRECISION, DOUBLE PRECISION) IS
    'Returns TRUE if the coordinate lies within the Pune city bounding box '
    '(lat 18.43–18.63, lng 73.73–73.99). Used in CHECK constraints and WHERE clauses.';

-- -----------------------------------------------------------------------------
-- SECTION 5 — TABLE: locations
-- Named places in Pune. The spatial anchor for all safety scoring.
-- Every safety score, incident report, and emergency service proximity
-- calculation references a row in this table.
--
-- Performance design:
--   • geom is a GENERATED column derived from lat/lng — always in sync
--   • GIST index on geom enables <-> (KNN), ST_DWithin, ST_Distance
--   • GIN trigram index on name enables fast ILIKE search with ranking
--   • Covering index on id INCLUDE columns avoids heap fetch for profile fetches
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS locations (

    id                      UUID                NOT NULL DEFAULT gen_random_uuid(),

    -- Primary display name (English)
    name                    VARCHAR(200)        NOT NULL,

    -- Marathi transliteration (shown when preferred_language = 'mr')
    name_mr                 VARCHAR(200)        NULL,

    -- Hindi transliteration (shown when preferred_language = 'hi')
    name_hi                 VARCHAR(200)        NULL,

    -- Classification — controls map layer and search result grouping
    location_type           location_type       NOT NULL DEFAULT 'neighbourhood',

    -- PMC administrative ward name (e.g. 'Kothrud')
    ward_name               VARCHAR(100)        NULL,

    -- PMC ward number (1–128 for Pune city)
    ward_number             SMALLINT            NULL,

    -- WGS-84 decimal degrees — stored as individual columns for raw-value access
    lat                     DOUBLE PRECISION    NOT NULL,
    lng                     DOUBLE PRECISION    NOT NULL,

    -- PostGIS Point geometry — GENERATED from lat/lng so they are always in sync.
    -- Use this column for all spatial queries (ST_DWithin, ST_Distance, <->).
    -- SRID 4326 = WGS-84 (same as GPS / Google Maps).
    geom                    GEOMETRY(Point, 4326) NOT NULL
                            GENERATED ALWAYS AS (
                                ST_SetSRID(ST_MakePoint(lng, lat), 4326)
                            ) STORED,

    -- Optional polygon defining the zone / ward boundary.
    -- Used for "is this coordinate inside this ward?" containment queries.
    -- NULL for point landmarks; present for wards and neighbourhoods.
    boundary_geom           GEOMETRY(Polygon, 4326) NULL,

    -- ── Infrastructure data sourced from PMC and PSCDL ───────────────────────

    -- People per km² for the surrounding area. Used in density safety factor.
    population_density      INTEGER             NULL
        CHECK (population_density >= 0),

    -- TRUE if the PMC / PSCDL street light dataset confirms lighting on this road
    has_street_lighting     BOOLEAN             NULL,

    -- Percentage of road segment covered by street lights (0–100)
    lighting_coverage_pct   SMALLINT            NULL
        CHECK (lighting_coverage_pct BETWEEN 0 AND 100),

    -- TRUE if ITMS / PSCDL confirms CCTV camera coverage at this location
    has_cctv                BOOLEAN             NULL,

    -- Composite public transport score (0–10):
    -- Number of bus stops / metro stations within 500m, normalised to 0–10
    public_transport_score  SMALLINT            NULL
        CHECK (public_transport_score BETWEEN 0 AND 10),

    -- Audit timestamps
    created_at              TIMESTAMPTZ         NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ         NOT NULL DEFAULT NOW(),

    -- ── Constraints ──────────────────────────────────────────────────────────

    CONSTRAINT locations_pkey
        PRIMARY KEY (id),

    CONSTRAINT locations_name_min_length
        CHECK (LENGTH(TRIM(name)) >= 2),

    -- Latitude range — standard WGS-84 bounds
    CONSTRAINT locations_lat_range
        CHECK (lat BETWEEN -90 AND 90),

    -- Longitude range — standard WGS-84 bounds
    CONSTRAINT locations_lng_range
        CHECK (lng BETWEEN -180 AND 180),

    -- Pune bounding box — enforced via the reusable function above.
    -- Prevents accidental insertion of locations outside Pune city limits.
    CONSTRAINT locations_pune_bounds
        CHECK (pune_bounds_check(lat, lng)),

    -- Ward number must be in valid PMC range if provided
    CONSTRAINT locations_ward_number_range
        CHECK (ward_number IS NULL OR ward_number BETWEEN 1 AND 200)

);

-- ── Spatial Indexes — locations ───────────────────────────────────────────────

-- PRIMARY SPATIAL INDEX: all PostGIS operators (ST_DWithin, ST_Distance,
-- KNN <-> operator for nearest-location queries in the score service)
CREATE INDEX IF NOT EXISTS idx_locations_geom_gist
    ON locations USING GIST (geom);

-- BOUNDARY QUERIES: ward containment check (ST_Within, ST_Intersects)
-- Partial — only rows that actually have a boundary polygon
CREATE INDEX IF NOT EXISTS idx_locations_boundary_gist
    ON locations USING GIST (boundary_geom)
    WHERE boundary_geom IS NOT NULL;

-- ── Search Indexes — locations ────────────────────────────────────────────────

-- NAME SEARCH: full-text search input on search page (English names)
-- pg_trgm supports ILIKE patterns with similarity ranking
CREATE INDEX IF NOT EXISTS idx_locations_name_trgm
    ON locations USING GIN (name gin_trgm_ops);

-- MARATHI NAME SEARCH: for preferred_language = 'mr' users
CREATE INDEX IF NOT EXISTS idx_locations_name_mr_trgm
    ON locations USING GIN (name_mr gin_trgm_ops)
    WHERE name_mr IS NOT NULL;

-- WARD FILTER: admin panel and score engine ward-level aggregation
CREATE INDEX IF NOT EXISTS idx_locations_ward_name
    ON locations (ward_name)
    WHERE ward_name IS NOT NULL;

-- WARD NUMBER LOOKUP: joining with PMC ward data
CREATE INDEX IF NOT EXISTS idx_locations_ward_number
    ON locations (ward_number)
    WHERE ward_number IS NOT NULL;

-- LOCATION TYPE FILTER: rendering specific map layers
-- e.g. "show only transit_hubs" for the transport availability factor
CREATE INDEX IF NOT EXISTS idx_locations_type
    ON locations (location_type);

-- COVERING INDEX: GET /api/v1/maps/locations/:id — avoids heap fetch
-- for the most common location detail page query
CREATE INDEX IF NOT EXISTS idx_locations_id_covering
    ON locations (id)
    INCLUDE (
        name, name_mr, ward_name, ward_number,
        lat, lng, location_type,
        has_street_lighting, lighting_coverage_pct,
        public_transport_score, population_density
    );

-- ── Trigger — locations ───────────────────────────────────────────────────────

DROP TRIGGER IF EXISTS trg_locations_set_updated_at ON locations;
CREATE TRIGGER trg_locations_set_updated_at
    BEFORE UPDATE ON locations
    FOR EACH ROW
    EXECUTE FUNCTION set_updated_at();

-- ── Comments — locations ──────────────────────────────────────────────────────

COMMENT ON TABLE  locations                      IS 'Named places in Pune. Spatial anchor for safety scores, incidents, and emergency service proximity.';
COMMENT ON COLUMN locations.geom                 IS 'PostGIS Point GENERATED from lat/lng. Always use this for spatial queries, never raw lat/lng.';
COMMENT ON COLUMN locations.boundary_geom        IS 'Optional ward/neighbourhood polygon for containment queries (ST_Within).';
COMMENT ON COLUMN locations.lighting_coverage_pct IS 'Street lighting coverage 0–100%. Sourced from Pune Smart City (PSCDL) smart LED dataset.';
COMMENT ON COLUMN locations.public_transport_score IS 'Composite 0–10 score: bus stops + metro stations within 500m, normalised. Higher = safer.';

-- -----------------------------------------------------------------------------
-- SECTION 6 — TABLE: crime_records
-- Aggregated historical crime statistics at ward/month granularity.
-- NOT individual incident records — those are in user_reports (migration 003).
-- Sourced from NCRB, Pune Police (RTI), and PMC open data.
--
-- Granularity: one row = one crime type in one ward for one calendar month
-- from one data source. This prevents PII leakage and matches the granularity
-- of government sources.
--
-- UNIQUE constraint prevents the data pipeline from creating duplicates
-- when the same CSV is re-imported. Use ON CONFLICT DO UPDATE to refresh
-- case_count without creating duplicate rows.
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS crime_records (

    id                  UUID                NOT NULL DEFAULT gen_random_uuid(),

    -- Which Pune ward this record covers
    location_id         UUID                NOT NULL,

    crime_type          crime_type          NOT NULL,

    -- Calendar year. Valid from 2010 (earliest NCRB data available) to 2030.
    year                SMALLINT            NOT NULL
        CHECK (year BETWEEN 2010 AND 2030),

    -- Calendar month 1–12.
    -- Use 0 as a special value for annual aggregate rows (year total).
    month               SMALLINT            NOT NULL
        CHECK (month BETWEEN 0 AND 12),

    -- Number of reported cases of this crime type in this ward for this period.
    case_count          INTEGER             NOT NULL DEFAULT 0
        CHECK (case_count >= 0),

    -- Data provenance
    source              crime_data_source   NOT NULL,

    -- URL or filename of the source dataset (for audit trail)
    source_reference    TEXT                NULL,

    -- Applied by the scoring algorithm during score computation.
    -- Range 0.10–5.00; default 1.00.
    -- Higher values = greater negative impact on the safety score.
    -- Example values: harassment = 1.50, assault = 2.00, trafficking = 2.50
    severity_weight     NUMERIC(4, 2)       NOT NULL DEFAULT 1.00
        CHECK (severity_weight BETWEEN 0.10 AND 5.00),

    -- FALSE = ingested by automated pipeline, not yet reviewed by a human.
    -- Scoring engine uses only is_verified = TRUE rows by default.
    is_verified         BOOLEAN             NOT NULL DEFAULT FALSE,

    -- Populated by the data ingestion pipeline
    imported_at         TIMESTAMPTZ         NOT NULL DEFAULT NOW(),

    -- ── Constraints ──────────────────────────────────────────────────────────

    CONSTRAINT crime_records_pkey
        PRIMARY KEY (id),

    CONSTRAINT crime_records_location_fk
        FOREIGN KEY (location_id)
        REFERENCES locations (id)
        ON DELETE RESTRICT,      -- Cannot delete a location that has crime data

    -- Prevents duplicate rows on pipeline re-import.
    -- ON CONFLICT (location_id, crime_type, year, month, source) DO UPDATE
    -- SET case_count = EXCLUDED.case_count, imported_at = NOW()
    CONSTRAINT crime_records_unique_per_period
        UNIQUE (location_id, crime_type, year, month, source)

);

-- ── Indexes — crime_records ───────────────────────────────────────────────────

-- SCORING ENGINE (primary read path): fetch all verified crime for a location,
-- most recent first. Covers the main query in scoring.service.ts.
CREATE INDEX IF NOT EXISTS idx_cr_location_scoring
    ON crime_records (location_id, year DESC, month DESC)
    WHERE is_verified = TRUE;

-- TREND API: GET /api/v1/crime/trends?ward=X — time-series data for charts.
-- Covering index includes case_count and severity_weight to avoid heap fetch.
CREATE INDEX IF NOT EXISTS idx_cr_location_type_period
    ON crime_records (location_id, crime_type, year, month)
    INCLUDE (case_count, severity_weight)
    WHERE is_verified = TRUE;

-- HOTSPOT QUERY: find wards with highest weighted crime count.
-- Used by GET /api/v1/crime/hotspots to rank wards for the heatmap sidebar.
CREATE INDEX IF NOT EXISTS idx_cr_type_count_desc
    ON crime_records (crime_type, case_count DESC)
    WHERE is_verified = TRUE;

-- DATA QUALITY REVIEW: admin panel pending verification queue
CREATE INDEX IF NOT EXISTS idx_cr_unverified
    ON crime_records (imported_at DESC)
    WHERE is_verified = FALSE;

-- SOURCE AUDIT: review records from a specific data source
CREATE INDEX IF NOT EXISTS idx_cr_source
    ON crime_records (source, imported_at DESC);

COMMENT ON TABLE  crime_records IS 'Aggregated ward/month crime statistics from NCRB, Pune Police, and PMC. Not individual incidents.';
COMMENT ON COLUMN crime_records.month IS '1–12 = calendar month. 0 = annual aggregate for the full year.';
COMMENT ON COLUMN crime_records.severity_weight IS 'Multiplier applied during score computation. harassment=1.5, assault=2.0, trafficking=2.5.';

-- -----------------------------------------------------------------------------
-- SECTION 7 — TABLE: trafficking_cases
-- Human trafficking data — separate from crime_records for two reasons:
--   1. Higher data sensitivity: access restricted to city_admin + scoring engine
--   2. Different granularity: quarterly (not monthly) to reduce re-identification
--      risk for this rare and sensitive crime category
--   3. Different sources: primarily NGO-supplied (Rescue Foundation, Prerana)
--
-- INVARIANT: is_aggregated must always be TRUE.
-- Individual case data (with victim identifiers) must never be stored here.
-- Enforced via CHECK constraint and documented via column comment.
-- -----------------------------------------------------------------------------

DO $$ BEGIN
    CREATE TYPE trafficking_victim_type AS ENUM (
        'adult_female',
        'minor_female',
        'adult_male',
        'minor_male',
        'unknown'
    );
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'Type trafficking_victim_type already exists — skipping';
END $$;

CREATE TABLE IF NOT EXISTS trafficking_cases (

    id                  UUID                        NOT NULL DEFAULT gen_random_uuid(),

    location_id         UUID                        NOT NULL,

    year                SMALLINT                    NOT NULL
        CHECK (year BETWEEN 2010 AND 2030),

    -- Quarterly granularity reduces re-identification risk
    quarter             SMALLINT                    NOT NULL
        CHECK (quarter BETWEEN 1 AND 4),

    case_count          INTEGER                     NOT NULL DEFAULT 0
        CHECK (case_count >= 0),

    victim_type         trafficking_victim_type     NOT NULL DEFAULT 'unknown',

    -- Name of the supplying organisation (e.g. 'Rescue Foundation Pune')
    source              VARCHAR(100)                NOT NULL,

    -- Link to the NGO partner user account that submitted this data, if any
    source_contact_id   UUID                        NULL,

    -- INVARIANT: must always be TRUE.
    -- This column exists solely to document and enforce that only
    -- aggregated data (no individual victim records) is stored here.
    is_aggregated       BOOLEAN                     NOT NULL DEFAULT TRUE
        CHECK (is_aggregated = TRUE),

    imported_at         TIMESTAMPTZ                 NOT NULL DEFAULT NOW(),

    -- ── Constraints ──────────────────────────────────────────────────────────

    CONSTRAINT trafficking_cases_pkey
        PRIMARY KEY (id),

    CONSTRAINT trafficking_cases_location_fk
        FOREIGN KEY (location_id)
        REFERENCES locations (id)
        ON DELETE RESTRICT,

    CONSTRAINT trafficking_cases_source_contact_fk
        FOREIGN KEY (source_contact_id)
        REFERENCES users (id)
        ON DELETE SET NULL,

    CONSTRAINT trafficking_cases_unique_per_period
        UNIQUE (location_id, year, quarter, victim_type, source)

);

-- ── Indexes — trafficking_cases ───────────────────────────────────────────────

-- SCORING ENGINE: fetch trafficking data for a location, most recent first
CREATE INDEX IF NOT EXISTS idx_tc_location_period
    ON trafficking_cases (location_id, year DESC, quarter DESC);

-- COVERING: scoring query includes case_count and victim_type without heap fetch
CREATE INDEX IF NOT EXISTS idx_tc_location_covering
    ON trafficking_cases (location_id, year, quarter)
    INCLUDE (case_count, victim_type);

COMMENT ON TABLE  trafficking_cases IS 'Aggregated quarterly trafficking case counts. Separate from crime_records due to sensitivity. Individual case data must never be stored.';
COMMENT ON COLUMN trafficking_cases.is_aggregated IS 'Always TRUE — enforced by CHECK. Individual victim records must not be stored in this table.';

-- =============================================================================
-- END OF FILE: database/migrations/003_create_locations.sql
-- =============================================================================