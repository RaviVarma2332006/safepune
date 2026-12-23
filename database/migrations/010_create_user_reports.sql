-- =============================================================================
-- FILE: database/migrations/010_create_user_reports.sql
-- SafePune — Community incident reports and votes
-- =============================================================================
-- Creates:
--   ENUM types : report_type, report_status, time_of_day_window
--   TABLES     : user_reports, report_votes
--   FUNCTIONS  : trigger_report_pre_insert(), trigger_report_notify_score_engine(),
--                trigger_sync_vote_counts()
--   TRIGGERS   : trg_report_pre_insert, trg_user_reports_updated_at,
--                trg_report_notify_score, trg_sync_vote_counts
--
-- Prerequisites:
--   002_create_users.sql              (users)
--   003_create_locations.sql          (locations, pune_bounds_check())
--   006_create_emergency_services.sql (trigger_set_updated_at())
--
-- Notes:
--   geom and time_of_day are derived by trg_report_pre_insert (BEFORE INSERT /
--   UPDATE), so geom is a plain column rather than GENERATED: the seed inserts
--   an explicit geom value, and time_of_day needs AT TIME ZONE, which a
--   GENERATED expression can't use. Names match seeds/05_user_reports.sql.
--   trg_report_notify_score sends pg_notify('score_invalidation', …) so the
--   scoring service can refresh scores near a new or newly verified report.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- SECTION 1 — ENUM TYPES
-- -----------------------------------------------------------------------------
DO $$ BEGIN
    CREATE TYPE report_type AS ENUM (
        'harassment',
        'stalking',
        'assault',
        'robbery',
        'theft',
        'suspicious_activity',
        'poor_lighting',
        'broken_cctv',
        'unsafe_road',
        'trafficking_suspicion',
        'other'
    );
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'Type report_type already exists — skipping';
END $$;

DO $$ BEGIN
    CREATE TYPE report_status AS ENUM (
        'pending',      -- Awaiting moderator review
        'verified',     -- Confirmed as legitimate
        'rejected',     -- False or spam
        'escalated',    -- Sent to police / city admin
        'resolved'      -- Issue addressed
    );
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'Type report_status already exists — skipping';
END $$;

DO $$ BEGIN
    CREATE TYPE time_of_day_window AS ENUM (
        'morning',      -- 06:00–11:59 IST
        'afternoon',    -- 12:00–16:59 IST
        'evening',      -- 17:00–20:59 IST
        'night'         -- 21:00–05:59 IST
    );
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'Type time_of_day_window already exists — skipping';
END $$;


-- -----------------------------------------------------------------------------
-- SECTION 2 — TABLE: user_reports
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_reports (

    id                  UUID                    NOT NULL DEFAULT gen_random_uuid(),

    reporter_user_id    UUID                    NULL,       -- NULL = anonymous
    location_id         UUID                    NULL,       -- Nearest named location, if resolved

    lat                 DOUBLE PRECISION        NOT NULL,
    lng                 DOUBLE PRECISION        NOT NULL,
    geom                GEOMETRY(Point, 4326)   NOT NULL,   -- Maintained by trg_report_pre_insert
    location_accuracy_m NUMERIC(8, 2)           NULL,

    report_type         report_type             NOT NULL,
    description         TEXT                    NULL,
    severity            SMALLINT                NOT NULL DEFAULT 3,
    time_of_day         time_of_day_window      NOT NULL,   -- Maintained by trg_report_pre_insert
    occurred_at         TIMESTAMPTZ             NOT NULL,

    is_anonymous        BOOLEAN                 NOT NULL DEFAULT FALSE,

    upvote_count        SMALLINT                NOT NULL DEFAULT 0,
    downvote_count      SMALLINT                NOT NULL DEFAULT 0,

    status              report_status           NOT NULL DEFAULT 'pending',
    reviewed_by         UUID                    NULL,
    reviewed_at         TIMESTAMPTZ             NULL,
    moderation_note     TEXT                    NULL,

    media_urls          JSONB                   NOT NULL DEFAULT '[]'::jsonb,
    media_count         SMALLINT                NOT NULL DEFAULT 0,

    nlp_incident_types  JSONB                   NULL,
    nlp_severity_score  NUMERIC(3, 2)           NULL,
    nlp_urgency_flag    BOOLEAN                 NULL DEFAULT FALSE,
    nlp_processed_at    TIMESTAMPTZ             NULL,

    fraud_score         NUMERIC(4, 3)           NULL,
    fraud_flagged       BOOLEAN                 NOT NULL DEFAULT FALSE,

    created_at          TIMESTAMPTZ             NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ             NOT NULL DEFAULT NOW(),
    resolved_at         TIMESTAMPTZ             NULL,

    CONSTRAINT user_reports_pkey
        PRIMARY KEY (id),

    CONSTRAINT user_reports_reporter_fk
        FOREIGN KEY (reporter_user_id) REFERENCES users (id) ON DELETE SET NULL,

    CONSTRAINT user_reports_location_fk
        FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE SET NULL,

    CONSTRAINT user_reports_reviewer_fk
        FOREIGN KEY (reviewed_by) REFERENCES users (id) ON DELETE SET NULL,

    CONSTRAINT user_reports_pune_bounds
        CHECK (pune_bounds_check(lat, lng)),

    CONSTRAINT user_reports_severity_range
        CHECK (severity BETWEEN 1 AND 5),

    -- Non-immutable expression: checked at write time only, which is the intent
    CONSTRAINT user_reports_occurred_not_future
        CHECK (occurred_at <= NOW() + INTERVAL '5 minutes'),

    CONSTRAINT user_reports_description_length
        CHECK (description IS NULL OR char_length(description) <= 2000),

    CONSTRAINT user_reports_reviewed_by_required
        CHECK (status NOT IN ('verified', 'rejected', 'escalated', 'resolved') OR reviewed_by IS NOT NULL),

    CONSTRAINT user_reports_media_count_range
        CHECK (media_count BETWEEN 0 AND 5),

    CONSTRAINT user_reports_fraud_score_range
        CHECK (fraud_score IS NULL OR fraud_score BETWEEN 0.000 AND 1.000),

    CONSTRAINT user_reports_nlp_severity_range
        CHECK (nlp_severity_score IS NULL OR nlp_severity_score BETWEEN 1.00 AND 5.00)
);

-- geom from lat/lng; time_of_day from occurred_at in IST
CREATE OR REPLACE FUNCTION trigger_report_pre_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.geom = ST_SetSRID(ST_MakePoint(NEW.lng, NEW.lat), 4326);

    NEW.time_of_day = CASE
        WHEN EXTRACT(HOUR FROM NEW.occurred_at AT TIME ZONE 'Asia/Kolkata') BETWEEN 6  AND 11 THEN 'morning'::time_of_day_window
        WHEN EXTRACT(HOUR FROM NEW.occurred_at AT TIME ZONE 'Asia/Kolkata') BETWEEN 12 AND 16 THEN 'afternoon'::time_of_day_window
        WHEN EXTRACT(HOUR FROM NEW.occurred_at AT TIME ZONE 'Asia/Kolkata') BETWEEN 17 AND 20 THEN 'evening'::time_of_day_window
        ELSE 'night'::time_of_day_window
    END;

    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_report_pre_insert ON user_reports;
CREATE TRIGGER trg_report_pre_insert
    BEFORE INSERT OR UPDATE OF lat, lng, occurred_at ON user_reports
    FOR EACH ROW
    EXECUTE FUNCTION trigger_report_pre_insert();

DROP TRIGGER IF EXISTS trg_user_reports_updated_at ON user_reports;
CREATE TRIGGER trg_user_reports_updated_at
    BEFORE UPDATE ON user_reports
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_updated_at();

-- Tell the scoring service to refresh scores near a new or newly verified report
CREATE OR REPLACE FUNCTION trigger_report_notify_score_engine()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF (TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.status = 'verified' AND OLD.status != 'verified')) THEN
        PERFORM pg_notify(
            'score_invalidation',
            json_build_object(
                'report_id',   NEW.id,
                'lat',         NEW.lat,
                'lng',         NEW.lng,
                'severity',    NEW.severity,
                'report_type', NEW.report_type::text
            )::text
        );
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_report_notify_score ON user_reports;
CREATE TRIGGER trg_report_notify_score
    AFTER INSERT OR UPDATE OF status ON user_reports
    FOR EACH ROW
    EXECUTE FUNCTION trigger_report_notify_score_engine();

CREATE INDEX IF NOT EXISTS idx_report_geom
    ON user_reports USING GIST (geom);

CREATE INDEX IF NOT EXISTS idx_report_status
    ON user_reports (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_report_verified
    ON user_reports (geom, occurred_at DESC)
    WHERE status = 'verified' AND fraud_flagged = FALSE;

CREATE INDEX IF NOT EXISTS idx_report_score_engine
    ON user_reports (created_at DESC, severity DESC)
    WHERE status IN ('verified', 'pending') AND fraud_flagged = FALSE;

CREATE INDEX IF NOT EXISTS idx_report_nlp_pending
    ON user_reports (created_at ASC)
    WHERE nlp_processed_at IS NULL AND fraud_flagged = FALSE;

CREATE INDEX IF NOT EXISTS idx_report_fraud_flagged
    ON user_reports (fraud_score DESC, created_at DESC)
    WHERE fraud_flagged = TRUE;

CREATE INDEX IF NOT EXISTS idx_report_reporter
    ON user_reports (reporter_user_id, created_at DESC)
    WHERE reporter_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_report_type_time
    ON user_reports (report_type, time_of_day, occurred_at DESC);

COMMENT ON TABLE  user_reports                  IS 'Community-submitted incident reports. Real-time signal layer for safety scoring.';
COMMENT ON COLUMN user_reports.reporter_user_id IS 'NULL for anonymous reports. PII is never stored for anonymous submissions.';
COMMENT ON COLUMN user_reports.geom             IS 'PostGIS point (SRID 4326), recomputed from lat/lng by trg_report_pre_insert.';
COMMENT ON COLUMN user_reports.time_of_day      IS 'Derived from occurred_at (Asia/Kolkata) by trg_report_pre_insert.';


-- -----------------------------------------------------------------------------
-- SECTION 3 — TABLE: report_votes
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS report_votes (

    id              UUID            NOT NULL DEFAULT gen_random_uuid(),
    report_id       UUID            NOT NULL,
    voter_user_id   UUID            NOT NULL,
    vote            SMALLINT        NOT NULL,       -- +1 upvote, -1 downvote
    voted_at        TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    CONSTRAINT report_votes_pkey
        PRIMARY KEY (id),

    CONSTRAINT report_votes_report_fk
        FOREIGN KEY (report_id) REFERENCES user_reports (id) ON DELETE CASCADE,

    CONSTRAINT report_votes_voter_fk
        FOREIGN KEY (voter_user_id) REFERENCES users (id) ON DELETE CASCADE,

    CONSTRAINT chk_vote_value
        CHECK (vote IN (1, -1)),

    CONSTRAINT uq_one_vote_per_user
        UNIQUE (report_id, voter_user_id)
);

-- Keep user_reports.upvote_count / downvote_count in sync
CREATE OR REPLACE FUNCTION trigger_sync_vote_counts()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_report_id UUID;
BEGIN
    v_report_id = COALESCE(NEW.report_id, OLD.report_id);

    UPDATE user_reports SET
        upvote_count   = (SELECT COUNT(*) FROM report_votes WHERE report_id = v_report_id AND vote = 1),
        downvote_count = (SELECT COUNT(*) FROM report_votes WHERE report_id = v_report_id AND vote = -1),
        updated_at     = NOW()
    WHERE id = v_report_id;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_vote_counts ON report_votes;
CREATE TRIGGER trg_sync_vote_counts
    AFTER INSERT OR UPDATE OR DELETE ON report_votes
    FOR EACH ROW
    EXECUTE FUNCTION trigger_sync_vote_counts();

CREATE INDEX IF NOT EXISTS idx_votes_report_id
    ON report_votes (report_id);

CREATE INDEX IF NOT EXISTS idx_votes_user_id
    ON report_votes (voter_user_id);

COMMENT ON TABLE report_votes IS 'One vote per user per report. Upvotes raise credibility; downvotes trigger fraud review.';
