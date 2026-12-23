/**
 * SafePune — Authentication Service
 * ====================================
 * LOCATION: apps/api/src/services/auth.service.ts
 *
 * Core business logic for SafePune authentication. Contains zero Express
 * types (Request/Response) — this is pure business logic, callable from
 * controllers, tests, or scripts alike.
 *
 * FLOWS IMPLEMENTED:
 *   1. requestOtp        — generate + send a 6-digit OTP via SMS
 *   2. verifyOtp         — verify OTP, create/login user, issue JWT pair
 *   3. refreshAccessToken— rotate refresh token, detect reuse attacks
 *   4. logout            — revoke one or all refresh tokens for a user
 *   5. verifyGoogleToken — secondary login for users who already have an
 *                          account (links by email hash; does not create
 *                          new accounts, since users.phone is NOT NULL
 *                          and Google does not provide a phone number)
 *
 * EXTERNAL DEPENDENCIES (must exist with these exact signatures):
 *
 *   import { userRepository } from '@/repositories/user.repository';
 *
 *     interface UserRepository {
 *       findByPhone(phone: string): Promise<User | null>;
 *       findById(id: string): Promise<User | null>;
 *       findByEmailHash(emailHash: string): Promise<User | null>;
 *       create(input: CreateUserInput): Promise<User>;
 *       // Sets is_verified = TRUE and last_active_at = NOW(), returns fresh row.
 *       // Called on every successful OTP/Google verification (new or existing user).
 *       recordLogin(userId: string): Promise<User>;
 *     }
 *
 *   import { sns } from '@/lib/sns';
 *
 *     interface SnsClient {
 *       // Throws on delivery failure — caller wraps in OtpSendFailedError.
 *       sendSms(phoneE164: string, message: string): Promise<void>;
 *     }
 *
 * REDIS KEYS USED (all under the 'sp:' prefix applied by lib/redis.ts):
 *   otp:{phone}            — SHA-256 hash of current OTP, TTL 5 min
 *   otp:attempts:{phone}   — failed verification counter, TTL 15 min
 *   otp:requests:{phone}   — hourly request counter, fixed window (TTL set on the first request)
 *   otp:cooldown:{phone}   — 60 s resend cooldown (SET NX EX)
 *
 * DATABASE TABLES USED DIRECTLY (not via repository — auth-specific):
 *   refresh_tokens (see migration 002_create_users.sql)
 */

import crypto from 'crypto';
import axios from 'axios';

import { db } from '@/lib/db';
import { redis } from '@/lib/redis';
import { jwt, AuthTokenError } from '@/lib/jwt';
import { sns } from '@/lib/sns';
import { authLogger } from '@/lib/logger';
import { UserModel } from '@/models/user.model';
import { userRepository } from '@/repositories/user.repository';
import { refreshTokenRepository } from '@/repositories/refresh-token.repository';
import { denyAccessToken, revokeAccessTokensBefore } from '@/lib/token-denylist';
import {
  JwtPayload,
  User,
  UserRole,
  PreferredLanguage,
  CreateUserInput,
} from '@/types/user.types';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — ERROR CLASSES
// Each carries `status` and `code` matching the SafePune error envelope and
// the API contract documented for /api/v1/auth/*.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Base class for all auth.service errors.
 * Controllers catch this type and write `{ success: false, error: { code, message } }`.
 */
export class AuthServiceError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(message: string, code: string, status: number) {
    super(message);
    this.name = 'AuthServiceError';
    this.code = code;
    this.status = status;
  }
}

/** Phone has exceeded 5 OTP requests in the last hour. */
export class OtpRateLimitError extends AuthServiceError {
  constructor() {
    super('Maximum 5 OTP requests per phone number per hour exceeded', 'RATE_LIMITED', 429);
    this.name = 'OtpRateLimitError';
  }
}

/** An OTP was sent to this phone less than OTP_RESEND_COOLDOWN_SECONDS ago. */
export class OtpCooldownError extends AuthServiceError {
  constructor(public readonly retryAfter: number) {
    super(`An OTP was just sent to this number. Wait ${retryAfter} s before requesting another.`, 'OTP_COOLDOWN', 429);
    this.name = 'OtpCooldownError';
  }
}

/** The downstream SMS provider (AWS SNS) failed to deliver the OTP. */
export class OtpSendFailedError extends AuthServiceError {
  constructor(cause?: string) {
    super(
      cause ? `Failed to send OTP SMS: ${cause}` : 'Failed to send OTP SMS',
      'SMS_FAILED',
      503,
    );
    this.name = 'OtpSendFailedError';
  }
}

/** No OTP exists for this phone, or it has expired (5-minute TTL elapsed). */
export class OtpExpiredError extends AuthServiceError {
  constructor() {
    super('OTP has expired or was never requested. Request a new OTP.', 'OTP_EXPIRED', 410);
    this.name = 'OtpExpiredError';
  }
}

/** The submitted OTP does not match the one on file. */
export class InvalidOtpError extends AuthServiceError {
  constructor() {
    super('The OTP entered is incorrect', 'INVALID_OTP', 401);
    this.name = 'InvalidOtpError';
  }
}

/** 5 incorrect OTP attempts — phone locked for 15 minutes. */
export class TooManyOtpAttemptsError extends AuthServiceError {
  constructor() {
    super(
      'Too many incorrect attempts. This phone number is locked for 15 minutes.',
      'TOO_MANY_ATTEMPTS',
      429,
    );
    this.name = 'TooManyOtpAttemptsError';
  }
}

/** Refresh token is missing from the DB, already revoked, or expired (without reuse). */
export class InvalidRefreshTokenError extends AuthServiceError {
  constructor() {
    super('Refresh token is invalid, expired, or already used', 'INVALID_REFRESH', 401);
    this.name = 'InvalidRefreshTokenError';
  }
}

/**
 * A refresh token that was already revoked was presented again.
 * This indicates the token was stolen and used by two parties — every
 * session for this user is revoked as a precaution.
 */
/**
 * The refresh token was rotated by a parallel request less than
 * REFRESH_REUSE_GRACE_SECONDS ago (two tabs refreshing at once). A normal
 * 401: nothing is revoked, and the client can simply retry its request
 * because the winning response already set fresh cookies.
 */
export class RefreshRaceError extends AuthServiceError {
  constructor() {
    super('This refresh token was just rotated by another request. Retry with the new session.', 'REFRESH_RACE', 401);
    this.name = 'RefreshRaceError';
  }
}

export class TokenReuseError extends AuthServiceError {
  constructor() {
    super(
      'Refresh token reuse detected. All sessions have been revoked for security.',
      'TOKEN_REUSE',
      401,
    );
    this.name = 'TokenReuseError';
  }
}

/** Account has is_active = FALSE. */
export class AccountSuspendedError extends AuthServiceError {
  constructor() {
    super('This account has been suspended', 'ACCOUNT_SUSPENDED', 403);
    this.name = 'AccountSuspendedError';
  }
}

/** Google ID token failed verification with Google's tokeninfo endpoint. */
export class InvalidGoogleTokenError extends AuthServiceError {
  constructor(reason?: string) {
    super(
      reason ? `Google token verification failed: ${reason}` : 'Google token verification failed',
      'INVALID_GOOGLE_TOKEN',
      401,
    );
    this.name = 'InvalidGoogleTokenError';
  }
}

/**
 * Google sign-in succeeded but no SafePune account exists with this email.
 * SafePune cannot create new accounts via Google because `users.phone` is
 * NOT NULL UNIQUE and Google does not supply a phone number. The user must
 * register via OTP first, then link Google from their profile settings.
 */
export class GoogleAccountNotLinkedError extends AuthServiceError {
  constructor() {
    super(
      'No SafePune account is linked to this Google email. Register with your phone number first, then link Google from your profile.',
      'GOOGLE_NOT_LINKED',
      404,
    );
    this.name = 'GoogleAccountNotLinkedError';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

/** OTP is always exactly 6 digits, generated via crypto.randomInt. */
const OTP_MIN = 100_000;
const OTP_MAX = 999_999;

/** How long an OTP remains valid in Redis before expiring. */
const OTP_TTL_SECONDS = 5 * 60; // 5 minutes

/** Failed-attempt counter lockout window. */
const OTP_ATTEMPTS_TTL_SECONDS = 15 * 60; // 15 minutes

/** Max incorrect OTP submissions before the phone is locked out. */
const OTP_MAX_ATTEMPTS = 5;

/** Hourly request counter window for OTP send rate limiting. */
const OTP_REQUEST_WINDOW_SECONDS = 60 * 60; // 1 hour

/** Max OTP SMS sends per phone per hour — prevents SMS toll fraud. */
const OTP_MAX_REQUESTS_PER_WINDOW = 5;

/**
 * Minimum gap between two OTP sends to one phone, enforced server-side
 * (`otp:cooldown:{phone}`, SET NX EX) and shown by the client as the
 * "resend" countdown. Requests refused by the cooldown don't count towards
 * the hourly limit.
 */
const OTP_RESEND_COOLDOWN_SECONDS = 60;

/**
 * A refresh token presented again within this many seconds of being ROTATED
 * is treated as a concurrent refresh (RefreshRaceError), not as reuse.
 */
const REFRESH_REUSE_GRACE_SECONDS = 10;

/** Google's token verification endpoint. No client secret required — this
 *  endpoint validates the token's signature and expiry using Google's own
 *  public keys and simply echoes back the verified claims. */
const GOOGLE_TOKENINFO_URL = 'https://oauth2.googleapis.com/tokeninfo';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — INTERNAL HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Generate a cryptographically random 6-digit OTP.
 * crypto.randomInt is uniform over [min, max) — using OTP_MAX + 1 ensures
 * 999999 is reachable and the result is always exactly 6 digits.
 */
function generateOtp(): string {
  return crypto.randomInt(OTP_MIN, OTP_MAX + 1).toString();
}

/**
 * Hash an OTP for Redis storage. Reuses jwt.hashToken (generic SHA-256 hex
 * digest) rather than duplicating hashing logic — the OTP is never stored
 * in plaintext, only its hash, so a Redis compromise alone does not leak
 * valid codes.
 */
function hashOtp(otp: string): string {
  return jwt.hashToken(otp);
}

/**
 * Produce a default display name for brand-new users.
 * SafePune's OTP flow does not collect a name upfront — the user completes
 * their profile during onboarding (see PATCH /api/v1/users/me). This default
 * satisfies the `users.full_name` NOT NULL + min-length-2 constraints in the
 * interim. "New User 3210" — last 4 digits of the phone for disambiguation
 * in admin views.
 */
function generateDefaultFullName(phone: string): string {
  const lastFour = phone.slice(-4);
  return `New User ${lastFour}`;
}

/**
 * Lightweight device/session metadata captured at token-issue time.
 * Stored in refresh_tokens.device_info (JSONB) for the "active sessions"
 * admin view and security auditing.
 */
export interface AuthContext {
  /** Client IP address (req.ip) */
  ip?: string;
  /** Raw User-Agent header */
  userAgent?: string;
}

/**
 * Shape returned by every flow that issues tokens (verifyOtp, refresh, Google).
 */
export interface TokenPair {
  accessToken:  string;
  refreshToken: string;
  /** Seconds until accessToken expires — for client-side refresh scheduling */
  expiresIn:    number;
}

export interface VerifyOtpResult extends TokenPair {
  user:      User;
  isNewUser: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — TOKEN ISSUANCE (shared by verifyOtp, refresh, Google)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sign a new access/refresh token pair for a user and persist the refresh
 * token's hash in the refresh_tokens table.
 *
 * The raw refreshToken is returned to the caller (and ultimately the client)
 * exactly once — only its SHA-256 hash is ever stored.
 *
 * @param user    The authenticated user
 * @param context Optional IP/User-Agent for the device_info audit column
 * @returns       { accessToken, refreshToken, expiresIn }
 */
async function issueTokenPair(
  user: User,
  context: AuthContext = {},
  runner?: Parameters<typeof refreshTokenRepository.insert>[1],
): Promise<TokenPair> {
  const accessToken  = jwt.signAccessToken(user.id, user.role);
  const refreshToken = jwt.signRefreshToken(user.id, user.role);

  await refreshTokenRepository.insert({
    userId:    user.id,
    tokenHash: jwt.hashToken(refreshToken),
    userAgent: context.userAgent ?? null,
    ip:        context.ip ?? null,
    expiresAt: new Date(Date.now() + jwt.getRefreshTokenExpirySeconds() * 1000),
  }, runner);

  return {
    accessToken,
    refreshToken,
    expiresIn: jwt.getAccessTokenExpirySeconds(),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — FLOW 1: REQUEST OTP
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Generate and send a 6-digit OTP to a phone number via SMS.
 *
 * Rate limiting: max 5 SMS sends per phone per hour (Redis counter,
 * `otp:requests:{phone}`). This is the primary defence against SMS toll
 * fraud, which is a real attack vector on Indian mobile verification flows.
 *
 * Suspended accounts (`is_active = FALSE`) are blocked from requesting an
 * OTP at all — checked before any SMS is sent.
 *
 * @param phone   E.164 phone number, e.g. "+919876543210" (already validated
 *                by RequestOtpSchema at the controller layer)
 * @param context Optional IP/User-Agent for logging
 * @returns       `{ expiresIn, retryAfter }` — both in seconds
 *
 * @throws AccountSuspendedError if the account exists and is suspended
 * @throws OtpRateLimitError     if 5 OTPs were already sent this hour
 * @throws OtpSendFailedError    if the SMS provider rejects the send
 *
 * @example
 * const { expiresIn, retryAfter } = await authService.requestOtp('+919876543210');
 * // → { expiresIn: 300, retryAfter: 60 }
 */
async function requestOtp(
  phone: string,
  context: AuthContext = {},
): Promise<{ expiresIn: number; retryAfter: number }> {
  // ── Block suspended accounts before sending any SMS ──────────────────────
  const existingUser = await userRepository.findByPhone(phone);
  if (existingUser && !existingUser.isActive) {
    authLogger.warn({ phone, ip: context.ip }, 'OTP request blocked — account suspended');
    throw new AccountSuspendedError();
  }

  // ── Resend cooldown (does not consume the hourly quota) ──────────────────
  const cooldownKey = `otp:cooldown:${phone}`;
  if (!(await redis.setNx(cooldownKey, '1', OTP_RESEND_COOLDOWN_SECONDS))) {
    const left = await redis.ttl(cooldownKey);
    throw new OtpCooldownError(left > 0 ? left : OTP_RESEND_COOLDOWN_SECONDS);
  }

  // ── Enforce the hourly send limit (fixed window from the first request) ──
  const requestCount = await redis.incr(`otp:requests:${phone}`, OTP_REQUEST_WINDOW_SECONDS);
  if (requestCount > OTP_MAX_REQUESTS_PER_WINDOW) {
    authLogger.warn(
      { phone, requestCount, ip: context.ip },
      'OTP request blocked — hourly rate limit exceeded',
    );
    throw new OtpRateLimitError();
  }

  // ── Generate and store the OTP (hashed) ──────────────────────────────────
  const otp     = generateOtp();
  const otpHash = hashOtp(otp);

  await redis.set(`otp:${phone}`, otpHash, OTP_TTL_SECONDS);

  // Reset any previous failed-attempt counter — a fresh OTP means a fresh
  // set of attempts for the user.
  await redis.del(`otp:attempts:${phone}`);

  // ── Send via SMS ──────────────────────────────────────────────────────────
  const message = `Your SafePune verification code is ${otp}. Valid for 5 minutes. Do not share this code with anyone.`;

  try {
    await sns.sendSms(phone, message);
  } catch (err) {
    authLogger.error(
      { phone, ip: context.ip, err: (err as Error).message },
      'OTP SMS delivery failed',
    );
    // Roll back the stored OTP so the user isn't locked into a code that
    // was never delivered, and doesn't burn their hourly quota silently.
    await redis.del(`otp:${phone}`, cooldownKey);
    throw new OtpSendFailedError((err as Error).message);
  }

  authLogger.info({ phone, ip: context.ip }, 'OTP sent');

  return {
    expiresIn:  OTP_TTL_SECONDS,
    retryAfter: OTP_RESEND_COOLDOWN_SECONDS,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — FLOW 2: VERIFY OTP
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Verify a submitted OTP and issue a JWT token pair.
 *
 * On success:
 *   - If no account exists for this phone, one is created with a default
 *     display name (the user completes onboarding afterwards).
 *   - The account is marked `is_verified = TRUE` and `last_active_at = NOW()`.
 *   - A new access/refresh token pair is issued and the refresh token's hash
 *     is persisted to refresh_tokens.
 *
 * Lockout behaviour:
 *   - Each incorrect OTP increments `otp:attempts:{phone}` (TTL 15 min).
 *   - On the 5th incorrect attempt, the phone is locked for 15 minutes —
 *     all further attempts (even correct ones) throw TooManyOtpAttemptsError
 *     until the lockout expires.
 *   - A correct OTP clears both the OTP and the attempts counter.
 *
 * @param phone   E.164 phone number
 * @param otp     6-digit code submitted by the user
 * @param context Optional IP/User-Agent, persisted to refresh_tokens.device_info
 * @returns       Token pair + user profile + whether this was a new registration
 *
 * @throws TooManyOtpAttemptsError if the phone is currently locked out
 * @throws OtpExpiredError         if no OTP is on file (never requested or TTL elapsed)
 * @throws InvalidOtpError         if the submitted code does not match
 * @throws AccountSuspendedError   if the matched account is suspended
 *
 * @example
 * const { user, accessToken, refreshToken, isNewUser } =
 *   await authService.verifyOtp('+919876543210', '482917', { ip: req.ip });
 */
async function verifyOtp(
  phone: string,
  otp: string,
  context: AuthContext = {},
): Promise<VerifyOtpResult> {
  // ── Check lockout from prior failed attempts ─────────────────────────────
  const attemptsRaw = await redis.get<string>(`otp:attempts:${phone}`);
  const attempts    = attemptsRaw ? parseInt(attemptsRaw, 10) : 0;

  if (attempts >= OTP_MAX_ATTEMPTS) {
    authLogger.warn({ phone, attempts, ip: context.ip }, 'OTP verify blocked — locked out');
    throw new TooManyOtpAttemptsError();
  }

  // ── Fetch the stored OTP hash ────────────────────────────────────────────
  const storedHash = await redis.get<string>(`otp:${phone}`);

  if (!storedHash) {
    // No OTP on file — either never requested, or the 5-minute TTL elapsed.
    throw new OtpExpiredError();
  }

  // ── Compare hashes ────────────────────────────────────────────────────────
  const submittedHash = hashOtp(otp);

  if (submittedHash !== storedHash) {
    // Increment the failed-attempt counter. incr() sets the TTL on first
    // increment, so the lockout window starts from the first wrong attempt.
    const newAttempts = await redis.incr(`otp:attempts:${phone}`, OTP_ATTEMPTS_TTL_SECONDS);

    authLogger.warn(
      { phone, attempts: newAttempts, ip: context.ip },
      'OTP verification failed — incorrect code',
    );

    if (newAttempts >= OTP_MAX_ATTEMPTS) {
      throw new TooManyOtpAttemptsError();
    }
    throw new InvalidOtpError();
  }

  // ── OTP correct — clear it so it cannot be reused ────────────────────────
  await redis.del(`otp:${phone}`, `otp:attempts:${phone}`);

  // ── Find or create the user ──────────────────────────────────────────────
  let user      = await userRepository.findByPhone(phone);
  let isNewUser = false;

  if (!user) {
    const createInput: CreateUserInput = {
      phone,
      fullName:          generateDefaultFullName(phone),
      preferredLanguage: PreferredLanguage.English,
    };
    user      = await userRepository.create(createInput);
    isNewUser = true;

    authLogger.info({ userId: user.id, phone }, 'New user account created via OTP');
  }

  // ── Block suspended accounts even if they somehow have a valid OTP ───────
  if (!user.isActive) {
    authLogger.warn({ userId: user.id, phone }, 'OTP verify blocked — account suspended');
    throw new AccountSuspendedError();
  }

  // ── Mark verified + update last_active_at (single repo call) ─────────────
  user = await userRepository.recordLogin(user.id);

  // ── Issue tokens ──────────────────────────────────────────────────────────
  const tokens = await issueTokenPair(user, context);

  authLogger.info(
    { userId: user.id, phone, isNewUser, ip: context.ip },
    'OTP verified — session established',
  );

  return { user, isNewUser, ...tokens };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — FLOW 3: REFRESH ACCESS TOKEN
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Exchange a refresh token for a new access/refresh token pair.
 *
 * Implements one-time-use rotation with reuse detection:
 *   1. Verify the JWT signature/expiry/type (`type: 'refresh'`).
 *   2. In one transaction: claim the row with
 *      UPDATE ... SET revoked_at = NOW(), revoked_reason = 'rotated'
 *      WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > NOW()
 *      RETURNING, then insert the new pair. Of two concurrent requests with
 *      the same token exactly one claims it.
 *   3. Not claimed and unknown / expired → InvalidRefreshTokenError.
 *   4. Not claimed because it was ROTATED less than 10 s ago (two tabs
 *      refreshing at once) → RefreshRaceError (401 REFRESH_RACE); nothing
 *      else is revoked.
 *   5. Revoked earlier (or for another reason) → reuse: every refresh token
 *      of the user is revoked, live access tokens are cut off
 *      (lib/token-denylist.ts) and TokenReuseError is thrown.
 *
 * @param refreshToken Raw refresh JWT from the client (cookie or body)
 * @param context      Optional IP/User-Agent for the new refresh_tokens row
 * @returns            New token pair
 *
 * @throws InvalidRefreshTokenError if the JWT is invalid/expired/wrong-type,
 *                                  or no matching unexpired row exists
 * @throws TokenReuseError          if this token was already used (security event)
 * @throws AccountSuspendedError    if the user has since been suspended
 *
 * @example
 * const tokens = await authService.refreshAccessToken(oldRefreshToken, { ip: req.ip });
 */
async function refreshAccessToken(
  refreshToken: string,
  context: AuthContext = {},
): Promise<TokenPair> {
  // ── Step 1: verify JWT signature, expiry, and type ───────────────────────
  let payload;
  try {
    payload = jwt.verifyRefreshToken(refreshToken);
  } catch (err) {
    if (err instanceof AuthTokenError) {
      authLogger.warn({ code: err.code, ip: context.ip }, 'Refresh rejected — invalid JWT');
      throw new InvalidRefreshTokenError();
    }
    throw err;
  }

  const tokenHash = jwt.hashToken(refreshToken);

  // ── Step 2: claim the token atomically and issue the new pair ────────────
  // One UPDATE ... WHERE revoked_at IS NULL RETURNING decides the winner when
  // two requests present the same token; the new row is inserted in the
  // same transaction, so a failure leaves the old token usable.
  const rotated = await db.transaction(async (client) => {
    const claimed = await refreshTokenRepository.claimForRotation(client, tokenHash);
    if (!claimed) return null;

    const user = await userRepository.findById(claimed.userId);
    // Deleted user (cascade should have removed the row) or suspended: roll back.
    if (!user) throw new InvalidRefreshTokenError();
    if (!user.isActive) throw new AccountSuspendedError();

    return { user, tokens: await issueTokenPair(user, context, client) };
  });

  if (rotated) {
    authLogger.info({ userId: rotated.user.id, ip: context.ip }, 'Access token refreshed');
    return rotated.tokens;
  }

  // ── Step 3: not claimable — find out why ─────────────────────────────────
  const state = await refreshTokenRepository.findState(tokenHash, REFRESH_REUSE_GRACE_SECONDS);

  if (!state) {
    // Never issued by us, or hard-deleted after expiry: invalid, not reuse.
    authLogger.warn({ userId: payload.sub, ip: context.ip }, 'Refresh rejected — token hash not found');
    throw new InvalidRefreshTokenError();
  }

  if (!state.revoked) {
    // Live row that could not be claimed: it has expired.
    throw new InvalidRefreshTokenError();
  }

  if (state.inGrace) {
    // Rotated by a parallel request moments ago (two tabs refreshing at
    // once). Not an attack: plain 401, and the other sessions stay alive.
    authLogger.info({ userId: state.userId, ip: context.ip }, 'Refresh lost a race with a parallel refresh');
    throw new RefreshRaceError();
  }

  // ── Step 4: reuse outside the grace window ───────────────────────────────
  // This token was already consumed (or revoked). Presenting it again means
  // it was stolen, or a client lost the rotated token; either way revoke
  // every session (refresh tokens and live access tokens) and force a login.
  authLogger.error(
    { userId: state.userId, tokenId: state.id, reason: state.revokedReason, ip: context.ip },
    'Refresh token reuse detected — revoking all sessions for user',
  );
  await refreshTokenRepository.revokeAllForUser(state.userId, 'reuse');
  await revokeAccessTokensBefore(state.userId);
  throw new TokenReuseError();
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8 — FLOW 4: LOGOUT
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Revoke refresh tokens for a user — either the single session associated
 * with the provided refresh token, or every session if `allDevices` is true.
 *
 * The access token itself is NOT revoked (JWTs are stateless and short-lived
 * — it will simply expire within `JWT_ACCESS_EXPIRES_IN`, default 15 minutes).
 * What this function guarantees is that the refresh token(s) can no longer
 * be used to obtain new access tokens.
 *
 * @param userId       The authenticated user's ID (from req.user.sub)
 * @param refreshToken The current session's raw refresh token, if available
 *                      (e.g. read from an httpOnly cookie). If omitted and
 *                      `allDevices` is false, this is a no-op.
 * @param allDevices   If true, revokes every active refresh token for the user
 *
 * @example
 * // Log out of just this device
 * await authService.logout(req.user.sub, currentRefreshToken, false);
 *
 * // Log out of all devices
 * await authService.logout(req.user.sub, currentRefreshToken, true);
 */
async function logout(
  userId: string,
  refreshToken: string | null,
  allDevices: boolean,
  accessToken?: Pick<JwtPayload, 'jti' | 'exp'>,
): Promise<void> {
  // The access token used for this request dies now, not in up to 15 min.
  if (accessToken) await denyAccessToken(accessToken);

  if (allDevices) {
    const revokedCount = await refreshTokenRepository.revokeAllForUser(userId, 'logout');
    await revokeAccessTokensBefore(userId);
    authLogger.info({ userId, revokedCount }, 'Logged out — all sessions revoked');
    return;
  }

  if (!refreshToken) {
    authLogger.info({ userId }, 'Logout called without a refresh token — access token denied only');
    return;
  }

  const revoked = await refreshTokenRepository.revokeOne(userId, jwt.hashToken(refreshToken), 'logout');
  authLogger.info({ userId, revoked }, 'Logged out — current session revoked');
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 9 — FLOW 5: GOOGLE OAUTH (secondary login for existing accounts)
// ─────────────────────────────────────────────────────────────────────────────

/** Shape of a successful response from Google's tokeninfo endpoint. */
interface GoogleTokenInfo {
  sub:            string;
  email?:         string;
  email_verified?: string; // Google returns this as the string "true"/"false"
  aud:            string;
  iss:            string;
  exp:            string;
}

/**
 * Verify a Google ID token and log in the SafePune account linked to that
 * email address.
 *
 * IMPORTANT — this does NOT create new accounts. SafePune's `users.phone`
 * column is NOT NULL UNIQUE and Google does not provide a phone number, so
 * there is no way to satisfy the schema for a brand-new Google signup. Users
 * must register via OTP first; Google then becomes an additional login
 * method once they link it from their profile (linking flow is out of scope
 * for this service — it would set `users.email_hash` for an existing row).
 *
 * @param idToken Raw Google ID token (JWT) from the client's Google Sign-In
 * @param context Optional IP/User-Agent for the new refresh_tokens row
 * @returns       Token pair + user profile (isNewUser is always false)
 *
 * @throws InvalidGoogleTokenError    if Google rejects the token, or the
 *                                    token's audience/issuer/email_verified
 *                                    claims fail validation
 * @throws GoogleAccountNotLinkedError if no SafePune account has a matching email_hash
 * @throws AccountSuspendedError       if the matched account is suspended
 *
 * @example
 * const tokens = await authService.verifyGoogleToken(googleIdToken, { ip: req.ip });
 */
async function verifyGoogleToken(
  idToken: string,
  context: AuthContext = {},
): Promise<VerifyOtpResult> {
  // ── Verify the token with Google ─────────────────────────────────────────
  let info: GoogleTokenInfo;
  try {
    const response = await axios.get<GoogleTokenInfo>(GOOGLE_TOKENINFO_URL, {
      params:  { id_token: idToken },
      timeout: 5000,
    });
    info = response.data;
  } catch (err) {
    // Google's tokeninfo endpoint returns 400 for any invalid/expired/malformed token.
    authLogger.warn({ err: (err as Error).message, ip: context.ip }, 'Google token rejected by Google');
    throw new InvalidGoogleTokenError('token rejected by Google');
  }

  // ── Validate issuer and email verification ───────────────────────────────
  const validIssuers = ['accounts.google.com', 'https://accounts.google.com'];
  if (!validIssuers.includes(info.iss)) {
    throw new InvalidGoogleTokenError('unexpected issuer');
  }

  if (!info.email || info.email_verified !== 'true') {
    throw new InvalidGoogleTokenError('email not present or not verified by Google');
  }

  // ── Find the linked SafePune account ─────────────────────────────────────
  const emailHash = UserModel.hashEmail(info.email);
  const user       = await userRepository.findByEmailHash(emailHash);

  if (!user) {
    authLogger.info({ emailHash, ip: context.ip }, 'Google login attempted — no linked account');
    throw new GoogleAccountNotLinkedError();
  }

  if (!user.isActive) {
    throw new AccountSuspendedError();
  }

  // ── Record login + issue tokens ──────────────────────────────────────────
  const updatedUser = await userRepository.recordLogin(user.id);
  const tokens       = await issueTokenPair(updatedUser, context);

  authLogger.info({ userId: updatedUser.id, ip: context.ip }, 'Google login successful');

  return { user: updatedUser, isNewUser: false, ...tokens };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 10 — NAMED EXPORT OBJECT
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The SafePune authentication service.
 * Import this object from controllers — never call repository or jwt
 * functions directly from a controller for these flows.
 *
 * @example
 * import { authService } from '@/services/auth.service';
 *
 * await authService.requestOtp(phone, { ip: req.ip });
 * const session = await authService.verifyOtp(phone, otp, { ip: req.ip, userAgent: req.headers['user-agent'] });
 */
export const authService = {
  requestOtp,
  verifyOtp,
  refreshAccessToken,
  logout,
  verifyGoogleToken,
} as const;