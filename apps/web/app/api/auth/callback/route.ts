/**
 * SafePune — Auth Callback API Route
 * =====================================
 * FILE: apps/web/app/api/auth/callback/route.ts
 *
 * WHAT THIS DOES:
 *   Receives the JWT token pair from the Express backend (after OTP or
 *   Google verification) and stores them as httpOnly Secure cookies on the
 *   Next.js domain. This is the ONLY way to set httpOnly cookies from
 *   Next.js — you cannot do it from client-side JavaScript or Axios.
 *
 * WHY THIS EXISTS:
 *   The Express API lives at api.safepune.in (different origin). If the
 *   API set the cookies directly, they would belong to api.safepune.in,
 *   not safepune.in, and the browser would not send them with requests
 *   to the Next.js frontend or its own API routes.
 *   This route acts as a same-origin proxy: the client calls THIS route
 *   (same origin as the Next.js app), which receives the tokens in the
 *   JSON body and sets them as cookies on safepune.in.
 *
 * CALLED BY:
 *   - apps/web/app/login/page.tsx after POST /api/v1/auth/verify-otp
 *   - apps/web/app/login/page.tsx after POST /api/v1/auth/google
 *
 * USAGE FROM THE CLIENT:
 *   const result = await apiPost('/auth/verify-otp', { phone, otp });
 *   await fetch('/api/auth/callback', {
 *     method: 'POST',
 *     headers: { 'Content-Type': 'application/json' },
 *     body: JSON.stringify({
 *       access_token:  result.access_token,
 *       refresh_token: result.refresh_token,
 *       expires_in:    result.expires_in,
 *     }),
 *   });
 *
 * NOTE:
 *   The login page (app/login/page.tsx) already calls authStore.setSession()
 *   with the user object directly from the API response — this route only
 *   handles the COOKIE side of auth. The Zustand store is the client-side
 *   session state; the cookies are the server-side session signal.
 */

import { NextRequest, NextResponse } from 'next/server';

// ─────────────────────────────────────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

const IS_PRODUCTION  = process.env.NODE_ENV === 'production';

/** Access token cookie name — must match what auth.middleware.ts reads */
const ACCESS_COOKIE  = 'access_token';

/** Refresh token cookie name — path-scoped to auth routes */
const REFRESH_COOKIE = 'refresh_token';

/** Default access token lifetime if expires_in is not provided (15 minutes) */
const DEFAULT_ACCESS_TTL_S = 15 * 60;

/** Refresh token lifetime (7 days) */
const REFRESH_TTL_S = 7 * 24 * 60 * 60;

// ─────────────────────────────────────────────────────────────────────────────
// TYPES
// ─────────────────────────────────────────────────────────────────────────────

interface CallbackBody {
  access_token:  string;
  refresh_token: string;
  /** Seconds until access token expires — from the API response */
  expires_in?:   number;
}

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/auth/callback
// ─────────────────────────────────────────────────────────────────────────────

export async function POST(request: NextRequest): Promise<NextResponse> {
  // ── Parse body ────────────────────────────────────────────────────────────
  let body: CallbackBody;

  try {
    body = await request.json() as CallbackBody;
  } catch {
    return NextResponse.json(
      { success: false, error: { code: 'INVALID_BODY', message: 'Request body must be valid JSON' } },
      { status: 400 },
    );
  }

  const { access_token, refresh_token, expires_in } = body;

  // ── Validate required fields ──────────────────────────────────────────────
  if (!access_token || typeof access_token !== 'string' || access_token.length < 20) {
    return NextResponse.json(
      { success: false, error: { code: 'MISSING_ACCESS_TOKEN', message: 'access_token is required' } },
      { status: 422 },
    );
  }

  if (!refresh_token || typeof refresh_token !== 'string' || refresh_token.length < 20) {
    return NextResponse.json(
      { success: false, error: { code: 'MISSING_REFRESH_TOKEN', message: 'refresh_token is required' } },
      { status: 422 },
    );
  }

  // ── Build response with cookies ───────────────────────────────────────────
  const response = NextResponse.json(
    { success: true, data: { message: 'Session established' } },
    { status: 200 },
  );

  const accessTtl = expires_in ?? DEFAULT_ACCESS_TTL_S;

  /**
   * access_token cookie:
   *   - httpOnly:  JS cannot read this — prevents XSS token theft
   *   - secure:    Only sent over HTTPS in production
   *   - sameSite:  'lax' — sent on top-level navigations, blocked on
   *                cross-site POST (CSRF protection for state-changing requests)
   *   - path: '/' — sent with every request to this domain
   *   - maxAge:    Matches the JWT expiry (default 15 minutes)
   */
  response.cookies.set(ACCESS_COOKIE, access_token, {
    httpOnly: true,
    secure:   IS_PRODUCTION,
    sameSite: 'lax',
    path:     '/',
    maxAge:   accessTtl,
  });

  /**
   * refresh_token cookie:
   *   - path: '/api/auth' — ONLY sent to the auth routes (refresh, logout,
   *                         this callback). Never exposed to map, score, or
   *                         SOS API calls, reducing the attack surface.
   *   - maxAge: 7 days — must match the refresh JWT expiry in auth.service.ts
   */
  response.cookies.set(REFRESH_COOKIE, refresh_token, {
    httpOnly: true,
    secure:   IS_PRODUCTION,
    sameSite: 'lax',
    path:     '/api/auth',
    maxAge:   REFRESH_TTL_S,
  });

  return response;
}

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/auth/callback — health check / method guard
// ─────────────────────────────────────────────────────────────────────────────

export async function GET(): Promise<NextResponse> {
  return NextResponse.json(
    { success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST' } },
    { status: 405 },
  );
}