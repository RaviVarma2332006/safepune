/**
 * SafePune — where the API is, seen from this browser
 * FILE: apps/web/lib/api-base.ts
 *
 * Normally NEXT_PUBLIC_API_URL. That is http://localhost:5000/api in
 * development, and "localhost" on a phone is the phone itself. So when the page
 * was opened through a private network address (http://192.168.x.x:3000, see
 * `npm run dev:lan`), a loopback API host is replaced by the page's host.
 *
 * Page and API then share one host, as on localhost. Cookies ignore the port,
 * so access_token (Path=/) reaches the API, the socket and Next's middleware,
 * and refresh_token (Path=/api/v1/auth) reaches the API: nothing else changes.
 */

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/;
/** The same ranges as isLanOrigin in apps/api/src/lib/origins.ts. */
const PRIVATE_IPV4 = /^(10\.\d+|172\.(1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+$/;

/** API base URL including /api, without a slash at the end. */
export function apiBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api';
  if (typeof window === 'undefined') return configured;
  const page = window.location.hostname;
  if (!PRIVATE_IPV4.test(page)) return configured;
  try {
    const url = new URL(configured);
    if (!LOOPBACK.test(url.hostname)) return configured;
    url.hostname = page;
    return url.href.replace(/\/$/, '');
  } catch {
    return configured;   // a relative URL already follows the page
  }
}
