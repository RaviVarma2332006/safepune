-- =============================================================================
-- FILE: database/migrations/013_refresh_token_revoked_reason.sql
-- SafePune — why a refresh token was revoked
-- =============================================================================
-- refresh_tokens.revoked_reason: 'rotated' (exchanged by /auth/refresh),
-- 'logout', 'reuse' (every session revoked after token reuse) or 'admin'.
-- NULL while the token is live, and for rows revoked before this migration.
--
-- Why: two tabs refreshing with the same token at once is normal. The
-- loser must get a plain 401, not trigger "revoke every session". Reuse is
-- only forgiven when the token was revoked BY ROTATION less than 10 s ago;
-- a token revoked by logout or by reuse detection never gets that grace.
-- =============================================================================

ALTER TABLE refresh_tokens
  ADD COLUMN IF NOT EXISTS revoked_reason TEXT;

ALTER TABLE refresh_tokens
  DROP CONSTRAINT IF EXISTS refresh_tokens_revoked_reason_check;

ALTER TABLE refresh_tokens
  ADD CONSTRAINT refresh_tokens_revoked_reason_check
  CHECK (revoked_reason IS NULL OR revoked_reason IN ('rotated', 'logout', 'reuse', 'admin'));
