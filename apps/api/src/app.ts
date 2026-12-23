/**
 * SafePune — Express Application Factory
 * ========================================
 * Creates and configures the Express app.
 * Exported as a factory function (not a singleton) so Jest integration tests
 * can create a fresh app instance per test file without port conflicts.
 *
 * MIDDLEWARE ORDER (order matters in Express):
 *   1. helmet        — Security headers (XSS, HSTS, CSP, etc.)
 *   2. cors          — Cross-origin resource sharing
 *   3. compression   — Gzip response compression
 *   4. pino-http     — Request/response logging
 *   5. correlationId — Attach UUID to every request (req.correlationId)
 *   6. parsers       — express.json, urlencoded, cookie-parser (req.cookies)
 *   7. rateLimiter   — Global IP-based rate limiting
 *   8. routes        — All API route modules
 *   9. 404 handler   — Catch unmatched routes
 *  10. error handler — Global error → envelope response converter
 *
 * USAGE:
 *   import { createApp } from '@/app';
 *   const app = createApp();
 *   const server = http.createServer(app);
 */

import 'express-async-errors'; // Must be imported before express
import express, { Application, Request, Response, NextFunction } from 'express';
import cors        from 'cors';
import helmet      from 'helmet';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import { v4 as uuidv4 } from 'uuid';

import { env } from '@/lib/env';
import { httpLogger } from '@/lib/logger';
import { db, correlationStore } from '@/lib/db';
import { redis } from '@/lib/redis';

// ── Route imports ─────────────────────────────────────────────────────────────
// Add each new route module here as features are built.
import authRoutes  from '@/routes/auth.routes';
import usersRoutes from '@/routes/users.routes';
import reportsRoutes from '@/routes/reports.routes';
import mapsRoutes   from '@/routes/maps.routes';
import scoresRoutes from '@/routes/scores.routes';
import sosRoutes    from '@/routes/sos.routes';
import routesRoutes from '@/routes/routes.routes';

export function createApp(): Application {
  const app = express();

  // ── 1. Security headers ─────────────────────────────────────────────────
  app.use(helmet({
    // Allow Google Maps scripts to load
    contentSecurityPolicy: {
      directives: {
        defaultSrc:    ["'self'"],
        scriptSrc:     ["'self'", 'maps.googleapis.com', 'maps.gstatic.com'],
        styleSrc:      ["'self'", "'unsafe-inline'", 'fonts.googleapis.com'],
        fontSrc:       ["'self'", 'fonts.gstatic.com'],
        imgSrc:        ["'self'", 'data:', '*.googleapis.com', '*.gstatic.com'],
        connectSrc:    ["'self'", '*.googleapis.com'],
        frameSrc:      ["'none'"],
        objectSrc:     ["'none'"],
        upgradeInsecureRequests: env.NODE_ENV === 'production' ? [] : null,
      },
    },
    // Enforce HTTPS in production
    hsts: env.NODE_ENV === 'production'
      ? { maxAge: 31536000, includeSubDomains: true }
      : false,
  }));

  // ── 2. CORS ─────────────────────────────────────────────────────────────
  // Allowed browser origins come from env CORS_ORIGINS (comma separated).
  const ALLOWED_ORIGINS = env.CORS_ORIGINS;

  app.use(cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (mobile apps, curl, Postman)
      if (!origin) return callback(null, true);
      if (ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
      // Not an error: omit the CORS headers so the browser blocks the read.
      return callback(null, false);
    },
    credentials:     true,              // Allow cookies (JWT httpOnly cookie)
    methods:         ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders:  ['Content-Type', 'Authorization', 'X-Correlation-ID'],
    exposedHeaders:  ['X-Correlation-ID', 'X-RateLimit-Remaining'],
    maxAge:          86400,             // Cache preflight for 24h
  }));

  // ── 3. Response compression ─────────────────────────────────────────────
  app.use(compression({
    // Only compress responses larger than 1KB (smaller ones aren't worth it)
    threshold: 1024,
    filter:    (req, res) => {
      if (req.headers['x-no-compression']) return false;
      return compression.filter(req, res);
    },
  }));

  // ── 4. Request logging ──────────────────────────────────────────────────
  app.use(httpLogger);

  // ── 5. Correlation ID middleware ────────────────────────────────────────
  // Attaches a UUID to every request. Threads through DB and Redis logs.
  // Runs BEFORE the body parsers so even a malformed-JSON 400 carries one.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const correlationId =
      (req.headers['x-correlation-id'] as string) || uuidv4();

    // Make it available on the request object (for controller use)
    req.correlationId = correlationId;

    // Make it available in AsyncLocalStorage (for DB/Redis logging)
    correlationStore.run({ correlationId }, () => {
      // Echo the correlation ID back in the response header
      // This allows client-side error reports to include it for tracing
      res.setHeader('X-Correlation-ID', correlationId);
      next();
    });
  });

  // ── 6. Body + cookie parsers ────────────────────────────────────────────
  app.use(express.json({
    limit: '1mb',  // Prevent JSON bomb attacks
  }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));
  // Populates req.cookies (access_token / refresh_token) — must run before routes.
  app.use(cookieParser());

  // ── 7. Trust proxy (required when behind ALB/Nginx) ────────────────────
  if (env.NODE_ENV === 'production') {
    app.set('trust proxy', 1);
  }

  // ── 8. Health check (before rate limiter — must always be accessible) ───
  // Actively probes both dependencies; 503 if either is down.
  app.get('/health', async (_req: Request, res: Response) => {
    const probe = async (fn: () => Promise<unknown>) => {
      const started = Date.now();
      try {
        await fn();
        return { status: 'ok' as const, latency_ms: Date.now() - started };
      } catch (err) {
        return { status: 'error' as const, error: (err as Error).message };
      }
    };

    const [postgres, redisCheck] = await Promise.all([
      probe(() => db.query('SELECT 1')),
      probe(async () => {
        const pong = await redis.client.ping();
        if (pong !== 'PONG') throw new Error(`unexpected PING reply: ${pong}`);
      }),
    ]);

    const healthy = postgres.status === 'ok' && redisCheck.status === 'ok';

    res.status(healthy ? 200 : 503).json({
      status:  healthy ? 'ok' : 'degraded',
      env:     env.NODE_ENV,
      version: process.env.npm_package_version ?? '1.0.0',
      uptime:  Math.round(process.uptime()),
      checks:  { postgres, redis: redisCheck },
    });
  });

  app.get('/ping', (_req: Request, res: Response) => {
    res.send('pong');
  });

  // ── 9. API Routes ───────────────────────────────────────────────────────
  app.use('/api/v1/auth',    authRoutes);
  app.use('/api/v1/users',   usersRoutes);
  app.use('/api/v1/maps',    mapsRoutes);    // public reads (D4)
  app.use('/api/v1/scores',  scoresRoutes);  // public reads (D4)
  app.use('/api/v1/reports', reportsRoutes);
  app.use('/api/v1/routes',  routesRoutes);  // public reads (D4)
  app.use('/api/v1/sos',     sosRoutes);     // authenticated; live updates via socket.io (lib/socket.ts)

  // ── 10. 404 handler ─────────────────────────────────────────────────────
  app.use((req: Request, res: Response) => {
    res.status(404).json({
      success: false,
      error: {
        code:           'NOT_FOUND',
        message:        `Route ${req.method} ${req.path} does not exist`,
        correlationId:  req.correlationId,
      },
    });
  });

  // ── 11. Global error handler ────────────────────────────────────────────
  // Must have 4 parameters — Express identifies it as an error handler by arity
  // `type` is set by body-parser, e.g. 'entity.parse.failed' for malformed JSON.
  // `fields` is set by ApiError for VALIDATION_ERROR (lib/errors.ts).
  app.use((err: Error & { status?: number; code?: string; type?: string; fields?: Record<string, string> }, req: Request, res: Response, _next: NextFunction) => {
    const correlationId = req.correlationId;
    const status        = err.status ?? 500;
    const isServerError = status >= 500;

    if (isServerError) {
      // Log full stack trace for 5xx errors
      (async () => {
        const { logger } = await import('@/lib/logger');
        logger.error({ err, correlationId, path: req.path }, 'Unhandled server error');
      })();
    }

    res.status(status).json({
      success: false,
      error: {
        code:           err.code
          ?? (err.type === 'entity.parse.failed' ? 'INVALID_JSON' : undefined)
          ?? (isServerError ? 'SERVER_ERROR' : 'CLIENT_ERROR'),
        message:        isServerError && env.NODE_ENV === 'production'
          ? 'An unexpected error occurred. Our team has been notified.'
          : err.message,
        ...(err.fields && !isServerError ? { fields: err.fields } : {}),
        correlationId,
        ...(env.NODE_ENV !== 'production' && isServerError
          ? { stack: err.stack }
          : {}),
      },
    });
  });

  return app;
}