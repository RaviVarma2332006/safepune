/**
 * SafePune — fail-soft concurrency helpers (pure; no I/O)
 * =======================================================
 *   mapSettledWithin  like mapLimited, but one failing item never aborts the
 *                     rest, and a deadline stops the run and returns what
 *                     finished so far.
 *   isTransientDbError  pg / pg-pool errors worth one retry (pool wait
 *                     timeout, dropped connection, statement timeout).
 *   withDeadline      a promise's value, or `fallback` if it takes longer than ms
 *                     (a later rejection is swallowed, never unhandled).
 *   retryTransient    run fn; on a transient error wait and try again (default
 *                     2 retries, after ~0.25 s and ~1 s), rethrow anything else.
 */

export interface SettledRun<R> {
  /** Same order as the input; undefined = failed, or not done by the deadline. */
  results:  Array<R | undefined>;
  failed:   number;
  /** Items that never finished because the deadline passed. */
  unfinished: number;
  timedOut: boolean;
}

export async function mapSettledWithin<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
  opts: { deadlineMs: number; onError?: (err: unknown, item: T) => void },
): Promise<SettledRun<R>> {
  const out = new Array<R | undefined>(items.length);
  const done = new Uint8Array(items.length);
  let next = 0;
  let failed = 0;
  let stopped = false;

  const workers = Array.from({ length: Math.max(0, Math.min(limit, items.length)) }, async () => {
    while (!stopped && next < items.length) {
      const i = next++;
      try {
        const r = await fn(items[i]);
        if (!stopped) out[i] = r;
      } catch (err) {
        if (!stopped) { failed++; opts.onError?.(err, items[i]); }
      } finally {
        if (!stopped) done[i] = 1;
      }
    }
  });

  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), opts.deadlineMs); });
  const outcome = await Promise.race([Promise.all(workers).then(() => 'done' as const), deadline]);
  clearTimeout(timer);
  stopped = true;   // in-flight items may still settle; their results are ignored

  const unfinished = done.reduce((n, d) => n + (d ? 0 : 1), 0);
  return { results: out.slice(), failed, unfinished, timedOut: outcome === 'timeout' };
}

export async function withDeadline<T, F>(p: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<F>((resolve) => { timer = setTimeout(() => resolve(fallback), ms); });
  p.catch(() => undefined);   // if the deadline wins, a later rejection must not go unhandled
  try {
    return await Promise.race([p, late]);
  } finally {
    clearTimeout(timer);
  }
}

const TRANSIENT_PG_CODES = new Set([
  '57014',   // query_canceled (statement_timeout)
  '53300',   // too_many_connections
  '57P01',   // admin_shutdown
  '08000', '08003', '08006',   // connection exceptions
]);
const TRANSIENT_MESSAGES = [
  /timeout exceeded when trying to connect/i,   // pg-pool: waited connectionTimeoutMillis for a client
  /Connection terminated/i,   // pg: "Connection terminated due to connection timeout" (connect took too long)
  /Client has encountered a connection error/i,
];

export function isTransientDbError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as Error & { code?: unknown }).code;
  if (typeof code === 'string' && (TRANSIENT_PG_CODES.has(code) || code === 'ECONNRESET' || code === 'ECONNREFUSED')) return true;
  return TRANSIENT_MESSAGES.some((re) => re.test(err.message));
}

export async function retryTransient<T>(
  fn: () => Promise<T>, isTransient: (err: unknown) => boolean, delaysMs: readonly number[] = [250, 1000],
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!isTransient(err) || attempt >= delaysMs.length) throw err;
      const d = delaysMs[attempt];
      await new Promise((r) => setTimeout(r, d + Math.floor(Math.random() * d)));   // jitter: retries don't arrive together
    }
  }
}
