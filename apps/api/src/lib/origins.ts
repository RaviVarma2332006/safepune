/**
 * SafePune — browser origins that may call the API with cookies
 * ==============================================================
 * Used by the REST API (app.ts) and by Socket.io (lib/socket.ts).
 *
 *   1. CORS_ORIGINS: exact origins.
 *   2. ALLOW_LAN_ORIGINS=true, in development only: the web app opened through a
 *      private IPv4 address on port 3000, e.g. from a phone on the same Wi-Fi.
 */

import { isIPv4 } from 'node:net';

import { env } from '@/lib/env';

const LAN_WEB_PORT = '3000';

/** http://10.x.x.x:3000, http://172.16-31.x.x:3000 or http://192.168.x.x:3000 */
export function isLanOrigin(origin: string): boolean {
  const match = /^http:\/\/([\d.]+):(\d+)$/.exec(origin);
  if (!match || match[2] !== LAN_WEB_PORT || !isIPv4(match[1])) return false;
  const [a, b] = match[1].split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

type OriginConfig = Pick<typeof env, 'CORS_ORIGINS' | 'ALLOW_LAN_ORIGINS' | 'NODE_ENV'>;

export function isAllowedOrigin(origin: string, config: OriginConfig = env): boolean {
  if (config.CORS_ORIGINS.includes(origin)) return true;
  return config.ALLOW_LAN_ORIGINS && config.NODE_ENV === 'development' && isLanOrigin(origin);
}

/** `origin` option of the cors package and of Socket.io. */
export function corsOrigin(
  origin: string | undefined,
  callback: (err: Error | null, allow?: boolean) => void,
): void {
  // No Origin header (mobile apps, curl, Postman): not a cross-origin browser call.
  // Refused is not an error: without the CORS headers the browser blocks the read.
  callback(null, !origin || isAllowedOrigin(origin));
}
