/**
 * SafePune — global Express error handler (writes the error envelope).
 * Mounted last in app.ts: app.use(createErrorHandler(env.NODE_ENV)).
 */

import type { NextFunction, Request, Response } from 'express';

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
export function createErrorHandler(nodeEnv: string) {
  return (err: Error & { status?: number; code?: string; type?: string; fields?: Record<string, string> }, req: Request, res: Response, _next: NextFunction): void => {
    const correlationId = req.correlationId;
    // App errors carry a numeric status plus a code; body-parser errors set expose.
    // Axios errors also have `status` (upstream's), so they never count as expected.
    const flags         = err as { expose?: boolean; isAxiosError?: boolean };
    const expected      = typeof err.status === 'number' && flags.isAxiosError !== true
      && (typeof err.code === 'string' || flags.expose === true);
    const status        = expected ? (err.status as number) : 500;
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
      : 'SERVER_ERROR';
    const message = !expected || (isServerError && nodeEnv === 'production')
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
