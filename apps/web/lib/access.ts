/**
 * SafePune — page access rules (pure; shared by middleware.ts on the Edge
 * runtime and by the browser code in lib/auth-session.ts / api-client.ts)
 * =========================================================================
 * Access model (docs/api-contract.md section 13):
 *   - PROTECTED: /sos and /profile need a session.
 *   - PUBLIC: everything else (/, /login, /dashboard, /search, /routes,
 *     /heatmap, /location/*, /report; the report form asks for a login only
 *     when submitted).
 *   - NEXT_PUBLIC_REQUIRE_AUTH=true protects every (auth) page instead.
 */

/** Cookie the browser sets when the API issues tokens. Holds no token. */
export const SESSION_MARKER_COOKIE = 'sp_session';
/** Same as the refresh token's lifetime (JWT_REFRESH_EXPIRES_IN, 7 d); renewed on every refresh. */
export const SESSION_MARKER_MAX_AGE_S = 7 * 24 * 60 * 60;
/** The API's httpOnly access cookie (Path=/, 15 min): sent to Next pages on localhost too. */
export const ACCESS_COOKIE = 'access_token';

/** Set by the client when it sends a dead session to /login: middleware must not bounce it back. */
export const EXPIRED_PARAM = 'expired';

const ALWAYS_PROTECTED = ['/sos', '/profile'];
/** Every page under app/(auth). */
const AUTH_GROUP_PAGES = ['/dashboard', '/search', '/routes', '/heatmap', '/location', '/report', '/sos', '/profile'];

const matches = (pathname: string, prefixes: string[]) =>
  prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));

/** Is this one of the map screens (they share the layout in app/(auth))? */
export function isMapShellPath(pathname: string): boolean {
  return matches(pathname, AUTH_GROUP_PAGES);
}

export function requireAuthEverywhere(): boolean {
  return process.env.NEXT_PUBLIC_REQUIRE_AUTH === 'true';
}

/** Does this page need a session? */
export function isProtectedPath(pathname: string): boolean {
  if (matches(pathname, ALWAYS_PROTECTED)) return true;
  return requireAuthEverywhere() && matches(pathname, AUTH_GROUP_PAGES);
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
  if (decoded === '/login' || decoded.startsWith('/login?') || decoded.startsWith('/login/')) return fallback;
  return decoded;
}

/** /login?returnTo=<path+query>[&expired=1] */
export function loginUrl(pathWithQuery: string, expired = false): string {
  const qs = `returnTo=${encodeURIComponent(pathWithQuery)}`;
  return `/login?${qs}${expired ? `&${EXPIRED_PARAM}=1` : ''}`;
}
