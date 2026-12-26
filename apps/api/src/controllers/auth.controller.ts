/**
 * SafePune — Authentication Controller
 * =======================================
 * LOCATION: apps/api/src/controllers/auth.controller.ts
 *
 * Thin orchestration layer for /api/v1/auth/*. Each handler:
 *   1. Validates the request body (Zod where the schema fits cleanly;
 *      manual checks where a field is conditionally optional — see logout
 *      and refresh below for why).
 *   2. Calls the corresponding authService function.
 *   3. Sets/clears httpOnly auth cookies for the Next.js web client.
 *   4. Writes the standard SafePune success envelope.
 *
 * ERROR HANDLING:
 *   authService and jwt throw typed errors (AuthServiceError, AuthTokenError)
 *   that already carry `status` and `code`. Because `express-async-errors`
 *   is imported globally in app.ts, any error thrown inside these async
 *   handlers is forwarded automatically to the global error handler, which
 *   writes `{ success: false, error: { code, message, correlationId } }`
 *   using exactly those fields. Controllers therefore do NOT need try/catch
 *   for domain errors — only validation errors (which aren't thrown, since
 *   400 with field-level detail is a normal response, not an exceptional one).
 *
 * RESPONSE FIELD CONVENTIONS:
 *   Token envelope fields (access_token, refresh_token, token_type,
 *   expires_in) follow OAuth2 / RFC 6749 snake_case convention — this is
 *   the de-facto standard for token responses and is what the verify-otp
 *   /refresh / google examples in the API spec show.
 *   The nested `user` object uses UserModel.toProfile(), which returns the
 *   camelCase UserProfile shape (fullName, isVerified, etc.) — this matches
 *   every other domain object returned by this backend.
 *
 * COOKIES:
 *   Two httpOnly cookies are set on successful auth:
 *     access_token  — path '/',           maxAge = access token TTL  (15m default)
 *     refresh_token — path '/api/v1/auth', maxAge = refresh token TTL (7d default)
 *   Restricting the refresh cookie's path means the browser only attaches it
 *   to /api/v1/auth/* requests (refresh, logout) — it is never sent to
 *   /api/v1/scores, /api/v1/reports, etc., limiting exposure if those
 *   endpoints were ever vulnerable to a cookie-leaking bug.
 *   Both tokens are ALSO returned in the JSON body so mobile clients
 *   (which do not use cookies) can store and send them via the
 *   Authorization: Bearer header.
 */

import { Request, Response, CookieOptions } from 'express';
import { ZodError } from 'zod';

import { env } from '@/lib/env';
import { jwt } from '@/lib/jwt';
import { UserModel } from '@/models/user.model';
import { authService, AuthContext, AuthServiceError, OtpCooldownError, TokenPair } from '@/services/auth.service';
import {
  RequestOtpSchema,
  VerifyOtpSchema,
  RequestEmailOtpSchema,
  VerifyEmailOtpSchema,
  GoogleAuthSchema,
} from '@/schemas/user.schema';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — RESPONSE HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/** Token type returned in every auth response — standard OAuth2 value. */
const TOKEN_TYPE = 'Bearer';

/**
 * Write a 400 validation error in the standard SafePune envelope, with a
 * per-field `fields` map derived from the ZodError's issues.
 *
 * @example
 * const parsed = RequestOtpSchema.safeParse(req.body);
 * if (!parsed.success) return sendValidationError(req, res, parsed.error);
 */
function sendValidationError(req: Request, res: Response, error: ZodError): void {
  const fields: Record<string, string> = {};

  for (const issue of error.issues) {
    const path = issue.path.length > 0 ? issue.path.join('.') : '(body)';
    fields[path] = issue.message;
  }

  res.status(400).json({
    success: false,
    error: {
      code:          'VALIDATION_ERROR',
      message:       'Request validation failed',
      fields,
      correlationId: req.correlationId,
    },
  });
}

/**
 * Write a 400 error for a single named issue without going through Zod —
 * used for the refresh-token-presence check, which is conditional on
 * cookie vs body and doesn't map cleanly to a single Zod schema.
 */
function sendFieldError(req: Request, res: Response, field: string, message: string): void {
  res.status(400).json({
    success: false,
    error: {
      code:          'VALIDATION_ERROR',
      message:       'Request validation failed',
      fields:        { [field]: message },
      correlationId: req.correlationId,
    },
  });
}

/**
 * Build the AuthContext (IP + User-Agent) passed to every authService call
 * for audit logging and the refresh_tokens.device_info column.
 */
function buildContext(req: Request): AuthContext {
  const userAgent = req.headers['user-agent'];

  return {
    ip:        req.ip,
    userAgent: typeof userAgent === 'string' ? userAgent : undefined,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — COOKIE HELPERS
// ─────────────────────────────────────────────────────────────────────────────

const ACCESS_COOKIE_NAME  = 'access_token';
const REFRESH_COOKIE_NAME = 'refresh_token';

/**
 * Base cookie options shared by both auth cookies.
 *
 * `secure: true` in production requires HTTPS — cookies are silently
 * dropped by browsers over HTTP otherwise, which is the correct behaviour
 * (never transmit auth cookies in plaintext).
 *
 * `sameSite: 'lax'` allows the cookie to be sent on top-level GET navigations
 * (e.g. a deep link from an SMS) while still blocking it on cross-site
 * POST/PUT/DELETE — a reasonable balance for SafePune's same-site web app.
 * State-changing requests should still prefer the Authorization header,
 * which `auth.middleware.ts` checks first.
 */
function baseCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure:   env.NODE_ENV === 'production',
    sameSite: 'lax',
  };
}

/**
 * Set both auth cookies after a successful login/refresh.
 *
 * @param res    Express response
 * @param tokens Freshly issued token pair
 */
function setAuthCookies(res: Response, tokens: TokenPair): void {
  res.cookie(ACCESS_COOKIE_NAME, tokens.accessToken, {
    ...baseCookieOptions(),
    maxAge: tokens.expiresIn * 1000, // ms
    path:   '/',
  });

  res.cookie(REFRESH_COOKIE_NAME, tokens.refreshToken, {
    ...baseCookieOptions(),
    maxAge: jwt.getRefreshTokenExpirySeconds() * 1000, // ms
    path:   '/api/v1/auth', // only sent to refresh/logout
  });
}

/**
 * Token strings for the JSON body. Browsers (any request with an Origin
 * header, i.e. the web app's cross-origin fetch) get the tokens only as
 * httpOnly cookies, so page scripts can never read them. Clients without an
 * Origin (mobile, curl, scripts) still get the OAuth-style fields.
 */
function bodyTokens(req: Request, tokens: TokenPair): { access_token?: string; refresh_token?: string } {
  if (req.headers.origin) return {};
  return { access_token: tokens.accessToken, refresh_token: tokens.refreshToken };
}

/**
 * Clear both auth cookies on logout.
 * `clearCookie` options (path, sameSite, secure) must match the options used
 * when the cookie was set, or the browser will not recognise it as the same
 * cookie and will fail to remove it.
 */
function clearAuthCookies(res: Response): void {
  res.clearCookie(ACCESS_COOKIE_NAME,  { ...baseCookieOptions(), path: '/' });
  res.clearCookie(REFRESH_COOKIE_NAME, { ...baseCookieOptions(), path: '/api/v1/auth' });
}

/**
 * GET /api/v1/auth/login-options — how phone login works on this server, so
 * the login page can show the demo note. Same answer for everybody.
 *
 * `{ phone_otp_mode, demo_otp, demo_phones }`; demo_otp is null and
 * demo_phones empty unless PHONE_OTP_MODE=demo.
 */
export async function loginOptions(_req: Request, res: Response): Promise<void> {
  const { phoneOtpMode, demoOtp, demoPhones } = await authService.getLoginOptions();
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    success: true,
    data: { phone_otp_mode: phoneOtpMode, demo_otp: demoOtp, demo_phones: demoPhones },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — POST /api/v1/auth/request-otp
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Send a 6-digit OTP via SMS to the given phone number.
 *
 * Request body: `{ phone: string }` — validated by RequestOtpSchema
 * (Indian E.164 format: +91 followed by 10 digits starting 6-9).
 *
 * Success (200):
 *   `{ success: true, data: { message, expires_in, retry_after } }`
 *
 * Errors (thrown by authService, handled by global error handler):
 *   429 RATE_LIMITED  — 5 OTP requests/hour already used
 *   503 SMS_FAILED    — SNS delivery failed
 *   403 ACCOUNT_SUSPENDED
 *   403 SMS_NOT_ENABLED — PHONE_OTP_MODE=demo and not a demo number (unknown, admin…)
 *   501 NOT_IMPLEMENTED — PHONE_OTP_MODE=sms
 *
 * @example
 * curl -X POST /api/v1/auth/request-otp -d '{"phone":"+919876543210"}'
 */
export async function requestOtp(req: Request, res: Response): Promise<void> {
  const parsed = RequestOtpSchema.safeParse(req.body);
  if (!parsed.success) {
    sendValidationError(req, res, parsed.error);
    return;
  }

  const { phone } = parsed.data;
  let sent: { expiresIn: number; retryAfter: number };
  try {
    sent = await authService.requestOtp(phone, buildContext(req));
  } catch (err) {
    if (err instanceof OtpCooldownError) res.setHeader('Retry-After', String(err.retryAfter));
    throw err;
  }
  const { expiresIn, retryAfter } = sent;

  res.status(200).json({
    success: true,
    data: {
      message:    'OTP sent',
      expires_in:  expiresIn,
      retry_after: retryAfter,
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — POST /api/v1/auth/verify-otp
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Verify an OTP and establish a session.
 *
 * Request body: `{ phone: string, otp: string }` — validated by VerifyOtpSchema.
 *
 * Success:
 *   200 if the account already existed, 201 if this call created a new account.
 *   `{ success: true, data: {
 *        access_token, refresh_token (omitted for browsers: Origin header set),
 *        token_type: "Bearer", expires_in,
 *        is_new_user, user: UserProfile
 *      } }`
 *
 * Side effects:
 *   - Sets httpOnly `access_token` and `refresh_token` cookies.
 *
 * Errors (thrown by authService):
 *   410 OTP_EXPIRED         — no OTP on file / TTL elapsed
 *   401 INVALID_OTP         — code does not match
 *   429 TOO_MANY_ATTEMPTS   — 5 wrong attempts, phone locked 15 min
 *   403 ACCOUNT_SUSPENDED
 *
 * @example
 * curl -X POST /api/v1/auth/verify-otp -d '{"phone":"+919876543210","otp":"482917"}'
 */
export async function verifyOtp(req: Request, res: Response): Promise<void> {
  const parsed = VerifyOtpSchema.safeParse(req.body);
  if (!parsed.success) {
    sendValidationError(req, res, parsed.error);
    return;
  }

  const { phone, otp } = parsed.data;
  const result = await authService.verifyOtp(phone, otp, buildContext(req));

  setAuthCookies(res, result);

  res.status(result.isNewUser ? 201 : 200).json({
    success: true,
    data: {
      ...bodyTokens(req, result),
      token_type:    TOKEN_TYPE,
      expires_in:    result.expiresIn,
      is_new_user:   result.isNewUser,
      user:          UserModel.toProfile(result.user),
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4b — POST /api/v1/auth/request-email-otp and /verify-email-otp
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Send a 6-digit OTP to an email address (lib/mailer.ts).
 *
 * Request body: `{ email: string }` — EmailSchema trims, lowercases and
 * checks it (400 VALIDATION_ERROR otherwise).
 *
 * Success (200): `{ success: true, data: { message, expires_in, retry_after } }`,
 * the same whether or not the address belongs to an account.
 *
 * Errors: 429 OTP_COOLDOWN (Retry-After header), 429 RATE_LIMITED (5 per
 * address per hour, or the per-IP limiter), 503 EMAIL_FAILED.
 */
export async function requestEmailOtp(req: Request, res: Response): Promise<void> {
  const parsed = RequestEmailOtpSchema.safeParse(req.body);
  if (!parsed.success) {
    sendValidationError(req, res, parsed.error);
    return;
  }

  let sent: { expiresIn: number; retryAfter: number };
  try {
    sent = await authService.requestEmailOtp(parsed.data.email, buildContext(req));
  } catch (err) {
    if (err instanceof OtpCooldownError) res.setHeader('Retry-After', String(err.retryAfter));
    throw err;
  }

  res.status(200).json({
    success: true,
    data: {
      message:     'OTP sent',
      expires_in:  sent.expiresIn,
      retry_after: sent.retryAfter,
    },
  });
}

/**
 * Verify an email OTP and establish a session — the same response, status
 * codes (201 for a new account) and cookies as verify-otp.
 *
 * Errors: 410 OTP_EXPIRED, 401 INVALID_OTP, 429 TOO_MANY_ATTEMPTS,
 * 403 ACCOUNT_SUSPENDED (only after a correct code).
 */
export async function verifyEmailOtp(req: Request, res: Response): Promise<void> {
  const parsed = VerifyEmailOtpSchema.safeParse(req.body);
  if (!parsed.success) {
    sendValidationError(req, res, parsed.error);
    return;
  }

  const { email, otp } = parsed.data;
  const result = await authService.verifyEmailOtp(email, otp, buildContext(req));

  setAuthCookies(res, result);

  res.status(result.isNewUser ? 201 : 200).json({
    success: true,
    data: {
      ...bodyTokens(req, result),
      token_type:  TOKEN_TYPE,
      expires_in:  result.expiresIn,
      is_new_user: result.isNewUser,
      user:        UserModel.toProfile(result.user),
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — POST /api/v1/auth/refresh
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Exchange a refresh token for a new access/refresh token pair (rotation).
 *
 * The refresh token is read from, in order:
 *   1. `refresh_token` cookie (web client — set with path '/api/v1/auth')
 *   2. `refresh_token` field in the JSON body (mobile client)
 *
 * This endpoint deliberately does NOT use RefreshTokenSchema: that schema
 * makes `refresh_token` a required body field, which would force cookie-only
 * web clients to send a dummy body. Presence is instead checked manually
 * across both sources below.
 *
 * Success (200):
 *   `{ success: true, data: { access_token, refresh_token, token_type, expires_in } }`
 *   Both auth cookies are re-set with the newly rotated tokens.
 *
 * Errors:
 *   400 VALIDATION_ERROR  — no refresh token found in cookie or body
 *   401 INVALID_REFRESH   — token invalid/expired/already used (no matching row)
 *   401 TOKEN_REUSE       — token reuse detected; ALL sessions for the user
 *                           were revoked as a precaution (cookies are cleared)
 *   403 ACCOUNT_SUSPENDED
 *
 * @example
 * // Mobile client
 * curl -X POST /api/v1/auth/refresh -d '{"refresh_token":"eyJ..."}'
 *
 * // Web client (cookie sent automatically)
 * fetch('/api/v1/auth/refresh', { method: 'POST', credentials: 'include' })
 */
export async function refresh(req: Request, res: Response): Promise<void> {
  const cookieToken = (req as Request & { cookies?: Record<string, string> }).cookies
    ?.[REFRESH_COOKIE_NAME];

  const bodyToken = typeof req.body?.refresh_token === 'string'
    ? req.body.refresh_token
    : undefined;

  const refreshToken = cookieToken ?? bodyToken;

  if (!refreshToken) {
    sendFieldError(
      req, res, 'refresh_token',
      'refresh_token is required in the request body, or a refresh_token cookie must be present',
    );
    return;
  }

  try {
    const tokens = await authService.refreshAccessToken(refreshToken, buildContext(req));

    setAuthCookies(res, tokens);

    res.status(200).json({
      success: true,
      data: {
        ...bodyTokens(req, tokens),
        token_type:    TOKEN_TYPE,
        expires_in:    tokens.expiresIn,
      },
    });
  } catch (err) {
    // A refresh that failed for good (invalid, expired, reused, suspended)
    // leaves dead cookies behind: clear them, so the browser stops sending a
    // session that can never work again (and middleware.ts stops seeing an
    // access_token cookie). Exception: REFRESH_RACE. A parallel request
    // won the rotation and its response set fresh cookies; clearing here
    // could wipe them if this response arrives last.
    const code = (err as { code?: string }).code;
    if (err instanceof AuthServiceError && code !== 'REFRESH_RACE') {
      clearAuthCookies(res);
    }
    throw err; // Re-throw — global error handler writes the envelope
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — POST /api/v1/auth/logout
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Revoke the current session's refresh token, or all sessions if
 * `all_devices: true` is provided.
 *
 * REQUIRES the `authenticate` middleware — reads `req.user.sub`.
 *
 * Request body: `{ all_devices?: boolean }` — validated manually rather than
 * via LogoutSchema.strict(), because this handler also needs to read an
 * optional `refresh_token` field from the body (for mobile clients without
 * cookies), which LogoutSchema's `.strict()` would reject as an unknown key.
 *
 * The refresh token to revoke is read from, in order:
 *   1. `refresh_token` cookie
 *   2. `refresh_token` field in the JSON body
 *   3. (none) — if `all_devices` is true, this doesn't matter; if false and
 *      no token is found, logout is a no-op (the access token will simply
 *      expire on its own within 15 minutes).
 *
 * Success (200):
 *   `{ success: true, data: { message: "Logged out successfully" } }`
 *   Both auth cookies are cleared.
 *
 * @example
 * fetch('/api/v1/auth/logout', {
 *   method: 'POST',
 *   headers: { Authorization: `Bearer ${accessToken}` },
 *   body: JSON.stringify({ all_devices: false }),
 * });
 */
export async function logout(req: Request, res: Response): Promise<void> {
  // req.user is guaranteed by the `authenticate` middleware on this route.
  const userId = req.user!.sub;

  const allDevices = req.body?.all_devices === true;

  const cookieToken = (req as Request & { cookies?: Record<string, string> }).cookies
    ?.[REFRESH_COOKIE_NAME];

  const bodyToken = typeof req.body?.refresh_token === 'string'
    ? req.body.refresh_token
    : undefined;

  const refreshToken = cookieToken ?? bodyToken ?? null;

  await authService.logout(userId, refreshToken, allDevices, req.user);

  clearAuthCookies(res);

  res.status(200).json({
    success: true,
    data: { message: 'Logged out successfully' },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — POST /api/v1/auth/google
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Log in via Google ID token, for users who already have a SafePune account
 * linked to their Google email (see authService.verifyGoogleToken for why
 * this cannot create new accounts).
 *
 * Request body: `{ id_token: string }` — validated by GoogleAuthSchema.
 *
 * Success (200):
 *   `{ success: true, data: {
 *        access_token, refresh_token, token_type, expires_in,
 *        is_new_user: false, user: UserProfile
 *      } }`
 *
 * Errors:
 *   401 INVALID_GOOGLE_TOKEN — Google rejected the token, or issuer/email
 *                              verification failed
 *   404 GOOGLE_NOT_LINKED    — no SafePune account has this email linked;
 *                              the client should prompt the user to register
 *                              via phone OTP instead
 *   403 ACCOUNT_SUSPENDED
 *
 * @example
 * curl -X POST /api/v1/auth/google -d '{"id_token":"eyJ..."}'
 */
export async function googleAuth(req: Request, res: Response): Promise<void> {
  const parsed = GoogleAuthSchema.safeParse(req.body);
  if (!parsed.success) {
    sendValidationError(req, res, parsed.error);
    return;
  }

  const { id_token } = parsed.data;
  const result = await authService.verifyGoogleToken(id_token, buildContext(req));

  setAuthCookies(res, result);

  res.status(200).json({
    success: true,
    data: {
      ...bodyTokens(req, result),
      token_type:    TOKEN_TYPE,
      expires_in:    result.expiresIn,
      is_new_user:   result.isNewUser,
      user:          UserModel.toProfile(result.user),
    },
  });
}