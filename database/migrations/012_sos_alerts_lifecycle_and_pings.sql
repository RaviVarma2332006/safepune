-- =============================================================================
-- FILE: database/migrations/012_sos_alerts_lifecycle_and_pings.sql
-- SafePune — SOS lifecycle columns + location pings (contract D9)
-- =============================================================================
-- Changes:
--   sos_alert_status ENUM  active | resolving | resolved | cancelled
--                          replaces sos_status (active | resolved | false_alarm).
--                          false_alarm was used by nothing, so it is dropped.
--                          A new type is created and the column converted
--                          because ALTER TYPE ... ADD VALUE cannot run inside
--                          the transaction db-reset wraps every migration in.
--   sos_trigger_source ENUM button | shake | voice_command | widget | auto_checkin_miss
--   sos_alerts             + trigger_source, triggered_at, last_lat, last_lng,
--                          last_ping_at, nearest_police_station_id,
--                          nearest_police_distance_m, contacts_notified,
--                          resolved_by, cancelled_at, cancelled_reason.
--                          latitude/longitude (from 007) stay: they are the
--                          position at trigger time. user_id and status become
--                          NOT NULL.
--   sos_location_pings     one row per GPS ping. Pune bounds are NOT enforced
--                          (a victim may be moved out of the city); only value
--                          ranges are checked.
--   Indexes: one open alert per user (unique, partial), open alerts by time,
--            pings by alert + time.
--
-- Status meaning:
--   active     alert is live; pings accepted, contacts notified.
--   resolving  reserved for "responder acknowledged": still open, pings still
--              accepted. Nothing sets it yet; the web app shows it as
--              "Responder acknowledged".
--   resolved   user tapped "I'm safe" (or an admin closed it). Terminal.
--   cancelled  user cancelled (false trigger). Terminal.
--
-- Prerequisites: 006 (police_stations), 007 (sos_alerts)
-- Idempotent: safe to re-run.
-- =============================================================================

DO $$ BEGIN
    CREATE TYPE sos_alert_status AS ENUM ('active', 'resolving', 'resolved', 'cancelled');
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'Type sos_alert_status already exists — skipping';
END $$;

DO $$ BEGIN
    CREATE TYPE sos_trigger_source AS ENUM ('button', 'shake', 'voice_command', 'widget', 'auto_checkin_miss');
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'Type sos_trigger_source already exists — skipping';
END $$;

-- ── Convert sos_alerts.status from sos_status to sos_alert_status ────────────
DO $$ BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'sos_alerts' AND column_name = 'status' AND udt_name = 'sos_status'
    ) THEN
        ALTER TABLE sos_alerts ALTER COLUMN status DROP DEFAULT;
        -- false_alarm rows (none exist) map to cancelled.
        ALTER TABLE sos_alerts ALTER COLUMN status TYPE sos_alert_status
            USING (CASE status::text WHEN 'false_alarm' THEN 'cancelled' ELSE status::text END)::sos_alert_status;
    END IF;
END $$;

UPDATE sos_alerts SET status = 'active' WHERE status IS NULL;
ALTER TABLE sos_alerts ALTER COLUMN status SET DEFAULT 'active';
ALTER TABLE sos_alerts ALTER COLUMN status SET NOT NULL;
DROP TYPE IF EXISTS sos_status;

DELETE FROM sos_alerts WHERE user_id IS NULL;
ALTER TABLE sos_alerts ALTER COLUMN user_id SET NOT NULL;

-- ── New columns ──────────────────────────────────────────────────────────────
ALTER TABLE sos_alerts
    ADD COLUMN IF NOT EXISTS trigger_source            sos_trigger_source NOT NULL DEFAULT 'button',
    ADD COLUMN IF NOT EXISTS triggered_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS last_lat                  DOUBLE PRECISION NULL,
    ADD COLUMN IF NOT EXISTS last_lng                  DOUBLE PRECISION NULL,
    ADD COLUMN IF NOT EXISTS last_ping_at              TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS nearest_police_station_id UUID NULL REFERENCES police_stations(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS nearest_police_distance_m INTEGER NULL,
    ADD COLUMN IF NOT EXISTS contacts_notified         JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS resolved_by               UUID NULL REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS cancelled_at              TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS cancelled_reason          VARCHAR(200) NULL;

UPDATE sos_alerts SET triggered_at = created_at WHERE created_at IS NOT NULL AND triggered_at > created_at;

DO $$ BEGIN
    ALTER TABLE sos_alerts ADD CONSTRAINT sos_alerts_last_pos_range CHECK (
        (last_lat IS NULL OR last_lat BETWEEN -90 AND 90) AND
        (last_lng IS NULL OR last_lng BETWEEN -180 AND 180));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE sos_alerts ADD CONSTRAINT sos_alerts_distance_nonneg
        CHECK (nearest_police_distance_m IS NULL OR nearest_police_distance_m >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE sos_alerts ADD CONSTRAINT sos_alerts_contacts_notified_array
        CHECK (jsonb_typeof(contacts_notified) = 'array');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

COMMENT ON COLUMN sos_alerts.latitude  IS 'Position when the alert was triggered (Pune-checked by the API).';
COMMENT ON COLUMN sos_alerts.longitude IS 'Position when the alert was triggered (Pune-checked by the API).';
COMMENT ON COLUMN sos_alerts.contacts_notified IS
    'Per-contact notification results: [{contact_id, name, channel, status, error?, at}].';

-- ── Indexes ──────────────────────────────────────────────────────────────────
-- At most one open alert per user; the API also checks first and returns 409.
CREATE UNIQUE INDEX IF NOT EXISTS uq_sos_one_open_per_user
    ON sos_alerts (user_id) WHERE status IN ('active', 'resolving');

CREATE INDEX IF NOT EXISTS idx_sos_alerts_open
    ON sos_alerts (triggered_at DESC) WHERE status IN ('active', 'resolving');

-- ── Location pings ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS sos_location_pings (
    id            BIGSERIAL PRIMARY KEY,
    alert_id      UUID NOT NULL REFERENCES sos_alerts(id) ON DELETE CASCADE,
    lat           DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
    lng           DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
    accuracy_m    REAL NULL CHECK (accuracy_m IS NULL OR (accuracy_m >= 0 AND accuracy_m <= 100000)),
    speed_mps     REAL NULL CHECK (speed_mps IS NULL OR (speed_mps >= 0 AND speed_mps <= 150)),
    heading_deg   REAL NULL CHECK (heading_deg IS NULL OR (heading_deg >= 0 AND heading_deg < 360)),
    battery_level SMALLINT NULL CHECK (battery_level IS NULL OR battery_level BETWEEN 0 AND 100),
    recorded_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    received_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sos_pings_alert_time
    ON sos_location_pings (alert_id, recorded_at DESC);

COMMENT ON TABLE sos_location_pings IS
    'GPS trail of an SOS alert. No Pune bounds check: the person may be taken out of the city.';
