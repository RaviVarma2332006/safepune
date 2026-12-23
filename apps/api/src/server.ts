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
import { env } from '@/lib/env';

// ── Remaining imports ─────────────────────────────────────────────────────────
import http from 'http';
import { db }     from '@/lib/db';
// import { redis }  from '@/lib/redis'; // Bypassed for local development
import { createApp } from '@/app';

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
    console.error('Failed to connect to PostgreSQL — cannot start:', err);
    process.exit(1);
  }
  
  // ── Step 2: Verify Redis is reachable ───────────────────────────────────
  // try {
  //   await redis.checkConnection();
  // } catch (err) {
  //   console.error('Failed to connect to Redis – cannot start:', err);
  //   process.exit(1);
  // }

  // ── Step 3: Create the Express application ──────────────────────────────
  const app = createApp();

  // ── Step 4: Create the HTTP server ─────────────────────────────────────
  const server = http.createServer(app);

  // Attach socket.io to the same HTTP server for SOS WebSocket support
  // (socket.io setup is inside createApp() — imported via app.ts)

  // ── Step 5: Start listening ─────────────────────────────────────────────
  await new Promise<void>((resolve) => {
    server.listen(PORT, () => {
      console.log(`\n🛡️  SafePune API running at http://localhost:${PORT}`);
      console.log(`   Health: http://localhost:${PORT}/health`);
      console.log(`   Env:    ${env.NODE_ENV}\n`);
      resolve();
    });
  });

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
      // Step A: Stop accepting new HTTP connections
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      });
      console.log('HTTP server closed — no new connections accepted');

      // Step B: Close Redis connection
      // await redis.closeConnection(); // Bypassed for local development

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