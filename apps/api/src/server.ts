/**
 * SafePune — Server Entry Point
 * ==============================
 * This is the first file Node.js executes when the API starts.
 *
 * STARTUP SEQUENCE:
 * 1. env.ts validates all environment variables (exits if any are missing)
 * 2. PostgreSQL connection pool is created and verified
 * 3. Redis client connects and pings
 * 4. Express app is created and all middleware/routes are mounted
 * 5. HTTP server starts listening on PORT
 * 6. SIGTERM/SIGINT handlers are registered for graceful shutdown
 *
 * GRACEFUL SHUTDOWN:
 * When Kubernetes/ECS sends SIGTERM (during a deployment or scale-down):
 * 1. Stop accepting new connections (server.close())
 * 2. Wait for in-flight requests to complete (max 10 seconds)
 * 3. Close Redis connection
 * 4. Close PostgreSQL pool
 * 5. Exit with code 0
 *
 * This ensures that:
 * - No requests are dropped mid-flight during deployments
 * - Database connections are released cleanly
 * - No "connection reset" errors appear in client logs
 */

// ── Import env FIRST — exits if any required variable is missing ──────────────
import { env, missingSmtpVars } from '@/lib/env';

// ── Remaining imports ─────────────────────────────────────────────────────────
import http from 'http';
import { db }     from '@/lib/db';
import { redis }  from '@/lib/redis';
import { createApp } from '@/app';
import { logger } from '@/lib/logger';
import { initSocketServer, closeSocketServer } from '@/lib/socket';

// ── Constants ─────────────────────────────────────────────────────────────────
const PORT                   = env.PORT;
const GRACEFUL_SHUTDOWN_MS   = 10_000; // 10 seconds max for in-flight requests

// ── Main startup function ─────────────────────────────────────────────────────

async function start(): Promise<void> {
  console.log(`SafePune API starting on port ${PORT} in ${env.NODE_ENV} mode...`);

  // ── Step 1: Verify PostgreSQL is reachable ──────────────────────────────
  try {
    await db.checkConnection();
  } catch (err) {
    failStartup('PostgreSQL', env.DATABASE_URL, err, 'docker compose up -d db   (then: npm run db:reset)');
  }

  // ── Step 2: Verify Redis is reachable ───────────────────────────────────
  try {
    await redis.checkConnection();
  } catch (err) {
    failStartup('Redis', env.REDIS_URL, err, 'docker compose up -d redis');
  }

  // ── Step 3: Create the Express application ──────────────────────────────
  const app = createApp();

  // ── Step 4: Create the HTTP server ─────────────────────────────────────
  const server = http.createServer(app);

  // Attach socket.io (live SOS) to the same HTTP server, before listening.
  await initSocketServer(server);

  // ── Step 5: Start listening ─────────────────────────────────────────────
  await new Promise<void>((resolve) => {
    // Without API_HOST Node picks its default (every address, IPv6 and IPv4).
    server.listen({ port: PORT, host: env.API_HOST }, () => {
      console.log(`\n🛡️  SafePune API running at http://localhost:${PORT}`);
      console.log(`   Health: http://localhost:${PORT}/health`);
      console.log(`   Env:    ${env.NODE_ENV}\n`);
      resolve();
    });
  });

  logLoginWarnings();
  if (env.ALLOW_LAN_ORIGINS) {
    logger.warn('ALLOW_LAN_ORIGINS is on: the web app may call this API from any private network address on port 3000');
  }

  // ── Step 6: Register graceful shutdown handlers ─────────────────────────
  const shutdown = createShutdownHandler(server);
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT',  () => shutdown('SIGINT'));

  // Catch unhandled promise rejections — log and exit
  process.on('unhandledRejection', (reason, promise) => {
    console.error('Unhandled promise rejection — exiting:', reason, promise);
    process.exit(1);
  });

  // Catch uncaught exceptions — log and exit
  process.on('uncaughtException', (err) => {
    console.error('Uncaught exception — exiting:', err);
    process.exit(1);
  });
}

// ── Login configuration warnings ──────────────────────────────────────────────

function logLoginWarnings(): void {
  if (env.PHONE_OTP_MODE === 'demo') {
    logger.warn(
      { phoneOtpMode: 'demo', env: env.NODE_ENV },
      'DEMO LOGIN IS ON (PHONE_OTP_MODE=demo): anyone can sign in as the seeded ordinary users '
      + 'with the fixed code. Never use this on a real deployment.',
    );
  }
  if (env.PHONE_OTP_MODE === 'sms') {
    logger.warn('PHONE_OTP_MODE=sms is not implemented: phone login answers NOT_IMPLEMENTED');
  }
  if (env.EMAIL_PROVIDER === 'smtp') {
    const missing = missingSmtpVars(env);
    if (missing.length > 0) {
      logger.warn({ missing }, 'EMAIL_PROVIDER=smtp but SMTP settings are missing: email login answers EMAIL_NOT_CONFIGURED');
    }
  }
}

// ── Startup failure ───────────────────────────────────────────────────────────

/** host:port of a connection URL — never the user or password. */
function describeTarget(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}:${parsed.port || '(default port)'}`;
  } catch {
    return '(unparseable URL)';
  }
}

/**
 * Readable one-line reason. Node reports a refused "localhost" connect as an
 * AggregateError (one error per IPv6/IPv4 attempt) with an empty message, so
 * dig out the socket error codes instead.
 */
function describeError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const inner = err instanceof AggregateError ? err.errors : [err];
  const codes = inner
    .map((e: unknown) => (e as NodeJS.ErrnoException | undefined)?.code)
    .filter((c): c is string => Boolean(c));
  const unique = [...new Set(codes)];
  const message = err.message || (inner[0] instanceof Error ? inner[0].message : '') || err.name;
  return unique.length > 0 ? `${unique.join(', ')} — ${message}` : message;
}

function failStartup(service: string, url: string, err: unknown, hint: string): never {
  const reason = describeError(err);
  console.error(`\n❌  SafePune API cannot start: ${service} is unreachable at ${describeTarget(url)}`);
  console.error(`   Reason: ${reason}`);
  console.error(`   Fix:    ${hint}\n`);
  process.exit(1);
}

// ── Graceful shutdown handler ─────────────────────────────────────────────────

function createShutdownHandler(server: http.Server) {
  return async function shutdown(signal: string): Promise<void> {
    console.log(`\n⏳  Received ${signal} — shutting down gracefully...`);

    // Force exit if graceful shutdown takes too long
    const forceExitTimer = setTimeout(() => {
      console.error('❌  Graceful shutdown timed out — forcing exit');
      process.exit(1);
    }, GRACEFUL_SHUTDOWN_MS);

    // Allow the timer to be garbage collected if shutdown completes early
    forceExitTimer.unref();

    try {
      // Step A: Disconnect socket.io clients; io.close() also closes the HTTP server.
      await closeSocketServer();
      // Stop accepting new HTTP connections (if socket.io did not already).
      if (server.listening) {
        await new Promise<void>((resolve, reject) => {
          server.close((err) => {
            if (err) reject(err);
            else resolve();
          });
        });
      }
      console.log('HTTP server closed — no new connections accepted');

      // Step B: Close Redis connection
      await redis.closeConnection();

      // Step C: Close PostgreSQL pool
      await db.closePool();

      console.log('✅  Graceful shutdown complete\n');

      clearTimeout(forceExitTimer);
      process.exit(0);

    } catch (err) {
      console.error('Error during graceful shutdown:', err);
      process.exit(1);
    }
  };
}

// ── Run ───────────────────────────────────────────────────────────────────────
start().catch((err) => {
  console.error('Fatal error during startup:', err);
  process.exit(1);
});