-- =============================================================================
-- SafePune Database — Table 04: user_reports
-- =============================================================================
-- Run order : 4th (depends on: users, locations)
-- Description: Community-submitted incident reports — the real-time layer
--              on top of historical crime_records. Supports both authenticated
--              and anonymous submission. Includes voting, moderation, and
--              media attachment tracking.
--
--              This table triggers safety score recalculation for nearby
--              locations via a PostgreSQL NOTIFY mechanism.
-- =============================================================================


-- ---------------------------------------------------------------------------
-- 1. ENUM TYPES
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'report_type') THEN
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
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'report_status') THEN
    CREATE TYPE report_status AS ENUM (
      'pending',      -- Awaiting moderator review
      'verified',     -- Confirmed as legitimate
      'rejected',     -- Determined to be false or spam
      'escalated',    -- Sent to police / city admin
      'resolved'      -- Issue has been addressed
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'time_of_day_window') THEN
    CREATE TYPE time_of_day_window AS ENUM (
      'morning',    -- 06:00 – 11:59
      'afternoon',  -- 12:00 – 16:59
      'evening',    -- 17:00 – 20:59
      'night'       -- 21:00 – 05:59
    );
  END IF;
END$$;


-- ---------------------------------------------------------------------------
-- 2. USER REPORTS TABLE
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS user_reports (

  id                    UUID                  PRIMARY KEY DEFAULT uuid_generate_v4(),

  -- Reporter (NULL = anonymous submission)
  reporter_user_id      UUID
                          REFERENCES users (id)
                          ON DELETE SET NULL,         -- Keep report if user deletes account

  -- Nearest named location (auto-resolved via ST_DWithin)
  location_id           UUID
                          REFERENCES locations (id)
                          ON DELETE SET NULL,

  -- Precise coordinates
  lat                   DOUBLE PRECISION      NOT NULL,
  lng                   DOUBLE PRECISION      NOT NULL,
  geom                  GEOMETRY(Point, 4326) NOT NULL,
  location_accuracy_m   NUMERIC(8,2),                 -- GPS accuracy at time of report

  -- Classification
  report_type           report_type           NOT NULL,
  description           TEXT,                         -- Free-text, max 2000 chars in application
  severity              SMALLINT              NOT NULL DEFAULT 3, -- 1 (low) to 5 (critical)
  time_of_day           time_of_day_window    NOT NULL,

  -- When it happened
  occurred_at           TIMESTAMPTZ           NOT NULL,

  -- Privacy
  is_anonymous          BOOLEAN               NOT NULL DEFAULT FALSE,

  -- Community verification
  upvote_count          SMALLINT              NOT NULL DEFAULT 0,
  downvote_count        SMALLINT              NOT NULL DEFAULT 0,

  -- Moderation
  status                report_status         NOT NULL DEFAULT 'pending',
  reviewed_by           UUID
                          REFERENCES users (id)
                          ON DELETE SET NULL,
  reviewed_at           TIMESTAMPTZ,
  moderation_note       TEXT,

  -- Media evidence (S3 URLs stored as JSONB array)
  media_urls            JSONB                 NOT NULL DEFAULT '[]'::jsonb,
  media_count           SMALLINT              NOT NULL DEFAULT 0,

  -- NLP analysis results (populated asynchronously by ML service)
  nlp_incident_types    JSONB,                        -- Multi-label classification result
  nlp_severity_score    NUMERIC(3,2),                 -- ML-predicted severity 1.00–5.00
  nlp_urgency_flag      BOOLEAN               DEFAULT FALSE,
  nlp_processed_at      TIMESTAMPTZ,

  -- Fraud detection score
  fraud_score           NUMERIC(4,3),                 -- 0.000–1.000 (>0.85 = likely fraud)
  fraud_flagged         BOOLEAN               NOT NULL DEFAULT FALSE,

  -- Audit
  created_at            TIMESTAMPTZ           NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ           NOT NULL DEFAULT NOW(),
  resolved_at           TIMESTAMPTZ,

  -- -------------------------------------------------------------------------
  CONSTRAINT chk_report_lat_range
    CHECK (lat BETWEEN 18.35 AND 18.75),

  CONSTRAINT chk_report_lng_range
    CHECK (lng BETWEEN 73.65 AND 74.10),

  CONSTRAINT chk_report_severity
    CHECK (severity BETWEEN 1 AND 5),

  CONSTRAINT chk_report_occurred_at
    CHECK (occurred_at <= NOW() + INTERVAL '5 minutes'),  -- Cannot be in the future

  CONSTRAINT chk_report_description_length
    CHECK (description IS NULL OR char_length(description) <= 2000),

  -- Verified reports must have a reviewer
  CONSTRAINT chk_reviewed_by_required
    CHECK (
      status NOT IN ('verified','rejected','escalated','resolved')
      OR reviewed_by IS NOT NULL
    ),

  CONSTRAINT chk_media_count
    CHECK (media_count >= 0 AND media_count <= 5),

  CONSTRAINT chk_fraud_score_range
    CHECK (fraud_score IS NULL OR fraud_score BETWEEN 0.000 AND 1.000),

  CONSTRAINT chk_nlp_severity_range
    CHECK (nlp_severity_score IS NULL OR nlp_severity_score BETWEEN 1.00 AND 5.00)

);

COMMENT ON TABLE  user_reports                   IS 'Community-submitted incident reports. Real-time signal layer for safety scoring.';
COMMENT ON COLUMN user_reports.reporter_user_id  IS 'NULL for anonymous reports. PII is never stored for anonymous submissions.';
COMMENT ON COLUMN user_reports.media_urls        IS 'JSON array of CloudFront CDN URLs: ["https://cdn.safepune.in/media/uuid.jpg"]';
COMMENT ON COLUMN user_reports.nlp_incident_types IS 'IndicBERT multi-label output: {"harassment": 0.92, "stalking": 0.45}';
COMMENT ON COLUMN user_reports.fraud_score        IS 'Fraud detection ensemble score. Reports with score > 0.85 are auto-quarantined.';

-- Auto-sync geom and time_of_day
CREATE OR REPLACE FUNCTION trigger_report_pre_insert()
RETURNS TRIGGER AS $$
BEGIN
  -- Sync geom from lat/lng
  NEW.geom = ST_SetSRID(ST_MakePoint(NEW.lng, NEW.lat), 4326);

  -- Auto-classify time_of_day from occurred_at
  NEW.time_of_day = CASE
    WHEN EXTRACT(HOUR FROM NEW.occurred_at AT TIME ZONE 'Asia/Kolkata') BETWEEN 6  AND 11 THEN 'morning'::time_of_day_window
    WHEN EXTRACT(HOUR FROM NEW.occurred_at AT TIME ZONE 'Asia/Kolkata') BETWEEN 12 AND 16 THEN 'afternoon'::time_of_day_window
    WHEN EXTRACT(HOUR FROM NEW.occurred_at AT TIME ZONE 'Asia/Kolkata') BETWEEN 17 AND 20 THEN 'evening'::time_of_day_window
    ELSE 'night'::time_of_day_window
  END;

  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_report_pre_insert ON user_reports;
CREATE TRIGGER trg_report_pre_insert
  BEFORE INSERT OR UPDATE OF lat, lng, occurred_at ON user_reports
  FOR EACH ROW EXECUTE FUNCTION trigger_report_pre_insert();

DROP TRIGGER IF EXISTS trg_user_reports_updated_at ON user_reports;
CREATE TRIGGER trg_user_reports_updated_at
  BEFORE UPDATE ON user_reports
  FOR EACH ROW EXECUTE FUNCTION trigger_set_updated_at();


-- NOTIFY trigger — tells the scoring service to invalidate the safety score
-- for the affected area when a new verified report arrives.
CREATE OR REPLACE FUNCTION trigger_report_notify_score_engine()
RETURNS TRIGGER AS $$
BEGIN
  -- Fire only on status change TO verified, or on new pending report
  IF (TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.status = 'verified' AND OLD.status != 'verified')) THEN
    PERFORM pg_notify(
      'score_invalidation',
      json_build_object(
        'report_id',  NEW.id,
        'lat',        NEW.lat,
        'lng',        NEW.lng,
        'severity',   NEW.severity,
        'report_type',NEW.report_type::text
      )::text
    );
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_report_notify_score ON user_reports;
CREATE TRIGGER trg_report_notify_score
  AFTER INSERT OR UPDATE OF status ON user_reports
  FOR EACH ROW EXECUTE FUNCTION trigger_report_notify_score_engine();


-- ---------------------------------------------------------------------------
-- 3. REPORT VOTES TABLE (community verification)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS report_votes (

  id              UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  report_id       UUID          NOT NULL REFERENCES user_reports (id) ON DELETE CASCADE,
  voter_user_id   UUID          NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  vote            SMALLINT      NOT NULL,       -- +1 upvote, -1 downvote
  voted_at        TIMESTAMPTZ   NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_vote_value   CHECK (vote IN (1, -1)),
  CONSTRAINT uq_one_vote_per_user UNIQUE (report_id, voter_user_id)

);

COMMENT ON TABLE report_votes IS 'One vote per user per report. Upvotes increase report credibility; downvotes trigger fraud review.';

CREATE INDEX IF NOT EXISTS idx_votes_report_id
  ON report_votes (report_id);

CREATE INDEX IF NOT EXISTS idx_votes_user_id
  ON report_votes (voter_user_id);


-- Trigger: sync vote counts back to user_reports
CREATE OR REPLACE FUNCTION trigger_sync_vote_counts()
RETURNS TRIGGER AS $$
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
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sync_vote_counts ON report_votes;
CREATE TRIGGER trg_sync_vote_counts
  AFTER INSERT OR UPDATE OR DELETE ON report_votes
  FOR EACH ROW EXECUTE FUNCTION trigger_sync_vote_counts();


-- ---------------------------------------------------------------------------
-- 4. INDEXES — User reports
-- ---------------------------------------------------------------------------

-- Hot path: fetch reports within a bounding area (dashboard map)
CREATE INDEX IF NOT EXISTS idx_report_geom
  ON user_reports USING GIST (geom);

-- Status filter (moderation queue — most common admin query)
CREATE INDEX IF NOT EXISTS idx_report_status
  ON user_reports (status, created_at DESC);

-- Verified reports only (public-facing API)
CREATE INDEX IF NOT EXISTS idx_report_verified
  ON user_reports (geom, occurred_at DESC)
  WHERE status = 'verified' AND fraud_flagged = FALSE;

-- Score engine query: recent high-severity reports near a point
CREATE INDEX IF NOT EXISTS idx_report_score_engine
  ON user_reports (created_at DESC, severity DESC)
  WHERE status IN ('verified', 'pending') AND fraud_flagged = FALSE;

-- NLP processing queue
CREATE INDEX IF NOT EXISTS idx_report_nlp_pending
  ON user_reports (created_at ASC)
  WHERE nlp_processed_at IS NULL AND fraud_flagged = FALSE;

-- Fraud review queue
CREATE INDEX IF NOT EXISTS idx_report_fraud_flagged
  ON user_reports (fraud_score DESC, created_at DESC)
  WHERE fraud_flagged = TRUE;

-- Reporter history
CREATE INDEX IF NOT EXISTS idx_report_reporter
  ON user_reports (reporter_user_id, created_at DESC)
  WHERE reporter_user_id IS NOT NULL;

-- Type and time window (trend analysis)
CREATE INDEX IF NOT EXISTS idx_report_type_time
  ON user_reports (report_type, time_of_day, occurred_at DESC);


-- ---------------------------------------------------------------------------
-- 5. SAMPLE DATA — USER REPORTS
-- ---------------------------------------------------------------------------

INSERT INTO user_reports (
  id,
  reporter_user_id,
  location_id,
  lat, lng, geom,
  report_type,
  description,
  severity,
  occurred_at,
  is_anonymous,
  status,
  reviewed_by
) VALUES

  -- Verified harassment report near FC Road (Priya Sharma)
  (
    'e0000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000005',
    'a0000000-0000-0000-0000-000000000004',
    18.5210, 73.8415,
    ST_SetSRID(ST_MakePoint(73.8415, 18.5210), 4326),
    'harassment',
    'Group of men making inappropriate comments near the bus stop at FC Road. Very uncomfortable.',
    3,
    NOW() - INTERVAL '2 days' + INTERVAL '19 hours',
    FALSE,
    'verified',
    '00000000-0000-0000-0000-000000000001'
  ),

  -- Anonymous report — poor lighting in Wanowrie
  (
    'e0000000-0000-0000-0000-000000000002',
    NULL,
    NULL,
    18.4855, 73.8980,
    ST_SetSRID(ST_MakePoint(73.8980, 18.4855), 4326),
    'poor_lighting',
    'The street lights on the main road near Wanowrie police station have been non-functional for 3 weeks.',
    2,
    NOW() - INTERVAL '5 days',
    TRUE,
    'verified',
    '00000000-0000-0000-0000-000000000001'
  ),

  -- High-severity assault report — Budhwar Peth
  (
    'e0000000-0000-0000-0000-000000000003',
    '00000000-0000-0000-0000-000000000006',
    'a0000000-0000-0000-0000-000000000003',
    18.5162, 73.8555,
    ST_SetSRID(ST_MakePoint(73.8555, 18.5162), 4326),
    'assault',
    'Witnessed a woman being followed and grabbed near the market. Bystanders intervened.',
    5,
    NOW() - INTERVAL '1 day' + INTERVAL '21 hours',
    FALSE,
    'escalated',
    '00000000-0000-0000-0000-000000000001'
  ),

  -- Anonymous stalking report — Koregaon Park
  (
    'e0000000-0000-0000-0000-000000000004',
    NULL,
    'a0000000-0000-0000-0000-000000000005',
    18.5370, 73.8940,
    ST_SetSRID(ST_MakePoint(73.8940, 18.5370), 4326),
    'stalking',
    'Someone followed me from the restaurant to the auto stand. Very suspicious behaviour.',
    4,
    NOW() - INTERVAL '12 hours',
    TRUE,
    'pending',
    NULL
  ),

  -- Verified theft report — Hadapsar
  (
    'e0000000-0000-0000-0000-000000000005',
    '00000000-0000-0000-0000-000000000007',
    'a0000000-0000-0000-0000-000000000006',
    18.5085, 73.9255,
    ST_SetSRID(ST_MakePoint(73.9255, 18.5085), 4326),
    'theft',
    'Chain snatching incident near Hadapsar bus terminus. FIR filed with police.',
    4,
    NOW() - INTERVAL '3 days' + INTERVAL '15 hours',
    FALSE,
    'verified',
    '00000000-0000-0000-0000-000000000001'
  ),

  -- Suspicious activity — Vishrantwadi (night)
  (
    'e0000000-0000-0000-0000-000000000006',
    '00000000-0000-0000-0000-000000000008',
    NULL,
    18.5870, 73.9005,
    ST_SetSRID(ST_MakePoint(73.9005, 18.5870), 4326),
    'suspicious_activity',
    'Unknown men loitering near the apartment complex gate after midnight for past several nights.',
    3,
    NOW() - INTERVAL '18 hours',
    FALSE,
    'pending',
    NULL
  ),

  -- Rejected report (spam / duplicate)
  (
    'e0000000-0000-0000-0000-000000000007',
    NULL,
    'a0000000-0000-0000-0000-000000000001',
    18.5310, 73.8440,
    ST_SetSRID(ST_MakePoint(73.8440, 18.5310), 4326),
    'harassment',
    NULL,
    1,
    NOW() - INTERVAL '7 days',
    TRUE,
    'rejected',
    '00000000-0000-0000-0000-000000000001'
  ),

  -- Recent report — Kothrud (just submitted)
  (
    'e0000000-0000-0000-0000-000000000008',
    '00000000-0000-0000-0000-000000000005',
    'a0000000-0000-0000-0000-000000000002',
    18.5070, 73.8080,
    ST_SetSRID(ST_MakePoint(73.8080, 18.5070), 4326),
    'harassment',
    'Inappropriate comments from auto driver during late evening ride.',
    3,
    NOW() - INTERVAL '2 hours',
    FALSE,
    'pending',
    NULL
  )

ON CONFLICT (id) DO NOTHING;

-- Sample votes on report 001
INSERT INTO report_votes (report_id, voter_user_id, vote) VALUES
  ('e0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000006', 1),
  ('e0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000007',  1),
  ('e0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000004',  1)
ON CONFLICT ON CONSTRAINT uq_one_vote_per_user DO NOTHING;


-- ---------------------------------------------------------------------------
-- 6. VERIFICATION QUERIES
-- ---------------------------------------------------------------------------

-- Recent verified reports within 2km of FC Road
-- SELECT id, report_type, severity, time_of_day, occurred_at,
--   ROUND(ST_Distance(geom::geography,
--     ST_SetSRID(ST_MakePoint(73.8412, 18.5204), 4326)::geography)::numeric, 0) AS dist_m
-- FROM user_reports
-- WHERE status = 'verified'
--   AND fraud_flagged = FALSE
--   AND ST_DWithin(
--     geom::geography,
--     ST_SetSRID(ST_MakePoint(73.8412, 18.5204), 4326)::geography,
--     2000
--   )
-- ORDER BY occurred_at DESC;

-- Pending moderation queue with severity
-- SELECT id, report_type, severity, is_anonymous, upvote_count, created_at
-- FROM user_reports
-- WHERE status = 'pending' AND fraud_flagged = FALSE
-- ORDER BY severity DESC, created_at ASC;

-- Night-time reports in the last 30 days (safety score input)
-- SELECT report_type, COUNT(*) AS count, AVG(severity)::NUMERIC(3,1) AS avg_severity
-- FROM user_reports
-- WHERE time_of_day = 'night'
--   AND occurred_at >= NOW() - INTERVAL '30 days'
--   AND status = 'verified'
-- GROUP BY report_type
-- ORDER BY count DESC;