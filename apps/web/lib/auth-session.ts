/**
 * SafePune — browser-side session helpers (no React, no store imports)
 * =====================================================================
 * Used by lib/api-client.ts to decide (a) whether a 401 is worth a refresh
 * attempt and (b) whether a dead session should navigate to /login.
 *
 * SESSION MARKER (`sp_session=1`)
 *   Both auth cookies are httpOnly, so JavaScript cannot see whether a
 *   refresh_token cookie exists, and the refresh cookie (Path=/api/v1/auth)
 *   is never sent to Next.js pages either. So the client keeps a non-secret
 *   marker cookie: `sp_session=1; Path=/; SameSite=Lax; Max-Age=7 days`
 *   (+ Secure on https). It is set whenever the API issues tokens
 *   (verify-otp, google, refresh) and cleared on logout or a failed refresh.
 *   - api-client: no marker → a 401 means "logged out"; no refresh is sent.
 *   - middleware.ts: access_token cookie OR marker → "has a session".
 *   The marker holds no token and grants nothing: a stale one only lets a
 *   protected page load, where the API call + refresh decide for real and
 *   clear it.
 */

import {
  SESSION_MARKER_COOKIE,
  SESSION_MARKER_MAX_AGE_S,
  isProtectedPath,
} from '@/lib/access';

export { safeReturnTo } from '@/lib/access';

/** The localStorage hint used before the marker cookie; still honoured, then migrated. */
const LEGACY_HINT_KEY = 'safepune-session-hint';

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // storage blocked by privacy settings
  }
}

function writeMarker(value: string, maxAge: number): void {
  if (typeof document === 'undefined') return;
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${SESSION_MARKER_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; SameSite=Lax${secure}`;
}

export function markSessionActive(): void {
  writeMarker('1', SESSION_MARKER_MAX_AGE_S);
  storage()?.removeItem(LEGACY_HINT_KEY);
}

export function clearSessionHint(): void {
  writeMarker('', 0);
  storage()?.removeItem(LEGACY_HINT_KEY);
}

export function hasSessionHint(): boolean {
  if (typeof document === 'undefined') return false;
  const marker = document.cookie
    .split(';')
    .some((c) => c.trim() === `${SESSION_MARKER_COOKIE}=1`);
  return marker || storage()?.getItem(LEGACY_HINT_KEY) === '1';
}

/**
 * Pages that never force a login redirect: a failed refresh there just
 * leaves the user logged out on the page they are on. Protected pages are
 * /sos and /profile (every (auth) page when NEXT_PUBLIC_REQUIRE_AUTH=true).
 */
export function isPublicPath(pathname: string): boolean {
  return !isProtectedPath(pathname);
}
