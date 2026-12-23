#!/usr/bin/env node
/**
 * SafePune — demo warm-up (safe to run any number of times)
 *
 *   npm run demo:warm              (or: npm run preflight -- --warm)
 *   node scripts/demo-warm.js --hours 6
 *
 * Asks the RUNNING API for everything the demo shows, one request after
 * another, so the demo never waits on a cold cache:
 *   1. Routes (walking) for the three pairs in docs/demo-script.md, for the
 *      current IST hour and the next `--hours`-1 (route caches are per hour).
 *      Each place is resolved through GET /maps/search, exactly as picking the
 *      suggestion in the UI does, so the cache keys match.
 *   2. GET /scores at Shivajinagar for the same hours.
 *   3. GET /maps/heatmap for every chip (all, harassment, assault, theft, stalking).
 * Then extends those cache keys' TTL in Redis to 6 h (only these keys, only
 * for this run; normal requests keep their 5–10 min TTLs).
 *
 * Pacing: route requests start ≥ 3.5 s apart, so a warm-up stays under the
 * API's 20 route requests/minute/IP and the server's 1 request/s to the public
 * Valhalla server. A run with the default 6 hours takes about 1–1.5 minutes.
 *
 * Refuses to run when NODE_ENV=production. Exit code 1 if any step failed.
 */

'use strict';

const { readEnv, redisCommand, refuseInProduction } = require('./lib/demo-common');

const WARM_TTL_S = 6 * 60 * 60;
const ROUTE_SPACING_MS = 3_500;
const PAIRS = [
  ['Kothrud', 'Shivajinagar'],        // the main demo route
  ['Koregaon Park', 'Shivajinagar'],  // backup 1
  ['Budhwar Peth', 'Deccan'],         // backup 2
];
const SCORE_POINT = { name: 'Shivajinagar', lat: 18.5308, lng: 73.8474 };
const HEATMAP_TYPES = ['all', 'harassment', 'assault', 'theft', 'stalking'];
const HEATMAP_MONTHS = 6;   // the API's default window (what the page asks for)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function istHour(date = new Date()) {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(date));
}

async function warm(opts = {}) {
  const env = readEnv();
  const API = (opts.api || env.API_URL || `http://localhost:${env.PORT || 5000}`).replace(/\/$/, '');
  const prefix = env.REDIS_KEY_PREFIX ?? 'sp:';
  const hours = Math.max(1, Math.min(24, Number(opts.hours ?? 6)));
  const log = opts.log || console.log;
  let failed = 0;
  let lastRouteAt = 0;

  const ok = (name, detail) => log(`OK    ${name}${detail ? ` — ${detail}` : ''}`);
  const fail = (name, detail) => { failed++; log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); };

  async function getJson(url, init) {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(90_000) });
    const body = await res.json().catch(() => null);
    return { res, body };
  }
  async function extend(key) {
    const set = await redisCommand(env.REDIS_URL, ['EXPIRE', `${prefix}${key}`, String(WARM_TTL_S)]);
    if (set !== 1) throw new Error(`cache key ${key} not found (was the answer cached?)`);
  }

  const { body: modes } = await getJson(`${API}/api/v1/routes/modes`).catch((e) => ({ body: null, e }));
  const provider = modes?.data?.provider;
  if (!provider) {
    fail('API', `${API} did not answer GET /routes/modes; is \`npm run dev\` running?`);
    return { failed };
  }
  const startHour = istHour();
  const hourList = Array.from({ length: hours }, (_, i) => (startHour + i) % 24);
  log(`Warming ${PAIRS.length} route pairs × ${hours} hour(s) (IST h${hourList.join(', h')}), ${HEATMAP_TYPES.length} heatmap chips, 1 score point; cache TTL ${WARM_TTL_S / 3600} h\n`);

  // Places, resolved like the UI's suggestion pick (first result with that name).
  const places = new Map();
  for (const name of new Set(PAIRS.flat())) {
    try {
      const { body } = await getJson(`${API}/api/v1/maps/search?q=${encodeURIComponent(name.toLowerCase())}`);
      const hit = (body?.data?.results ?? []).find((r) => r.name === name) ?? body?.data?.results?.[0];
      if (!hit) throw new Error('no search result');
      places.set(name, hit);
    } catch (e) {
      fail(`search "${name}"`, e.message);
    }
  }

  for (const [from, to] of PAIRS) {
    const o = places.get(from);
    const d = places.get(to);
    if (!o || !d) { fail(`route ${from} → ${to}`, 'place not resolved'); continue; }
    for (const hour of hourList) {
      const name = `route ${from} → ${to} walking h${hour}`;
      let done = false;
      let reported = false;
      for (let attempt = 1; attempt <= 2 && !done; attempt++) {
        const wait = lastRouteAt + ROUTE_SPACING_MS - Date.now();
        if (wait > 0) await sleep(wait);
        lastRouteAt = Date.now();
        try {
          const { res, body } = await getJson(`${API}/api/v1/routes/suggest`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ origin: `${o.lat},${o.lng}`, destination: `${d.lat},${d.lng}`, mode: 'walking', hour }),
          });
          if (res.status === 429) {
            const resetS = Number(res.headers.get('ratelimit-reset') || 60);
            log(`      ${name}: rate-limited, waiting ${resetS} s`);
            await sleep(resetS * 1000);
            continue;
          }
          if (res.status !== 200) throw new Error(`HTTP ${res.status} ${body?.error?.code ?? ''}`.trim());
          const data = body.data;
          if (data.partial) {
            if (attempt === 1) { log(`      ${name}: partial answer (not cached), retrying in 5 s`); await sleep(5000); continue; }
            throw new Error('partial answer twice (database busy?)');
          }
          const key = `routes:v1:${data.provider}:walking:${data.origin.lat.toFixed(3)},${data.origin.lng.toFixed(3)}:` +
            `${data.destination.lat.toFixed(3)},${data.destination.lng.toFixed(3)}:h${hour}`;
          await extend(key);
          ok(name, `${data.routes.length} routes, ${res.headers.get('x-cache')} in ${data.timing_ms.total} ms`);
          done = true;
        } catch (e) {
          if (attempt === 2) { fail(name, e.message); reported = true; }
          else { log(`      ${name}: ${e.message}, retrying`); }
        }
      }
      if (!done && !reported) fail(name, 'gave up after 2 attempts');
    }
  }

  for (const hour of hourList) {
    const name = `score ${SCORE_POINT.name} h${hour}`;
    try {
      const { res, body } = await getJson(`${API}/api/v1/scores?lat=${SCORE_POINT.lat}&lng=${SCORE_POINT.lng}&hour=${hour}`);
      if (res.status !== 200) throw new Error(`HTTP ${res.status} ${body?.error?.code ?? ''}`.trim());
      const p = body.data.point;
      await extend(`score:v1:${p.lat.toFixed(3)}:${p.lng.toFixed(3)}:h${hour}`);
      ok(name, `score ${body.data.score}`);
    } catch (e) {
      fail(name, e.message);
    }
  }

  for (const type of HEATMAP_TYPES) {
    const name = `heatmap ${type}`;
    try {
      const { res, body } = await getJson(`${API}/api/v1/maps/heatmap?type=${type}`);
      if (res.status !== 200) throw new Error(`HTTP ${res.status} ${body?.error?.code ?? ''}`.trim());
      await extend(`heatmap:v1:${type}:${HEATMAP_MONTHS}:pune`);
      ok(name, `${body.data.count} points`);
    } catch (e) {
      fail(name, e.message);
    }
  }

  log(failed ? `\n${failed} warm-up step(s) failed` : `\nDemo caches warm for ${hours} h.`);
  return { failed };
}

module.exports = { warm };

if (require.main === module) {
  const env = readEnv();
  if (refuseInProduction(env, 'demo-warm')) {
    process.exitCode = 1;
  } else {
    const i = process.argv.indexOf('--hours');
    warm({ hours: i === -1 ? 6 : Number(process.argv[i + 1]) })
      .then(({ failed }) => { process.exitCode = failed ? 1 : 0; })
      .catch((e) => { console.error('demo-warm crashed:', e); process.exitCode = 1; });
  }
}
