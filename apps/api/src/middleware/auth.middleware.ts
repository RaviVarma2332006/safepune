/**
 * SafePune — Authentication Middleware
 * =======================================
 * LOCATION: apps/api/src/middleware/auth.middleware.ts
 *
 * Express middleware that verifies the JWT access token on incoming requests
 * and attaches the decoded payload to `req.user`.
 *
 * TOKEN SOURCES (checked in order):
 *   1. Authorization: Bearer <token>   — used by mobile clients and API consumers
 *   2. access_token httpOnly cookie    — used by the Next.js web frontend
 *      (requires the `cookie-parser` middleware to be registered in app.ts;
 *      degrades gracefully to header-only if it is not)
 *
 * EXPORTS:
 *   authenticate          — REQUIRES a valid access token; 401 if missing/invalid
 *   optionalAuthenticate  — attaches req.user if a valid token is present,
 *                           otherwise continues as an anonymous request
 *   requireRole(role)     — factory; REQUIRES authenticate to have run first,
 *                           then checks the user's role meets a minimum level
 *
 * USAGE IN A ROUTE FILE:
 *   import { authenticate, requireRole } from '@/middleware/auth.middleware';
 *   import { UserRole } from '@/types/user.types';
 *
 *   // Any authenticated user
 *   router.get('/me', authenticate, getProfile);
 *
 *   // Anonymous OR authenticated (e.g. incident reports)
 *   router.post('/reports', optionalAuthenticate, createReport);
 *
 *   // Authenticated AND at least 'moderator' role
 *   router.patch('/reports/:id', authenticate, requireRole(UserRole.Moderator), moderateReport);
 */

import { Request, Response, NextFunction } from 'express';
import { jwt, AuthTokenError } from '@/lib/jwt';
import { JwtPayload, UserRole } from '@/types/user.types';
import { UserModel } from '@/models/user.model';
import { authLogger } from '@/lib/logger';
import { isAccessTokenRevoked } from '@/lib/token-denylist';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — TYPE AUGMENTATION
// Adds `user` and `correlationId` to Express's Request type so every
// controller and middleware downstream gets type-safe access to
// `req.user.sub`, `req.user.role`, etc. without casting.
// ─────────────────────────────────────────────────────────────────────────────

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /**
       * Decoded JWT payload for the authenticated user.
       * Present after `authenticate` or `optionalAuthenticate` (when a
       * valid token was provided) has run. Absent for anonymous requests
       * that passed through `optionalAuthenticate` without a token.
       */
      user?: JwtPayload;

      /**
       * UUID set by correlation.middleware.ts. Present on every request.
       * Declared here as optional to avoid forcing every middleware to
       * import a separate augmentation file.
       */
      correlationId?: string;
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — TOKEN EXTRACTION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Extract the bearer token from a request.
 *
 * Checks, in order:
 *   1. `Authorization: Bearer <token>` header
 *   2. `access_token` cookie (if cookie-parser has populated req.cookies)
 *
 * @param req Express request
 * @returns   The raw token string, or null if none was found
 */
function extractToken(req: Request): string | null {
  const authHeader = req.headers.authorization;

  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    if (token) return token;
  }

  // Fallback to httpOnly cookie set by the Next.js auth callback route.
  // `req.cookies` is undefined if cookie-parser is not registered in app.ts —
  // the optional chaining below makes that a safe no-op rather than a crash.
  const cookieToken = (req as Request & { cookies?: Record<string, string> }).cookies
    ?.access_token;

  return cookieToken ?? null;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — RESPONSE HELPER
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Write a standard SafePune error envelope and end the response.
 * Used for all authentication failures so the shape matches every other
 * error response in the API (see error.middleware.ts).
 */
function sendAuthError(req: Request, res: Response, err: AuthTokenError): void {
  authLogger.warn(
    { code: err.code, path: req.path, method: req.method },
    'Authentication failed',
  );

  res.status(err.status).json({
    success: false,
    error: {
      code:          err.code,
      message:       err.message,
      correlationId: req.correlationId,
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — MIDDLEWARE: authenticate
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Require a valid access token on this request.
 *
 * On success: `req.user` is set to the decoded JwtPayload and `next()` is called.
 * On failure: responds 401 with a SafePune error envelope and does NOT call next().
 *
 * Possible error codes (see jwt.ts for definitions):
 *   MISSING_TOKEN        — no Authorization header or access_token cookie
 *   TOKEN_EXPIRED        — token's exp claim is in the past
 *   INVALID_TOKEN        — bad signature, malformed, or wrong issuer/audience
 *   TOKEN_TYPE_MISMATCH  — a refresh token was used where an access token is required
 *
 * @example
 * router.get('/api/v1/users/me', authenticate, async (req, res) => {
 *   const userId = req.user!.sub; // guaranteed present
 * });
 */
export async function authenticate(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = extractToken(req);

  if (!token) {
    sendAuthError(req, res, new (class extends AuthTokenError {
      constructor() { super('No authentication token was provided', 'MISSING_TOKEN'); }
    })());
    return;
  }

  let payload: JwtPayload;
  try {
    payload = jwt.verifyAccessToken(token);
  } catch (err) {
    if (err instanceof AuthTokenError) {
      sendAuthError(req, res, err);
      return;
    }
    // Unexpected error shape — let the global error handler deal with it
    next(err);
    return;
  }

  // Logged out (this device or all devices) → the token is dead before its exp.
  if (await isAccessTokenRevoked(payload)) {
    sendAuthError(req, res, new (class extends AuthTokenError {
      constructor() { super('This session has been logged out', 'TOKEN_REVOKED'); }
    })());
    return;
  }

  req.user = payload;
  next();
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — MIDDLEWARE: optionalAuthenticate
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Attach `req.user` if a valid access token is present, but do not reject
 * the request if it is missing or invalid.
 *
 * Used for endpoints that behave differently for authenticated vs anonymous
 * users without requiring authentication — e.g. POST /api/v1/reports accepts
 * anonymous submissions (with reCAPTCHA) but attributes the report to the
 * user if they happen to be logged in.
 *
 * A token that IS present but invalid/expired is silently ignored — the
 * request proceeds as anonymous. This is intentional: an expired access
 * token on an optional-auth endpoint should not block the request, since
 * the endpoint works fine without authentication.
 *
 * @example
 * router.post('/api/v1/reports', optionalAuthenticate, createReport);
 *
 * // In the controller:
 * const reporterUserId = req.user?.sub ?? null;
 */
export async function optionalAuthenticate(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const token = extractToken(req);

  if (!token) {
    next();
    return;
  }

  try {
    const payload = jwt.verifyAccessToken(token);
    // A logged-out token is ignored like any other invalid one.
    if (!(await isAccessTokenRevoked(payload))) req.user = payload;
  } catch (err) {
    if (err instanceof AuthTokenError) {
      // Log at debug level — this is an expected condition on optional-auth
      // routes (e.g. a stale token on a public page) and not actionable.
      authLogger.debug(
        { code: err.code, path: req.path },
        'Optional authentication: ignoring invalid token',
      );
    } else {
      // Re-throw genuinely unexpected errors
      next(err);
      return;
    }
  }

  next();
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — MIDDLEWARE FACTORY: requireRole
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Create a middleware that enforces a minimum RBAC role.
 *
 * MUST be used AFTER `authenticate` — it reads `req.user.role`, which is
 * only set once a token has been verified. If `authenticate` did not run,
 * this middleware treats the request as unauthenticated and returns 401
 * (fail closed) rather than throwing a confusing TypeError.
 *
 * Role comparison uses UserModel.hasRole(), which checks the role hierarchy
 * defined in user.model.ts:
 *   user → verifier → ngo_partner → city_admin → moderator → super_admin
 *
 * @param minimumRole The lowest role permitted to access this route
 * @returns           Express middleware
 *
 * @example
 * import { authenticate, requireRole } from '@/middleware/auth.middleware';
 * import { UserRole } from '@/types/user.types';
 *
 * // Only moderator and super_admin can moderate reports
 * router.patch(
 *   '/api/v1/reports/:id',
 *   authenticate,
 *   requireRole(UserRole.Moderator),
 *   moderateReportController
 * );
 */
export function requireRole(minimumRole: UserRole) {
  return function roleCheckMiddleware(req: Request, res: Response, next: NextFunction): void {
    if (!req.user) {
      // authenticate() was not run, or somehow failed to attach req.user.
      // Fail closed: treat as unauthenticated rather than allowing through.
      res.status(401).json({
        success: false,
        error: {
          code:          'UNAUTHORIZED',
          message:       'Authentication required',
          correlationId: req.correlationId,
        },
      });
      return;
    }

    if (!UserModel.hasRole(req.user.role, minimumRole)) {
      authLogger.warn(
        {
          userId:      req.user.sub,
          userRole:    req.user.role,
          requiredRole: minimumRole,
          path:        req.path,
        },
        'Authorization failed — insufficient role',
      );

      res.status(403).json({
        success: false,
        error: {
          code:          'FORBIDDEN',
          message:       `This action requires the '${minimumRole}' role or higher`,
          correlationId: req.correlationId,
        },
      });
      return;
    }

    next();
  };
}