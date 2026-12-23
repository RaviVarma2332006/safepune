-- =============================================================================
-- SAFEPUNE DATABASE — TABLE 4: safety_scores
-- =============================================================================
-- Stores computed safety scores for each location and time window.
-- Scores are produced by the scoring engine and cached here.
-- Every recalculation appends a new row (append-only audit log) and marks
-- the previous row is_current = FALSE via a partial unique index constraint.
-- The API reads only is_current = TRUE rows; history is retained for auditing
-- and ML model training.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- ENUM TYPES
-- -----------------------------------------------------------------------------

DO $$ BEGIN
  CREATE TYPE score_time_window AS ENUM (
    'morning',    -- 06:00–11:59 IST
    'afternoon',  -- 12:00–16:59 IST
    'evening',    -- 17:00–20:59 IST
    'night',      -- 21:00–05:59 IST
    'overall'     -- 24-hour composite score
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE score_category AS ENUM (
    'very_safe',      -- 81–100
    'safe',           -- 61–80
    'moderate_risk',  -- 31–60
    'high_risk'       -- 0–30
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- -----------------------------------------------------------------------------
-- FUNCTION: derive score_category from numeric score
-- Keeps category always consistent with score value.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION get_score_category(score NUMERIC)
RETURNS score_category AS $$
BEGIN
  RETURN CASE
    WHEN score >= 81 THEN 'very_safe'::score_category
    WHEN score >= 61 THEN 'safe'::score_category
    WHEN score >= 31 THEN 'moderate_risk'::score_category
    ELSE 'high_risk'::score_category
  END;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- -----------------------------------------------------------------------------
-- TABLE: safety_scores
-- Append-only. One active row per (location_id, time_window) at any time,
-- enforced by a partial unique index on is_current = TRUE rows.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS safety_scores (

  id                          UUID              PRIMARY KEY DEFAULT gen_random_uuid(),

  -- The location this score applies to
  location_id                 UUID              NOT NULL
    REFERENCES locations(id) ON DELETE CASCADE,

  -- 0.00 – 100.00. Two decimal places for precision in ML training data.
  score                       NUMERIC(5,2)      NOT NULL
    CHECK (score BETWEEN 0 AND 100),

  -- Derived from score — always consistent via the function above
  category                    score_category    NOT NULL
    GENERATED ALWAYS AS (get_score_category(score)) STORED,

  -- Which time window this score represents
  time_window                 score_time_window NOT NULL,

  -- Timestamp when the scoring engine produced this score
  computed_at                 TIMESTAMPTZ       NOT NULL DEFAULT NOW(),

  -- Cache invalidation: the client uses this to know when to re-fetch.
  -- Set to computed_at + 5 minutes by the scoring engine.
  valid_until                 TIMESTAMPTZ       NOT NULL,

  -- Incremented each time this location is rescored (for audit trail)
  version                     INTEGER           NOT NULL DEFAULT 1,

  -- Which scoring model version produced this score.
  -- "rule-v1" = rule-based MVP, "ml-v2.1" = first ML model, etc.
  model_version               VARCHAR(20)       NOT NULL DEFAULT 'rule-v1',

  -- TRUE = this is the current active score for this location+time_window.
  -- Set to FALSE when a newer score is computed.
  is_current                  BOOLEAN           NOT NULL DEFAULT TRUE,

  -- -------------------------------------------------------------------------
  -- INDIVIDUAL FACTOR CONTRIBUTIONS
  -- Stored as individual columns (not just JSONB) so they can be indexed
  -- and used in queries (e.g. "find all locations where lighting is < 4.0").
  -- Also stored in contributing_factors JSONB for full breakdown API response.
  -- -------------------------------------------------------------------------

  -- Weighted contribution of each factor to the final score (0.00–20.00)
  factor_harassment           NUMERIC(5,2)      NOT NULL DEFAULT 0,
  factor_assault              NUMERIC(5,2)      NOT NULL DEFAULT 0,
  factor_crime                NUMERIC(5,2)      NOT NULL DEFAULT 0,
  factor_trafficking          NUMERIC(5,2)      NOT NULL DEFAULT 0,
  factor_lighting             NUMERIC(5,2)      NOT NULL DEFAULT 0,
  factor_police_proximity     NUMERIC(5,2)      NOT NULL DEFAULT 0,
  factor_user_reports         NUMERIC(5,2)      NOT NULL DEFAULT 0,
  factor_transport            NUMERIC(5,2)      NOT NULL DEFAULT 0,
  factor_density              NUMERIC(5,2)      NOT NULL DEFAULT 0,
  factor_hospital_proximity   NUMERIC(5,2)      NOT NULL DEFAULT 0,

  -- Time-of-day multiplier applied to the base score (0.60–1.10)
  time_multiplier             NUMERIC(4,3)      NOT NULL DEFAULT 1.000,

  -- Full factor breakdown for API response (includes raw values, weights, normalised values)
  contributing_factors        JSONB             NOT NULL DEFAULT '{}',

  -- Raw input values snapshot at time of calculation (for ML training)
  raw_inputs                  JSONB             NULL,

  -- -------------------------------------------------------------------------
  -- CONSTRAINTS
  -- -------------------------------------------------------------------------
  CONSTRAINT ss_valid_until_after_computed
    CHECK (valid_until > computed_at),

  CONSTRAINT ss_time_multiplier_range
    CHECK (time_multiplier BETWEEN 0.60 AND 1.10),

  CONSTRAINT ss_version_positive
    CHECK (version >= 1)
);

-- -----------------------------------------------------------------------------
-- CRITICAL INDEX: enforces one current score per location+time_window
-- This partial unique index is the primary mechanism ensuring only one
-- is_current=TRUE row exists per (location_id, time_window) combination.
-- When the scoring engine inserts a new score, it first sets the old row
-- to is_current=FALSE (UPDATE), then inserts the new row.
-- -----------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS idx_safety_scores_current_unique
  ON safety_scores (location_id, time_window)
  WHERE is_current = TRUE;

-- -----------------------------------------------------------------------------
-- INDEXES
-- -----------------------------------------------------------------------------

-- Primary API read: GET /scores?lat=&lng= → find nearest location score
CREATE INDEX IF NOT EXISTS idx_safety_scores_current_lookup
  ON safety_scores (location_id, time_window)
  INCLUDE (score, category, valid_until, model_version)
  WHERE is_current = TRUE;

-- Score history API: GET /scores/history/:locationId
CREATE INDEX IF NOT EXISTS idx_safety_scores_history
  ON safety_scores (location_id, time_window, computed_at DESC)
  WHERE is_current = FALSE;

-- Admin: find all high-risk locations (dashboard widget)
CREATE INDEX IF NOT EXISTS idx_safety_scores_high_risk
  ON safety_scores (score ASC, time_window)
  WHERE is_current = TRUE AND category = 'high_risk';

-- Heatmap tile generation: scan all current overall scores
CREATE INDEX IF NOT EXISTS idx_safety_scores_heatmap
  ON safety_scores (location_id)
  INCLUDE (score, category)
  WHERE is_current = TRUE AND time_window = 'overall';

-- ML training data: retrieve all scores for a model version
CREATE INDEX IF NOT EXISTS idx_safety_scores_model_version
  ON safety_scores (model_version, computed_at DESC);

-- Cache invalidation: find scores whose valid_until has passed
CREATE INDEX IF NOT EXISTS idx_safety_scores_expired
  ON safety_scores (valid_until)
  WHERE is_current = TRUE;

-- Factor analysis: which areas have worst lighting?
CREATE INDEX IF NOT EXISTS idx_safety_scores_lighting_factor
  ON safety_scores (factor_lighting ASC)
  WHERE is_current = TRUE AND time_window = 'overall';

-- -----------------------------------------------------------------------------
-- TRIGGER: maintain version counter and is_current flag
-- When a new score is inserted for a location+time_window, this trigger:
--   1. Finds the previous is_current=TRUE row and marks it FALSE
--   2. Sets the new row's version to previous version + 1
-- This ensures the partial unique index constraint is never violated.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION maintain_score_version()
RETURNS TRIGGER AS $$
DECLARE
  prev_version INTEGER;
BEGIN
  -- Find the current active score for this location+time_window
  SELECT version INTO prev_version
  FROM safety_scores
  WHERE location_id = NEW.location_id
    AND time_window = NEW.time_window
    AND is_current = TRUE
  FOR UPDATE;  -- Lock to prevent race condition

  IF FOUND THEN
    -- Retire the old score
    UPDATE safety_scores
    SET is_current = FALSE
    WHERE location_id = NEW.location_id
      AND time_window = NEW.time_window
      AND is_current = TRUE;

    -- Increment version
    NEW.version := prev_version + 1;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_safety_scores_version ON safety_scores;
CREATE TRIGGER trg_safety_scores_version
  BEFORE INSERT ON safety_scores
  FOR EACH ROW EXECUTE FUNCTION maintain_score_version();

-- -----------------------------------------------------------------------------
-- SAMPLE DATA
-- Pre-computed scores for all 10 Pune locations, all 5 time windows.
-- Values reflect realistic SafePune scoring based on the crime data seeded
-- in 02_crime_records.sql (higher crime wards = lower scores).
-- -----------------------------------------------------------------------------

-- Helper: insert a full set of 5 time-window scores for one location
-- We insert 'overall' first, then time-specific (triggers handle versioning)

-- BUDHWAR PETH — high risk (most crime)
INSERT INTO safety_scores (
  location_id, score, time_window, computed_at, valid_until, model_version,
  factor_harassment, factor_assault, factor_crime, factor_trafficking,
  factor_lighting, factor_police_proximity, factor_user_reports,
  factor_transport, factor_density, factor_hospital_proximity,
  time_multiplier, contributing_factors
) VALUES
  ('a0000000-0000-0000-0000-000000000003',22.40,'overall',  NOW()-INTERVAL '2min',NOW()+INTERVAL '3min','rule-v1',1.80,2.10,1.80,1.50,3.00,4.20,1.60,2.50,1.80,1.80,1.000,'{"harassment":{"score":1.80,"weight":0.20,"raw_count":5},"assault":{"score":2.10,"weight":0.15,"raw_count":3},"lighting":{"score":3.00,"weight":0.10,"coverage_pct":55}}'),
  ('a0000000-0000-0000-0000-000000000003',28.50,'morning',  NOW()-INTERVAL '2min',NOW()+INTERVAL '3min','rule-v1',2.20,2.60,2.20,1.50,3.20,4.50,2.00,2.70,1.80,1.80,0.940,'{}'),
  ('a0000000-0000-0000-0000-000000000003',24.10,'afternoon',NOW()-INTERVAL '2min',NOW()+INTERVAL '3min','rule-v1',2.00,2.40,2.00,1.50,3.10,4.30,1.80,2.60,1.80,1.80,0.980,'{}'),
  ('a0000000-0000-0000-0000-000000000003',19.80,'evening',  NOW()-INTERVAL '2min',NOW()+INTERVAL '3min','rule-v1',1.50,1.80,1.60,1.50,2.80,3.90,1.40,2.30,1.80,1.80,0.860,'{}'),
  ('a0000000-0000-0000-0000-000000000003',14.20,'night',    NOW()-INTERVAL '2min',NOW()+INTERVAL '3min','rule-v1',1.20,1.40,1.30,1.50,2.40,3.50,1.10,2.00,1.80,1.80,0.680,'{}')
ON CONFLICT DO NOTHING;

-- GANJ PETH — high risk
INSERT INTO safety_scores (location_id, score, time_window, computed_at, valid_until, model_version, factor_harassment, factor_assault, factor_crime, factor_trafficking, factor_lighting, factor_police_proximity, factor_user_reports, factor_transport, factor_density, factor_hospital_proximity, time_multiplier, contributing_factors) VALUES
  ('a0000000-0000-0000-0000-000000000009',30.80,'overall',  NOW()-INTERVAL '1min',NOW()+INTERVAL '4min','rule-v1',2.40,1.80,2.00,0.80,1.60,4.50,1.90,2.50,1.60,1.80,1.000,'{}'),
  ('a0000000-0000-0000-0000-000000000009',38.20,'morning',  NOW()-INTERVAL '1min',NOW()+INTERVAL '4min','rule-v1',3.00,2.20,2.40,0.80,1.70,4.80,2.30,2.70,1.60,1.80,0.940,'{}'),
  ('a0000000-0000-0000-0000-000000000009',32.50,'afternoon',NOW()-INTERVAL '1min',NOW()+INTERVAL '4min','rule-v1',2.60,2.00,2.20,0.80,1.65,4.60,2.10,2.60,1.60,1.80,0.980,'{}'),
  ('a0000000-0000-0000-0000-000000000009',26.40,'evening',  NOW()-INTERVAL '1min',NOW()+INTERVAL '4min','rule-v1',2.00,1.60,1.80,0.80,1.50,4.20,1.70,2.30,1.60,1.80,0.860,'{}'),
  ('a0000000-0000-0000-0000-000000000009',18.90,'night',    NOW()-INTERVAL '1min',NOW()+INTERVAL '4min','rule-v1',1.60,1.20,1.40,0.80,1.30,3.80,1.40,2.00,1.60,1.80,0.680,'{}')
ON CONFLICT DO NOTHING;

-- FC ROAD — moderate risk
INSERT INTO safety_scores (location_id, score, time_window, computed_at, valid_until, model_version, factor_harassment, factor_assault, factor_crime, factor_trafficking, factor_lighting, factor_police_proximity, factor_user_reports, factor_transport, factor_density, factor_hospital_proximity, time_multiplier, contributing_factors) VALUES
  ('a0000000-0000-0000-0000-000000000004',52.30,'overall',  NOW()-INTERVAL '90sec',NOW()+INTERVAL '4min','rule-v1',6.20,8.40,7.20,8.00,6.50,7.20,5.60,4.00,2.50,2.50,1.000,'{"harassment":{"score":6.20,"weight":0.20,"raw_count":2},"lighting":{"score":6.50,"weight":0.10,"coverage_pct":65}}'),
  ('a0000000-0000-0000-0000-000000000004',66.10,'morning',  NOW()-INTERVAL '90sec',NOW()+INTERVAL '4min','rule-v1',7.80,9.50,8.50,8.00,6.80,7.50,6.80,4.30,2.50,2.50,0.940,'{}'),
  ('a0000000-0000-0000-0000-000000000004',58.40,'afternoon',NOW()-INTERVAL '90sec',NOW()+INTERVAL '4min','rule-v1',7.00,9.00,7.80,8.00,6.60,7.30,6.20,4.10,2.50,2.50,0.980,'{}'),
  ('a0000000-0000-0000-0000-000000000004',46.20,'evening',  NOW()-INTERVAL '90sec',NOW()+INTERVAL '4min','rule-v1',5.60,7.80,6.60,8.00,6.20,6.90,5.00,3.80,2.50,2.50,0.860,'{}'),
  ('a0000000-0000-0000-0000-000000000004',33.80,'night',    NOW()-INTERVAL '90sec',NOW()+INTERVAL '4min','rule-v1',4.50,6.50,5.60,8.00,5.80,6.50,4.00,3.50,2.50,2.50,0.680,'{}')
ON CONFLICT DO NOTHING;

-- KOTHRUD — safe
INSERT INTO safety_scores (location_id, score, time_window, computed_at, valid_until, model_version, factor_harassment, factor_assault, factor_crime, factor_trafficking, factor_lighting, factor_police_proximity, factor_user_reports, factor_transport, factor_density, factor_hospital_proximity, time_multiplier, contributing_factors) VALUES
  ('a0000000-0000-0000-0000-000000000002',74.10,'overall',  NOW()-INTERVAL '80sec',NOW()+INTERVAL '4min','rule-v1',14.40,11.40,8.16,9.00,7.20,6.84,5.92,4.76,3.20,3.20,1.000,'{}'),
  ('a0000000-0000-0000-0000-000000000002',81.20,'morning',  NOW()-INTERVAL '80sec',NOW()+INTERVAL '4min','rule-v1',15.50,12.20,8.70,9.00,7.40,7.20,6.40,5.00,3.20,3.20,0.940,'{}'),
  ('a0000000-0000-0000-0000-000000000002',77.40,'afternoon',NOW()-INTERVAL '80sec',NOW()+INTERVAL '4min','rule-v1',14.80,11.80,8.40,9.00,7.30,7.00,6.10,4.90,3.20,3.20,0.980,'{}'),
  ('a0000000-0000-0000-0000-000000000002',68.60,'evening',  NOW()-INTERVAL '80sec',NOW()+INTERVAL '4min','rule-v1',13.20,10.80,7.80,9.00,7.00,6.60,5.60,4.60,3.20,3.20,0.860,'{}'),
  ('a0000000-0000-0000-0000-000000000002',51.40,'night',    NOW()-INTERVAL '80sec',NOW()+INTERVAL '4min','rule-v1',11.80,9.50,7.00,9.00,6.60,6.20,5.00,4.30,3.20,3.20,0.680,'{}')
ON CONFLICT DO NOTHING;

-- AUNDH — very safe
INSERT INTO safety_scores (location_id, score, time_window, computed_at, valid_until, model_version, factor_harassment, factor_assault, factor_crime, factor_trafficking, factor_lighting, factor_police_proximity, factor_user_reports, factor_transport, factor_density, factor_hospital_proximity, time_multiplier, contributing_factors) VALUES
  ('a0000000-0000-0000-0000-000000000007',83.60,'overall',  NOW()-INTERVAL '70sec',NOW()+INTERVAL '4min','rule-v1',18.00,13.50,10.32,9.80,8.50,7.56,6.72,4.76,3.50,3.50,1.000,'{}'),
  ('a0000000-0000-0000-0000-000000000007',88.40,'morning',  NOW()-INTERVAL '70sec',NOW()+INTERVAL '4min','rule-v1',18.80,14.20,10.80,9.80,8.70,7.80,7.20,5.00,3.50,3.50,0.940,'{}'),
  ('a0000000-0000-0000-0000-000000000007',86.10,'afternoon',NOW()-INTERVAL '70sec',NOW()+INTERVAL '4min','rule-v1',18.40,13.90,10.56,9.80,8.60,7.68,6.96,4.88,3.50,3.50,0.980,'{}'),
  ('a0000000-0000-0000-0000-000000000007',80.20,'evening',  NOW()-INTERVAL '70sec',NOW()+INTERVAL '4min','rule-v1',17.20,13.20,10.08,9.80,8.40,7.44,6.48,4.64,3.50,3.50,0.860,'{}'),
  ('a0000000-0000-0000-0000-000000000007',63.40,'night',    NOW()-INTERVAL '70sec',NOW()+INTERVAL '4min','rule-v1',15.80,12.50,9.60,9.80,8.20,7.20,6.00,4.40,3.50,3.50,0.680,'{}')
ON CONFLICT DO NOTHING;

-- BANER — very safe
INSERT INTO safety_scores (location_id, score, time_window, computed_at, valid_until, model_version, factor_harassment, factor_assault, factor_crime, factor_trafficking, factor_lighting, factor_police_proximity, factor_user_reports, factor_transport, factor_density, factor_hospital_proximity, time_multiplier, contributing_factors) VALUES
  ('a0000000-0000-0000-0000-000000000008',81.90,'overall',  NOW()-INTERVAL '60sec',NOW()+INTERVAL '4min','rule-v1',17.60,13.20,10.08,9.80,8.20,7.20,6.56,4.08,3.60,3.60,1.000,'{}'),
  ('a0000000-0000-0000-0000-000000000008',87.20,'morning',  NOW()-INTERVAL '60sec',NOW()+INTERVAL '4min','rule-v1',18.40,13.90,10.56,9.80,8.40,7.44,7.04,4.32,3.60,3.60,0.940,'{}'),
  ('a0000000-0000-0000-0000-000000000008',84.50,'afternoon',NOW()-INTERVAL '60sec',NOW()+INTERVAL '4min','rule-v1',18.00,13.55,10.32,9.80,8.30,7.32,6.80,4.20,3.60,3.60,0.980,'{}'),
  ('a0000000-0000-0000-0000-000000000008',78.60,'evening',  NOW()-INTERVAL '60sec',NOW()+INTERVAL '4min','rule-v1',16.80,12.80,9.84,9.80,8.00,7.08,6.32,3.96,3.60,3.60,0.860,'{}'),
  ('a0000000-0000-0000-0000-000000000008',62.20,'night',    NOW()-INTERVAL '60sec',NOW()+INTERVAL '4min','rule-v1',15.40,12.20,9.36,9.80,7.80,6.84,5.84,3.72,3.60,3.60,0.680,'{}')
ON CONFLICT DO NOTHING;

-- KOREGAON PARK — safe (moderate risk at night due to nightlife)
INSERT INTO safety_scores (location_id, score, time_window, computed_at, valid_until, model_version, factor_harassment, factor_assault, factor_crime, factor_trafficking, factor_lighting, factor_police_proximity, factor_user_reports, factor_transport, factor_density, factor_hospital_proximity, time_multiplier, contributing_factors) VALUES
  ('a0000000-0000-0000-0000-000000000005',66.40,'overall',  NOW()-INTERVAL '50sec',NOW()+INTERVAL '4min','rule-v1',12.00,10.50,8.64,8.00,8.00,5.76,4.80,4.08,3.44,3.20,1.000,'{}'),
  ('a0000000-0000-0000-0000-000000000005',74.80,'morning',  NOW()-INTERVAL '50sec',NOW()+INTERVAL '4min','rule-v1',13.60,11.80,9.36,8.00,8.20,6.12,5.44,4.32,3.44,3.20,0.940,'{}'),
  ('a0000000-0000-0000-0000-000000000005',70.20,'afternoon',NOW()-INTERVAL '50sec',NOW()+INTERVAL '4min','rule-v1',12.80,11.20,9.00,8.00,8.10,5.94,5.12,4.20,3.44,3.20,0.980,'{}'),
  ('a0000000-0000-0000-0000-000000000005',61.60,'evening',  NOW()-INTERVAL '50sec',NOW()+INTERVAL '4min','rule-v1',11.20,9.80,8.28,8.00,7.90,5.58,4.48,3.96,3.44,3.20,0.860,'{}'),
  ('a0000000-0000-0000-0000-000000000005',44.90,'night',    NOW()-INTERVAL '50sec',NOW()+INTERVAL '4min','rule-v1',9.60,8.40,7.56,8.00,7.60,5.22,3.84,3.72,3.44,3.20,0.680,'{}')
ON CONFLICT DO NOTHING;

-- HADAPSAR, SHIVAJINAGAR, DECCAN (abbreviated — all moderate)
INSERT INTO safety_scores (location_id, score, time_window, computed_at, valid_until, model_version, factor_harassment, factor_assault, factor_crime, factor_trafficking, factor_lighting, factor_police_proximity, factor_user_reports, factor_transport, factor_density, factor_hospital_proximity, time_multiplier, contributing_factors) VALUES
  ('a0000000-0000-0000-0000-000000000006',48.20,'overall',NOW()-INTERVAL '40sec',NOW()+INTERVAL '4min','rule-v1',8.40,9.00,7.44,9.00,5.80,7.20,5.28,3.36,2.60,2.60,1.000,'{}'),
  ('a0000000-0000-0000-0000-000000000001',61.80,'overall',NOW()-INTERVAL '30sec',NOW()+INTERVAL '4min','rule-v1',11.20,10.20,8.16,9.00,7.80,8.64,5.44,6.30,2.80,2.80,1.000,'{}'),
  ('a0000000-0000-0000-0000-000000000010',68.90,'overall',NOW()-INTERVAL '20sec',NOW()+INTERVAL '4min','rule-v1',13.20,11.40,8.88,9.00,7.00,8.10,5.92,5.60,3.00,3.00,1.000,'{}')
ON CONFLICT DO NOTHING;

-- -----------------------------------------------------------------------------
-- VERIFICATION QUERIES
-- -----------------------------------------------------------------------------

-- 1. Current overall scores for all locations (API heatmap view)
SELECT
  l.name,
  ss.score,
  ss.category,
  ss.time_window,
  ss.computed_at,
  ss.valid_until,
  ss.model_version
FROM safety_scores ss
JOIN locations l ON l.id = ss.location_id
WHERE ss.is_current = TRUE AND ss.time_window = 'overall'
ORDER BY ss.score ASC;

-- 2. All time windows for FC Road (API detail page)
SELECT time_window, score, category
FROM safety_scores
WHERE location_id = 'a0000000-0000-0000-0000-000000000004'
  AND is_current = TRUE
ORDER BY
  CASE time_window
    WHEN 'morning' THEN 1 WHEN 'afternoon' THEN 2
    WHEN 'evening' THEN 3 WHEN 'night' THEN 4
    ELSE 5
  END;

-- 3. Factor breakdown for Budhwar Peth (overall) — shows why it scores low
SELECT
  l.name,
  ss.score,
  ss.factor_harassment,
  ss.factor_assault,
  ss.factor_crime,
  ss.factor_lighting,
  ss.factor_police_proximity,
  ss.time_multiplier
FROM safety_scores ss
JOIN locations l ON l.id = ss.location_id
WHERE l.name = 'Budhwar Peth'
  AND ss.time_window = 'overall'
  AND ss.is_current = TRUE;

-- 4. High-risk locations (score <= 30) — admin dashboard widget
SELECT l.name, ss.score, ss.category
FROM safety_scores ss
JOIN locations l ON l.id = ss.location_id
WHERE ss.is_current = TRUE
  AND ss.time_window = 'overall'
  AND ss.category = 'high_risk'
ORDER BY ss.score ASC;

-- 5. Confirm partial unique index: only one is_current=TRUE per location+window
SELECT location_id, time_window, COUNT(*) AS current_count
FROM safety_scores
WHERE is_current = TRUE
GROUP BY location_id, time_window
HAVING COUNT(*) > 1;
-- Should return 0 rows if the trigger and index are working correctly