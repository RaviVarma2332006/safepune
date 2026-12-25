#!/usr/bin/env node
/**
 * SafePune — pre-demo checker
 * ===========================
 *   npm run preflight
 *   npm run preflight -- --warm     first warms the demo caches (scripts/demo-warm.js:
 *                                   routes, score, heatmap chips, TTL 6 h), then checks
 *
 * Prints PASS/FAIL per check against the RUNNING stack (Docker + `npm run dev`)
 * and exits 1 if anything fails, with a one-line fix hint per failure.
 * Read-only without --warm: it changes no data (it may add a score or route to the cache).
 * With --warm it only fills caches.
 *
 * Config: apps/api/.env (DATABASE_URL, REDIS_URL, PORT); environment
 * variables win. API_URL (default http://localhost:<PORT|5000>) and WEB_URL
 * (default http://localhost:3000) can be overridden.
 */

'use strict';

const fs = require('fs');
const net = require('net');
const path = require('path');
const { execFileSync } = require('child_process');
const { Client } = require('pg');
const { checkLive } = require('./check-links');

const ROOT = path.resolve(__dirname, '..');
const ENV_FILE = path.join(ROOT, 'apps', 'api', '.env');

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

const env = readEnv();
const API = (env.API_URL || `http://localhost:${env.PORT || 5000}`).replace(/\/$/, '');
const WEB = (env.WEB_URL || 'http://localhost:3000').replace(/\/$/, '');
const DEMO_PHONES = ['+919900000006', '+919900000007', '+919900000008'];
const WARM = process.argv.includes('--warm');

const results = [];
function report(ok, name, detail, hint) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok && hint) console.log(`      fix: ${hint}`);
}

async function check(name, hint, fn) {
  try {
    const detail = await fn();
    report(true, name, detail);
  } catch (err) {
    // A network error means the server isn't there: the feature hint would mislead.
    const unreachable = err instanceof TypeError && /fetch failed/.test(err.message);
    const target = err && err.unreachableHint;
    report(false, name, (err && err.message) || String(err), (err && err.hint) || (unreachable && target ? target : hint));
  }
}

async function getJson(url, init, timeoutMs = 15000) {
  let res;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    err.unreachableHint = `nothing answers at ${new URL(url).origin}: start the stack with \`npm run dev\``;
    throw err;
  }
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) throw new Error(`HTTP ${res.status}${body?.error?.code ? ` ${body.error.code}` : ''}`);
  return body;
}

const LATENCY_LIMIT_MS = 500;
const HANG_MS          = 2500;   // a hanging connection must FAIL within 3 s
const SCORES_LIMIT_MS  = 2000;

function slowError(url, message) {
  const err = new Error(message);
  const { hostname } = new URL(url);
  err.hint = hostname === 'localhost'
    ? 'localhost may be hanging on IPv6: use 127.0.0.1 in DATABASE_URL and REDIS_URL (apps/api/.env), then restart `npm run dev`'
    : `${hostname} is slow to answer: close heavy programs, or restart Docker Desktop`;
  return err;
}

/** Time fn() against LATENCY_LIMIT_MS; give up after HANG_MS even if it never settles. */
async function checkLatency(url, fn) {
  const t0 = performance.now();
  let timer;
  const hang = new Promise((_, reject) => {
    timer = setTimeout(() => reject(slowError(url, `no answer after ${HANG_MS} ms`)), HANG_MS);
  });
  try { await Promise.race([fn(), hang]); } finally { clearTimeout(timer); }
  const ms = Math.round(performance.now() - t0);
  if (ms > LATENCY_LIMIT_MS) throw slowError(url, `took ${ms} ms (limit ${LATENCY_LIMIT_MS} ms)`);
  return `${ms} ms`;
}

/** Connect + SELECT 1, as a fresh API pool connection would. */
async function dbPing(url) {
  const c = new Client({ connectionString: url });
  c.on('error', () => {});   // the socket is destroyed below when the server never answers
  const kill = setTimeout(() => c.connection.stream.destroy(), HANG_MS + 100);
  try {
    await c.connect();
    await c.query('SELECT 1');
    await c.end();
  } finally { clearTimeout(kill); }
}

function redisPing(url) {
  return new Promise((resolve, reject) => {
    const u = new URL(url || 'redis://localhost:6379');
    const sock = net.createConnection({ host: u.hostname, port: Number(u.port || 6379) });
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('timeout')); }, HANG_MS + 100);
    let buf = '';
    sock.on('connect', () => {
      if (u.password) sock.write(`AUTH ${decodeURIComponent(u.password)}\r\n`);
      sock.write('PING\r\n');
    });
    sock.on('data', (d) => {
      buf += d.toString();
      if (buf.includes('+PONG')) { clearTimeout(timer); sock.end(); resolve('PONG'); }
      else if (buf.startsWith('-')) { clearTimeout(timer); sock.end(); reject(new Error(buf.trim())); }
    });
    sock.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

async function main() {
  console.log(`SafePune preflight — API ${API}, web ${WEB}\n`);

  // ── Infrastructure ─────────────────────────────────────────────────────────
  for (const c of ['safepune-db', 'safepune-redis']) {
    await check(`Docker container ${c} running`, 'start Docker Desktop, then `docker compose up -d` in the repo root', async () => {
      const out = execFileSync('docker', ['inspect', '-f', '{{.State.Status}}', c], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      if (out !== 'running') throw new Error(`state: ${out}`);
      return out;
    });
  }
  // Same URLs as the API: apps/api/.env, with real environment variables winning.
  const redisUrl = env.REDIS_URL || 'redis://127.0.0.1:6379';
  await check(`Redis PING under ${LATENCY_LIMIT_MS} ms`, 'check REDIS_URL in apps/api/.env and that safepune-redis is up', () => checkLatency(redisUrl, () => redisPing(redisUrl)));
  await check(`Database SELECT 1 under ${LATENCY_LIMIT_MS} ms`, 'check DATABASE_URL in apps/api/.env and `docker compose up -d`', () => checkLatency(env.DATABASE_URL, () => dbPing(env.DATABASE_URL)));
  await check('API /health ok', 'start the stack with `npm run dev` (API on :5000)', async () => {
    const h = await getJson(`${API}/health`);
    if (h.status !== 'ok') throw new Error(`status ${h.status}: ${JSON.stringify(h.checks)}`);
    return `postgres ${h.checks?.postgres?.status}, redis ${h.checks?.redis?.status}`;
  });
  await check('Web / returns 200', 'start the stack with `npm run dev` (web on :3000)', async () => {
    const res = await fetch(`${WEB}/`, { signal: AbortSignal.timeout(60000) });
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    return 'HTTP 200';
  });

  await check('Every page loads (200, or a redirect to /login)', 'open the page in the browser and look at the web terminal; `npm run check:links -- --live` lists every page', async () => {
    const pages = await checkLive(WEB);
    const bad = pages.filter((p) => !p.ok);
    if (bad.length) throw new Error(bad.map((p) => `${p.route}: ${p.status || p.note}`).join(', '));
    return `${pages.length} pages`;
  });

  // ── Database contents ─────────────────────────────────────────────────────
  const db = new Client({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: HANG_MS, query_timeout: 15000 });
  let dbOk = true;
  try { await db.connect(); } catch (err) {
    dbOk = false;
    report(false, 'Database connection', err.message, 'check DATABASE_URL in apps/api/.env and `docker compose up -d`');
  }
  if (dbOk) {
    const count = async (sql) => Number((await db.query(sql)).rows[0].n);
    const seedHint = 'run `npm run db:reset` (rebuilds the schema and seeds; deletes local data)';
    await check('DB: locations >= 10', seedHint, async () => {
      const n = await count('SELECT COUNT(*) AS n FROM locations'); if (n < 10) throw new Error(`${n} rows`); return `${n} rows`;
    });
    for (const t of ['police_stations', 'hospitals', 'crime_records']) {
      await check(`DB: ${t} seeded`, seedHint, async () => {
        const n = await count(`SELECT COUNT(*) AS n FROM ${t}`); if (n < 1) throw new Error('empty'); return `${n} rows`;
      });
    }
    await check('DB: demo login user exists (Ananya Nair, +91 99000 00006, with contacts)', seedHint, async () => {
      const r = await db.query(
        `SELECT u.is_active, COUNT(c.id) AS contacts FROM users u
           LEFT JOIN emergency_contacts c ON c.user_id = u.id
          WHERE u.phone = $1 AND u.deleted_at IS NULL GROUP BY u.id`, ['+919900000006']);
      if (!r.rows[0]) throw new Error('user missing');
      if (!r.rows[0].is_active) throw new Error('user is suspended');
      if (Number(r.rows[0].contacts) < 1) throw new Error('no emergency contacts');
      return `active, ${r.rows[0].contacts} contacts`;
    });
    await check('DB: email login migration (014) applied', 'run `npm run db:migrate`', async () => {
      const r = await db.query(
        `SELECT COUNT(*) AS n FROM information_schema.columns
          WHERE table_name = 'users' AND column_name IN ('email', 'email_verified_at')`);
      if (Number(r.rows[0].n) !== 2) throw new Error('users.email / email_verified_at missing');
      return 'users.email, email_verified_at';
    });
    await check('No SOS alert left open for the demo users', 'resolve it in the app (I\'m safe) or: UPDATE sos_alerts SET status=\'cancelled\', cancelled_at=NOW() WHERE status IN (\'active\',\'resolving\')', async () => {
      const r = await db.query(
        `SELECT u.full_name FROM sos_alerts a JOIN users u ON u.id = a.user_id
          WHERE a.status IN ('active', 'resolving') AND u.phone = ANY($1::text[])`, [DEMO_PHONES]);
      if (r.rows.length) throw new Error(`open for ${r.rows.map((x) => x.full_name).join(', ')}`);
      return 'none open';
    });
    await db.end();
  }

  // ── API features used in the demo ─────────────────────────────────────────
  await check('GET /scores at 18.5167,73.8562', 'check the API terminal for errors; `npm run db:reset` if locations are missing', async () => {
    const b = await getJson(`${API}/api/v1/scores?lat=18.5167&lng=73.8562`);
    if (typeof b.data?.score !== 'number') throw new Error('no numeric score');
    return `score ${b.data.score} (${b.data.label ?? b.data.category ?? ''}) near ${b.data.location?.name ?? '?'}`;
  });
  await check(`GET /scores (uncached point) under ${SCORES_LIMIT_MS / 1000} s`, 'if the database check above also fails, fix that first; otherwise look at the API terminal and apps/api/logs/error.log', async () => {
    // Scores are cached per ~100 m: a random central point shows the real speed, not the cache's.
    const lat = (18.50 + Math.random() * 0.04).toFixed(3);
    const lng = (73.83 + Math.random() * 0.05).toFixed(3);
    const t0 = performance.now();
    await getJson(`${API}/api/v1/scores?lat=${lat}&lng=${lng}`, undefined, SCORES_LIMIT_MS + 500);
    const ms = Math.round(performance.now() - t0);
    if (ms >= SCORES_LIMIT_MS) throw new Error(`took ${ms} ms`);
    return `${ms} ms at ${lat},${lng}`;
  });
  await check('GET /maps/heatmap?type=all has points', 'run `npm run db:reset` to load the crime samples', async () => {
    const b = await getJson(`${API}/api/v1/maps/heatmap?type=all`);
    const n = b.data?.points?.length ?? 0;
    if (n < 1) throw new Error('0 points');
    return `${n} points`;
  });
  await check('GET /maps/search?q=kothrud returns results', 'search uses seeded locations first; if empty, run `npm run db:reset`', async () => {
    const b = await getJson(`${API}/api/v1/maps/search?q=kothrud`);
    const n = b.data?.results?.length ?? 0;
    if (n < 1) throw new Error('0 results');
    return `${n} results (provider ${b.data.provider}), first: ${b.data.results[0].name}`;
  });
  await check('POST /routes/suggest walking Kothrud -> Shivajinagar has 2+ routes', 'needs internet: the public Valhalla server may be down or rate-limited; retry in a minute', async () => {
    const b = await getJson(`${API}/api/v1/routes/suggest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin: '18.5074,73.8077', destination: '18.5308,73.8475', mode: 'walking' }),
    });
    const n = b.data?.routes?.length ?? 0;
    if (n < 2) throw new Error(`${n} route(s)`);
    return `${n} routes, best avg ${b.data.routes[0].avg_score} (${b.data.timing_ms?.total ?? '?'} ms)`;
  });

  if (WARM) {
    console.log('\nWarm-up (--warm):');
    const { warm } = require('./demo-warm');
    await check('Demo caches warmed (3 route pairs, score, 5 heatmap chips; TTL 6 h)', 'see the FAIL lines above; usually the public Valhalla server is slow: run `npm run demo:warm` again', async () => {
      const { failed: n } = await warm({ api: API, log: (line) => console.log(`      ${line}`) });
      if (n) throw new Error(`${n} warm-up step(s) failed`);
      return 'done';
    });
  }

  const failed = results.filter((ok) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed${failed ? ` — ${failed} FAILED` : ''}`);
  // exitCode, not process.exit(): exiting while fetch sockets close trips a
  // libuv assertion on Windows (exit code 127 instead of 1).
  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => {
  console.error('preflight crashed:', err);
  process.exitCode = 1;
});
