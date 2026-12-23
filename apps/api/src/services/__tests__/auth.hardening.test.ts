/**
 * Auth hardening — integration tests against the dev Postgres + Redis
 * (docker compose up -d). Set SKIP_DB_TESTS=1 to skip them.
 *
 *   - refresh rotation is atomic: two concurrent refreshes with one token →
 *     exactly one wins, the other gets 401 REFRESH_RACE, nothing else revoked
 *   - reuse outside the 10 s grace window → TOKEN_REUSE, every session revoked
 *   - logout denies the access token (Redis denylist)
 *   - OTP: 60 s cooldown enforced, hourly counter is a fixed window
 *
 * Creates one user (+91 99000 00099) and removes it, its tokens and its
 * Redis keys afterwards.
 */

// Loads apps/api/.env before lib/env.ts parses process.env (NODE_ENV=test is kept).
import 'dotenv/config';

import { db } from '@/lib/db';
import { jwt } from '@/lib/jwt';
import { redis } from '@/lib/redis';
import { isAccessTokenRevoked } from '@/lib/token-denylist';
import { refreshTokenRepository } from '@/repositories/refresh-token.repository';
import { userRepository } from '@/repositories/user.repository';
import { UserRole } from '@/types/user.types';
import {
  OtpCooldownError,
  RefreshRaceError,
  TokenReuseError,
  authService,
} from '@/services/auth.service';

const PHONE = '+919900000099';
const run = process.env.SKIP_DB_TESTS === '1' ? describe.skip : describe;

run('auth hardening (Postgres + Redis)', () => {
  let userId = '';

  async function newRefreshToken(): Promise<string> {
    const token = jwt.signRefreshToken(userId, UserRole.User);
    await refreshTokenRepository.insert({
      userId,
      tokenHash: jwt.hashToken(token),
      expiresAt: new Date(Date.now() + 3600_000),
    });
    return token;
  }

  const activeTokens = async () =>
    Number((await db.query<{ n: string }>(
      'SELECT COUNT(*) AS n FROM refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL', [userId],
    )).rows[0].n);

  async function cleanRedis(): Promise<void> {
    await redis.del(
      `otp:${PHONE}`, `otp:requests:${PHONE}`, `otp:cooldown:${PHONE}`, `otp:attempts:${PHONE}`,
      `auth:revoked-before:${userId}`, 'test:fixed-window',
    );
  }

  beforeAll(async () => {
    await redis.checkConnection();
    await db.query('DELETE FROM users WHERE phone = $1', [PHONE]);
    userId = (await userRepository.create({ phone: PHONE, fullName: 'Hardening Test' })).id;
    await cleanRedis();
  });

  afterAll(async () => {
    await cleanRedis();
    await db.query('DELETE FROM users WHERE id = $1', [userId]);   // cascades to refresh_tokens
    await redis.closeConnection();
    await db.closePool();
  });

  test('two concurrent refreshes with one token: exactly one wins, the loser gets REFRESH_RACE', async () => {
    const token = await newRefreshToken();
    const results = await Promise.allSettled([
      authService.refreshAccessToken(token),
      authService.refreshAccessToken(token),
    ]);
    const won  = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost[0].reason).toBeInstanceOf(RefreshRaceError);
    expect(lost[0].reason.status).toBe(401);
    // No revoke-all: the winner's new refresh token is still live.
    expect(await activeTokens()).toBe(1);
  });

  test('reuse outside the 10 s grace window revokes every session', async () => {
    const old = await newRefreshToken();
    await authService.refreshAccessToken(old);              // rotates `old`
    const other = await newRefreshToken();                  // another device
    // Pretend the rotation happened 30 s ago.
    await db.query(
      `UPDATE refresh_tokens SET revoked_at = NOW() - INTERVAL '30 seconds' WHERE token_hash = $1`,
      [jwt.hashToken(old)],
    );
    await expect(authService.refreshAccessToken(old)).rejects.toBeInstanceOf(TokenReuseError);
    expect(await activeTokens()).toBe(0);
    await expect(authService.refreshAccessToken(other)).rejects.toBeInstanceOf(TokenReuseError);
    // Live access tokens issued before the reuse are cut off too.
    const access = jwt.verifyAccessToken(jwt.signAccessToken(userId, UserRole.User));
    expect(await isAccessTokenRevoked({ ...access, iat: access.iat - 5 })).toBe(true);
    await redis.del(`auth:revoked-before:${userId}`);
  });

  test('a token revoked by logout gets no grace (reuse, not REFRESH_RACE)', async () => {
    const token = await newRefreshToken();
    await authService.logout(userId, token, false);
    await expect(authService.refreshAccessToken(token)).rejects.toBeInstanceOf(TokenReuseError);
    await redis.del(`auth:revoked-before:${userId}`);
  });

  test('logout denies the access token that made the request', async () => {
    const access = jwt.verifyAccessToken(jwt.signAccessToken(userId, UserRole.User));
    expect(access.jti).toEqual(expect.any(String));
    expect(await isAccessTokenRevoked(access)).toBe(false);
    await authService.logout(userId, null, false, access);
    expect(await isAccessTokenRevoked(access)).toBe(true);
    const ttl = await redis.ttl(`auth:denylist:${access.jti}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(jwt.getAccessTokenExpirySeconds());
    await redis.del(`auth:denylist:${access.jti}`);
  });

  test('redis.incr is a fixed window: later increments do not extend the TTL', async () => {
    expect(await redis.incr('test:fixed-window', 100)).toBe(1);
    await redis.expire('test:fixed-window', 50);            // time passes…
    expect(await redis.incr('test:fixed-window', 100)).toBe(2);
    expect(await redis.ttl('test:fixed-window')).toBeLessThanOrEqual(50);
  });

  test('OTP: second request within 60 s gets the cooldown and does not count', async () => {
    await cleanRedis();
    await authService.requestOtp(PHONE);
    await expect(authService.requestOtp(PHONE)).rejects.toBeInstanceOf(OtpCooldownError);
    await expect(authService.requestOtp(PHONE)).rejects.toMatchObject({ code: 'OTP_COOLDOWN', status: 429 });
    expect(await redis.get(`otp:requests:${PHONE}`)).toBe(1);
  });
});
