#!/usr/bin/env node
/**
 * SafePune — demo reset (safe to run any number of times)
 *
 *   npm run demo:reset
 *
 * Puts the demo accounts back into their seeded state without touching
 * anything else:
 *   1. Redis: deletes the OTP keys of the 8 seeded phones (code hash, failed
 *      attempts, hourly request counter, 60 s cooldown) and the cached
 *      "recent reports" ticker.
 *   2. SOS: cancels every open (active / resolving) alert of the demo users.
 *   3. Reports: deletes reports filed by demo users in the last 24 hours whose
 *      description starts with "[TEST]" (only those; seeded reports stay).
 *   4. Ananya (+91 99000 00006): restores her 3 seeded trusted contacts and
 *      her seeded name and language.
 *
 * Reads DATABASE_URL / REDIS_URL / REDIS_KEY_PREFIX from apps/api/.env (an
 * already-set environment variable wins). Refuses to run when NODE_ENV is
 * production, and against a non-local database unless DEMO_RESET_ALLOW_REMOTE=1.
 *
 * Not reset here: the API's per-IP limiter for OTP requests lives in the API
 * process memory; restart `npm run dev` to clear it.
 */

'use strict';

const fs = require('fs');
const net = require('net');
const path = require('path');
const { Client } = require('pg');

const ROOT = path.resolve(__dirname, '..');
const ENV_FILE = path.join(ROOT, 'apps', 'api', '.env');

const DEMO_PHONES = Array.from({ length: 8 }, (_, i) => `+9199000000${String(i + 1).padStart(2, '0')}`);
const ANANYA = {
  phone: '+919900000006',
  fullName: 'Ananya Nair',
  language: 'en',
  // Same rows as database/seeds/01_users.sql.
  contacts: [
    { name: 'Aarti Nair',   phone: '+919900000100', relationship: 'mother',  priority: 1 },
    { name: 'Rohan Nair',   phone: '+919900000101', relationship: 'brother', priority: 2 },
    { name: 'Priya Sharma', phone: '+919900000005', relationship: 'friend',  priority: 3 },
  ],
};
const TEST_MARKER = '[TEST]';

function readEnv() {
  const env = {};
  if (fs.existsSync(ENV_FILE)) {
    for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return { ...env, ...process.env };
}

// ── Minimal Redis client (RESP over TCP, no dependency) ──────────────────────

function redisCommand(url, args) {
  return new Promise((resolve, reject) => {
    const u = new URL(url || 'redis://localhost:6379');
    const sock = net.createConnection({ host: u.hostname, port: Number(u.port || 6379) });
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('Redis timeout')); }, 5000);
    const encode = (parts) => `*${parts.length}\r\n${parts.map((p) => `$${Buffer.byteLength(String(p))}\r\n${p}\r\n`).join('')}`;
    let buf = '';
    let pending = u.password ? 2 : 1;
    sock.on('connect', () => {
      if (u.password) sock.write(encode(['AUTH', decodeURIComponent(u.password)]));
      sock.write(encode(args));
    });
    sock.on('data', (d) => {
      buf += d.toString();
      // Every reply used here is a single line: +OK, :<int>, -ERR.
      const lines = buf.split('\r\n').filter(Boolean);
      if (lines.length < pending) return;
      clearTimeout(timer);
      sock.end();
      const last = lines[pending - 1];
      if (last.startsWith('-')) reject(new Error(last.slice(1)));
      else resolve(last.startsWith(':') ? Number(last.slice(1)) : last.slice(1));
    });
    sock.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

// ── Steps ────────────────────────────────────────────────────────────────────

async function resetRedis(env) {
  const prefix = env.REDIS_KEY_PREFIX ?? 'sp:';
  const keys = [];
  for (const phone of DEMO_PHONES) {
    for (const k of [`otp:${phone}`, `otp:attempts:${phone}`, `otp:requests:${phone}`, `otp:cooldown:${phone}`]) keys.push(prefix + k);
  }
  keys.push(`${prefix}reports:recent:v1`);
  const deleted = await redisCommand(env.REDIS_URL, ['DEL', ...keys]);
  return `${deleted} key(s) deleted (OTP state of ${DEMO_PHONES.length} demo phones, recent-reports cache)`;
}

async function cancelOpenSos(db, userIds) {
  const r = await db.query(
    `UPDATE sos_alerts
        SET status = 'cancelled', cancelled_at = NOW(), cancelled_reason = 'demo-reset', updated_at = NOW()
      WHERE user_id = ANY($1::uuid[]) AND status IN ('active', 'resolving')
      RETURNING id`,
    [userIds],
  );
  return `${r.rowCount} open alert(s) cancelled`;
}

async function deleteTestReports(db, userIds) {
  const r = await db.query(
    `DELETE FROM user_reports
      WHERE reporter_user_id = ANY($1::uuid[])
        AND created_at > NOW() - INTERVAL '1 day'
        AND description LIKE $2
      RETURNING id`,
    [userIds, `${TEST_MARKER}%`],
  );
  return `${r.rowCount} test report(s) deleted (description starts with "${TEST_MARKER}", last 24 h)`;
}

async function restoreAnanya(db) {
  const u = await db.query('SELECT id FROM users WHERE phone = $1', [ANANYA.phone]);
  if (u.rowCount === 0) throw new Error(`${ANANYA.phone} not found: run npm run db:reset`);
  const userId = u.rows[0].id;

  const profile = await db.query(
    `UPDATE users SET full_name = $2, preferred_language = $3, updated_at = NOW()
      WHERE id = $1 AND (full_name IS DISTINCT FROM $2 OR preferred_language::text IS DISTINCT FROM $4)`,
    [userId, ANANYA.fullName, ANANYA.language, ANANYA.language],
  );

  const current = await db.query(
    `SELECT contact_name, contact_phone, relationship::text AS relationship, priority_order, notify_on_sos
       FROM emergency_contacts WHERE user_id = $1 ORDER BY priority_order`,
    [userId],
  );
  const same = current.rowCount === ANANYA.contacts.length && ANANYA.contacts.every((c, i) => {
    const row = current.rows[i];
    return row.contact_name === c.name && row.contact_phone === c.phone && row.relationship === c.relationship
      && row.priority_order === c.priority && row.notify_on_sos === true;
  });

  let contacts = 'contacts already as seeded (3)';
  if (!same) {
    await db.query('BEGIN');
    try {
      await db.query('DELETE FROM emergency_contacts WHERE user_id = $1', [userId]);
      for (const c of ANANYA.contacts) {
        await db.query(
          `INSERT INTO emergency_contacts (user_id, contact_name, contact_phone, relationship, notify_on_sos, priority_order)
           VALUES ($1, $2, $3, $4::contact_relationship, TRUE, $5)`,
          [userId, c.name, c.phone, c.relationship, c.priority],
        );
      }
      await db.query('COMMIT');
    } catch (e) {
      await db.query('ROLLBACK');
      throw e;
    }
    contacts = `contacts restored (${current.rowCount} before, ${ANANYA.contacts.length} seeded now)`;
  }
  return `${contacts}; profile ${profile.rowCount ? 'restored' : 'already as seeded'}`;
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const env = readEnv();
  if (env.NODE_ENV === 'production') {
    console.error('demo-reset: refusing to run with NODE_ENV=production.');
    process.exitCode = 1;
    return;
  }
  if (!env.DATABASE_URL) {
    console.error('demo-reset: DATABASE_URL is not set. Copy apps/api/.env.example to apps/api/.env first.');
    process.exitCode = 1;
    return;
  }
  const dbHost = new URL(env.DATABASE_URL).hostname;
  if (!['localhost', '127.0.0.1', '::1'].includes(dbHost) && env.DEMO_RESET_ALLOW_REMOTE !== '1') {
    console.error(`demo-reset: refusing to run against a non-local database (${dbHost}). Set DEMO_RESET_ALLOW_REMOTE=1 to override.`);
    process.exitCode = 1;
    return;
  }

  console.log(`SafePune demo reset (database ${dbHost})\n`);
  let failed = 0;
  const step = async (name, fn) => {
    try { console.log(`OK    ${name}: ${await fn()}`); }
    catch (e) { failed++; console.log(`FAIL  ${name}: ${e.message}`); }
  };

  const db = new Client({ connectionString: env.DATABASE_URL });
  try {
    await db.connect();
    const users = await db.query('SELECT id FROM users WHERE phone = ANY($1::text[])', [DEMO_PHONES]);
    const userIds = users.rows.map((r) => r.id);
    console.log(`found ${userIds.length} of ${DEMO_PHONES.length} demo users\n`);

    await step('SOS', () => cancelOpenSos(db, userIds));
    await step('Reports', () => deleteTestReports(db, userIds));
    await step('Ananya', () => restoreAnanya(db));
  } catch (e) {
    failed++;
    console.log(`FAIL  database: ${e.message} (is safepune-db up? docker compose up -d)`);
  } finally {
    await db.end().catch(() => undefined);
  }
  // Redis last, so the recent-reports cache is dropped after the deletes.
  await step('Redis', () => resetRedis(env));

  console.log(failed ? `\n${failed} step(s) failed` : '\nDemo state reset.');
  if (failed) process.exitCode = 1;
}

main();
