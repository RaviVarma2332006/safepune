-- =============================================================================
-- SAFEPUNE DATABASE — TABLE 1: users
-- =============================================================================
-- Central identity table. Every authenticated action in SafePune traces back
-- to a row here. Phone number is the primary login credential (OTP-based).
-- Email is optional and stored hashed for privacy compliance.
-- Soft-delete pattern: rows are never hard-deleted; deleted_at is set instead.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- EXTENSIONS (run once per database, idempotent)
-- -----------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";   -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS "pgcrypto";    -- crypt(), gen_salt()
CREATE EXTENSION IF NOT EXISTS "postgis";     -- geometry types (needed by later tables)
CREATE EXTENSION IF NOT EXISTS "pg_trgm";     -- trigram indexes for name search

-- -----------------------------------------------------------------------------
-- ENUM TYPES
-- -----------------------------------------------------------------------------

DO $$ BEGIN
  CREATE TYPE user_role AS ENUM (
    'user',        -- Regular authenticated user (default)
    'verifier',    -- Community verifier — can upvote/downvote reports
    'ngo_partner', -- NGO partner — access to aggregated zone safety data
    'city_admin',  -- City/police admin — full data access, incident export
    'moderator',   -- SafePune internal moderator — content moderation
    'super_admin'  -- Engineering/ops — system configuration, all access
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE preferred_language AS ENUM ('en', 'mr', 'hi');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE contact_relationship AS ENUM (
    'mother', 'father', 'sister', 'brother',
    'friend', 'colleague', 'spouse', 'other'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- -----------------------------------------------------------------------------
-- TABLE: users
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (

  id                  UUID              PRIMARY KEY DEFAULT gen_random_uuid(),

  -- E.164 format: +919876543210
  phone               VARCHAR(15)       NOT NULL,

  -- SHA-256 hash — we never need to look up by raw email
  email_hash          TEXT              NULL,

  full_name           VARCHAR(100)      NOT NULL,

  -- bcrypt hash. NULL for OTP-only accounts
  password_hash       TEXT              NULL,

  role                user_role         NOT NULL DEFAULT 'user',

  preferred_language  preferred_language NOT NULL DEFAULT 'en',

  -- TRUE once phone OTP has been successfully verified
  is_verified         BOOLEAN           NOT NULL DEFAULT FALSE,

  -- FALSE = account suspended; user cannot authenticate
  is_active           BOOLEAN           NOT NULL DEFAULT TRUE,

  -- S3 URL. NULL if user has not set a photo
  profile_photo_url   TEXT              NULL,

  -- Firebase Cloud Messaging token for push alerts (SOS, report updates)
  fcm_token           TEXT              NULL,

  created_at          TIMESTAMPTZ       NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ       NOT NULL DEFAULT NOW(),
  last_active_at      TIMESTAMPTZ       NULL,

  -- Soft delete: set to NOW() instead of DELETE
  deleted_at          TIMESTAMPTZ       NULL,

  -- -------------------------------------------------------------------------
  -- CONSTRAINTS
  -- -------------------------------------------------------------------------
  CONSTRAINT users_phone_e164_check
    CHECK (phone ~ '^\+[1-9]\d{9,14}$'),

  CONSTRAINT users_full_name_length_check
    CHECK (LENGTH(TRIM(full_name)) >= 2)
);

-- Phone uniqueness only among non-deleted users.
-- Deleted accounts release their phone slot for re-registration.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone_active
  ON users (phone)
  WHERE deleted_at IS NULL;

-- -----------------------------------------------------------------------------
-- INDEXES
-- -----------------------------------------------------------------------------

-- Auth lookup: verify-otp finds user by phone
CREATE INDEX IF NOT EXISTS idx_users_phone_lookup
  ON users (phone)
  WHERE is_active = TRUE AND deleted_at IS NULL;

-- Admin panel: filter users by role
CREATE INDEX IF NOT EXISTS idx_users_role
  ON users (role)
  WHERE deleted_at IS NULL;

-- Analytics: recently active users
CREATE INDEX IF NOT EXISTS idx_users_last_active
  ON users (last_active_at DESC NULLS LAST)
  WHERE deleted_at IS NULL;

-- Covering index: GET /users/me avoids heap fetch
CREATE INDEX IF NOT EXISTS idx_users_profile_covering
  ON users (id)
  INCLUDE (full_name, role, preferred_language, is_verified, profile_photo_url)
  WHERE deleted_at IS NULL;

-- Admin full-text name search
CREATE INDEX IF NOT EXISTS idx_users_full_name_trgm
  ON users USING GIN (full_name gin_trgm_ops);

-- -----------------------------------------------------------------------------
-- TRIGGER: auto-maintain updated_at
-- This function is reused by all tables with an updated_at column.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_users_updated_at ON users;
CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- -----------------------------------------------------------------------------
-- TABLE: emergency_contacts
-- Up to 5 trusted contacts per user, notified on SOS trigger.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS emergency_contacts (

  id                     UUID          PRIMARY KEY DEFAULT gen_random_uuid(),

  user_id                UUID          NOT NULL
    REFERENCES users(id) ON DELETE CASCADE,

  contact_name           VARCHAR(100)  NOT NULL,

  -- Receives the SOS SMS via AWS SNS
  contact_phone          VARCHAR(15)   NOT NULL,

  relationship           contact_relationship NULL,

  notify_on_sos          BOOLEAN       NOT NULL DEFAULT TRUE,
  notify_on_checkin_miss BOOLEAN       NOT NULL DEFAULT FALSE,

  -- If the contact is also a SafePune user — enables in-app SOS tracking
  contact_user_id        UUID          NULL
    REFERENCES users(id) ON DELETE SET NULL,

  -- 1 = first notified. Max 5 contacts enforced at application layer.
  priority_order         SMALLINT      NOT NULL DEFAULT 1,

  created_at             TIMESTAMPTZ   NOT NULL DEFAULT NOW(),

  CONSTRAINT ec_phone_e164_check
    CHECK (contact_phone ~ '^\+[1-9]\d{9,14}$'),

  CONSTRAINT ec_priority_range_check
    CHECK (priority_order BETWEEN 1 AND 5),

  CONSTRAINT ec_unique_phone_per_user
    UNIQUE (user_id, contact_phone)
);

CREATE INDEX IF NOT EXISTS idx_ec_user_id_sos
  ON emergency_contacts (user_id)
  WHERE notify_on_sos = TRUE;

CREATE INDEX IF NOT EXISTS idx_ec_user_priority
  ON emergency_contacts (user_id, priority_order ASC);

-- -----------------------------------------------------------------------------
-- TABLE: refresh_tokens
-- Stores active refresh tokens for JWT rotation (one-time-use pattern).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS refresh_tokens (

  id              UUID          PRIMARY KEY DEFAULT gen_random_uuid(),

  user_id         UUID          NOT NULL
    REFERENCES users(id) ON DELETE CASCADE,

  -- SHA-256 hash of the 64-byte random token issued to the client
  token_hash      TEXT          NOT NULL UNIQUE,

  -- OS, app version, browser — shown in "active sessions" admin view
  device_info     JSONB         NULL,

  issued_from_ip  INET          NULL,

  expires_at      TIMESTAMPTZ   NOT NULL,
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),

  -- Set on logout or when a reuse attack is detected
  revoked_at      TIMESTAMPTZ   NULL
);

-- Token lookup during refresh flow
-- (expires_at > NOW() can't be an index predicate: NOW() is not IMMUTABLE)
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_hash
  ON refresh_tokens (token_hash)
  WHERE revoked_at IS NULL;

-- Revoke all sessions for a user (logout all devices)
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_id
  ON refresh_tokens (user_id)
  WHERE revoked_at IS NULL;

-- Cleanup job: hard-delete expired tokens nightly
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_expires_at
  ON refresh_tokens (expires_at)
  WHERE revoked_at IS NULL;

-- -----------------------------------------------------------------------------
-- SAMPLE DATA
-- 8 users covering all roles. Passwords are bcrypt('SafePune@2025', 12).
-- All phone numbers are fictitious development numbers.
-- -----------------------------------------------------------------------------
INSERT INTO users (
  id, phone, full_name, password_hash, role,
  preferred_language, is_verified, is_active,
  created_at, last_active_at
) VALUES

  -- Super admin
  (
    '00000000-0000-0000-0000-000000000001',
    '+919900000001',
    'Arjun Desai',
    '$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMaEJLwrGjSPaAh5N4HwJ9eEhe',
    'super_admin', 'en', TRUE, TRUE,
    '2025-01-01 00:00:00+00', NOW()
  ),

  -- City admin (Pune Police liaison)
  (
    '00000000-0000-0000-0000-000000000002',
    '+919900000002',
    'Supriya Patil',
    '$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMaEJLwrGjSPaAh5N4HwJ9eEhe',
    'city_admin', 'mr', TRUE, TRUE,
    '2025-01-05 08:00:00+00', NOW() - INTERVAL '2 hours'
  ),

  -- Platform moderator
  (
    '00000000-0000-0000-0000-000000000003',
    '+919900000003',
    'Rahul Joshi',
    '$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMaEJLwrGjSPaAh5N4HwJ9eEhe',
    'moderator', 'en', TRUE, TRUE,
    '2025-01-10 09:00:00+00', NOW() - INTERVAL '30 minutes'
  ),

  -- NGO partner (Rescue Foundation Pune)
  (
    '00000000-0000-0000-0000-000000000004',
    '+919900000004',
    'Meera Kulkarni',
    '$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMaEJLwrGjSPaAh5N4HwJ9eEhe',
    'ngo_partner', 'mr', TRUE, TRUE,
    '2025-02-01 10:00:00+00', NOW() - INTERVAL '1 day'
  ),

  -- Community verifier
  (
    '00000000-0000-0000-0000-000000000005',
    '+919900000005',
    'Priya Sharma',
    '$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMaEJLwrGjSPaAh5N4HwJ9eEhe',
    'verifier', 'hi', TRUE, TRUE,
    '2025-02-15 11:00:00+00', NOW() - INTERVAL '3 hours'
  ),

  -- Regular user — active, verified
  (
    '00000000-0000-0000-0000-000000000006',
    '+919900000006',
    'Ananya Nair',
    '$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMaEJLwrGjSPaAh5N4HwJ9eEhe',
    'user', 'en', TRUE, TRUE,
    '2025-03-01 07:00:00+00', NOW() - INTERVAL '15 minutes'
  ),

  -- Regular user — Marathi preference
  (
    '00000000-0000-0000-0000-000000000007',
    '+919900000007',
    'Kavita Thorat',
    '$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMaEJLwrGjSPaAh5N4HwJ9eEhe',
    'user', 'mr', TRUE, TRUE,
    '2025-03-10 08:30:00+00', NOW() - INTERVAL '5 hours'
  ),

  -- Regular user — just registered, phone not yet verified
  (
    '00000000-0000-0000-0000-000000000008',
    '+919900000008',
    'Sneha Wagh',
    NULL,
    'user', 'en', FALSE, TRUE,
    NOW() - INTERVAL '10 minutes', NULL
  )

ON CONFLICT (id) DO NOTHING;

-- Emergency contacts for Ananya Nair
INSERT INTO emergency_contacts
  (user_id, contact_name, contact_phone, relationship, notify_on_sos, priority_order)
VALUES
  ('00000000-0000-0000-0000-000000000006', 'Aarti Nair',   '+919900000100', 'mother', TRUE, 1),
  ('00000000-0000-0000-0000-000000000006', 'Rohan Nair',   '+919900000101', 'brother', TRUE, 2),
  ('00000000-0000-0000-0000-000000000006', 'Priya Sharma', '+919900000005', 'friend', TRUE, 3)
ON CONFLICT DO NOTHING;

-- Emergency contacts for Kavita Thorat
INSERT INTO emergency_contacts
  (user_id, contact_name, contact_phone, relationship, notify_on_sos, priority_order)
VALUES
  ('00000000-0000-0000-0000-000000000007', 'Suresh Thorat', '+919900000102', 'father', TRUE, 1),
  ('00000000-0000-0000-0000-000000000007', 'Sunita Thorat', '+919900000103', 'mother', TRUE, 2)
ON CONFLICT DO NOTHING;

-- -----------------------------------------------------------------------------
-- VERIFICATION QUERIES
-- -----------------------------------------------------------------------------

-- 1. Total users → should be 8
SELECT COUNT(*) AS total_users FROM users;

-- 2. Role distribution
SELECT role, COUNT(*) AS count FROM users GROUP BY role ORDER BY count DESC;

-- 3. Active, verified users
SELECT id, phone, full_name, role, preferred_language
FROM users
WHERE is_active = TRUE AND is_verified = TRUE AND deleted_at IS NULL
ORDER BY created_at;

-- 4. Emergency contacts for Ananya Nair
SELECT ec.contact_name, ec.contact_phone, ec.relationship, ec.priority_order
FROM emergency_contacts ec
JOIN users u ON u.id = ec.user_id
WHERE u.full_name = 'Ananya Nair'
ORDER BY ec.priority_order;

-- 5. Confirm all indexes created
SELECT indexname, tablename
FROM pg_indexes
WHERE tablename IN ('users', 'emergency_contacts', 'refresh_tokens')
ORDER BY tablename, indexname;