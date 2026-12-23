/**
 * Jest setupFiles: runs before each test file, before src/lib/env.ts parses
 * process.env (which exits the process when a required variable is missing).
 *
 * 1. Loads apps/api/.env when it exists (already-set variables win).
 * 2. Fills the three required variables that are still unset with the
 *    docker-compose defaults and a test-only secret, so the unit tests also
 *    run from a fresh clone without an .env (SKIP_DB_TESTS=1 skips the suites
 *    that need the containers).
 */
'use strict';

require('dotenv').config({ path: require('path').join(__dirname, '.env') });

const TEST_DEFAULTS = {
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/safepune',
  REDIS_URL: 'redis://localhost:6379',
  JWT_SECRET: 'test-only-secret-not-used-outside-jest-0123456789',
};

for (const [name, value] of Object.entries(TEST_DEFAULTS)) {
  if (!process.env[name]) process.env[name] = value;
}
