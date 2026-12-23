-- =============================================================================
-- FILE: database/migrations/002_create_users.sql
-- SafePune — Users migration
-- =============================================================================
-- Creates:
--   ENUM types  : user_role, preferred_language, contact_relationship
--   TABLES      : users, emergency_contacts, refresh_tokens
--   INDEXES     : 12 covering, partial, and GIN indexes
--   TRIGGER     : set_updated_at() auto-maintained on UPDATE
--
-- Prerequisites: 001_enable_extensions.sql must have run first
--   (uuid-ossp, pgcrypto, pg_trgm extensions required)
--
-- Idempotent: safe to re-run; all objects use IF NOT EXISTS or DO $$ guards
-- =============================================================================

-- -----------------------------------------------------------------------------
-- SECTION 1 — ENUM TYPES
-- Defined with DO $$ blocks so re-runs are safe (no duplicate_object error)
-- -----------------------------------------------------------------------------

-- User roles ordered from least to most privileged.
-- Used by RBAC middleware — adding a value here requires a corresponding
-- code change in middleware/rbac.middleware.ts
DO $$ BEGIN
    CREATE TYPE user_role AS ENUM (
        'user',         -- Standard authenticated user
        'verifier',     -- Community verifier: can vote on incident reports
        'ngo_partner',  -- NGO partner: aggregated zone data access
        'city_admin',   -- City / police authority: full data + export access
        'moderator',    -- SafePune internal: content moderation queue
        'super_admin'   -- Engineering / ops: system configuration, all access
    );
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'Type user_role already exists — skipping';
END $$;

-- Supported UI languages for Marathi/Hindi localisation
DO $$ BEGIN
    CREATE TYPE preferred_language AS ENUM (
        'en',   -- English (default)
        'mr',   -- Marathi
        'hi'    -- Hindi
    );
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'Type preferred_language already exists — skipping';
END $$;

-- Emergency contact relationship labels shown in SOS UI
DO $$ BEGIN
    CREATE TYPE contact_relationship AS ENUM (
        'mother',
        'father',
        'sister',
        'brother',
        'friend',
        'colleague',
        'spouse',
        'other'
    );
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'Type contact_relationship already exists — skipping';
END $$;

-- -----------------------------------------------------------------------------
-- SECTION 2 — TRIGGER FUNCTION: set_updated_at()
-- Auto-sets updated_at = NOW() on every UPDATE.
-- Shared by all tables that have an updated_at column.
-- Defined here (once) so later migrations can reuse it.
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION set_updated_at() IS
    'Sets updated_at = NOW() before any UPDATE. Applied via trigger to all '
    'SafePune tables that carry an updated_at column.';

-- -----------------------------------------------------------------------------
-- SECTION 3 — TABLE: users
-- Central identity table. Every authenticated action traces to a row here.
--
-- Design decisions:
--   • UUID primary key (gen_random_uuid) prevents enumeration attacks
--   • Phone is the primary identity (OTP-first auth); email is optional
--   • Email stored as SHA-256 hash — raw email never persisted
--   • password_hash kept nullable: OTP-only accounts have no password
--   • Soft-delete via deleted_at: phone slot released for re-registration
--     via partial unique index rather than a hard UNIQUE constraint
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS users (

    -- Primary key
    id                  UUID            NOT NULL DEFAULT gen_random_uuid(),

    -- E.164 format: +919876543210 (enforced by CHECK below)
    -- UNIQUE enforced by partial index (deleted_at IS NULL) not column constraint
    phone               VARCHAR(15)     NOT NULL,

    -- SHA-256 hex digest of the lowercased email address.
    -- Never store the raw email. NULL = user has not provided an email.
    email_hash          TEXT            NULL,

    -- Display name. Allows Devanagari Unicode for Marathi/Hindi names.
    full_name           VARCHAR(100)    NOT NULL,

    -- bcrypt hash (cost factor 12). NULL for OTP-only / Google OAuth accounts.
    password_hash       TEXT            NULL,

    -- RBAC role — controls which API endpoints the user can access
    role                user_role       NOT NULL DEFAULT 'user',

    -- UI language preference
    preferred_language  preferred_language NOT NULL DEFAULT 'en',

    -- TRUE after phone OTP has been successfully verified.
    -- Unverified users cannot trigger SOS or post authenticated reports.
    is_verified         BOOLEAN         NOT NULL DEFAULT FALSE,

    -- FALSE = account suspended. User cannot authenticate at all.
    is_active           BOOLEAN         NOT NULL DEFAULT TRUE,

    -- S3 URL of uploaded profile photo. NULL = not set.
    profile_photo_url   TEXT            NULL,

    -- Firebase Cloud Messaging token for push notifications.
    -- Updated on each app launch. NULL = push not enabled.
    fcm_token           TEXT            NULL,

    -- Audit timestamps
    created_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    -- Set on successful login. Used to detect and purge stale accounts.
    last_active_at      TIMESTAMPTZ     NULL,

    -- Soft delete. Set to NOW() instead of DELETE.
    -- Hard deletion is scheduled 30 days after this timestamp by a cleanup job.
    deleted_at          TIMESTAMPTZ     NULL,

    -- ── Constraints ──────────────────────────────────────────────────────────

    CONSTRAINT users_pkey
        PRIMARY KEY (id),

    -- E.164 format: + followed by 10–14 digits
    -- Accepts all global numbers; Indian numbers further validated at app layer
    CONSTRAINT users_phone_e164
        CHECK (phone ~ '^\+[1-9]\d{9,14}$'),

    -- Minimum meaningful name length
    CONSTRAINT users_full_name_min_length
        CHECK (LENGTH(TRIM(full_name)) >= 2),

    -- email_hash must be exactly 64 hex chars (SHA-256) if provided
    CONSTRAINT users_email_hash_format
        CHECK (
            email_hash IS NULL
            OR (LENGTH(email_hash) = 64 AND email_hash ~ '^[a-f0-9]+$')
        )

);

-- ── Indexes — users ───────────────────────────────────────────────────────────

-- PRIMARY LOOKUP: OTP verification — find active user by phone.
-- Partial: only non-deleted active accounts participate in this index.
-- Most selective lookup in the entire auth flow.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone_active
    ON users (phone)
    WHERE deleted_at IS NULL;

-- AUTH LOOKUP: verify-otp and refresh-token flows
-- Covers the WHERE clause in auth.repository.ts findByPhone()
CREATE INDEX IF NOT EXISTS idx_users_phone_verified
    ON users (phone)
    WHERE is_active = TRUE AND is_verified = TRUE AND deleted_at IS NULL;

-- ADMIN PANEL: filter users by role (listing page)
CREATE INDEX IF NOT EXISTS idx_users_role
    ON users (role)
    WHERE deleted_at IS NULL;

-- ANALYTICS: recently active users — dashboard metric card
CREATE INDEX IF NOT EXISTS idx_users_last_active_desc
    ON users (last_active_at DESC NULLS LAST)
    WHERE deleted_at IS NULL;

-- PROFILE FETCH: GET /api/v1/users/me — covering index avoids heap fetch
-- for the most common authenticated API call
CREATE INDEX IF NOT EXISTS idx_users_profile_covering
    ON users (id)
    INCLUDE (full_name, role, preferred_language, is_verified, profile_photo_url)
    WHERE deleted_at IS NULL;

-- ADMIN SEARCH: trigram full-text search on full_name (supports Devanagari)
CREATE INDEX IF NOT EXISTS idx_users_full_name_trgm
    ON users USING GIN (full_name gin_trgm_ops);

-- CLEANUP JOB: find accounts past the 30-day soft-delete retention window
CREATE INDEX IF NOT EXISTS idx_users_deleted_at
    ON users (deleted_at)
    WHERE deleted_at IS NOT NULL;

-- FCM TOKEN LOOKUP: push notification targeting
CREATE INDEX IF NOT EXISTS idx_users_fcm_token
    ON users (fcm_token)
    WHERE fcm_token IS NOT NULL AND is_active = TRUE AND deleted_at IS NULL;

-- ── Trigger — users ───────────────────────────────────────────────────────────

DROP TRIGGER IF EXISTS trg_users_set_updated_at ON users;
CREATE TRIGGER trg_users_set_updated_at
    BEFORE UPDATE ON users
    FOR EACH ROW
    EXECUTE FUNCTION set_updated_at();

-- ── Comments — users ──────────────────────────────────────────────────────────

COMMENT ON TABLE  users                     IS 'Central identity table. Every authenticated SafePune action traces to a row here.';
COMMENT ON COLUMN users.id                  IS 'UUID v4 primary key generated by gen_random_uuid().';
COMMENT ON COLUMN users.phone               IS 'E.164 mobile number. Primary login credential via OTP.';
COMMENT ON COLUMN users.email_hash          IS 'SHA-256 hex digest of the lowercased email. Raw email is never stored.';
COMMENT ON COLUMN users.password_hash       IS 'bcrypt hash (cost 12). NULL for OTP-only accounts. Only accessed in auth service.';
COMMENT ON COLUMN users.role                IS 'RBAC role. Checked by rbac.middleware.ts on every protected endpoint.';
COMMENT ON COLUMN users.is_verified         IS 'TRUE after phone OTP verification. Unverified users have limited capabilities.';
COMMENT ON COLUMN users.is_active           IS 'FALSE = account suspended. Authentication is blocked.';
COMMENT ON COLUMN users.fcm_token           IS 'Firebase Cloud Messaging token for SOS push alerts. Updated each app launch.';
COMMENT ON COLUMN users.deleted_at          IS 'Soft-delete timestamp. Hard deletion is scheduled 30 days later.';

-- -----------------------------------------------------------------------------
-- SECTION 4 — TABLE: emergency_contacts
-- Up to 5 trusted contacts per user, notified on SOS trigger.
-- Tightly coupled to users — deleted when the parent user is deleted.
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS emergency_contacts (

    id                      UUID            NOT NULL DEFAULT gen_random_uuid(),

    -- The SafePune user who owns this contact entry
    user_id                 UUID            NOT NULL,

    -- Display name for the contact (shown in SOS notification UI)
    contact_name            VARCHAR(100)    NOT NULL,

    -- Phone number that receives the SOS SMS via AWS SNS
    contact_phone           VARCHAR(15)     NOT NULL,

    -- Optional relationship label
    relationship            contact_relationship NULL,

    -- Whether this contact receives the SOS broadcast
    notify_on_sos           BOOLEAN         NOT NULL DEFAULT TRUE,

    -- Whether this contact receives a missed check-in alert
    notify_on_checkin_miss  BOOLEAN         NOT NULL DEFAULT FALSE,

    -- If the contact is also a SafePune user, link to their account.
    -- Enables in-app SOS status viewing for contacts who have the app.
    contact_user_id         UUID            NULL,

    -- Notification priority. 1 = first contacted during SOS.
    -- Max 5 contacts per user enforced at application layer.
    priority_order          SMALLINT        NOT NULL DEFAULT 1,

    created_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    -- ── Constraints ──────────────────────────────────────────────────────────

    CONSTRAINT emergency_contacts_pkey
        PRIMARY KEY (id),

    CONSTRAINT emergency_contacts_user_fk
        FOREIGN KEY (user_id)
        REFERENCES users (id)
        ON DELETE CASCADE           -- Delete contacts when user is hard-deleted
        DEFERRABLE INITIALLY DEFERRED,

    CONSTRAINT emergency_contacts_contact_user_fk
        FOREIGN KEY (contact_user_id)
        REFERENCES users (id)
        ON DELETE SET NULL          -- If contact deletes their account, preserve the entry
        DEFERRABLE INITIALLY DEFERRED,

    CONSTRAINT ec_phone_e164
        CHECK (contact_phone ~ '^\+[1-9]\d{9,14}$'),

    CONSTRAINT ec_priority_range
        CHECK (priority_order BETWEEN 1 AND 5),

    -- A user cannot add the same phone number twice
    CONSTRAINT ec_unique_phone_per_user
        UNIQUE (user_id, contact_phone)

);

-- ── Indexes — emergency_contacts ─────────────────────────────────────────────

-- SOS TRIGGER PATH (hot path — called within the 5-second SOS SLA)
-- Fetches all contacts for a user that are configured to receive SOS alerts
CREATE INDEX IF NOT EXISTS idx_ec_user_sos_contacts
    ON emergency_contacts (user_id)
    WHERE notify_on_sos = TRUE;

-- SOS UI: display contacts in priority order
CREATE INDEX IF NOT EXISTS idx_ec_user_priority
    ON emergency_contacts (user_id, priority_order ASC);

-- CONTACT USER LOOKUP: find all SOS entries linking to a specific SafePune user
-- Used when a SafePune user deletes their account (SET NULL cascade tracking)
CREATE INDEX IF NOT EXISTS idx_ec_contact_user_id
    ON emergency_contacts (contact_user_id)
    WHERE contact_user_id IS NOT NULL;

COMMENT ON TABLE  emergency_contacts IS 'Trusted emergency contacts per user. Up to 5 per user, notified on SOS trigger.';
COMMENT ON COLUMN emergency_contacts.priority_order IS '1 = first notified during SOS. Max 5 contacts enforced at application layer.';

-- -----------------------------------------------------------------------------
-- SECTION 5 — TABLE: refresh_tokens
-- Active refresh tokens for JWT rotation (one-time-use pattern).
-- A token is consumed (deleted or revoked) on every use.
-- If a token is replayed (reuse attack), all sessions for that user are revoked.
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS refresh_tokens (

    id              UUID            NOT NULL DEFAULT gen_random_uuid(),

    user_id         UUID            NOT NULL,

    -- SHA-256 hex digest of the 64-byte random token issued to the client.
    -- The raw token is never stored — only this hash.
    token_hash      TEXT            NOT NULL,

    -- OS, app version, browser — shown in "active sessions" admin view
    device_info     JSONB           NULL,

    -- Client IP at time of issue. Used for anomaly detection.
    issued_from_ip  INET            NULL,

    expires_at      TIMESTAMPTZ     NOT NULL,
    created_at      TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    -- Set on logout or when a token reuse attack is detected.
    -- We keep the row (do not delete) to enable the reuse detection query.
    revoked_at      TIMESTAMPTZ     NULL,

    -- ── Constraints ──────────────────────────────────────────────────────────

    CONSTRAINT refresh_tokens_pkey
        PRIMARY KEY (id),

    CONSTRAINT refresh_tokens_user_fk
        FOREIGN KEY (user_id)
        REFERENCES users (id)
        ON DELETE CASCADE,

    CONSTRAINT refresh_tokens_hash_unique
        UNIQUE (token_hash),

    CONSTRAINT refresh_tokens_hash_format
        CHECK (
            LENGTH(token_hash) = 64
            AND token_hash ~ '^[a-f0-9]+$'
        ),

    CONSTRAINT refresh_tokens_expires_after_created
        CHECK (expires_at > created_at)

);

-- ── Indexes — refresh_tokens ──────────────────────────────────────────────────

-- TOKEN VALIDATION (hot path — called on every API request via cookie)
-- Partial index excludes revoked tokens. Expiry can't be in the predicate:
-- Postgres requires IMMUTABLE functions there and NOW() is not, so queries
-- must filter `expires_at > NOW()` themselves.
CREATE INDEX IF NOT EXISTS idx_rt_hash_active
    ON refresh_tokens (token_hash)
    WHERE revoked_at IS NULL;

-- REVOKE ALL SESSIONS: "Logout all devices" — find all active tokens for user
CREATE INDEX IF NOT EXISTS idx_rt_user_active
    ON refresh_tokens (user_id)
    WHERE revoked_at IS NULL;

-- CLEANUP JOB: nightly hard-delete of expired tokens
CREATE INDEX IF NOT EXISTS idx_rt_expires_at
    ON refresh_tokens (expires_at)
    WHERE revoked_at IS NULL;

-- REUSE ATTACK DETECTION: find all tokens (including revoked) for a user.
-- When a revoked token is presented, we query this index to revoke all siblings.
CREATE INDEX IF NOT EXISTS idx_rt_user_all
    ON refresh_tokens (user_id, created_at DESC);

COMMENT ON TABLE  refresh_tokens IS 'JWT refresh tokens (one-time use). Revoked on use or logout. Reuse triggers full session revocation.';
COMMENT ON COLUMN refresh_tokens.token_hash IS 'SHA-256 hex digest of the raw token issued to the client. Raw token is never stored.';
COMMENT ON COLUMN refresh_tokens.revoked_at IS 'Set on logout or reuse attack detection. Row is kept for audit; hard-delete runs nightly for old rows.';

-- =============================================================================
-- END OF FILE: database/migrations/002_create_users.sql
-- =============================================================================