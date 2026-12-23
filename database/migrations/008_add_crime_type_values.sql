-- =============================================================================
-- FILE: database/migrations/008_add_crime_type_values.sql
-- SafePune — Extra crime_type enum values
-- =============================================================================
-- Changes:
--   ENUM crime_type : + eve_teasing, rape, kidnapping
--     (used by ward-level statistics in seeds/04_crime_sample.sql and by the
--      v_ward_crime_summary view created in 009)
--
-- Prerequisites:
--   003_create_locations.sql (crime_type)
--
-- Why a separate file: PostgreSQL does not allow a newly added enum value to be
--   used in the same transaction that added it, and every migration file runs
--   in one transaction. 009 uses these values, so they must commit first.
-- =============================================================================

ALTER TYPE crime_type ADD VALUE IF NOT EXISTS 'eve_teasing';
ALTER TYPE crime_type ADD VALUE IF NOT EXISTS 'rape';
ALTER TYPE crime_type ADD VALUE IF NOT EXISTS 'kidnapping';
