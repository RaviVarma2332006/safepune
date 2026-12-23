/**
 * SafePune — global Express error handler (writes the error envelope).
 * Mounted last in app.ts: app.use(createErrorHandler(env.NODE_ENV)).
 */

import type { NextFunction, Request, Response } from 'express';

import { isTransientDbError } from '@/lib/concurrency';
import type { ErrorLogSink } from '@/lib/error-log';

/**
 * The request path for logs without user input: words stay, anything else
 * (ids, tickets, free text) becomes ":param"; no query string.
 */
export function routeForLog(originalUrl: string | undefined): string {
  const pathname = (originalUrl ?? '').split('?')[0];
  return pathname.split('/').map((seg) => (seg === '' || /^[a-z][a-z0-9_-]{0,40}$/.test(seg) || /^v\d+$/.test(seg) ? seg : ':param')).join('/') || '/';
}

//
// What reaches the client:
//   - Errors the app raised on purpose carry a numeric `status` (ApiError,
//     AuthServiceError, AuthTokenError, body-parser): their own code and
//     message, written for users.
//   - Anything else (driver/DB errors, bugs) is "unexpected": always a 500
//     with a generic message, because pg messages can quote user input
//     (e.g. `invalid input syntax for type uuid: "…"`). The full error is
//     logged server-side only.
//   - `stack` only when NODE_ENV=development (never test/staging/production),
//     and for unexpected errors only the "at …" frames, without the message.
//   - A transient database error (pool wait / connect timeout, statement
//     timeout, dropped connection) is a typed 503 DATABASE_BUSY, not a 500:
//     it means "busy, retry", not "bug".
//   - Every 5xx also goes to `errorLog` (apps/api/logs/error.log) with its
//     correlation id and stack frames, so it can be found after the console
//     has scrolled.
export function createErrorHandler(nodeEnv: string, errorLog?: ErrorLogSink) {
  return (err: Error & { status?: number; code?: string; type?: string; fields?: Record<string, string> }, req: Request, res: Response, _next: NextFunction): void => {
    const correlationId = req.correlationId;
    // App errors carry a numeric status plus a code; body-parser errors set expose.
    // Axios errors also have `status` (upstream's), so they never count as expected.
    const flags         = err as { expose?: boolean; isAxiosError?: boolean };
    const expected      = typeof err.status === 'number' && flags.isAxiosError !== true
      && (typeof err.code === 'string' || flags.expose === true);
    const dbBusy        = !expected && isTransientDbError(err);
    const status        = expected ? (err.status as number) : dbBusy ? 503 : 500;
    const isServerError = status >= 500;

    if (isServerError) {
      // Log full stack trace for 5xx errors
      (async () => {
        const { logger } = await import('@/lib/logger');
        logger.error({ err, correlationId, path: req.path }, 'Unhandled server error');
      })();
    }

    const code = expected
      ? err.code ?? (err.type === 'entity.parse.failed' ? 'INVALID_JSON' : undefined) ?? (isServerError ? 'SERVER_ERROR' : 'CLIENT_ERROR')
      : dbBusy ? 'DATABASE_BUSY' : 'SERVER_ERROR';

    if (isServerError && errorLog) {
      errorLog.write({ correlationId, method: req.method, route: routeForLog(req.originalUrl), status, code, err });
    }
    const message = dbBusy
      ? 'SafePune is very busy right now. Please try again in a moment.'
      : !expected || (isServerError && nodeEnv === 'production')
        ? 'An unexpected error occurred. Our team has been notified.'
        : err.message;
    const stack = nodeEnv === 'development' && isServerError && err.stack
      ? (expected ? err.stack : err.stack.split('\n').filter((l) => /^\s+at /.test(l)).join('\n'))
      : undefined;

    res.status(status).json({
      success: false,
      error: {
        code,
        message,
        ...(err.fields && !isServerError ? { fields: err.fields } : {}),
        correlationId,
        ...(stack ? { stack } : {}),
      },
    });
  };
}
