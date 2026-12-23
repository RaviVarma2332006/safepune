/**
 * SafePune — page access middleware (Edge runtime)
 * =================================================
 * No JWT verification here: the API is the authority. The middleware only
 * looks for a *session signal* so it can skip a pointless page load:
 *
 *   has session = `access_token` cookie (API, httpOnly, Path=/, 15 min; on
 *                 localhost it reaches Next because cookies are host-scoped)
 *              OR `sp_session=1` (marker the client sets whenever the API
 *                 issues tokens; needed because refresh_token has
 *                 Path=/api/v1/auth and never reaches Next pages, so after
 *                 15 min the access cookie alone would read as "logged out")
 *
 *   protected page (lib/access.ts) + no signal → /login?returnTo=<path+query>
 *   /login + signal → returnTo (sanitised) or /dashboard,
 *     unless ?expired=1: the client sets it when it found the session dead,
 *     so a stale signal can never bounce /login back (no redirect loop).
 *
 * A stale marker is harmless: the protected page loads, its API call gets
 * 401, the refresh fails, the client clears the marker and goes to
 * /login?…&expired=1.
 */

import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

import {
  ACCESS_COOKIE,
  EXPIRED_PARAM,
  SESSION_MARKER_COOKIE,
  isProtectedPath,
  loginUrl,
  safeReturnTo,
} from '@/lib/access';

export function middleware(request: NextRequest) {
  const { pathname, search, searchParams } = request.nextUrl;
  const hasSession =
    Boolean(request.cookies.get(ACCESS_COOKIE)?.value) ||
    request.cookies.get(SESSION_MARKER_COOKIE)?.value === '1';

  if (pathname === '/login') {
    if (hasSession && searchParams.get(EXPIRED_PARAM) !== '1') {
      return NextResponse.redirect(new URL(safeReturnTo(searchParams.get('returnTo')), request.url));
    }
    return NextResponse.next();
  }

  if (!hasSession && isProtectedPath(pathname)) {
    return NextResponse.redirect(new URL(loginUrl(pathname + search), request.url));
  }

  return NextResponse.next();
}

export const config = {
  // Pages only: never /api/*, Next internals, the service worker, the
  // manifest, icons or any file with an extension (static assets).
  matcher: [
    '/((?!api/|_next/|sw\\.js|manifest\\.json|icons/|favicon\\.ico|.*\\.[a-zA-Z0-9]+$).*)',
  ],
};
