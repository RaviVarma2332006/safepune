#!/usr/bin/env node
/**
 * SafePune — route-planning load test
 * ===================================
 * Fires N different, uncached POST /routes/suggest requests at once (random
 * walking trips of 1.5–4 km inside central Pune) while busy-loop worker
 * threads keep every CPU core busy, then reports the status counts.
 *
 *   node scripts/routes-load-test.js [--n 10] [--busy <threads>] [--mode walking] [--out <dir>]
 *
 *   --busy 0   no CPU load (default: one thread per core)
 *   --out      also writes every 5xx response body to <dir>/5xx-<correlation id>.json
 *
 * Env: API_URL (default http://localhost:5000). Exit code 1 if any 5xx.
 * Mind the API's per-IP limit of 20 route requests per minute.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker, isMainThread, workerData } = require('worker_threads');

if (!isMainThread) {
  // Busy loop until the main thread says stop (or the deadline passes).
  const until = Date.now() + workerData.maxMs;
  const flag = new Int32Array(workerData.stop);
  let x = 0;
  while (Atomics.load(flag, 0) === 0 && Date.now() < until) {
    for (let i = 0; i < 1e6; i++) x = (x * 31 + i) % 1000003;
  }
  process.exit(0);
}

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}

const API = (process.env.API_URL || 'http://localhost:5000').replace(/\/$/, '');
const N = Number(arg('n', 10));
const BUSY = Number(arg('busy', os.cpus().length));
const MODE = arg('mode', 'walking');
const OUT = arg('out', null);
const REQUEST_TIMEOUT_MS = 180_000;

// Central Pune, well inside the API's bounds box (18.43–18.63, 73.73–73.99).
const BOX = { latMin: 18.47, latMax: 18.58, lngMin: 73.79, lngMax: 73.93 };

function randomTrip() {
  for (;;) {
    const lat = BOX.latMin + Math.random() * (BOX.latMax - BOX.latMin);
    const lng = BOX.lngMin + Math.random() * (BOX.lngMax - BOX.lngMin);
    const km = 1.5 + Math.random() * 2.5;
    const bearing = Math.random() * 2 * Math.PI;
    const dLat = (km / 111.32) * Math.cos(bearing);
    const dLng = (km / (111.32 * Math.cos((lat * Math.PI) / 180))) * Math.sin(bearing);
    const lat2 = lat + dLat;
    const lng2 = lng + dLng;
    if (lat2 > BOX.latMin && lat2 < BOX.latMax && lng2 > BOX.lngMin && lng2 < BOX.lngMax) {
      return { origin: `${lat.toFixed(5)},${lng.toFixed(5)}`, destination: `${lat2.toFixed(5)},${lng2.toFixed(5)}` };
    }
  }
}

async function one(i, trip) {
  const started = Date.now();
  try {
    const res = await fetch(`${API}/api/v1/routes/suggest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...trip, mode: MODE }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    const corr = res.headers.get('x-correlation-id') || json?.error?.correlationId || '-';
    if (res.status >= 500 && OUT) {
      fs.mkdirSync(OUT, { recursive: true });
      fs.writeFileSync(path.join(OUT, `5xx-${corr}.json`), text);
    }
    const d = json?.data;
    return {
      i, status: res.status, ms: Date.now() - started, corr,
      code: json?.error?.code ?? null,
      routes: d?.routes?.length ?? null,
      partial: d?.partial ?? null,
      skipped: d?.samples_skipped ?? null,
      cache: res.headers.get('x-cache'),
    };
  } catch (err) {
    return { i, status: 0, ms: Date.now() - started, corr: '-', code: err.name, routes: null, partial: null, skipped: null, cache: null };
  }
}

async function main() {
  const stop = new SharedArrayBuffer(4);
  const workers = Array.from({ length: BUSY }, () =>
    new Worker(__filename, { workerData: { stop, maxMs: REQUEST_TIMEOUT_MS + 30_000 } }));
  console.log(`SafePune routes load test: ${N} uncached ${MODE} requests at once, ${BUSY} busy-loop thread(s) on ${os.cpus().length} cores, API ${API}`);
  await new Promise((r) => setTimeout(r, 500));   // let the busy loops spin up

  const trips = Array.from({ length: N }, randomTrip);
  const t0 = Date.now();
  const results = await Promise.all(trips.map((t, i) => one(i + 1, t)));
  const wall = Date.now() - t0;

  Atomics.store(new Int32Array(stop), 0, 1);
  await Promise.all(workers.map((w) => new Promise((r) => w.once('exit', r))));

  for (const r of results) {
    const extra = r.status === 200
      ? `routes=${r.routes} partial=${r.partial} samples_skipped=${r.skipped} cache=${r.cache}`
      : `code=${r.code}`;
    console.log(`  #${String(r.i).padStart(2)}  HTTP ${r.status}  ${String(r.ms).padStart(6)} ms  ${extra}  corr=${r.corr}`);
  }
  const by = (f) => results.filter(f).length;
  const s5 = by((r) => r.status >= 500);
  console.log(`\n2xx=${by((r) => r.status >= 200 && r.status < 300)}  4xx=${by((r) => r.status >= 400 && r.status < 500)}  5xx=${s5}  other=${by((r) => r.status === 0)}  wall=${wall} ms`);
  process.exit(s5 > 0 ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(2); });
