-- =============================================================================
-- FILE: database/migrations/014_email_login.sql
-- SafePune — email OTP login alongside phone OTP login
-- =============================================================================
-- A user can now exist with a verified email and no phone.
--
--   users.phone              NOT NULL dropped. The E.164 CHECK and the partial
--                            unique index still apply to every non-NULL phone.
--   users.email              the address, trimmed and lowercased by the API
--                            (CHECK keeps it lowercase). Set only once the
--                            address has been verified with an OTP, so every
--                            non-NULL email has email_verified_at.
--   users.email_verified_at  when the address was last proven with an OTP.
--   idx_users_email_active   one live account per address: UNIQUE on
--                            lower(email) for rows that aren't soft-deleted.
--   users_has_login_method   every account keeps a way to log in: a phone, or
--                            a verified email.
--
-- email_hash stays: Google sign-in looks accounts up by it, and the API keeps
-- it equal to sha256(email) whenever email is set. Rows from before this
-- migration have email NULL (the old PATCH /users/me stored only a hash).
--
-- Idempotent: safe to re-run.
-- =============================================================================

ALTER TABLE users ALTER COLUMN phone DROP NOT NULL;

ALTER TABLE users ADD COLUMN IF NOT EXISTS email             VARCHAR(254) NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ  NULL;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_email_format;
ALTER TABLE users ADD CONSTRAINT users_email_format
  CHECK (
    email IS NULL
    OR (email = LOWER(BTRIM(email)) AND LENGTH(email) BETWEEN 6 AND 254 AND POSITION('@' IN email) > 1)
  );

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_email_verified;
ALTER TABLE users ADD CONSTRAINT users_email_verified
  CHECK (email IS NULL OR email_verified_at IS NOT NULL);

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_has_login_method;
ALTER TABLE users ADD CONSTRAINT users_has_login_method
  CHECK (phone IS NOT NULL OR email IS NOT NULL);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_active
  ON users (LOWER(email))
  WHERE deleted_at IS NULL AND email IS NOT NULL;

COMMENT ON COLUMN users.phone             IS 'E.164 mobile number. Phone OTP login. NULL for email-only accounts.';
COMMENT ON COLUMN users.email             IS 'Verified, lowercased email address (email OTP login). NULL = none verified.';
COMMENT ON COLUMN users.email_verified_at IS 'When users.email was last verified with an OTP.';
