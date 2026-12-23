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
 *   5. express.json  — Parse JSON request bodies
 *   6. correlationId — Attach UUID to every request (req.correlationId)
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
import { v4 as uuidv4 } from 'uuid';

import { env } from '@/lib/env';
import { httpLogger } from '@/lib/logger';
import { correlationStore } from '@/lib/db';

// ── Route imports ─────────────────────────────────────────────────────────────
// Add each new route module here as features are built.
// import { authRoutes }    from '@/routes/auth.routes';
// import { mapsRoutes }    from '@/routes/maps.routes';
// import { scoresRoutes }  from '@/routes/scores.routes';
// import { reportsRoutes } from '@/routes/reports.routes';
// import { sosRoutes }     from '@/routes/sos.routes';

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
  const ALLOWED_ORIGINS = env.NODE_ENV === 'production'
    ? ['https://safepune.in', 'https://www.safepune.in', 'https://admin.safepune.in']
    : ['http://localhost:3000', 'http://localhost:3001'];

  app.use(cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (mobile apps, curl, Postman)
      if (!origin) return callback(null, true);
      if (ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
      return callback(new Error(`CORS: Origin ${origin} not allowed`), false);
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
  //app.use(httpLogger);

  // ── 5. Body parsers ─────────────────────────────────────────────────────
  app.use(express.json({
    limit: '1mb',  // Prevent JSON bomb attacks
  }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  // ── 6. Correlation ID middleware ────────────────────────────────────────
  // Attaches a UUID to every request. Threads through DB and Redis logs.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const correlationId =
      (req.headers['x-correlation-id'] as string) || uuidv4();

    // Make it available on the request object (for controller use)
    (req as any).correlationId = correlationId;

    // Make it available in AsyncLocalStorage (for DB/Redis logging)
    correlationStore.run({ correlationId }, () => {
      // Echo the correlation ID back in the response header
      // This allows client-side error reports to include it for tracing
      res.setHeader('X-Correlation-ID', correlationId);
      next();
    });
  });

  // ── 7. Trust proxy (required when behind ALB/Nginx) ────────────────────
  if (env.NODE_ENV === 'production') {
    app.set('trust proxy', 1);
  }

  // ── 8. Health check (before rate limiter — must always be accessible) ───
  app.get('/health', async (req: Request, res: Response) => {
    const { db }    = await import('@/lib/db');
    const { redis } = await import('@/lib/redis');

    res.json({
      status:  'ok',
      env:     env.NODE_ENV,
      version: process.env.npm_package_version ?? '1.0.0',
      uptime:  Math.round(process.uptime()),
      db:      db.getPoolMetrics(),
      redis:   redis.getStatus(),
    });
  });

  app.get('/ping', (_req: Request, res: Response) => {
    res.send('pong');
  });

  // ── 9. API Routes ───────────────────────────────────────────────────────
  // app.use('/api/v1/auth',    authRoutes);
  // app.use('/api/v1/maps',    mapsRoutes);
  // app.use('/api/v1/scores',  scoresRoutes);
  // app.use('/api/v1/reports', reportsRoutes);
  // app.use('/api/v1/sos',     sosRoutes);

  // ── 10. 404 handler ─────────────────────────────────────────────────────
  app.use((req: Request, res: Response) => {
    res.status(404).json({
      success: false,
      error: {
        code:           'NOT_FOUND',
        message:        `Route ${req.method} ${req.path} does not exist`,
        correlationId:  (req as any).correlationId,
      },
    });
  });

  // ── 11. Global error handler ────────────────────────────────────────────
  // Must have 4 parameters — Express identifies it as an error handler by arity
  app.use((err: Error & { status?: number; code?: string }, req: Request, res: Response, _next: NextFunction) => {
    const correlationId = (req as any).correlationId;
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
        code:           err.code ?? (isServerError ? 'SERVER_ERROR' : 'CLIENT_ERROR'),
        message:        isServerError && env.NODE_ENV === 'production'
          ? 'An unexpected error occurred. Our team has been notified.'
          : err.message,
        correlationId,
        ...(env.NODE_ENV !== 'production' && isServerError
          ? { stack: err.stack }
          : {}),
      },
    });
  });

  return app;
}