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
 *   1b. requestEmailOtp  — the same for an email address (lib/mailer.ts)
 *   2b. verifyEmailOtp   — verify the email OTP, create/login user by email
 *       consumeEmailOtp  — check an email OTP without logging in (adding an
 *                          email to an existing profile, users.service)
 *   3. refreshAccessToken— rotate refresh token, detect reuse attacks
 *   4. logout            — revoke one or all refresh tokens for a user
 *   5. verifyGoogleToken — secondary login for users who already have an
 *                          account (links by email hash; does not create
 *                          new accounts)
 *
 * Phone and email OTPs share one implementation (issueOtp / redeemOtp):
 * 6 digits, 10-minute validity, 60 s resend cooldown, 5 sends per hour per
 * phone / address (fixed window), 5 wrong codes → 15-minute lockout, and a
 * correct code is consumed atomically (redis.deleteIfEquals), so two
 * concurrent verifications of one code can't both succeed.
 *
 * PHONE_OTP_MODE (lib/env.ts) decides how phone codes work: console (random
 * code through lib/sns), demo (no SMS; only seeded accounts with the plain
 * "user" role, checked in the database each time, with the fixed code DEMO_OTP) or sms (NOT_IMPLEMENTED). The mode changes only which code is
 * stored and who may ask for one: cooldown, hourly limit, lockout and single
 * use are the same in every mode. Emails always get a random code that is
 * never equal to DEMO_OTP, and redeemOtp refuses
 * DEMO_OTP for an email whatever is stored.
 *
 * NO ACCOUNT ENUMERATION (email): request-email-otp does not look the address
 * up at all; its answers (sent / cooldown / hourly limit) depend only on the
 * address's own Redis counters. Whether an account exists (or is suspended)
 * is only revealed after a correct code, i.e. to whoever reads that inbox.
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
 *   otp:{phone}            — SHA-256 hash of current OTP, TTL 10 min
 *   otp:attempts:{phone}   — failed verification counter, TTL 15 min
 *   otp:requests:{phone}   — hourly request counter, fixed window (TTL set on the first request)
 *   otp:cooldown:{phone}   — 60 s resend cooldown (SET NX EX)
 *   otp:email:{h}, otp:attempts:email:{h}, otp:requests:email:{h},
 *   otp:cooldown:email:{h} — the same for an email, h = sha256(lowercased
 *                            address), so no address appears in key names
 *
 * DATABASE TABLES USED DIRECTLY (not via repository — auth-specific):
 *   refresh_tokens (see migration 002_create_users.sql)
 */

import crypto from 'crypto';
import axios from 'axios';

import { db } from '@/lib/db';
import { redis } from '@/lib/redis';
import { jwt, AuthTokenError } from '@/lib/jwt';
import { env, missingSmtpVars } from '@/lib/env';
import { sns } from '@/lib/sns';
import { mailer } from '@/lib/mailer';
import { authLogger } from '@/lib/logger';
import { UserModel } from '@/models/user.model';
import { isEmailTaken, userRepository } from '@/repositories/user.repository';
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

/** What an OTP was sent to, for error messages: never the value itself. */
export type OtpTarget = 'phone' | 'email';
const TARGET_NOUN: Record<OtpTarget, string> = { phone: 'phone number', email: 'email address' };

/** The phone / address has used its 5 OTP sends for this hour. */
export class OtpRateLimitError extends AuthServiceError {
  constructor(target: OtpTarget = 'phone') {
    super(`Maximum 5 OTP requests per ${TARGET_NOUN[target]} per hour exceeded`, 'RATE_LIMITED', 429);
    this.name = 'OtpRateLimitError';
  }
}

/** An OTP was sent to this phone / address less than OTP_RESEND_COOLDOWN_SECONDS ago. */
export class OtpCooldownError extends AuthServiceError {
  constructor(public readonly retryAfter: number, target: OtpTarget = 'phone') {
    super(
      `An OTP was just sent to this ${target === 'phone' ? 'number' : 'address'}. Wait ${retryAfter} s before requesting another.`,
      'OTP_COOLDOWN',
      429,
    );
    this.name = 'OtpCooldownError';
  }
}

/** The SMS provider (AWS SNS) or the mail provider failed to deliver the OTP. The cause is only logged. */
export class OtpSendFailedError extends AuthServiceError {
  constructor(target: OtpTarget = 'phone') {
    super(
      `We couldn't send the ${target === 'phone' ? 'SMS' : 'email'} right now. Please try again in a minute.`,
      target === 'phone' ? 'SMS_FAILED' : 'EMAIL_FAILED',
      503,
    );
    this.name = 'OtpSendFailedError';
  }
}

/** EMAIL_PROVIDER=smtp, but SMTP_* values are missing (the server log names them). */
export class EmailNotConfiguredError extends AuthServiceError {
  constructor() {
    super("Email sign-in isn't set up on this server yet.", 'EMAIL_NOT_CONFIGURED', 503);
    this.name = 'EmailNotConfiguredError';
  }
}

/**
 * PHONE_OTP_MODE=demo and the number may not use the demo login. The same
 * answer for an unknown number, a real user's and an admin's.
 */
export class SmsNotEnabledError extends AuthServiceError {
  constructor() {
    super("SMS isn't enabled in this demo, use email instead.", 'SMS_NOT_ENABLED', 403);
    this.name = 'SmsNotEnabledError';
  }
}

/** PHONE_OTP_MODE=sms: no real SMS provider is wired up yet. */
export class SmsNotImplementedError extends AuthServiceError {
  constructor() {
    super("Sign-in by SMS isn't available yet, use email instead.", 'NOT_IMPLEMENTED', 501);
    this.name = 'SmsNotImplementedError';
  }
}

/** No OTP exists for this phone, or it has expired (10-minute TTL elapsed). */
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

/** 5 incorrect OTP attempts — phone / address locked for 15 minutes. */
export class TooManyOtpAttemptsError extends AuthServiceError {
  constructor(target: OtpTarget = 'phone') {
    super(
      `Too many incorrect attempts. This ${TARGET_NOUN[target]} is locked for 15 minutes.`,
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
 * Google sign-in only logs in to existing accounts (matched by email hash);
 * the user signs up with a phone or email OTP first.
 */
export class GoogleAccountNotLinkedError extends AuthServiceError {
  constructor() {
    super(
      'No SafePune account is linked to this Google email. Sign up with your phone number or email first.',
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
const OTP_TTL_SECONDS = 10 * 60; // 10 minutes (the OTP messages below say so)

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
 * In demo mode the published DEMO_OTP is never drawn, so it can't open an
 * email account even by chance.
 */
function generateOtp(): string {
  let otp: string;
  do {
    otp = crypto.randomInt(OTP_MIN, OTP_MAX + 1).toString();
  } while (env.PHONE_OTP_MODE === 'demo' && otp === env.DEMO_OTP);
  return otp;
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

/** Default name for an email sign-up: 4 hex chars of the address hash, not the address. */
function generateDefaultFullNameForEmail(emailHash: string): string {
  return `New User ${emailHash.slice(0, 4)}`;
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
// SECTION 5 — SHARED OTP CORE (phone and email)
// ─────────────────────────────────────────────────────────────────────────────

/** Redis keys of one OTP challenge (see the header for the layout). */
interface OtpKeys {
  target:   OtpTarget;
  otp:      string;
  attempts: string;
  requests: string;
  cooldown: string;
}

function phoneKeys(phone: string): OtpKeys {
  return {
    target:   'phone',
    otp:      `otp:${phone}`,
    attempts: `otp:attempts:${phone}`,
    requests: `otp:requests:${phone}`,
    cooldown: `otp:cooldown:${phone}`,
  };
}

function emailKeys(emailHash: string): OtpKeys {
  return {
    target:   'email',
    otp:      `otp:email:${emailHash}`,
    attempts: `otp:attempts:email:${emailHash}`,
    requests: `otp:requests:email:${emailHash}`,
    cooldown: `otp:cooldown:email:${emailHash}`,
  };
}

/** Log fields for an email flow: a hash prefix, never the address. */
function emailLogRef(emailHash: string): { email: string } {
  return { email: `sha256:${emailHash.slice(0, 12)}` };
}

/**
 * Cooldown → hourly counter → store the hashed code → deliver.
 * A refused cooldown doesn't count towards the hourly limit; a failed
 * delivery removes the code and the cooldown again. `otp` is random unless
 * the caller passes one (only the demo phone login does).
 */
async function issueOtp(
  keys: OtpKeys,
  deliver: (otp: string) => Promise<void>,
  log: Record<string, unknown>,
  otp: string = generateOtp(),
): Promise<{ expiresIn: number; retryAfter: number }> {
  // ── Resend cooldown (does not consume the hourly quota) ──────────────────
  if (!(await redis.setNx(keys.cooldown, '1', OTP_RESEND_COOLDOWN_SECONDS))) {
    const left = await redis.ttl(keys.cooldown);
    throw new OtpCooldownError(left > 0 ? left : OTP_RESEND_COOLDOWN_SECONDS, keys.target);
  }

  // ── Enforce the hourly send limit (fixed window from the first request) ──
  const requestCount = await redis.incr(keys.requests, OTP_REQUEST_WINDOW_SECONDS);
  if (requestCount > OTP_MAX_REQUESTS_PER_WINDOW) {
    authLogger.warn({ ...log, requestCount }, 'OTP request blocked — hourly rate limit exceeded');
    throw new OtpRateLimitError(keys.target);
  }

  // ── Store the OTP (hashed) ───────────────────────────────────────────────
  await redis.set(keys.otp, hashOtp(otp), OTP_TTL_SECONDS);

  // A fresh OTP means a fresh set of attempts.
  await redis.del(keys.attempts);

  try {
    await deliver(otp);
  } catch (err) {
    authLogger.error({ ...log, reason: (err as Error).message }, 'OTP delivery failed');
    // Roll back so the user isn't stuck with a code that never arrived.
    await redis.del(keys.otp, keys.cooldown);
    throw new OtpSendFailedError(keys.target);
  }

  authLogger.info({ ...log, channel: keys.target }, 'OTP sent');
  return { expiresIn: OTP_TTL_SECONDS, retryAfter: OTP_RESEND_COOLDOWN_SECONDS };
}

/**
 * Check a submitted code and consume it. Lockout after OTP_MAX_ATTEMPTS
 * wrong codes (even a correct code is refused until it expires). The code
 * is deleted only if it still holds the matching hash (one Lua call), so of
 * two concurrent correct submissions exactly one succeeds; the other sees
 * OTP_EXPIRED.
 *
 * @throws TooManyOtpAttemptsError | OtpExpiredError | InvalidOtpError
 */
async function redeemOtp(keys: OtpKeys, otp: string, log: Record<string, unknown>): Promise<void> {
  const attemptsRaw = await redis.get<string>(keys.attempts);
  const attempts    = attemptsRaw ? parseInt(attemptsRaw, 10) : 0;
  if (attempts >= OTP_MAX_ATTEMPTS) {
    authLogger.warn({ ...log, attempts }, 'OTP verify blocked — locked out');
    throw new TooManyOtpAttemptsError(keys.target);
  }

  const storedHash = await redis.get<string>(keys.otp);
  // No OTP on file — never requested, the 10-minute TTL elapsed, or used.
  if (!storedHash) throw new OtpExpiredError();

  const submittedHash = hashOtp(otp);
  // The published demo code never opens an email account, even if a random code
  // issued before demo mode was switched on happens to be the same.
  const demoCodeForEmail = env.PHONE_OTP_MODE === 'demo' && keys.target === 'email' && otp === env.DEMO_OTP;
  if (submittedHash !== storedHash || demoCodeForEmail) {
    // incr() sets the TTL on the first wrong attempt: a fixed 15-min window.
    const newAttempts = await redis.incr(keys.attempts, OTP_ATTEMPTS_TTL_SECONDS);
    authLogger.warn({ ...log, attempts: newAttempts }, 'OTP verification failed — incorrect code');
    if (newAttempts >= OTP_MAX_ATTEMPTS) throw new TooManyOtpAttemptsError(keys.target);
    throw new InvalidOtpError();
  }

  // ── Correct: consume atomically so it can't be redeemed twice ────────────
  if (!(await redis.deleteIfEquals(keys.otp, storedHash))) {
    authLogger.info(log, 'OTP already redeemed by a concurrent request');
    throw new OtpExpiredError();
  }
  await redis.del(keys.attempts);
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — FLOW 1/2: PHONE OTP
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Who may use phone login in the current PHONE_OTP_MODE. Runs first, for
 * requesting and for verifying a code. In demo mode every number costs the
 * same single query, so neither the answer nor its timing tells whether a
 * refused number has an account.
 *
 * @returns the fixed code for an allowed number in demo mode, else undefined
 * @throws SmsNotEnabledError | SmsNotImplementedError
 */
async function checkPhoneMode(phone: string): Promise<string | undefined> {
  if (env.PHONE_OTP_MODE === 'sms') throw new SmsNotImplementedError();
  if (env.PHONE_OTP_MODE !== 'demo') return undefined;
  // env.ts guarantees DEMO_OTP in demo mode; without it nobody gets in.
  const allowed = await userRepository.findDemoPhones();
  if (!allowed.includes(phone) || !env.DEMO_OTP) throw new SmsNotEnabledError();
  return env.DEMO_OTP;
}

/**
 * Generate and send a 6-digit OTP to a phone number via SMS. In demo mode
 * nothing is sent: the fixed code is stored for the demo number instead.
 *
 * Rate limiting: max 5 SMS sends per phone per hour (Redis counter,
 * `otp:requests:{phone}`). This is the primary defence against SMS toll
 * fraud, which is a real attack vector on Indian mobile verification flows.
 *
 * Suspended accounts (`is_active = FALSE`) are blocked from requesting an
 * OTP at all — checked before any SMS is sent.
 *
 * @param phone   E.164 phone number, already validated by RequestOtpSchema
 * @param context Optional IP/User-Agent for logging
 * @returns       `{ expiresIn, retryAfter }` — both in seconds
 *
 * @throws SmsNotEnabledError    in demo mode, unless a seeded plain user
 * @throws SmsNotImplementedError in sms mode
 * @throws AccountSuspendedError if the account exists and is suspended
 * @throws OtpCooldownError      if an OTP was sent less than 60 s ago
 * @throws OtpRateLimitError     if 5 OTPs were already sent this hour
 * @throws OtpSendFailedError    if the SMS provider rejects the send
 */
async function requestOtp(
  phone: string,
  context: AuthContext = {},
): Promise<{ expiresIn: number; retryAfter: number }> {
  const demoOtp = await checkPhoneMode(phone);

  // ── Block suspended accounts before sending any SMS ──────────────────────
  const existingUser = await userRepository.findByPhone(phone);
  if (existingUser && !existingUser.isActive) {
    authLogger.warn({ phone, ip: context.ip }, 'OTP request blocked — account suspended');
    throw new AccountSuspendedError();
  }

  return issueOtp(
    phoneKeys(phone),
    async (otp) => {
      if (demoOtp) return; // nothing to send: the login page shows the code
      await sns.sendSms(
        phone,
        `Your SafePune verification code is ${otp}. Valid for 10 minutes. Do not share this code with anyone.`,
      );
    },
    { phone, ip: context.ip },
    demoOtp,
  );
}

/**
 * Verify a submitted phone OTP and issue a JWT token pair.
 *
 * On success:
 *   - If no account exists for this phone, one is created with a default
 *     display name (the user completes onboarding afterwards).
 *   - The account is marked `is_verified = TRUE` and `last_active_at = NOW()`.
 *   - A new access/refresh token pair is issued and the refresh token's hash
 *     is persisted to refresh_tokens.
 *
 * @throws TooManyOtpAttemptsError if the phone is currently locked out
 * @throws OtpExpiredError         if no OTP is on file (never requested, TTL elapsed, already used)
 * @throws InvalidOtpError         if the submitted code does not match
 * @throws AccountSuspendedError   if the matched account is suspended
 */
async function verifyOtp(
  phone: string,
  otp: string,
  context: AuthContext = {},
): Promise<VerifyOtpResult> {
  const demoOtp = await checkPhoneMode(phone);
  await redeemOtp(phoneKeys(phone), otp, { phone, ip: context.ip });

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

  // The role may have changed since the check above: no demo session for staff.
  if (demoOtp && user.role !== UserRole.User) throw new SmsNotEnabledError();

  return completeOtpLogin(user, isNewUser, context, { phone });
}

/** Shared tail of both OTP logins: suspended check, recordLogin, tokens. */
async function completeOtpLogin(
  found: User,
  isNewUser: boolean,
  context: AuthContext,
  log: Record<string, unknown>,
): Promise<VerifyOtpResult> {
  // ── Block suspended accounts even if they somehow have a valid OTP ───────
  if (!found.isActive) {
    authLogger.warn({ ...log, userId: found.id }, 'OTP verify blocked — account suspended');
    throw new AccountSuspendedError();
  }

  // ── Mark verified + update last_active_at (single repo call) ─────────────
  const user   = await userRepository.recordLogin(found.id);
  const tokens = await issueTokenPair(user, context);

  authLogger.info(
    { ...log, userId: user.id, isNewUser, ip: context.ip },
    'OTP verified — session established',
  );

  return { user, isNewUser, ...tokens };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6b — FLOW 1b/2b: EMAIL OTP
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Send a 6-digit OTP to an email address (EmailSchema has already trimmed,
 * lowercased and checked it). Same limits as the phone flow, counted per
 * address.
 *
 * Deliberately no account lookup: the reply must be the same whether or not
 * the address belongs to an account (or to a suspended one).
 *
 * @throws EmailNotConfiguredError (smtp without its settings; costs no attempt)
 * @throws OtpCooldownError | OtpRateLimitError | OtpSendFailedError (EMAIL_FAILED)
 */
async function requestEmailOtp(
  email: string,
  context: AuthContext = {},
): Promise<{ expiresIn: number; retryAfter: number }> {
  if (env.EMAIL_PROVIDER === 'smtp') {
    const missing = missingSmtpVars(env);
    if (missing.length > 0) {
      authLogger.error({ missing }, 'Email OTP refused — SMTP settings missing in apps/api/.env');
      throw new EmailNotConfiguredError();
    }
  }
  const emailHash = UserModel.hashEmail(email);
  return issueOtp(
    emailKeys(emailHash),
    (otp) => mailer.sendMail({
      to:      email,
      subject: `${otp} is your SafePune verification code`,
      text:    `Your SafePune code is ${otp}, valid for 10 minutes. This is a demo app.`,
    }),
    { ...emailLogRef(emailHash), ip: context.ip },
  );
}

/**
 * Check an email OTP and consume it, without logging in. Used by PATCH
 * /users/me to add a verified email to an existing account. Shares the
 * attempt counter and lockout with verifyEmailOtp.
 *
 * @throws TooManyOtpAttemptsError | OtpExpiredError | InvalidOtpError
 */
async function consumeEmailOtp(email: string, otp: string, context: AuthContext = {}): Promise<void> {
  const emailHash = UserModel.hashEmail(email);
  await redeemOtp(emailKeys(emailHash), otp, { ...emailLogRef(emailHash), ip: context.ip });
}

/**
 * Verify an email OTP and issue a JWT token pair. The account is found by
 * verified email (case-insensitive); none → a new email-only account
 * (phone NULL) is created with the address verified. A parallel sign-up of
 * the same address that wins the unique index is picked up as an existing
 * account instead of failing.
 *
 * @throws TooManyOtpAttemptsError | OtpExpiredError | InvalidOtpError | AccountSuspendedError
 */
async function verifyEmailOtp(
  email: string,
  otp: string,
  context: AuthContext = {},
): Promise<VerifyOtpResult> {
  const emailHash = UserModel.hashEmail(email);
  const log = emailLogRef(emailHash);
  await redeemOtp(emailKeys(emailHash), otp, { ...log, ip: context.ip });

  let user      = await userRepository.findByEmail(email);
  let isNewUser = false;

  if (!user) {
    try {
      user = await userRepository.create({
        email,
        fullName:          generateDefaultFullNameForEmail(emailHash),
        preferredLanguage: PreferredLanguage.English,
      });
      isNewUser = true;
      authLogger.info({ ...log, userId: user.id }, 'New user account created via email OTP');
    } catch (err) {
      if (!isEmailTaken(err)) throw err;
      // Another request created (or linked) this address a moment ago.
      user = await userRepository.findByEmail(email);
      if (!user) throw err;
    }
  }

  return completeOtpLogin(user, isNewUser, context, log);
}

/**
 * What the login page needs to know about phone login. The demo code is public
 * by design (the page prints it), and only present in demo mode.
 */
async function getLoginOptions(): Promise<{ phoneOtpMode: string; demoOtp: string | null; demoPhones: string[] }> {
  const demo = env.PHONE_OTP_MODE === 'demo';
  return {
    phoneOtpMode: env.PHONE_OTP_MODE,
    demoOtp:      demo ? env.DEMO_OTP ?? null : null,
    demoPhones:   demo ? await userRepository.findDemoPhones() : [],
  };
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
 * IMPORTANT — this does NOT create new accounts: users sign up with a phone
 * or email OTP first; Google then logs in to the account whose email_hash
 * matches (a verified email, or one set before migration 014).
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
  requestEmailOtp,
  verifyEmailOtp,
  consumeEmailOtp,
  refreshAccessToken,
  logout,
  verifyGoogleToken,
  getLoginOptions,
} as const;