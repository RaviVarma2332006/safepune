/**
 * SafePune — Redis Client
 * ========================
 * Creates and exports a single ioredis client shared across the API process.
 *
 * WHAT REDIS IS USED FOR IN SAFEPUNE:
 *   - Safety score cache      TTL 5 min  key: sp:score:{geohash}:{timeWindow}
 *   - OTP storage             TTL 5 min  key: sp:otp:{phone}
 *   - OTP attempt counter     TTL 15 min key: sp:otp:attempts:{phone}
 *   - Rate limiting           TTL varies key: sp:rl:{endpoint}:{ip}
 *   - Heatmap data cache      TTL 60 sec key: sp:heatmap:{type}:{days}
 *   - Emergency services cache TTL 24h   key: sp:emergency:{lat}:{lng}:{radius}
 *   - Refresh token blocklist  TTL 7d    key: sp:revoked:{tokenHash}
 *   - SOS ping throttle        TTL 1 s   key: sp:sos:ping:{alertId}
 *
 * USAGE:
 *   import { redis } from '@/lib/redis';
 *
 *   await redis.set('mykey', 'value', 300);   // Set with 5-min TTL
 *   const val = await redis.get('mykey');      // Get (returns null if missing)
 *   await redis.del('mykey');                  // Delete
 *   await redis.incr('counter', 60);           // Increment with TTL (rate limiting)
 */

import Redis, { RedisOptions } from 'ioredis';
import { env, isTest } from '@/lib/env';

// ── Configuration ─────────────────────────────────────────────────────────────

const REDIS_OPTIONS: RedisOptions = {
  // Connection string: redis://[:password@]host[:port][/db]
  // ioredis parses this automatically including TLS (rediss://)
  lazyConnect:  true,  // Don't connect until first command — allows the pool
                       // to be created synchronously and connected in server.ts

  keyPrefix:    env.REDIS_KEY_PREFIX, // All keys prefixed with 'sp:' by default

  // Retry strategy: exponential backoff capped at 3 seconds.
  // Returns null after 10 retries, which causes the client to stop retrying
  // and emit an 'error' event instead (prevents infinite retry loops).
  retryStrategy(times: number): number | null {
    if (times > 10) {
      console.error('❌  Redis: max retries exceeded — giving up');
      return null; // Stop retrying
    }
    const delay = Math.min(100 * Math.pow(2, times), 3000);
    console.warn(`⚠️   Redis: retry attempt ${times} in ${delay}ms`);
    return delay;
  },

  // How long (ms) to wait for a connection before giving up
  connectTimeout:  5000,

  // How long (ms) to wait for a command to complete
  commandTimeout:  3000,

  // Keep connection alive with periodic PING commands
  keepAlive:      30000,

  // Enable TLS for production ElastiCache
  tls: env.NODE_ENV === 'production' ? {} : undefined,

  // In test mode, use DB 1 to isolate from development data
  db: isTest ? 1 : 0,

  // Re-subscribe to channels on reconnect (used by socket.io Redis adapter)
  autoResubscribe: true,
  autoResendUnfulfilledCommands: true,

  // Disable offline queue in production — don't buffer commands when disconnected
  // In development, keep it enabled so the app still works during Redis restarts
  enableOfflineQueue: !isTest,

  // Connection name shown in Redis CLIENT LIST
  connectionName: `safepune-api-${env.NODE_ENV}`,
};

// ── Create client ─────────────────────────────────────────────────────────────
const client = new Redis(env.REDIS_URL, REDIS_OPTIONS);

// ── Event listeners ───────────────────────────────────────────────────────────

client.on('connect', () => {
  console.log('✅  Redis connected');
});

client.on('ready', () => {
  console.log('✅  Redis ready — accepting commands');
});

client.on('error', (err: Error) => {
  // Log but do not crash — Redis unavailability should degrade gracefully.
  // Score requests will fall through to database on cache miss.
  console.error('❌  Redis error:', err.message);
});

client.on('close', () => {
  console.warn('⚠️   Redis connection closed');
});

client.on('reconnecting', (delay: number) => {
  console.warn(`⚠️   Redis reconnecting in ${delay}ms`);
});

client.on('end', () => {
  console.warn('⚠️   Redis connection ended (no more reconnects)');
});

// ── Typed helper methods ──────────────────────────────────────────────────────
// These wrappers add:
//   - Automatic JSON serialisation/deserialisation
//   - Consistent error handling
//   - Type safety via generics

/**
 * Get a cached value by key.
 * Returns null if the key does not exist or has expired.
 *
 * @param key   Redis key (without the sp: prefix — that is added automatically)
 * @returns     Parsed value, or null if not found
 *
 * @example
 * const score = await redis.get<ScoreResult>('score:abc123:morning');
 */
async function get<T = string>(key: string): Promise<T | null> {
  try {
    const raw = await client.get(key);
    if (raw === null) return null;

    try {
      return JSON.parse(raw) as T;
    } catch {
      // Value is a plain string (not JSON) — return as-is
      return raw as unknown as T;
    }
  } catch (err) {
    console.error(`[redis] get("${key}") failed:`, (err as Error).message);
    return null; // Degrade gracefully — caller will treat as cache miss
  }
}

/**
 * Set a value with an optional TTL in seconds.
 * Values are automatically JSON-serialised if they are objects/arrays.
 *
 * @param key     Redis key
 * @param value   Value to store (string, number, object, array)
 * @param ttlSecs Time-to-live in seconds. Omit to store indefinitely.
 * @returns       'OK' on success, null on failure
 *
 * @example
 * await redis.set('score:abc123:morning', scoreResult, 300); // 5-min cache
 */
async function set(
  key:      string,
  value:    unknown,
  ttlSecs?: number,
): Promise<'OK' | null> {
  try {
    const serialised = typeof value === 'string'
      ? value
      : JSON.stringify(value);

    if (ttlSecs !== undefined && ttlSecs > 0) {
      return await client.setex(key, ttlSecs, serialised);
    }

    return await client.set(key, serialised);

  } catch (err) {
    console.error(`[redis] set("${key}") failed:`, (err as Error).message);
    return null; // Non-fatal — data will be recomputed on next request
  }
}

/**
 * Delete one or more keys.
 *
 * @param keys One or more Redis keys to delete
 * @returns    Number of keys actually deleted
 *
 * @example
 * await redis.del('score:abc123:morning');
 * await redis.del('score:abc123:morning', 'score:abc123:overall');
 */
async function del(...keys: string[]): Promise<number> {
  try {
    return await client.del(...keys);
  } catch (err) {
    console.error(`[redis] del(${keys.join(', ')}) failed:`, (err as Error).message);
    return 0;
  }
}

/**
 * Check if a key exists.
 *
 * @param key Redis key
 * @returns   true if the key exists and has not expired
 *
 * @example
 * if (await redis.exists('otp:+919876543210')) { ... }
 */
async function exists(key: string): Promise<boolean> {
  try {
    const count = await client.exists(key);
    return count > 0;
  } catch (err) {
    console.error(`[redis] exists("${key}") failed:`, (err as Error).message);
    return false;
  }
}

/**
 * Set the TTL on an existing key without changing its value.
 * Returns false if the key does not exist.
 *
 * @param key     Redis key
 * @param ttlSecs New TTL in seconds
 *
 * @example
 * await redis.expire('session:xyz', 900); // Reset to 15 minutes
 */
async function expire(key: string, ttlSecs: number): Promise<boolean> {
  try {
    const result = await client.expire(key, ttlSecs);
    return result === 1;
  } catch (err) {
    console.error(`[redis] expire("${key}") failed:`, (err as Error).message);
    return false;
  }
}

/**
 * Get remaining TTL of a key in seconds.
 * Returns -1 if no TTL is set, -2 if key does not exist.
 *
 * @example
 * const remainingSecs = await redis.ttl('otp:+919876543210');
 */
async function ttl(key: string): Promise<number> {
  try {
    return await client.ttl(key);
  } catch (err) {
    console.error(`[redis] ttl("${key}") failed:`, (err as Error).message);
    return -2;
  }
}

// INCR, then EXPIRE only when this INCR created the counter (or the key has
// somehow lost its TTL). One Lua script, so it is atomic. A plain
// INCR + EXPIRE pipeline restarts the window on every call: a user who keeps
// retrying would never get out of a lockout.
const INCR_FIXED_WINDOW = `
local v = redis.call('INCR', KEYS[1])
if v == 1 or redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return v`;

/**
 * Atomically increment a fixed-window counter: the TTL is set only when the
 * counter is created, so the window never slides.
 *
 * @param key     Redis key for the counter
 * @param ttlSecs TTL applied only when counter is created (value was 0)
 * @returns       New counter value after increment
 *
 * @example
 * const attempts = await redis.incr('otp:attempts:+91...', 900);
 * if (attempts > 5) throw new TooManyRequestsError();
 */
async function incr(key: string, ttlSecs: number): Promise<number> {
  try {
    // ioredis applies keyPrefix to KEYS passed to eval.
    const v = await client.eval(INCR_FIXED_WINDOW, 1, key, String(ttlSecs));
    return Number(v);
  } catch (err) {
    console.error(`[redis] incr("${key}") failed:`, (err as Error).message);
    return 0; // Return 0 so rate limiting fails open (allows the request)
  }
}

/**
 * SET key value EX ttl NX: true when the key was created, false when it
 * already existed. Used for cooldowns. Fails open (true) if Redis is down,
 * like incr().
 */
async function setNx(key: string, value: string, ttlSecs: number): Promise<boolean> {
  try {
    return (await client.set(key, value, 'EX', ttlSecs, 'NX')) === 'OK';
  } catch (err) {
    console.error(`[redis] setNx("${key}") failed:`, (err as Error).message);
    return true;
  }
}

const DELETE_IF_EQUALS = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;

/**
 * Atomically delete `key` only if it holds exactly `expected` (GET + DEL in
 * one Lua call). Of several concurrent callers with the right value exactly
 * one gets true: used to consume an OTP so it can only be redeemed once.
 * Fails closed (false) if Redis is down.
 */
async function deleteIfEquals(key: string, expected: string): Promise<boolean> {
  try {
    return Number(await client.eval(DELETE_IF_EQUALS, 1, key, expected)) === 1;
  } catch (err) {
    console.error(`[redis] deleteIfEquals("${key}") failed:`, (err as Error).message);
    return false;
  }
}

/**
 * Delete all keys matching a pattern.
 * Uses SCAN to avoid blocking the Redis server.
 * Use with caution — only in admin/migration contexts.
 *
 * @param pattern Glob pattern e.g. 'score:*' or 'heatmap:harassment:*'
 * @returns       Number of keys deleted
 *
 * @example
 * await redis.deletePattern('score:*'); // Flush all score cache
 */
async function deletePattern(pattern: string): Promise<number> {
  try {
    let cursor  = '0';
    let deleted = 0;

    do {
      const [nextCursor, keys] = await client.scan(
        cursor, 'MATCH', pattern, 'COUNT', 100
      );
      cursor = nextCursor;

      if (keys.length > 0) {
        // Keys returned by SCAN include the prefix added by ioredis.
        // We must remove the prefix before calling del to avoid double-prefixing.
        const unprefixed = keys.map((k) =>
          k.startsWith(env.REDIS_KEY_PREFIX) ? k.slice(env.REDIS_KEY_PREFIX.length) : k
        );
        deleted += await client.del(...unprefixed);
      }
    } while (cursor !== '0');

    return deleted;

  } catch (err) {
    console.error(`[redis] deletePattern("${pattern}") failed:`, (err as Error).message);
    return 0;
  }
}

// ── Startup connectivity check ────────────────────────────────────────────────

/**
 * Connect to Redis and verify the connection with PING.
 * Called by server.ts before starting the HTTP server.
 */
async function checkConnection(): Promise<void> {
  await client.connect();
  const pong = await client.ping();

  if (pong !== 'PONG') {
    throw new Error(`Redis PING returned unexpected response: ${pong}`);
  }

  console.log('✅  Redis connection verified (PING → PONG)');
}

// ── Graceful shutdown ─────────────────────────────────────────────────────────

/**
 * Quit the Redis connection gracefully.
 * Called by the SIGTERM handler in server.ts.
 * Unlike client.disconnect(), quit() sends QUIT to Redis first,
 * allowing in-flight commands to complete.
 */
async function closeConnection(): Promise<void> {
  console.log('Closing Redis connection...');
  await client.quit();
  console.log('✅  Redis connection closed');
}

// ── Health metrics ────────────────────────────────────────────────────────────

/**
 * Returns Redis connection status for the health check endpoint.
 */
function getStatus(): { status: string; keyPrefix: string } {
  return {
    status:    client.status, // 'connecting'|'connect'|'ready'|'close'|'end'
    keyPrefix: env.REDIS_KEY_PREFIX,
  };
}

// ── Named export object ───────────────────────────────────────────────────────

/**
 * The SafePune Redis interface.
 * Import this object wherever you need cache access.
 *
 * @example
 * import { redis } from '@/lib/redis';
 * const cached = await redis.get<ScoreResult>('score:abc123:overall');
 */
export const redis = {
  get,
  set,
  del,
  exists,
  expire,
  ttl,
  incr,
  setNx,
  deleteIfEquals,
  deletePattern,
  checkConnection,
  closeConnection,
  getStatus,

  /**
   * Raw ioredis client for advanced operations not covered by the helpers above
   * (e.g. ZADD/ZRANGE for sorted sets, LPUSH/LRANGE for lists, Pub/Sub).
   */
  client,
} as const;