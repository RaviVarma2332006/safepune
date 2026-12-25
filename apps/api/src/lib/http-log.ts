/**
 * SafePune — one-line request log for development
 * ================================================
 * `GET /api/v1/scores 200 12ms cid=…` — one line per request, so the API
 * terminal stays readable and an OTP box is not scrolled away by headers.
 * lib/logger.ts uses it in development; LOG_LEVEL=debug (or trace) and
 * production keep the full pino-http entry.
 */

import type { IncomingMessage, ServerResponse } from 'http';
import type { Logger } from 'pino';

type NextFn = (err?: unknown) => void;

/** Path without the query string: queries can hold coordinates. */
function pathOf(req: IncomingMessage): string {
  const { originalUrl } = req as IncomingMessage & { originalUrl?: string };
  return (originalUrl ?? req.url ?? '').split('?')[0];
}

export function requestLine(req: IncomingMessage, res: ServerResponse, ms: number): string {
  const aborted = res.writableFinished ? '' : ' (client closed the connection)';
  const cid     = res.getHeader('x-correlation-id') ?? '-';
  return `${req.method} ${pathOf(req)} ${res.statusCode} ${ms}ms cid=${String(cid)}${aborted}`;
}

export function createCompactHttpLogger(
  log:    Pick<Logger, 'info' | 'warn' | 'error'>,
  ignore: (req: IncomingMessage) => boolean,
) {
  return (req: IncomingMessage, res: ServerResponse, next: NextFn): void => {
    if (ignore(req)) { next(); return; }
    const started = Date.now();
    // 'close' fires once, after a finished response and after an aborted one.
    res.once('close', () => {
      const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
      log[level](requestLine(req, res, Date.now() - started));
    });
    next();
  };
}
