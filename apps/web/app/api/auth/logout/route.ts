/**
 * SafePune — Auth Logout API Route
 * ===================================
 * FILE: apps/web/app/api/auth/logout/route.ts
 *
 * WHAT THIS DOES:
 *   1. Reads the refresh token from the httpOnly cookie
 *   2. Forwards it to the Express backend POST /api/v1/auth/logout so the
 *      server-side refresh_tokens row is revoked in the database
 *   3. Clears BOTH httpOnly cookies (access_token, refresh_token) on the
 *      Next.js domain by setting them with maxAge=0
 *
 * WHY THIS EXISTS:
 *   httpOnly cookies cannot be deleted from client-side JavaScript.
 *   The browser will only clear them when a same-origin server response
 *   includes a Set-Cookie header with the same name and maxAge=0 (or
 *   an expiry date in the past). This route is that server response.
 *
 * CALLED BY:
 *   - apps/web/stores/auth-store.ts — logout() action
 *   - apps/web/lib/api-client.ts — handleSessionExpired() on 401 + refresh fail
 *
 * USAGE FROM THE CLIENT:
 *   await fetch('/api/auth/logout', {
 *     method:      'POST',
 *     credentials: 'include',   // sends the httpOnly cookies
 *   });
 *   // After this call, both cookies are gone from the browser.
 *   // The refresh token row in the DB is also revoked.
 *
 * ERROR HANDLING:
 *   If the backend logout call fails (network error, already logged out),
 *   this route STILL clears the cookies. A failed backend revocation is
 *   a minor security degradation (the refresh token may technically still
 *   be valid for its remaining TTL) but is much better than trapping the
 *   user in a logged-in state with no way to log out.
 */

import { NextRequest, NextResponse } from 'next/server';

// ─────────────────────────────────────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

const IS_PRODUCTION  = process.env.NODE_ENV === 'production';
const API_URL        = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:5000/api';
const ACCESS_COOKIE  = 'access_token';
const REFRESH_COOKIE = 'refresh_token';

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Build a NextResponse that clears both auth cookies.
 * Called regardless of whether the backend revocation succeeded.
 */
function buildClearedCookieResponse(body: object, status: number): NextResponse {
  const response = NextResponse.json(body, { status });

  // Clear access_token (path '/')
  response.cookies.set(ACCESS_COOKIE, '', {
    httpOnly: true,
    secure:   IS_PRODUCTION,
    sameSite: 'lax',
    path:     '/',
    maxAge:   0,      // Instructs the browser to delete the cookie immediately
  });

  // Clear refresh_token (path '/api/auth' — must match the path it was set with)
  response.cookies.set(REFRESH_COOKIE, '', {
    httpOnly: true,
    secure:   IS_PRODUCTION,
    sameSite: 'lax',
    path:     '/api/auth',
    maxAge:   0,
  });

  return response;
}

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/auth/logout
// ─────────────────────────────────────────────────────────────────────────────

export async function POST(request: NextRequest): Promise<NextResponse> {
  // ── Read the refresh token from the httpOnly cookie ───────────────────────
  const refreshToken = request.cookies.get(REFRESH_COOKIE)?.value;
  const accessToken  = request.cookies.get(ACCESS_COOKIE)?.value;

  // ── Parse optional body (all_devices flag) ────────────────────────────────
  let allDevices = false;
  try {
    const body = await request.json().catch(() => ({}));
    if (typeof body?.all_devices === 'boolean') allDevices = body.all_devices;
  } catch {
    // Body is optional — ignore parse errors
  }

  // ── Forward logout to the Express backend ─────────────────────────────────
  // This revokes the refresh token row in the database.
  // If this call fails, we still clear the cookies (fail open for UX).
  let backendSuccess = false;

  try {
    const backendResponse = await fetch(`${API_URL}/v1/auth/logout`, {
      method:  'POST',
      headers: {
        'Content-Type':  'application/json',
        // Forward the access token so the backend can identify the user
        // (auth.middleware.ts checks the Authorization header first, then cookie)
        ...(accessToken
          ? { Authorization: `Bearer ${accessToken}` }
          : {}),
        // Forward the correlation ID from the incoming request if present
        ...(request.headers.get('x-correlation-id')
          ? { 'X-Correlation-ID': request.headers.get('x-correlation-id')! }
          : {}),
      },
      body: JSON.stringify({
        refresh_token: refreshToken ?? null,
        all_devices:   allDevices,
      }),
      // Tight timeout — if the backend is slow, don't block the user from logging out
      signal: AbortSignal.timeout(5000),
    });

    backendSuccess = backendResponse.ok;
  } catch (err) {
    // Network error or timeout — log and continue
    console.warn(
      '[/api/auth/logout] Backend logout call failed (cookies will still be cleared):',
      (err as Error).message,
    );
  }

  // ── Clear cookies and respond ─────────────────────────────────────────────
  // Cookies are ALWAYS cleared, regardless of backend success.
  return buildClearedCookieResponse(
    {
      success: true,
      data: {
        message:        'Logged out successfully',
        backendRevoked: backendSuccess,
      },
    },
    200,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/auth/logout — method guard
// ─────────────────────────────────────────────────────────────────────────────

export async function GET(): Promise<NextResponse> {
  return NextResponse.json(
    { success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST to log out' } },
    { status: 405 },
  );
}