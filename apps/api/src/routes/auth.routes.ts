/**
 * SafePune — Authentication Router
 * ===================================
 * LOCATION: apps/api/src/routes/auth.routes.ts
 *
 * Mounts all /api/v1/auth/* endpoints. Mount in app.ts:
 *
 *   import authRoutes from '@/routes/auth.routes';
 *   app.use('/api/v1/auth', authRoutes);
 *
 * RATE LIMITING — two layers:
 *   1. IP-based (this file, express-rate-limit + in-memory store): a coarse
 *      first line of defence against a single IP hammering any auth endpoint.
 *   2. Phone-based (authService, Redis): the precise control — max 5 OTP
 *      sends per PHONE NUMBER per hour, which is what actually prevents SMS
 *      toll fraud (an attacker rotating IPs but targeting one victim phone).
 *   Neither layer alone is sufficient: IP limiting alone fails behind NAT/
 *   mobile carriers where many users share an IP; phone limiting alone
 *   doesn't stop a single attacker probing thousands of phone numbers from
 *   one IP. Both are needed.
 *
 *   NOTE: express-rate-limit's default store is in-memory, which means
 *   limits reset on restart and are NOT shared across multiple API
 *   instances. For multi-instance production deployments, replace the
 *   default store with `rate-limit-redis` pointed at the same Redis
 *   instance used by lib/redis.ts. The phone-based limit in authService
 *   already uses Redis and is correct in a multi-instance setup regardless.
 *
 * ASYNC ERRORS:
 *   `express-async-errors` is imported once, globally, in app.ts. Every
 *   async controller in this router can therefore `throw` directly —
 *   no try/catch or wrapper function is needed here.
 */

import express, { Request, Response, NextFunction } from 'express';
import rateLimit from 'express-rate-limit';

import { authenticate } from '@/middleware/auth.middleware';
import {
  loginOptions,
  requestOtp,
  verifyOtp,
  requestEmailOtp,
  verifyEmailOtp,
  refresh,
  logout,
  googleAuth,
} from '@/controllers/auth.controller';

const router = express.Router();

// ─────────────────────────────────────────────────────────────────────────────
// RATE LIMITERS
// All limiters write the standard SafePune error envelope on 429 so the
// client receives the same shape it would from any other error.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Shared 429 handler — writes the SafePune envelope instead of
 * express-rate-limit's plain-text default.
 */
function rateLimitHandler(message: string) {
  return (req: Request, res: Response, _next: NextFunction): void => {
    res.status(429).json({
      success: false,
      error: {
        code:          'RATE_LIMITED',
        message,
        correlationId: req.correlationId,
      },
    });
  };
}

/**
 * POST /request-otp — 10 requests per IP per hour.
 *
 * Deliberately looser than the 5/hour PER-PHONE limit enforced in
 * authService: this layer exists to catch an IP cycling through many
 * different phone numbers, not to be the primary OTP-frequency control.
 */
const requestOtpLimiter = rateLimit({
  windowMs:        60 * 60 * 1000, // 1 hour
  max:             10,
  standardHeaders: true,
  legacyHeaders:   false,
  handler:         rateLimitHandler('Too many OTP requests from this network. Try again later.'),
});

/**
 * POST /verify-otp — 20 requests per IP per 15 minutes.
 *
 * Higher than request-otp because a single legitimate login involves one
 * request-otp call but potentially several verify-otp calls (typos).
 * The per-phone lockout in authService (5 wrong attempts → 15 min lock)
 * is the meaningful brute-force control; this just bounds total IP traffic.
 */
const verifyOtpLimiter = rateLimit({
  windowMs:        15 * 60 * 1000, // 15 minutes
  max:             20,
  standardHeaders: true,
  legacyHeaders:   false,
  handler:         rateLimitHandler('Too many verification attempts from this network. Try again later.'),
});

/**
 * POST /request-email-otp and /verify-email-otp — the same per-IP limits as
 * the phone endpoints, counted separately. The per-ADDRESS limits (5 sends
 * per hour, 5 wrong codes → 15 min lock) are in authService.
 */
const requestEmailOtpLimiter = rateLimit({
  windowMs:        60 * 60 * 1000, // 1 hour
  max:             10,
  standardHeaders: true,
  legacyHeaders:   false,
  handler:         rateLimitHandler('Too many code requests from this network. Try again later.'),
});

const verifyEmailOtpLimiter = rateLimit({
  windowMs:        15 * 60 * 1000, // 15 minutes
  max:             20,
  standardHeaders: true,
  legacyHeaders:   false,
  handler:         rateLimitHandler('Too many verification attempts from this network. Try again later.'),
});

/**
 * POST /refresh — 60 requests per IP per 15 minutes.
 *
 * Generous: every authenticated user's client calls this roughly every
 * 15 minutes (access token lifetime) for as long as they're active, and
 * many users can share an IP (offices, campuses, mobile NAT).
 */
const refreshLimiter = rateLimit({
  windowMs:        15 * 60 * 1000,
  max:             60,
  standardHeaders: true,
  legacyHeaders:   false,
  handler:         rateLimitHandler('Too many token refresh requests from this network. Try again later.'),
});

/**
 * POST /logout — 30 requests per IP per 15 minutes.
 * Logout is rarely automated/abused, but a limit is cheap insurance.
 */
const logoutLimiter = rateLimit({
  windowMs:        15 * 60 * 1000,
  max:             30,
  standardHeaders: true,
  legacyHeaders:   false,
  handler:         rateLimitHandler('Too many logout requests from this network. Try again later.'),
});

/**
 * POST /google — 20 requests per IP per 15 minutes.
 * Matches verify-otp's limit since both are login endpoints.
 */
const googleLimiter = rateLimit({
  windowMs:        15 * 60 * 1000,
  max:             20,
  standardHeaders: true,
  legacyHeaders:   false,
  handler:         rateLimitHandler('Too many Google sign-in attempts from this network. Try again later.'),
});

// ─────────────────────────────────────────────────────────────────────────────
// ROUTES
// ─────────────────────────────────────────────────────────────────────────────

/**
 * GET /api/v1/auth/login-options
 * Public, static. How phone login works here (console, demo or sms).
 */
router.get('/login-options', loginOptions);

/**
 * POST /api/v1/auth/request-otp
 * Public. Body: { phone }
 * Sends a 6-digit OTP via SMS. See auth.controller.ts#requestOtp.
 */
router.post('/request-otp', requestOtpLimiter, requestOtp);

/**
 * POST /api/v1/auth/verify-otp
 * Public. Body: { phone, otp }
 * Verifies the OTP, creates the account if new, issues tokens + sets cookies.
 * See auth.controller.ts#verifyOtp.
 */
router.post('/verify-otp', verifyOtpLimiter, verifyOtp);

/**
 * POST /api/v1/auth/request-email-otp
 * Public. Body: { email }
 * Sends a 6-digit OTP by email. Same answer whether or not an account exists.
 */
router.post('/request-email-otp', requestEmailOtpLimiter, requestEmailOtp);

/**
 * POST /api/v1/auth/verify-email-otp
 * Public. Body: { email, otp }
 * Verifies the code, creates an email-only account if new, issues tokens + cookies.
 */
router.post('/verify-email-otp', verifyEmailOtpLimiter, verifyEmailOtp);

/**
 * POST /api/v1/auth/refresh
 * Public (requires a valid refresh token via cookie or body).
 * Rotates the refresh token; detects and responds to reuse attacks.
 * See auth.controller.ts#refresh.
 */
router.post('/refresh', refreshLimiter, refresh);

/**
 * POST /api/v1/auth/logout
 * Requires a valid access token (Authorization header or access_token cookie).
 * Body: { all_devices?: boolean }
 * See auth.controller.ts#logout.
 */
router.post('/logout', logoutLimiter, authenticate, logout);

/**
 * POST /api/v1/auth/google
 * Public. Body: { id_token }
 * Secondary login for accounts already linked to a Google email.
 * See auth.controller.ts#googleAuth.
 */
router.post('/google', googleLimiter, googleAuth);

export default router;