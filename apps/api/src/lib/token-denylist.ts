/**
 * SafePune — revoked access tokens (Redis)
 * =========================================
 * Access JWTs are stateless (15 min). On logout they would stay usable until
 * they expire, so a copied token outlives the session. Two Redis keys close
 * that gap; both expire on their own once every affected token has expired:
 *
 *   auth:denylist:{jti}        one access token (logout of this device);
 *                              TTL = the token's remaining lifetime
 *   auth:revoked-before:{uid}  every access token of a user issued before
 *                              this second (logout of all devices, refresh
 *                              token reuse); TTL = access-token lifetime
 *
 * Checked by `authenticate`, `optionalAuthenticate` and the socket handshake.
 * Like the rate limiters, the check fails open when Redis is down (logged).
 */

import { jwt } from '@/lib/jwt';
import { authLogger } from '@/lib/logger';
import { redis } from '@/lib/redis';
import type { JwtPayload } from '@/types/user.types';

const denyKey   = (jti: string) => `auth:denylist:${jti}`;
const cutoffKey = (userId: string) => `auth:revoked-before:${userId}`;

/** Deny one access token until it would have expired anyway. */
export async function denyAccessToken(payload: Pick<JwtPayload, 'jti' | 'exp'>): Promise<void> {
  if (!payload.jti) return;
  const ttl = payload.exp - Math.floor(Date.now() / 1000);
  if (ttl > 0) await redis.set(denyKey(payload.jti), '1', ttl);
}

/** Deny every access token of a user issued before now. */
export async function revokeAccessTokensBefore(userId: string): Promise<void> {
  await redis.set(cutoffKey(userId), String(Math.floor(Date.now() / 1000)), jwt.getAccessTokenExpirySeconds());
}

export async function isAccessTokenRevoked(payload: JwtPayload): Promise<boolean> {
  try {
    const [denied, cutoff] = await redis.client.mget(
      payload.jti ? denyKey(payload.jti) : denyKey('-'),
      cutoffKey(payload.sub),
    );
    if (denied) return true;
    return cutoff !== null && payload.iat < Number(cutoff);
  } catch (err) {
    authLogger.error({ err: (err as Error).message }, 'Access-token denylist check failed (allowing request)');
    return false;
  }
}
