/**
 * SafePune — browser-side session helpers (no React, no store imports)
 * =====================================================================
 * Used by lib/api-client.ts to decide (a) whether a 401 is worth a refresh
 * attempt and (b) whether a dead session should navigate to /login.
 *
 * SESSION HINT
 *   Both auth cookies are httpOnly, so JavaScript cannot see whether a
 *   refresh_token cookie exists. Instead the client keeps a non-secret hint
 *   in localStorage: set when the API issues tokens (verify-otp, google,
 *   refresh), cleared on logout or when a refresh fails. No hint → a 401
 *   simply means "logged out" and no refresh request is sent. The hint holds
 *   no token and grants nothing; the cookie is still what the API checks.
 *   localStorage (not sessionStorage) so a new tab can still refresh.
 */

const SESSION_HINT_KEY = 'safepune-session-hint';

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // storage blocked by privacy settings
  }
}

export function markSessionActive(): void {
  storage()?.setItem(SESSION_HINT_KEY, '1');
}

export function clearSessionHint(): void {
  storage()?.removeItem(SESSION_HINT_KEY);
}

export function hasSessionHint(): boolean {
  return storage()?.getItem(SESSION_HINT_KEY) === '1';
}

/**
 * Pages that never force a login redirect. A failed refresh on these just
 * leaves the user logged out on the page they are on.
 *
 * '/' and '/login' are always public. While NEXT_PUBLIC_REQUIRE_AUTH is not
 * 'true' (the demo default), the read-only map pages are public too;
 * /sos and /report always need a session.
 */
const ALWAYS_PUBLIC = ['/', '/login'];
const PUBLIC_WHEN_AUTH_OPTIONAL = ['/dashboard', '/search', '/routes', '/heatmap', '/location'];

export function isPublicPath(pathname: string): boolean {
  if (ALWAYS_PUBLIC.includes(pathname)) return true;
  if (process.env.NEXT_PUBLIC_REQUIRE_AUTH === 'true') return false;
  return PUBLIC_WHEN_AUTH_OPTIONAL.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

/**
 * Sanitise a ?returnTo value: only same-site absolute paths are allowed
 * ('/dashboard', not '//evil.example' or 'https://evil.example').
 */
export function safeReturnTo(raw: string | null | undefined, fallback = '/dashboard'): string {
  if (!raw) return fallback;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return fallback;
  }
  if (!decoded.startsWith('/') || decoded.startsWith('//') || decoded.startsWith('/\\')) return fallback;
  if (decoded === '/login' || decoded.startsWith('/login?')) return fallback;
  return decoded;
}
