/**
 * SafePune — IP rate limiter factory for public read endpoints
 * =============================================================
 * Writes the standard error envelope on 429. In-memory store (per process),
 * same trade-off as routes/auth.routes.ts documents.
 */

import type { Request, Response, NextFunction, RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';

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
