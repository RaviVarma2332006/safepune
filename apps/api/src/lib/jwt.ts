/**
 * SafePune — JWT Token Utilities
 * ================================
 * LOCATION: apps/api/src/lib/jwt.ts
 *
 * Single source of truth for signing, verifying, and hashing JWTs across
 * the SafePune API. Both access tokens and refresh tokens are signed JWTs
 * (HS256, symmetric secret from env.JWT_SECRET).
 *
 * TOKEN DESIGN:
 *   Access token  — short-lived (default 15m), type='access'.
 *                    Verified statelessly on every request — no DB lookup.
 *   Refresh token — long-lived (default 7d), type='refresh'.
 *                    Also a JWT, but its SHA-256 hash is additionally stored
 *                    in the refresh_tokens table (see migration 002).
 *                    This gives us:
 *                      - Stateless expiry validation (JWT exp claim)
 *                      - Stateful revocation (DB row deleted/revoked_at set)
 *                      - One-time-use rotation (reuse detection via DB)
 *                    SHA-256 of any input string is always 64 hex chars,
 *                    which satisfies the refresh_tokens.token_hash CHECK
 *                    constraint regardless of the JWT's length.
 *
 * ERROR HANDLING:
 *   All verification failures throw a subclass of AuthTokenError, each
 *   carrying a `status` (always 401) and a `code` matching the SafePune
 *   error envelope (`{ success: false, error: { code, message } }`).
 *   auth.middleware.ts catches these and writes the envelope response.
 *
 * USAGE:
 *   import { jwt } from '@/lib/jwt';
 *
 *   const accessToken  = jwt.signAccessToken(user.id, user.role);
 *   const refreshToken = jwt.signRefreshToken(user.id, user.role);
 *   const refreshHash  = jwt.hashToken(refreshToken); // store in DB
 *
 *   const payload = jwt.verifyAccessToken(accessToken); // throws on failure
 */

import * as jsonwebtoken from 'jsonwebtoken';
import crypto from 'crypto';
import { env, JwtDuration } from '@/lib/env';
import { JwtPayload, UserRole } from '@/types/user.types';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Standard JWT `iss` (issuer) claim.
 * Verified on every token to reject tokens issued by other systems.
 */
const ISSUER = 'safepune-api';

/**
 * Standard JWT `aud` (audience) claim.
 * Identifies the SafePune client applications (web + mobile) as the
 * intended recipients of these tokens.
 */
const AUDIENCE = 'safepune-app';

/**
 * The only signing algorithm SafePune accepts.
 * Explicitly pinned (rather than relying on the library default) to prevent
 * "algorithm confusion" attacks where an attacker swaps HS256 for "none"
 * or RS256 with a public key as the HMAC secret.
 */
const ALGORITHM: jsonwebtoken.Algorithm = 'HS256';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — ERROR CLASSES
// Each error carries `status` and `code` so middleware can build the
// standard SafePune error envelope without inspecting error messages.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Base class for all JWT-related authentication failures.
 * Always maps to HTTP 401 — a SafePune token error is always an auth problem,
 * never a server error.
 */
export class AuthTokenError extends Error {
  /** HTTP status code — always 401 for token errors */
  public readonly status: number = 401;

  /** Machine-readable error code for the API response envelope */
  public readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = 'AuthTokenError';
    this.code = code;
  }
}

/**
 * Thrown when a token's `exp` claim is in the past.
 * The client should call POST /api/v1/auth/refresh with their refresh token.
 */
export class TokenExpiredAuthError extends AuthTokenError {
  /** The timestamp at which the token expired */
  public readonly expiredAt: Date;

  constructor(expiredAt: Date) {
    super('Access token has expired', 'TOKEN_EXPIRED');
    this.name = 'TokenExpiredAuthError';
    this.expiredAt = expiredAt;
  }
}

/**
 * Thrown when a token's signature is invalid, the token is malformed,
 * or the `iss`/`aud` claims do not match SafePune's expected values.
 */
export class InvalidTokenError extends AuthTokenError {
  constructor(reason?: string) {
    super(
      reason ? `Invalid authentication token: ${reason}` : 'Invalid authentication token',
      'INVALID_TOKEN',
    );
    this.name = 'InvalidTokenError';
  }
}

/**
 * Thrown when a refresh token is presented where an access token is
 * expected, or vice versa. Prevents a leaked refresh token from being
 * used directly as an access token.
 */
export class TokenTypeMismatchError extends AuthTokenError {
  constructor(expected: 'access' | 'refresh', received: string) {
    super(
      `Expected a ${expected} token but received a ${received} token`,
      'TOKEN_TYPE_MISMATCH',
    );
    this.name = 'TokenTypeMismatchError';
  }
}

/**
 * Thrown when no token was found in the Authorization header or cookies.
 */
export class MissingTokenError extends AuthTokenError {
  constructor() {
    super('No authentication token was provided', 'MISSING_TOKEN');
    this.name = 'MissingTokenError';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — SIGNING
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Internal helper: sign a JWT with the given subject, role, type, and TTL.
 * `sub` is passed as a sign option (not in the payload object) — jsonwebtoken
 * writes it into the token as the standard `sub` claim automatically.
 *
 * @param sub       User UUID — becomes the `sub` claim
 * @param role      User's RBAC role — becomes a custom `role` claim
 * @param type      'access' or 'refresh' — becomes a custom `type` claim
 * @param expiresIn jsonwebtoken-compatible duration string (e.g. '15m', '7d')
 * @returns         Signed JWT string
 */
function signToken(
  sub: string,
  role: UserRole,
  type: 'access' | 'refresh',
  expiresIn: JwtDuration,
): string {
  return jsonwebtoken.sign(
    { role, type },
    env.JWT_SECRET,
    {
      subject:   sub,
      // Random per-token ID. Without it, two tokens for the same user signed
      // in the same second are byte-identical, so their SHA-256 hashes collide
      // on refresh_tokens_hash_unique (login → immediate refresh returned 500).
      jwtid:     crypto.randomUUID(),
      expiresIn,
      issuer:    ISSUER,
      audience:  AUDIENCE,
      algorithm: ALGORITHM,
    },
  );
}

/**
 * Sign a short-lived access token.
 * Verified statelessly on every protected API request — no database lookup.
 *
 * @param userId User UUID
 * @param role   User's current RBAC role (embedded so middleware can do
 *               role checks without a DB round trip)
 * @returns      Signed JWT, expires per env.JWT_ACCESS_EXPIRES_IN (default 15m)
 *
 * @example
 * const accessToken = jwt.signAccessToken(user.id, user.role);
 */
function signAccessToken(userId: string, role: UserRole): string {
  return signToken(userId, role, 'access', env.JWT_ACCESS_EXPIRES_IN);
}

/**
 * Sign a long-lived refresh token.
 * The caller is responsible for storing `jwt.hashToken(refreshToken)` in the
 * refresh_tokens table so the token can be revoked before its natural expiry
 * and reuse can be detected (see migration 002_create_users.sql).
 *
 * @param userId User UUID
 * @param role   User's current RBAC role
 * @returns      Signed JWT, expires per env.JWT_REFRESH_EXPIRES_IN (default 7d)
 *
 * @example
 * const refreshToken = jwt.signRefreshToken(user.id, user.role);
 * const tokenHash    = jwt.hashToken(refreshToken);
 * await db.query(
 *   'INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)',
 *   [user.id, tokenHash, new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)]
 * );
 */
function signRefreshToken(userId: string, role: UserRole): string {
  return signToken(userId, role, 'refresh', env.JWT_REFRESH_EXPIRES_IN);
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — VERIFICATION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Internal helper: verify a token's signature, expiry, issuer, audience,
 * and required `type` claim. Throws a typed AuthTokenError subclass on
 * any failure — never returns a falsy value.
 *
 * @param token        Raw JWT string
 * @param expectedType 'access' or 'refresh' — the type this caller expects
 * @returns            Fully typed JwtPayload
 * @throws MissingTokenError      if token is empty/undefined
 * @throws TokenExpiredAuthError  if the token's exp claim is in the past
 * @throws InvalidTokenError      if signature/issuer/audience/claims are invalid
 * @throws TokenTypeMismatchError if the token's `type` claim doesn't match expectedType
 */
function verifyToken(token: string, expectedType: 'access' | 'refresh'): JwtPayload {
  if (!token) {
    throw new MissingTokenError();
  }

  let decoded: jsonwebtoken.JwtPayload;

  try {
    decoded = jsonwebtoken.verify(token, env.JWT_SECRET, {
      algorithms: [ALGORITHM], // Reject any token not signed with HS256
      issuer:     ISSUER,
      audience:   AUDIENCE,
    }) as jsonwebtoken.JwtPayload;

  } catch (err) {
    if (err instanceof jsonwebtoken.TokenExpiredError) {
      throw new TokenExpiredAuthError(err.expiredAt);
    }
    if (err instanceof jsonwebtoken.JsonWebTokenError) {
      // Covers: invalid signature, malformed token, bad issuer/audience,
      // and "jwt must be provided" for empty strings that slipped through.
      throw new InvalidTokenError(err.message);
    }
    // Defensive fallback — should not happen with jsonwebtoken v9+
    throw new InvalidTokenError('unexpected verification error');
  }

  // Required custom claims must be present — a token missing these was
  // either signed by a different system or has been tampered with in a
  // way that passed signature verification (should be impossible, but
  // we fail closed regardless).
  if (!decoded.sub || !decoded.role || !decoded.type) {
    throw new InvalidTokenError('token is missing required claims (sub, role, type)');
  }

  if (decoded.type !== expectedType) {
    throw new TokenTypeMismatchError(expectedType, String(decoded.type));
  }

  return {
    sub:  decoded.sub,
    role: decoded.role as UserRole,
    type: decoded.type as 'access' | 'refresh',
    iat:  decoded.iat as number,
    exp:  decoded.exp as number,
    ...(typeof decoded.jti === 'string' ? { jti: decoded.jti } : {}),
  };
}

/**
 * Verify an access token. Used by auth.middleware.ts on every protected request.
 *
 * @param token Raw JWT string from the Authorization header or access_token cookie
 * @returns     Typed JwtPayload — guaranteed `type === 'access'`
 * @throws      AuthTokenError subclass (see verifyToken doc)
 *
 * @example
 * const payload = jwt.verifyAccessToken(token);
 * req.user = payload; // payload.sub, payload.role now available
 */
function verifyAccessToken(token: string): JwtPayload {
  return verifyToken(token, 'access');
}

/**
 * Verify a refresh token. Used by POST /api/v1/auth/refresh.
 * Callers MUST additionally check that `jwt.hashToken(token)` matches an
 * active, non-revoked row in refresh_tokens — JWT validity alone does not
 * mean the token hasn't been revoked (logout, reuse detection).
 *
 * @param token Raw JWT string from the request body
 * @returns     Typed JwtPayload — guaranteed `type === 'refresh'`
 * @throws      AuthTokenError subclass (see verifyToken doc)
 */
function verifyRefreshToken(token: string): JwtPayload {
  return verifyToken(token, 'refresh');
}

/**
 * Decode a token WITHOUT verifying its signature or expiry.
 *
 * DANGER: Never use this for authentication or authorization decisions.
 * The returned payload could have been forged by anyone.
 *
 * Valid uses:
 *   - Logging the `sub` of an expired token for audit trails
 *   - Reading claims from a token you already verified moments ago
 *
 * @param token Raw JWT string
 * @returns     Decoded payload, or null if the token is malformed
 */
function decodeToken(token: string): JwtPayload | null {
  try {
    const decoded = jsonwebtoken.decode(token) as jsonwebtoken.JwtPayload | null;
    if (!decoded || !decoded.sub || !decoded.role || !decoded.type) return null;

    return {
      sub:  decoded.sub,
      role: decoded.role as UserRole,
      type: decoded.type as 'access' | 'refresh',
      iat:  decoded.iat ?? 0,
      exp:  decoded.exp ?? 0,
    };
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — HASHING (for refresh token revocation tracking)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * SHA-256 hash a token for storage in refresh_tokens.token_hash.
 *
 * The raw refresh token JWT is NEVER stored — only this 64-character hex
 * digest. On refresh, the incoming token is hashed and compared against
 * this column to check revocation status (see migration 002, idx_rt_hash_active).
 *
 * @param token Raw token string (typically a refresh JWT)
 * @returns     64-character lowercase hex SHA-256 digest
 *
 * @example
 * const tokenHash = jwt.hashToken(refreshToken);
 * const row = await db.query(
 *   'SELECT * FROM refresh_tokens WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > NOW()',
 *   [tokenHash]
 * );
 */
function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — DURATION HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Parse a jsonwebtoken-style duration string ('15m', '7d', '900s', '3600')
 * into a whole number of seconds.
 *
 * Used to populate the `expires_in` field in auth API responses
 * (e.g. POST /api/v1/auth/verify-otp returns `{ expires_in: 900 }`).
 *
 * Supported units: s (seconds), m (minutes), h (hours), d (days).
 * A bare number string is treated as seconds.
 *
 * @param duration Duration string, e.g. '15m'
 * @returns        Equivalent number of seconds
 * @throws         Error if the format is not recognised
 *
 * @example
 * parseDurationToSeconds('15m') // 900
 * parseDurationToSeconds('7d')  // 604800
 * parseDurationToSeconds('900') // 900
 */
function parseDurationToSeconds(duration: string): number {
  const match = duration.match(/^(\d+)\s*([smhd])?$/i);
  if (!match) {
    throw new Error(`Cannot parse duration string: "${duration}"`);
  }

  const value = parseInt(match[1], 10);
  const unit  = (match[2] ?? 's').toLowerCase();

  const MULTIPLIERS: Record<string, number> = {
    s: 1,
    m: 60,
    h: 60 * 60,
    d: 60 * 60 * 24,
  };

  return value * MULTIPLIERS[unit];
}

/**
 * Number of seconds until an access token expires.
 * Used for the `expires_in` field in auth responses.
 *
 * @returns Seconds (e.g. 900 for the default 15m)
 */
function getAccessTokenExpirySeconds(): number {
  return parseDurationToSeconds(env.JWT_ACCESS_EXPIRES_IN);
}

/**
 * Number of seconds until a refresh token expires.
 * Used when computing the `expires_at` timestamp stored in refresh_tokens.
 *
 * @returns Seconds (e.g. 604800 for the default 7d)
 */
function getRefreshTokenExpirySeconds(): number {
  return parseDurationToSeconds(env.JWT_REFRESH_EXPIRES_IN);
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — NAMED EXPORT OBJECT
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The SafePune JWT interface.
 * Import this object wherever you need to sign, verify, or hash tokens.
 *
 * @example
 * import { jwt } from '@/lib/jwt';
 *
 * const access  = jwt.signAccessToken(user.id, user.role);
 * const refresh = jwt.signRefreshToken(user.id, user.role);
 * const payload = jwt.verifyAccessToken(access);
 */
export const jwt = {
  // Signing
  signAccessToken,
  signRefreshToken,

  // Verification
  verifyAccessToken,
  verifyRefreshToken,
  decodeToken,

  // Hashing
  hashToken,

  // Duration helpers
  getAccessTokenExpirySeconds,
  getRefreshTokenExpirySeconds,
  parseDurationToSeconds,
} as const;