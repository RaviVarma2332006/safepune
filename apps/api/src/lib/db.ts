/**
 * SafePune — PostgreSQL Connection Pool
 * ======================================
 * Creates and exports a single pg.Pool shared across the entire API process.
 * Never create a new Pool or Client elsewhere — always import from this module.
 *
 * WHAT THIS FILE DOES:
 *   1. Creates a pg.Pool with tuned settings for SafePune's workload
 *   2. Wraps pool.query() with structured logging and correlation ID support
 *   3. Attaches pool event listeners for observability
 *   4. Exports a graceful shutdown function called by server.ts on SIGTERM
 *   5. Exports a transaction helper for multi-statement operations
 *
 * POSTGIS:
 *   All spatial queries (ST_DWithin, ST_Distance, ST_MakePoint, etc.) work
 *   automatically once PostGIS is enabled on the database. The extension is
 *   enabled by the first migration (01_users.sql — CREATE EXTENSION postgis).
 *   No special pool configuration is needed.
 *
 * USAGE:
 *   import { db } from '@/lib/db';
 *
 *   // Simple query
 *   const result = await db.query('SELECT * FROM users WHERE id = $1', [userId]);
 *
 *   // Transaction
 *   const result = await db.transaction(async (client) => {
 *     await client.query('UPDATE safety_scores SET is_current=FALSE WHERE ...');
 *     const r = await client.query('INSERT INTO safety_scores ... RETURNING *');
 *     return r.rows[0];
 *   });
 */

import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { env, isTest } from '@/lib/env';

// ── AsyncLocalStorage for correlation ID propagation ─────────────────────────
// Allows the correlation ID set by the request middleware to flow automatically
// into database query logs without passing it through every function call.
import { AsyncLocalStorage } from 'async_hooks';

export const correlationStore = new AsyncLocalStorage<{ correlationId: string }>();

// ── Logger (inline to avoid circular dependency with logger.ts) ───────────────
function dbLog(level: 'info' | 'warn' | 'error', message: string, meta?: object) {
  const correlationId = correlationStore.getStore()?.correlationId ?? 'no-correlation';
  const entry = JSON.stringify({
    time:  new Date().toISOString(),
    level,
    component: 'db',
    correlationId,
    message,
    ...meta,
  });
  if (level === 'error') process.stderr.write(entry + '\n');
  else if (env.LOG_LEVEL === 'debug' || env.LOG_LEVEL === 'trace') {
    process.stdout.write(entry + '\n');
  }
}

// ── Pool configuration ────────────────────────────────────────────────────────

const POOL_CONFIG = {
  connectionString: env.DATABASE_URL,

  // Maximum number of clients in the pool.
  // Rule of thumb: (number of CPU cores × 2) + effective_spindle_count
  // For a 2-core RDS t3.medium, max 20 is appropriate.
  max: isTest ? 5 : env.DATABASE_POOL_MAX,

  // Keep a few connections open when idle. Opening a connection is the slow
  // part when the machine is busy: a burst after a quiet spell (idle clients
  // closed after DATABASE_IDLE_TIMEOUT_MS) used to need up to `max` new
  // connections at once, and any that took > connectionTimeoutMillis failed.
  min: isTest ? 0 : Math.min(4, env.DATABASE_POOL_MAX),

  // How long a client can sit idle before being closed and removed from pool.
  // Prevents stale connections on databases that close idle connections.
  idleTimeoutMillis: env.DATABASE_IDLE_TIMEOUT_MS,

  // How long to wait for a client to become available before throwing.
  // SafePune's SOS endpoint has a 500ms SLA, so keep this tight.
  connectionTimeoutMillis: 3000,

  // Abort queries that run longer than this many milliseconds.
  // Prevents runaway spatial queries from exhausting the pool.
  statement_timeout: env.DATABASE_STATEMENT_TIMEOUT_MS,

  // Application name shown in pg_stat_activity — useful for debugging.
  application_name: `safepune-api-${env.NODE_ENV}`,

  // SSL configuration: required for production RDS, disabled locally.
  ssl: env.NODE_ENV === 'production'
    ? { rejectUnauthorized: true }
    : false,
} as const;

// ── Create the pool ───────────────────────────────────────────────────────────
const pool = new Pool(POOL_CONFIG);

// ── Pool event listeners ──────────────────────────────────────────────────────

pool.on('connect', (client: PoolClient) => {
  dbLog('info', 'New client connected to PostgreSQL pool', {
    totalCount:   pool.totalCount,
    idleCount:    pool.idleCount,
    waitingCount: pool.waitingCount,
  });

  // Set session-level statement timeout for every new connection.
  // This is a safety net in addition to the pool-level setting above.
  client.query(`SET statement_timeout = ${env.DATABASE_STATEMENT_TIMEOUT_MS}`).catch((err) => {
    dbLog('warn', 'Failed to set statement_timeout on new connection', { error: err.message });
  });
});

pool.on('error', (err: Error, client: PoolClient) => {
  dbLog('error', 'Unexpected error on idle PostgreSQL client', {
    error:   err.message,
    stack:   err.stack,
  });
  // Do not crash the process — pg handles client removal automatically.
  // Log and alert; the pool will create a new client on next acquire.
});

pool.on('acquire', (_client: PoolClient) => {
  dbLog('info', 'Client acquired from pool', {
    totalCount:   pool.totalCount,
    idleCount:    pool.idleCount,
    waitingCount: pool.waitingCount,
  });
});

pool.on('remove', (_client: PoolClient) => {
  dbLog('info', 'Client removed from pool', {
    totalCount: pool.totalCount,
  });
});

// ── Type helpers ──────────────────────────────────────────────────────────────

/** Options for a parameterised query */
export interface QueryOptions {
  /** SQL string with $1, $2, ... placeholders */
  text:   string;
  /** Parameter values corresponding to the placeholders */
  values?: unknown[];
  /** Optional name for prepared statement caching */
  name?:  string;
}

// ── Core query function ───────────────────────────────────────────────────────

/**
 * Execute a parameterised SQL query against the pool.
 *
 * Acquires a client from the pool, runs the query, releases the client,
 * and returns the full QueryResult. Logs the query duration and any errors.
 *
 * @param text   SQL string with $1, $2, ... placeholders
 * @param values Parameter values (NEVER interpolate user input into the SQL string)
 * @returns      pg QueryResult containing rows, rowCount, fields, etc.
 *
 * @throws Will rethrow any database error after logging it with correlation ID
 *
 * @example
 * const result = await db.query(
 *   'SELECT * FROM users WHERE phone = $1 AND deleted_at IS NULL',
 *   ['+919876543210']
 * );
 * const user = result.rows[0];
 */
async function query<T extends QueryResultRow = QueryResultRow>(
  text:    string,
  values?: unknown[],
): Promise<QueryResult<T>> {
  const startTime     = Date.now();
  const correlationId = correlationStore.getStore()?.correlationId ?? 'no-correlation';

  dbLog('info', 'Executing query', {
    correlationId,
    // Truncate long SQL in logs to keep them readable
    sql:        text.length > 120 ? text.substring(0, 120) + '...' : text,
    paramCount: values?.length ?? 0,
  });

  try {
    const result = await pool.query<T>(text, values);

    dbLog('info', 'Query completed', {
      correlationId,
      durationMs: Date.now() - startTime,
      rowCount:   result.rowCount,
    });

    return result;

  } catch (err) {
    const error = err as Error & { code?: string; detail?: string };

    dbLog('error', 'Query failed', {
      correlationId,
      durationMs: Date.now() - startTime,
      error:      error.message,
      pgCode:     error.code,     // PostgreSQL error code (e.g. '23505' = unique violation)
      pgDetail:   error.detail,   // Constraint detail (useful for debugging FK violations)
      sql:        text.length > 120 ? text.substring(0, 120) + '...' : text,
    });

    throw err; // Re-throw so the service/controller can handle it
  }
}

// ── Transaction helper ────────────────────────────────────────────────────────

/**
 * Execute multiple queries inside a single PostgreSQL transaction.
 *
 * The callback receives a PoolClient with BEGIN already called.
 * If the callback throws, the transaction is automatically rolled back.
 * If the callback returns successfully, the transaction is committed.
 * The client is always released back to the pool regardless of outcome.
 *
 * @param callback Function receiving the transaction client
 * @returns        Whatever the callback returns
 *
 * @example
 * const newScore = await db.transaction(async (client) => {
 *   // Mark old score as not current
 *   await client.query(
 *     'UPDATE safety_scores SET is_current=FALSE WHERE location_id=$1 AND time_window=$2',
 *     [locationId, timeWindow]
 *   );
 *   // Insert new score (trigger also handles this, but explicit is clearer)
 *   const r = await client.query(
 *     'INSERT INTO safety_scores (location_id, score, time_window, ...) VALUES ($1,$2,$3,...) RETURNING *',
 *     [locationId, score, timeWindow, ...]
 *   );
 *   return r.rows[0];
 * });
 */
async function transaction<T>(
  callback: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;

  } catch (err) {
    await client.query('ROLLBACK');

    dbLog('error', 'Transaction rolled back', {
      error: (err as Error).message,
    });

    throw err;

  } finally {
    // Always release — even if commit/rollback fails
    client.release();
  }
}

// ── Pool metrics (for health check endpoint) ──────────────────────────────────

/**
 * Returns current pool statistics.
 * Exposed by GET /health to detect pool exhaustion.
 */
function getPoolMetrics() {
  return {
    totalCount:   pool.totalCount,   // Connected clients (active + idle)
    idleCount:    pool.idleCount,    // Clients waiting for a query
    waitingCount: pool.waitingCount, // Requests waiting for a free client
    maxCount:     POOL_CONFIG.max,
  };
}

// ── Startup connectivity check ────────────────────────────────────────────────

/**
 * Verify that PostgreSQL is reachable and PostGIS is installed.
 * Called by server.ts before starting the HTTP server.
 * Throws an error (which crashes startup) if the database is unreachable.
 */
async function checkConnection(): Promise<void> {
  const result = await query<{ now: string; postgis: string }>(
    "SELECT NOW() AS now, PostGIS_version() AS postgis",
  );

  const { now, postgis } = result.rows[0];

  dbLog('info', 'PostgreSQL connection verified', {
    serverTime: now,
    postgis,
    pool:       getPoolMetrics(),
  });

  console.log(`✅  PostgreSQL connected — PostGIS ${postgis}`);
}

// ── Graceful shutdown ─────────────────────────────────────────────────────────

/**
 * Close all pool connections gracefully.
 * Called by the SIGTERM handler in server.ts to allow in-flight queries
 * to complete before the process exits.
 */
async function closePool(): Promise<void> {
  dbLog('info', 'Closing PostgreSQL connection pool...');
  await pool.end();
  dbLog('info', 'PostgreSQL pool closed');
  console.log('✅  PostgreSQL pool closed');
}

// ── Named export object ───────────────────────────────────────────────────────

/**
 * The SafePune database interface.
 * Import this object wherever you need database access.
 *
 * @example
 * import { db } from '@/lib/db';
 * const result = await db.query('SELECT ...', [...]);
 */
export const db = {
  query,
  transaction,
  getPoolMetrics,
  checkConnection,
  closePool,

  /**
   * Expose the raw pool for advanced use cases (e.g. streaming large result sets).
   * Prefer db.query() for all normal operations.
   */
  pool,
} as const;