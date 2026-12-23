-- =============================================================================
-- FILE: database/migrations/006_create_emergency_services.sql
-- SafePune — Emergency services (police stations, hospitals)
-- =============================================================================
-- Creates:
--   FUNCTION    : trigger_set_updated_at()  (generic updated_at trigger used by
--                 006+ tables and by the seed files)
--   ENUM type   : hospital_type
--   TABLES      : police_stations, hospitals
--   FUNCTIONS   : sync_police_station_geom(), sync_hospital_geom()
--   INDEXES     : GIST on geom/jurisdiction, partial B-tree capability filters
--
-- Prerequisites:
--   001_enable_extensions.sql (postgis)
--   003_create_locations.sql  (pune_bounds_check())
--
-- Why geom is not GENERATED (unlike locations.geom in 003):
--   database/seeds/02_police_stations.sql and 03_hospitals.sql insert an
--   explicit geom value and install BEFORE triggers that assign NEW.geom.
--   PostgreSQL rejects both for GENERATED columns. Instead geom is a plain
--   NOT NULL column that a BEFORE INSERT/UPDATE trigger always recomputes from
--   lat/lng, so it can never drift from them. Function, trigger and index names
--   match the seed files, so a seed re-declaring them replaces rather than
--   duplicates them.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- SECTION 1 — Generic updated_at trigger function
-- Same behaviour as set_updated_at() (002); this is the name the seeds and the
-- 006+ tables use.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION trigger_set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION trigger_set_updated_at() IS
    'Sets updated_at = NOW() before UPDATE. Alias of set_updated_at() used by 006+ tables and seeds.';


-- -----------------------------------------------------------------------------
-- SECTION 2 — ENUM TYPE: hospital_type
-- -----------------------------------------------------------------------------
DO $$ BEGIN
    CREATE TYPE hospital_type AS ENUM (
        'government',
        'private',
        'clinic',
        'trauma_centre',
        'maternity_home',
        'dispensary'
    );
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'Type hospital_type already exists — skipping';
END $$;


-- -----------------------------------------------------------------------------
-- SECTION 3 — TABLE: police_stations
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS police_stations (

    id                  UUID                    NOT NULL DEFAULT gen_random_uuid(),

    name                VARCHAR(200)            NOT NULL,
    name_mr             VARCHAR(200)            NULL,
    station_code        VARCHAR(20)             NULL,       -- Official code, e.g. 'PUN-SHV-01'

    address             TEXT                    NOT NULL,
    ward_name           VARCHAR(100)            NULL,
    ward_number         SMALLINT                NULL,
    zone                VARCHAR(50)             NULL,       -- Pune Police zone

    lat                 DOUBLE PRECISION        NOT NULL,
    lng                 DOUBLE PRECISION        NOT NULL,
    geom                GEOMETRY(Point, 4326)   NOT NULL,   -- Maintained by sync_ps_geom
    jurisdiction_geom   GEOMETRY(Polygon, 4326) NULL,

    phone_primary       VARCHAR(15)             NOT NULL,
    phone_secondary     VARCHAR(15)             NULL,
    email               VARCHAR(255)            NULL,

    is_24hr             BOOLEAN                 NOT NULL DEFAULT TRUE,
    women_helpdesk      BOOLEAN                 NOT NULL DEFAULT FALSE,
    erss_linked         BOOLEAN                 NOT NULL DEFAULT FALSE,

    last_verified_at    TIMESTAMPTZ             NULL,
    data_source         VARCHAR(100)            NOT NULL DEFAULT 'manual',

    created_at          TIMESTAMPTZ             NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ             NOT NULL DEFAULT NOW(),

    CONSTRAINT police_stations_pkey
        PRIMARY KEY (id),

    CONSTRAINT police_stations_station_code_key
        UNIQUE (station_code),

    CONSTRAINT police_stations_name_min_length
        CHECK (LENGTH(TRIM(name)) >= 2),

    CONSTRAINT police_stations_pune_bounds
        CHECK (pune_bounds_check(lat, lng)),

    CONSTRAINT police_stations_ward_number_range
        CHECK (ward_number IS NULL OR ward_number BETWEEN 1 AND 200),

    CONSTRAINT police_stations_phone_format
        CHECK (phone_primary ~ '^\+?[0-9]{8,15}$')
);

CREATE OR REPLACE FUNCTION sync_police_station_geom()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.geom = ST_SetSRID(ST_MakePoint(NEW.lng, NEW.lat), 4326);
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sync_ps_geom ON police_stations;
CREATE TRIGGER sync_ps_geom
    BEFORE INSERT OR UPDATE OF lat, lng ON police_stations
    FOR EACH ROW
    EXECUTE FUNCTION sync_police_station_geom();

DROP TRIGGER IF EXISTS set_police_stations_updated_at ON police_stations;
CREATE TRIGGER set_police_stations_updated_at
    BEFORE UPDATE ON police_stations
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_updated_at();

-- Nearest-station queries (ST_DWithin / ORDER BY geom <-> point)
CREATE INDEX IF NOT EXISTS police_stations_geom_idx
    ON police_stations USING GIST (geom);

CREATE INDEX IF NOT EXISTS police_stations_jurisdiction_idx
    ON police_stations USING GIST (jurisdiction_geom)
    WHERE jurisdiction_geom IS NOT NULL;

CREATE INDEX IF NOT EXISTS police_stations_women_helpdesk_idx
    ON police_stations (women_helpdesk)
    WHERE women_helpdesk = TRUE;

CREATE INDEX IF NOT EXISTS police_stations_erss_idx
    ON police_stations (erss_linked)
    WHERE erss_linked = TRUE;

CREATE INDEX IF NOT EXISTS police_stations_ward_idx
    ON police_stations (ward_name);

COMMENT ON TABLE  police_stations                IS 'Pune Police stations. Used for SOS routing (nearest station) and the police-proximity score factor.';
COMMENT ON COLUMN police_stations.geom           IS 'PostGIS point (SRID 4326), always recomputed from lat/lng by trigger sync_ps_geom.';
COMMENT ON COLUMN police_stations.women_helpdesk IS 'TRUE if the station has a dedicated women''s helpdesk (Mahila Takrar Kaksh).';
COMMENT ON COLUMN police_stations.erss_linked    IS 'TRUE if the station is registered with ERSS 112.';


-- -----------------------------------------------------------------------------
-- SECTION 4 — TABLE: hospitals
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS hospitals (

    id                  UUID                    NOT NULL DEFAULT gen_random_uuid(),

    name                VARCHAR(200)            NOT NULL,
    name_mr             VARCHAR(200)            NULL,
    hfr_id              VARCHAR(50)             NULL,       -- NHA Health Facility Registry id
    registration_number VARCHAR(50)             NULL,
    hospital_type       hospital_type           NOT NULL DEFAULT 'private',

    address             TEXT                    NOT NULL,
    ward_name           VARCHAR(100)            NULL,
    ward_number         SMALLINT                NULL,

    lat                 DOUBLE PRECISION        NOT NULL,
    lng                 DOUBLE PRECISION        NOT NULL,
    geom                GEOMETRY(Point, 4326)   NOT NULL,   -- Maintained by sync_hosp_geom

    phone_emergency     VARCHAR(15)             NULL,
    phone_general       VARCHAR(15)             NULL,
    website             TEXT                    NULL,

    has_emergency_ward  BOOLEAN                 NOT NULL DEFAULT FALSE,
    has_women_ward      BOOLEAN                 NOT NULL DEFAULT FALSE,
    has_trauma_centre   BOOLEAN                 NOT NULL DEFAULT FALSE,
    has_blood_bank      BOOLEAN                 NOT NULL DEFAULT FALSE,
    is_24hr             BOOLEAN                 NOT NULL DEFAULT FALSE,
    is_empanelled_pmc   BOOLEAN                 NOT NULL DEFAULT FALSE,

    bed_count           INTEGER                 NULL,
    icu_beds            INTEGER                 NULL,

    last_verified_at    TIMESTAMPTZ             NULL,
    data_source         VARCHAR(100)            NOT NULL DEFAULT 'nha_hfr',

    created_at          TIMESTAMPTZ             NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ             NOT NULL DEFAULT NOW(),

    CONSTRAINT hospitals_pkey
        PRIMARY KEY (id),

    CONSTRAINT hospitals_hfr_id_key
        UNIQUE (hfr_id),

    CONSTRAINT hospitals_name_min_length
        CHECK (LENGTH(TRIM(name)) >= 2),

    CONSTRAINT hospitals_pune_bounds
        CHECK (pune_bounds_check(lat, lng)),

    CONSTRAINT hospitals_ward_number_range
        CHECK (ward_number IS NULL OR ward_number BETWEEN 1 AND 200),

    CONSTRAINT hospitals_beds_positive
        CHECK (bed_count IS NULL OR bed_count > 0),

    CONSTRAINT hospitals_icu_beds_positive
        CHECK (icu_beds IS NULL OR icu_beds > 0)
);

CREATE OR REPLACE FUNCTION sync_hospital_geom()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.geom = ST_SetSRID(ST_MakePoint(NEW.lng, NEW.lat), 4326);
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sync_hosp_geom ON hospitals;
CREATE TRIGGER sync_hosp_geom
    BEFORE INSERT OR UPDATE OF lat, lng ON hospitals
    FOR EACH ROW
    EXECUTE FUNCTION sync_hospital_geom();

DROP TRIGGER IF EXISTS set_hospitals_updated_at ON hospitals;
CREATE TRIGGER set_hospitals_updated_at
    BEFORE UPDATE ON hospitals
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_updated_at();

CREATE INDEX IF NOT EXISTS hospitals_geom_idx
    ON hospitals USING GIST (geom);

CREATE INDEX IF NOT EXISTS hospitals_emergency_idx
    ON hospitals (has_emergency_ward)
    WHERE has_emergency_ward = TRUE;

CREATE INDEX IF NOT EXISTS hospitals_24hr_idx
    ON hospitals (is_24hr)
    WHERE is_24hr = TRUE;

CREATE INDEX IF NOT EXISTS hospitals_emergency_24hr_idx
    ON hospitals (has_emergency_ward, is_24hr)
    WHERE has_emergency_ward = TRUE AND is_24hr = TRUE;

CREATE INDEX IF NOT EXISTS hospitals_type_idx
    ON hospitals (hospital_type);

CREATE INDEX IF NOT EXISTS hospitals_ward_idx
    ON hospitals (ward_name);

COMMENT ON TABLE  hospitals             IS 'Medical facilities in Pune. Used for SOS nearest-hospital routing and the hospital-proximity score factor.';
COMMENT ON COLUMN hospitals.geom        IS 'PostGIS point (SRID 4326), always recomputed from lat/lng by trigger sync_hosp_geom.';
COMMENT ON COLUMN hospitals.data_source IS 'Originating dataset: nha_hfr (National Health Authority), pmc, manual.';
