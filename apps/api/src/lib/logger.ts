/**
 * SafePune — Structured Logger
 * =============================
 * Wraps pino with SafePune-specific configuration.
 * Every log entry is structured JSON in production, human-readable in dev.
 * Correlation IDs from requests are automatically threaded into all log entries.
 *
 * USAGE:
 *   import { logger } from '@/lib/logger';
 *
 *   logger.info({ userId, locationId }, 'Safety score computed');
 *   logger.error({ err, correlationId }, 'SOS trigger failed');
 *   logger.warn({ ip, attempts }, 'OTP rate limit approaching');
 */

import pino, { Logger, LoggerOptions } from 'pino';
import pinoHttp from 'pino-http';
import { env, isDev } from '@/lib/env';
import { correlationStore } from '@/lib/db';
import { createCompactHttpLogger } from '@/lib/http-log';

/** Development shows one short line per entry; LOG_LEVEL=debug or trace shows everything. */
const compact = isDev && env.LOG_LEVEL !== 'debug' && env.LOG_LEVEL !== 'trace';

// ── Pino configuration ────────────────────────────────────────────────────────

const LOG_OPTIONS: LoggerOptions = {
  level: env.LOG_LEVEL,

  // In development, use pino-pretty for human-readable output.
  // In production, output raw JSON for CloudWatch/ELK ingestion.
  transport: isDev
    ? {
        target:  'pino-pretty',
        options: {
          colorize:           true,
          translateTime:      'SYS:yyyy-mm-dd HH:MM:ss',
          ignore:             compact ? 'pid,hostname,app,env' : 'pid,hostname',
          messageFormat:      '{if component}[{component}] {end}{msg}',
          singleLine:         compact,
          errorLikeObjectKeys: ['err', 'error'],
        },
      }
    : undefined,

  // Base fields added to every log entry
  base: {
    pid:     process.pid,
    app:     'safepune-api',
    env:     env.NODE_ENV,
  },

  // Custom serialisers: control how specific fields are rendered
  serializers: {
    // Serialize Error objects with stack trace
    err: pino.stdSerializers.err,
    error: pino.stdSerializers.err,

    // Sanitise request logs — never log auth headers or request bodies
    // that might contain passwords or OTP codes
    req: (req) => ({
      method: req.method,
      url:    req.url,
      id:     req.id,        // Correlation ID
    }),

    res: (res) => ({
      statusCode: res.statusCode,
    }),
  },

  // Millisecond-precision timestamps in production (ISO string in dev via pino-pretty)
  timestamp: isDev ? pino.stdTimeFunctions.isoTime : pino.stdTimeFunctions.epochTime,

  // Redact sensitive fields that should never appear in logs
  redact: {
    paths: [
      'password',
      'password_hash',
      'otp',
      'token',
      'refresh_token',
      'access_token',
      'jwt_secret',
      'authorization',
      'cookie',
      '*.password',
      '*.token',
      '*.otp',
      'req.headers.authorization',
      'req.headers.cookie',
      'body.password',
      'body.otp',
    ],
    censor: '[REDACTED]',
  },

  // Prevent pino from stopping on errors (e.g. circular JSON)
  safe: true,
};

// ── Base logger instance ──────────────────────────────────────────────────────
const baseLogger = pino(LOG_OPTIONS);

// ── Correlation-ID-aware logger proxy ────────────────────────────────────────
/**
 * A proxy around the pino logger that automatically injects the correlation ID
 * from AsyncLocalStorage into every log entry without requiring callers to
 * explicitly pass it.
 *
 * How it works:
 *   1. The correlation middleware sets correlationStore for each request
 *   2. This proxy reads correlationStore on every log call
 *   3. The correlationId field appears in every log entry for that request
 *
 * This means a single user complaint ("it failed around 14:30") can be
 * traced through: CloudWatch access log → API log → DB query log → Redis log
 * all sharing the same correlationId.
 */
const handler: ProxyHandler<Logger> = {
  get(target, prop) {
    const method = target[prop as keyof Logger];

    // Only intercept the logging methods, not properties
    if (
      typeof method === 'function' &&
      ['info', 'warn', 'error', 'debug', 'trace', 'fatal'].includes(prop as string)
    ) {
      return (obj: unknown, msg?: string, ...args: unknown[]) => {
        const correlationId = correlationStore.getStore()?.correlationId;

        // Inject correlationId if available
        if (correlationId && typeof obj === 'object' && obj !== null) {
          (method as Function).call(target, { ...obj as object, correlationId }, msg, ...args);
        } else if (correlationId) {
          (method as Function).call(target, { correlationId }, obj, ...args);
        } else {
          (method as Function).call(target, obj, msg, ...args);
        }
      };
    }

    return method;
  },
};

/**
 * The SafePune structured logger.
 * Automatically includes correlationId in every log entry during request handling.
 *
 * @example
 * logger.info({ userId, score: 72 }, 'Safety score computed for user');
 * logger.error({ err, lat, lng }, 'Score computation failed');
 * logger.warn({ ip, count: 5 }, 'Rate limit approaching');
 */
export const logger: Logger = new Proxy(baseLogger, handler);

// ── Child loggers for specific components ─────────────────────────────────────
// Child loggers inherit all base settings and add a component field.

export const dbLogger    = logger.child({ component: 'db' });
export const redisLogger = logger.child({ component: 'redis' });
export const authLogger  = logger.child({ component: 'auth' });
export const scoreLogger = logger.child({ component: 'score' });
export const sosLogger   = logger.child({ component: 'sos' });
export const mapsLogger  = logger.child({ component: 'maps' });

/**
 * pino-http middleware factory.
 * Attach to Express to automatically log every incoming request and response.
 * In development it is the one-line logger from lib/http-log.ts instead, unless
 * LOG_LEVEL is debug or trace.
 *
 * Usage in app.ts:
 *   import { httpLogger } from '@/lib/logger';
 *   app.use(httpLogger);
 */
export { pinoHttp };

// Don't log health check requests — they would flood the logs
const isHealthCheck = (req: { url?: string }) => req.url === '/health' || req.url === '/ping';

export const httpLogger = compact ? createCompactHttpLogger(baseLogger, isHealthCheck) : pinoHttp({
  logger: baseLogger,
  // Use the correlation ID set by correlation middleware as the request ID
  genReqId: (req) => (req as any).correlationId ?? undefined,
  customLogLevel: (_req, res) => {
    if (res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return 'info';
  },
  autoLogging: { ignore: isHealthCheck },
});