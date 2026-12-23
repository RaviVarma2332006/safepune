-- =============================================================================
-- FILE: database/migrations/009_extend_crime_records_for_wards.sql
-- SafePune — Ward-level crime records
-- =============================================================================
-- Changes (003's crime_records was location-only):
--   TABLE crime_records:
--     + ward_name, ward_number, lat, lng, geom, is_estimated, updated_at
--     location_id becomes NULLable (a row is anchored to a location OR a ward)
--     + UNIQUE (ward_name, year, month, crime_type, source) for ward imports
--   FUNCTION/TRIGGER: sync_crime_record_geom / sync_cr_geom,
--                     set_crime_records_updated_at
--   VIEW  : v_ward_crime_summary
--
-- Prerequisites:
--   003_create_locations.sql (crime_records, crime_type, pune_bounds_check())
--   006_create_emergency_services.sql (trigger_set_updated_at())
--   008_add_crime_type_values.sql     (crime_type values used by the view)
--
-- Why: NCRB / Pune Police statistics arrive per ward, not per named location
--   (see database/seeds/04_crime_sample.sql). geom is trigger-maintained for
--   the same reason as in 006: the seed inserts an explicit geom value.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- SECTION 1 — Ward columns
-- -----------------------------------------------------------------------------
ALTER TABLE crime_records
    ADD COLUMN IF NOT EXISTS ward_name     VARCHAR(100)           NULL,
    ADD COLUMN IF NOT EXISTS ward_number   SMALLINT               NULL,
    ADD COLUMN IF NOT EXISTS lat           DOUBLE PRECISION       NULL,   -- Ward centroid
    ADD COLUMN IF NOT EXISTS lng           DOUBLE PRECISION       NULL,
    ADD COLUMN IF NOT EXISTS geom          GEOMETRY(Point, 4326)  NULL,   -- Maintained by sync_cr_geom
    ADD COLUMN IF NOT EXISTS is_estimated  BOOLEAN                NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS updated_at    TIMESTAMPTZ            NOT NULL DEFAULT NOW();

ALTER TABLE crime_records
    ALTER COLUMN location_id DROP NOT NULL;

ALTER TABLE crime_records
    ADD CONSTRAINT crime_records_anchor_required
        CHECK (location_id IS NOT NULL OR ward_name IS NOT NULL),

    ADD CONSTRAINT crime_records_centroid_pair
        CHECK ((lat IS NULL) = (lng IS NULL)),

    ADD CONSTRAINT crime_records_pune_bounds
        CHECK (lat IS NULL OR pune_bounds_check(lat, lng)),

    ADD CONSTRAINT crime_records_ward_number_range
        CHECK (ward_number IS NULL OR ward_number BETWEEN 1 AND 200),

    -- Re-importing the same ward statistic is idempotent (ON CONFLICT target)
    ADD CONSTRAINT cr_unique_ward_period_type_source
        UNIQUE (ward_name, year, month, crime_type, source);


-- -----------------------------------------------------------------------------
-- SECTION 2 — Triggers
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION sync_crime_record_geom()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.geom = CASE
        WHEN NEW.lat IS NULL OR NEW.lng IS NULL THEN NULL
        ELSE ST_SetSRID(ST_MakePoint(NEW.lng, NEW.lat), 4326)
    END;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sync_cr_geom ON crime_records;
CREATE TRIGGER sync_cr_geom
    BEFORE INSERT OR UPDATE OF lat, lng ON crime_records
    FOR EACH ROW
    EXECUTE FUNCTION sync_crime_record_geom();

DROP TRIGGER IF EXISTS set_crime_records_updated_at ON crime_records;
CREATE TRIGGER set_crime_records_updated_at
    BEFORE UPDATE ON crime_records
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_updated_at();


-- -----------------------------------------------------------------------------
-- SECTION 3 — Indexes for ward-level queries
-- -----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS cr_geom_idx
    ON crime_records USING GIST (geom)
    WHERE geom IS NOT NULL;

CREATE INDEX IF NOT EXISTS cr_ward_period_idx
    ON crime_records (ward_name, year, month);

CREATE INDEX IF NOT EXISTS cr_crime_type_idx
    ON crime_records (crime_type);

CREATE INDEX IF NOT EXISTS cr_verified_idx
    ON crime_records (is_verified)
    WHERE is_verified = TRUE;

CREATE INDEX IF NOT EXISTS cr_ward_year_verified_idx
    ON crime_records (ward_name, year, is_verified);


-- -----------------------------------------------------------------------------
-- SECTION 4 — Weighted crime totals per ward per year (scoring engine input)
-- Must stay identical to the definition in seeds/04_crime_sample.sql.
-- -----------------------------------------------------------------------------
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

COMMENT ON COLUMN crime_records.ward_name IS 'PMC ward for ward-level statistics. A row has a location_id, a ward_name, or both.';
COMMENT ON COLUMN crime_records.geom      IS 'Ward centroid (SRID 4326), recomputed from lat/lng by trigger sync_cr_geom.';
COMMENT ON VIEW   v_ward_crime_summary    IS 'Verified crime totals per ward and year, weighted by severity_weight.';
