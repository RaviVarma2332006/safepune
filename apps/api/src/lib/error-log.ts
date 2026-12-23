/**
 * SafePune — 5xx error log (apps/api/logs/error.log, git-ignored)
 * ================================================================
 * One JSON line per server error: time, correlation id, method, route
 * pattern, status, code, error name / driver code, a sanitised message and
 * the stack FRAMES ("at …" lines only).
 *
 * No user input: the first stack line ("Error: <message>") is never written,
 * the path keeps only route words (ids, tickets and free text become
 * ":param", no query string; see routeForLog in middleware/error-handler.ts),
 * and the message has quoted parts, digit runs that look like phone numbers
 * and anything key-like replaced.
 *
 * An error's `cause` (e.g. the DB error behind a typed 503) is written the
 * same way: name, code, sanitised message and frames.
 *
 * Rotation: when the file would pass `maxBytes` (default 5 MB) it is renamed
 * to error.log.1 (… up to error.log.<keep>, default 3) and a new file starts.
 * Writes are synchronous: 5xx are rare and this keeps lines whole and in order.
 * A failing write never throws into the request.
 */

import fs from 'fs';
import path from 'path';

type LoggedError = Error & { code?: unknown; cause?: unknown };

export interface ErrorLogEntry {
  correlationId: string | undefined;
  method:        string;
  route:         string;
  status:        number;
  code:          string;
  err:           LoggedError;
}

function describe(e: LoggedError) {
  return {
    error_name: e.name,
    error_code: typeof e.code === 'string' || typeof e.code === 'number' ? e.code : null,
    message:    sanitiseMessage(e.message ?? ''),
    stack:      stackFrames(e),
  };
}

export interface ErrorLogSink {
  write(entry: ErrorLogEntry): void;
  readonly file: string;
}

export const DEFAULT_ERROR_LOG_DIR = path.resolve(__dirname, '..', '..', 'logs');

/** Stack frames only: never the "Name: message" header, which can quote input. */
export function stackFrames(err: Error): string[] {
  return (err.stack ?? '').split('\n').filter((l) => /^\s+at /.test(l)).map((l) => l.trim()).slice(0, 25);
}

/** Library messages are useful ("timeout exceeded when trying to connect"); strip anything that could be input. */
export function sanitiseMessage(message: string): string {
  return message
    .replace(/AIza[0-9A-Za-z_-]+/g, 'AIza…')
    .replace(/key=[^&\s]+/gi, 'key=…')
    .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, '"…"')
    .replace(/\+?\d[\d\s-]{7,}\d/g, '#…')
    .slice(0, 200);
}

export function createErrorLog(opts: { dir?: string; file?: string; maxBytes?: number; keep?: number } = {}): ErrorLogSink {
  const dir      = opts.dir ?? DEFAULT_ERROR_LOG_DIR;
  const file     = path.join(dir, opts.file ?? 'error.log');
  const maxBytes = opts.maxBytes ?? 5 * 1024 * 1024;
  const keep     = Math.max(1, opts.keep ?? 3);

  function rotate(): void {
    for (let i = keep - 1; i >= 1; i--) {
      const from = `${file}.${i}`;
      if (fs.existsSync(from)) fs.renameSync(from, `${file}.${i + 1}`);
    }
    fs.renameSync(file, `${file}.1`);
  }

  return {
    file,
    write(entry) {
      try {
        const e = entry.err;
        const line = JSON.stringify({
          time:           new Date().toISOString(),
          level:          'error',
          correlation_id: entry.correlationId ?? null,
          method:         entry.method,
          route:          entry.route,
          status:         entry.status,
          code:           entry.code,
          ...describe(e),
          ...(e.cause instanceof Error ? { cause: describe(e.cause as LoggedError) } : {}),
        }) + '\n';
        fs.mkdirSync(dir, { recursive: true });
        let size = 0;
        try { size = fs.statSync(file).size; } catch { /* no file yet */ }
        if (size > 0 && size + Buffer.byteLength(line) > maxBytes) rotate();
        fs.appendFileSync(file, line);
      } catch (err) {
        process.stderr.write(`[error-log] could not write ${file}: ${(err as Error).message}\n`);
      }
    },
  };
}
