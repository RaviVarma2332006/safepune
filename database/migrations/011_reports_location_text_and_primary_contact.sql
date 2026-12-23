-- =============================================================================
-- FILE: database/migrations/011_reports_location_text_and_primary_contact.sql
-- SafePune — Reports and emergency-contacts additions for the users/reports API
-- =============================================================================
-- Changes:
--   user_reports.location_text  nullable free-text place description (D10)
--   uq_ec_one_primary           at most one primary contact per user
--   comment on reporter_user_id updated: anonymous reports keep the reporter
--                                for abuse control; it is never returned publicly
--
-- Prerequisites: 002_create_users.sql, 010_create_user_reports.sql
-- Idempotent: safe to re-run.
--
-- Note: D9 in docs/api-contract.md planned "migration 011" for the SOS schema.
-- That migration will now be 012; this file took the next free number.
-- =============================================================================

ALTER TABLE user_reports
    ADD COLUMN IF NOT EXISTS location_text VARCHAR(200) NULL;

DO $$ BEGIN
    ALTER TABLE user_reports
        ADD CONSTRAINT user_reports_location_text_length
        CHECK (location_text IS NULL OR char_length(location_text) BETWEEN 1 AND 200);
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'Constraint user_reports_location_text_length already exists — skipping';
END $$;

COMMENT ON COLUMN user_reports.location_text IS
    'Optional free-text place description from the reporter (e.g. "near FC Road bus stop").';

COMMENT ON COLUMN user_reports.reporter_user_id IS
    'Submitting user. Kept for anonymous reports too (abuse control and rate limiting); '
    'is_anonymous = TRUE means it is never exposed outside moderation.';

-- "Primary" contact = priority_order 1 (notified first during SOS).
-- The partial unique index makes a second primary impossible.
CREATE UNIQUE INDEX IF NOT EXISTS uq_ec_one_primary
    ON emergency_contacts (user_id)
    WHERE priority_order = 1;
