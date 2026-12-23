/**
 * SafePune — Rate limiting
 * =========================
 * ipRateLimit:  per-IP limiter for public read endpoints. Writes the standard
 *               error envelope on 429. In-memory store (per process), same
 *               trade-off as routes/auth.routes.ts documents.
 * consumeQuota: per-key fixed-window counter in Redis (shared by every API
 *               instance), for per-user write quotas such as POST /reports.
 */

import type { Request, Response, NextFunction, RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';

import { logger } from '@/lib/logger';
import { redis } from '@/lib/redis';

export function ipRateLimit(opts: { windowMs: number; max: number; message: string }): RequestHandler {
  return rateLimit({
    windowMs:        opts.windowMs,
    max:             opts.max,
    standardHeaders: true,
    legacyHeaders:   false,
    handler: (req: Request, res: Response, _next: NextFunction): void => {
      res.status(429).json({
        success: false,
        error: { code: 'RATE_LIMITED', message: opts.message, correlationId: req.correlationId },
      });
    },
  });
}

export interface QuotaResult {
  allowed:     boolean;
  count:       number;
  /** Seconds until the window resets (0 when unknown). */
  retryAfterS: number;
}

/**
 * Count one use of `key` in a fixed window of `windowS` seconds; allowed
 * while the count is ≤ max. The window starts at the first use (EXPIRE only
 * when the counter is new, so later calls don't extend it).
 * Fails open if Redis is down: a quota outage must not block safety reports.
 */
export async function consumeQuota(key: string, max: number, windowS: number): Promise<QuotaResult> {
  try {
    const count = await redis.client.incr(`quota:${key}`);
    let ttl = await redis.client.ttl(`quota:${key}`);
    if (count === 1 || ttl < 0) {
      // New counter, or one left without a TTL by a crash between INCR and EXPIRE.
      await redis.client.expire(`quota:${key}`, windowS);
      ttl = windowS;
    }
    return { allowed: count <= max, count, retryAfterS: Math.max(ttl, 0) };
  } catch (err) {
    logger.warn({ key, err: (err as Error).message }, 'quota check failed — allowing request');
    return { allowed: true, count: 0, retryAfterS: 0 };
  }
}
