/**
 * SafePune — Service Worker
 * ===========================
 * FILE: apps/web/public/sw.js
 *
 * Provides offline capability, intelligent caching, and background sync
 * for the SafePune PWA. Installed automatically when the browser detects
 * the <link rel="manifest"> and the app is served over HTTPS.
 *
 * CACHE STRATEGY OVERVIEW:
 *
 *   App Shell         — Cache First (install-time pre-cache)
 *     /               home page
 *     /dashboard      main app route
 *     /login          auth page
 *     /offline        fallback page (if API and cache both fail)
 *     All _next/static/* assets (JS, CSS, fonts)
 *
 *   Safety Scores     — Stale While Revalidate (5-minute TTL)
 *     /api/v1/scores* GET requests served from cache immediately while
 *     the network fetch happens in the background. The user always gets
 *     a fast response; the cache is refreshed silently.
 *
 *   Emergency Services — Cache First with long TTL (24 hours)
 *     /api/v1/maps/emergency-services GET requests — police stations and
 *     hospitals change rarely; a 24-hour cache is safe and dramatically
 *     improves the SOS trigger flow's ability to show the nearest station
 *     even with no connectivity.
 *
 *   API Mutations     — Network Only (never cached)
 *     POST /api/v1/sos         — must reach the server or fail loudly
 *     POST /api/v1/auth/*      — tokens must be fresh
 *     POST /api/v1/reports     — queued for background sync if offline
 *
 *   Everything else   — Network First with cache fallback (30-second timeout)
 *     Unknown API endpoints, dynamic pages, third-party assets.
 *
 * OFFLINE BEHAVIOUR:
 *   - The dashboard renders from cached app shell. Score markers show
 *     cached data with a "data may be outdated" banner (injected by the
 *     page itself via navigator.onLine + a BroadcastChannel message from
 *     this SW).
 *   - SOS can still be triggered on mobile networks (not purely offline)
 *     because SOS uses the device's SMS/phone capabilities, not Wi-Fi.
 *     If the REST API call fails, the SW queues it in IndexedDB via
 *     Background Sync for when connectivity returns.
 *   - Incident reports submitted while offline are queued and synced
 *     automatically via the 'safepune-report-sync' Background Sync tag.
 *
 * SOS CONSIDERATIONS:
 *   The SOS feature intentionally does NOT use cached API responses for
 *   its POST request — a queued SOS that fires hours later when
 *   connectivity returns could send emergency responders to a stale
 *   location. The SW queues SOS for sync but also shows a visible warning
 *   in the page via BroadcastChannel so the user knows to try another
 *   method (calling 100 directly).
 *
 * CACHE VERSIONING:
 *   Change CACHE_VERSION whenever cached asset URLs or caching strategies
 *   change. This triggers the service worker update flow: the new SW
 *   installs, pre-caches fresh assets, then waits. On `skipWaiting` (called
 *   when the user acknowledges the "update available" toast in the UI), it
 *   activates and immediately takes control, deleting old caches.
 *
 * DEBUGGING:
 *   Open Chrome DevTools → Application → Service Workers.
 *   All cache stores are visible under Application → Cache Storage.
 *   Background Sync tags appear under Application → Background Sync.
 *   Set `ENABLE_SW_LOGGING = true` below for verbose console output.
 *
 * REGISTRATION:
 *   This file is registered from apps/web/app/layout.tsx (or a
 *   dedicated <SwRegistration /> client component) via:
 *     if ('serviceWorker' in navigator) {
 *       navigator.serviceWorker.register('/sw.js');
 *     }
 */

'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — CONFIGURATION
// ─────────────────────────────────────────────────────────────────────────────

/** Increment this string when caching strategies or pre-cached URLs change. */
const CACHE_VERSION = 'v1';

/** Named cache stores — each strategy uses a separate cache. */
const CACHE_NAMES = {
  /** Versioned app shell (HTML, CSS, JS, fonts) — longest-lived */
  shell:      `safepune-shell-${CACHE_VERSION}`,
  /** API score / location data — short TTL, stale-while-revalidate */
  scores:     `safepune-scores-${CACHE_VERSION}`,
  /** Emergency services (police stations, hospitals) — 24h TTL */
  emergency:  `safepune-emergency-${CACHE_VERSION}`,
  /** General network-first cache for everything else */
  general:    `safepune-general-${CACHE_VERSION}`,
};

/** All known caches this version owns — used to delete old caches on activate. */
const ALL_CACHES = Object.values(CACHE_NAMES);

/** Log every cache hit/miss to the console (set false in production). */
const ENABLE_SW_LOGGING = false;

/** TTL for score API cache entries (milliseconds). */
const SCORE_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

/** TTL for emergency services cache entries (milliseconds). */
const EMERGENCY_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

/** How long to wait for a network response before falling back to cache. */
const NETWORK_TIMEOUT_MS = 8_000; // 8 seconds

/** Background Sync tag for queued incident reports. */
const REPORT_SYNC_TAG = 'safepune-report-sync';

/** Background Sync tag for queued SOS alerts (fire as soon as online). */
const SOS_SYNC_TAG = 'safepune-sos-sync';

/** BroadcastChannel name — used to notify the page about offline/online events. */
const BROADCAST_CHANNEL = 'safepune-sw';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — RESOURCES TO PRE-CACHE ON INSTALL (App Shell)
// These are the minimum set of resources needed to render the app offline.
// Next.js generates _next/static/* paths with content hashes at build time —
// in production, replace these with the actual hashed filenames from the
// Next.js build manifest. In development these paths won't exist; the SW
// will skip failed pre-cache requests gracefully.
// ─────────────────────────────────────────────────────────────────────────────

const APP_SHELL_URLS = [
  '/',
  '/dashboard',
  '/login',
  '/offline',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/logo.svg',
];

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — LOGGING HELPER
// ─────────────────────────────────────────────────────────────────────────────

function log(...args) {
  if (ENABLE_SW_LOGGING) {
    console.log('[SafePune SW]', ...args);
  }
}

function warn(...args) {
  console.warn('[SafePune SW]', ...args);
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — BROADCAST CHANNEL (notify page of SW events)
// ─────────────────────────────────────────────────────────────────────────────

function broadcast(type, payload = {}) {
  try {
    const channel = new BroadcastChannel(BROADCAST_CHANNEL);
    channel.postMessage({ type, ...payload });
    channel.close();
  } catch {
    // BroadcastChannel not available in all environments — non-fatal
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — INSTALL EVENT
// Pre-cache the app shell, then call skipWaiting() so the new SW
// activates immediately (rather than waiting for all tabs to close).
// skipWaiting() here is safe because the cache is versioned — old caches
// are cleaned up in the activate event.
// ─────────────────────────────────────────────────────────────────────────────

self.addEventListener('install', (event) => {
  log('Installing…');

  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAMES.shell);

      // Pre-cache each shell URL individually so a single 404 doesn't
      // abort the entire install (addAll() would throw on any failure).
      await Promise.allSettled(
        APP_SHELL_URLS.map(async (url) => {
          try {
            await cache.add(url);
            log('Pre-cached:', url);
          } catch (err) {
            warn('Failed to pre-cache:', url, err.message);
          }
        }),
      );

      // Activate immediately without waiting for tabs to close.
      await self.skipWaiting();
      log('Installed and skipped waiting');
    })(),
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — ACTIVATE EVENT
// Delete all caches not owned by this version of the SW, then claim
// all open clients so they are controlled immediately without a reload.
// ─────────────────────────────────────────────────────────────────────────────

self.addEventListener('activate', (event) => {
  log('Activating…');

  event.waitUntil(
    (async () => {
      // Delete old versioned caches
      const cacheNames = await caches.keys();
      await Promise.all(
        cacheNames
          .filter((name) => !ALL_CACHES.includes(name))
          .map((name) => {
            log('Deleting old cache:', name);
            return caches.delete(name);
          }),
      );

      // Take control of all open tabs immediately
      await self.clients.claim();

      broadcast('SW_ACTIVATED', { version: CACHE_VERSION });
      log('Activated — controlling all clients');
    })(),
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — CACHE UTILITY FUNCTIONS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Fetch from network with an AbortController timeout.
 * Rejects with a DOMException 'TimeoutError' if the request exceeds
 * NETWORK_TIMEOUT_MS milliseconds.
 */
async function fetchWithTimeout(request, timeoutMs = NETWORK_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(request, { signal: controller.signal });
    return response;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Store a Response in a named cache with a timestamp header for TTL checks.
 * The original response body can only be consumed once — we clone it before
 * putting it in the cache so the caller still has the original to return.
 */
async function cacheWithTimestamp(cacheName, request, response) {
  if (!response || !response.ok) return;

  const cache = await caches.open(cacheName);
  const headers = new Headers(response.headers);
  headers.set('x-sw-cached-at', Date.now().toString());

  const timestampedResponse = new Response(response.clone().body, {
    status:  response.status,
    headers,
  });

  await cache.put(request, timestampedResponse);
}

/**
 * Retrieve a cached Response, returning null if the entry doesn't exist
 * or has exceeded its TTL.
 */
async function getCachedWithTTL(cacheName, request, ttlMs) {
  const cache    = await caches.open(cacheName);
  const cached   = await cache.match(request);
  if (!cached) return null;

  const cachedAt = parseInt(cached.headers.get('x-sw-cached-at') || '0', 10);
  if (Date.now() - cachedAt > ttlMs) {
    // Entry exists but is stale — remove it
    await cache.delete(request);
    return null;
  }

  return cached;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8 — CACHING STRATEGIES
// ─────────────────────────────────────────────────────────────────────────────

/**
 * STRATEGY: Cache First
 * Try the cache first; fall back to network; update cache on network hit.
 * Best for: app shell, emergency services — static or rarely-changing.
 */
async function cacheFirst(request, cacheName, ttlMs = Infinity) {
  const cached = ttlMs === Infinity
    ? await caches.match(request)
    : await getCachedWithTTL(cacheName, request, ttlMs);

  if (cached) {
    log('Cache First — hit:', request.url);
    return cached;
  }

  log('Cache First — miss, fetching:', request.url);
  try {
    const response = await fetchWithTimeout(request);
    await cacheWithTimestamp(cacheName, request, response.clone());
    return response;
  } catch (err) {
    warn('Cache First — network failed:', request.url, err.message);
    return offlineFallback(request);
  }
}

/**
 * STRATEGY: Stale While Revalidate
 * Respond from cache immediately (if available), then fetch from network
 * in the background to update the cache for the next request.
 * Best for: safety scores, location data — benefits from speed but must
 * eventually stay fresh.
 */
async function staleWhileRevalidate(request, cacheName, ttlMs) {
  const cached = await getCachedWithTTL(cacheName, request, ttlMs);

  // Kick off a background network request regardless of cache hit/miss
  const networkPromise = fetchWithTimeout(request)
    .then(async (response) => {
      if (response.ok) {
        await cacheWithTimestamp(cacheName, request.clone(), response.clone());
        log('SWR — background cache updated:', request.url);
      }
      return response;
    })
    .catch((err) => {
      warn('SWR — background fetch failed:', request.url, err.message);
      return null;
    });

  if (cached) {
    log('SWR — serving stale from cache:', request.url);
    return cached;
  }

  // No cache — wait for the network
  log('SWR — no cache, awaiting network:', request.url);
  const networkResponse = await networkPromise;
  if (networkResponse) return networkResponse;

  return offlineFallback(request);
}

/**
 * STRATEGY: Network First
 * Try network first; fall back to cache if network fails or times out.
 * Best for: dynamic pages, unrecognised API endpoints.
 */
async function networkFirst(request, cacheName) {
  try {
    const response = await fetchWithTimeout(request);
    if (response.ok) {
      await cacheWithTimestamp(cacheName, request.clone(), response.clone());
    }
    log('Network First — network hit:', request.url);
    return response;
  } catch {
    log('Network First — falling back to cache:', request.url);
    const cached = await caches.match(request);
    if (cached) return cached;
    return offlineFallback(request);
  }
}

/**
 * STRATEGY: Network Only
 * Always fetch from network; never cache; fail loudly if offline.
 * Best for: mutations (POST/PATCH/DELETE), auth endpoints, SOS.
 */
async function networkOnly(request) {
  return fetch(request);
}

/**
 * Offline fallback response builder.
 * Returns the cached /offline page for navigation requests;
 * returns a JSON error envelope for API requests;
 * returns a 503 for everything else.
 */
async function offlineFallback(request) {
  const url = new URL(request.url);

  // API request — return a JSON error envelope
  if (url.pathname.startsWith('/api/')) {
    return new Response(
      JSON.stringify({
        success: false,
        error: {
          code:    'OFFLINE',
          message: 'SafePune is offline. Please check your connection.',
        },
      }),
      {
        status:  503,
        headers: { 'Content-Type': 'application/json' },
      },
    );
  }

  // Navigation request — return the cached /offline page
  if (request.mode === 'navigate') {
    const offlinePage = await caches.match('/offline');
    if (offlinePage) return offlinePage;
  }

  // Generic 503
  return new Response('SafePune is offline.', { status: 503 });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 9 — FETCH EVENT ROUTER
// ─────────────────────────────────────────────────────────────────────────────

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // ── Ignore non-GET requests (mutations handled by background sync) ─────────
  // Exception: we intercept POST /api/v1/reports and POST /api/v1/sos
  // to queue them for background sync when offline.
  if (request.method !== 'GET') {
    if (request.method === 'POST') {
      if (url.pathname === '/api/v1/reports') {
        event.respondWith(handleReportPost(request));
        return;
      }
      if (url.pathname === '/api/v1/sos') {
        event.respondWith(handleSosPost(request));
        return;
      }
    }
    // All other mutations pass through
    return;
  }

  // ── Ignore cross-origin requests ───────────────────────────────────────────
  if (url.origin !== self.location.origin &&
      !url.hostname.includes('maps.googleapis.com') &&
      !url.hostname.includes('fonts.googleapis.com') &&
      !url.hostname.includes('fonts.gstatic.com')) {
    return;
  }

  // ── Route to the appropriate strategy ─────────────────────────────────────
  event.respondWith(routeRequest(request, url));
});

/**
 * Route a GET request to the correct caching strategy based on its URL.
 */
async function routeRequest(request, url) {
  const path = url.pathname;

  // ── 1. Next.js static assets (_next/static/*) ─────────────────────────────
  // These are content-hashed — safe to cache forever (Cache First, no TTL).
  if (path.startsWith('/_next/static/')) {
    return cacheFirst(request, CACHE_NAMES.shell);
  }

  // ── 2. Static public assets (/icons/*, /logo.svg, /manifest.json) ─────────
  if (
    path.startsWith('/icons/') ||
    path === '/logo.svg' ||
    path === '/manifest.json'
  ) {
    return cacheFirst(request, CACHE_NAMES.shell);
  }

  // ── 3. Safety score API (/api/v1/scores*, /api/v1/maps/score*) ────────────
  // Stale-while-revalidate with a 5-minute TTL so users always get a
  // fast response but the data doesn't drift too far out of date.
  if (
    path.startsWith('/api/v1/scores') ||
    path.startsWith('/api/v1/maps/score')
  ) {
    return staleWhileRevalidate(request, CACHE_NAMES.scores, SCORE_CACHE_TTL_MS);
  }

  // ── 4. Emergency services (/api/v1/maps/emergency-services) ───────────────
  // Cache First with 24-hour TTL — critical for offline SOS awareness.
  if (path.startsWith('/api/v1/maps/emergency-services')) {
    return cacheFirst(request, CACHE_NAMES.emergency, EMERGENCY_CACHE_TTL_MS);
  }

  // ── 5. Location detail & alternatives ─────────────────────────────────────
  // Stale-while-revalidate — users expect fresh data but speed matters.
  if (
    path.startsWith('/api/v1/maps/') ||
    path.startsWith('/api/v1/routes/')
  ) {
    return staleWhileRevalidate(request, CACHE_NAMES.general, SCORE_CACHE_TTL_MS);
  }

  // ── 6. Auth endpoints — always network only ────────────────────────────────
  if (path.startsWith('/api/v1/auth') || path.startsWith('/api/auth')) {
    return networkOnly(request);
  }

  // ── 7. SOS status polling (GET) ────────────────────────────────────────────
  // Network only — stale SOS location data is worse than no data.
  if (path.startsWith('/api/v1/sos')) {
    return networkOnly(request);
  }

  // ── 8. Google Maps API ─────────────────────────────────────────────────────
  // Network first, cache fallback for basic tile / geocode calls.
  if (
    url.hostname.includes('maps.googleapis.com') ||
    url.hostname.includes('fonts.googleapis.com') ||
    url.hostname.includes('fonts.gstatic.com')
  ) {
    return networkFirst(request, CACHE_NAMES.general);
  }

  // ── 9. App shell pages (navigation requests) ──────────────────────────────
  // Network first so the user always gets fresh HTML from Next.js;
  // fall back to cached shell on connectivity failure.
  if (request.mode === 'navigate') {
    try {
      const response = await fetchWithTimeout(request);
      // Cache successful navigation responses so they're available offline
      if (response.ok) {
        const cache = await caches.open(CACHE_NAMES.shell);
        await cache.put(request, response.clone());
      }
      return response;
    } catch {
      // Connectivity failure — serve from shell cache
      const cached = await caches.match(request);
      if (cached) return cached;

      // Last resort: serve the cached dashboard as the offline app shell
      const dashboard = await caches.match('/dashboard');
      if (dashboard) return dashboard;

      // Absolute last resort: the /offline page
      return offlineFallback(request);
    }
  }

  // ── 10. Everything else — network first ───────────────────────────────────
  return networkFirst(request, CACHE_NAMES.general);
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 10 — OFFLINE REPORT QUEUING
// Incident reports submitted while offline are stored in an IndexedDB
// queue and replayed via Background Sync when connectivity returns.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Intercept a POST /api/v1/reports request.
 * If online, pass through to the network.
 * If offline, store the request body in IndexedDB and register a
 * Background Sync tag so it fires when connectivity returns.
 */
async function handleReportPost(request) {
  try {
    // Attempt to deliver the report immediately
    const response = await fetchWithTimeout(request.clone());
    return response;
  } catch {
    // Offline — queue for later
    warn('Report POST failed — queuing for Background Sync');

    try {
      const body  = await request.json();
      await queueForSync('pending-reports', body);

      if ('sync' in self.registration) {
        await self.registration.sync.register(REPORT_SYNC_TAG);
        log('Background Sync registered:', REPORT_SYNC_TAG);
      }

      broadcast('REPORT_QUEUED', {
        message: 'Your report has been saved and will be submitted when you reconnect.',
      });

      return new Response(
        JSON.stringify({
          success: true,
          data: {
            message:  'Report queued — will be submitted when you are back online.',
            queued:   true,
          },
        }),
        {
          status:  202,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    } catch (queueErr) {
      warn('Failed to queue report:', queueErr);
      return offlineFallback(request);
    }
  }
}

/**
 * Intercept a POST /api/v1/sos request.
 * SOS should ALWAYS attempt the network first. If it fails, queue it for
 * Background Sync AND notify the page to show a "use SMS / call 100" prompt.
 * A queued SOS attaches the timestamp so the server can flag it as
 * potentially stale location data on delivery.
 */
async function handleSosPost(request) {
  try {
    const response = await fetchWithTimeout(request.clone(), 5_000); // Shorter timeout for SOS
    return response;
  } catch {
    warn('SOS POST failed — queuing for Background Sync (CRITICAL)');

    try {
      const body = await request.json();
      await queueForSync('pending-sos', {
        ...body,
        queuedAt:    new Date().toISOString(),
        isStaleLocation: true, // Flag so the server handles it appropriately
      });

      if ('sync' in self.registration) {
        await self.registration.sync.register(SOS_SYNC_TAG);
      }
    } catch {
      warn('Failed to queue SOS — user must call 100 directly');
    }

    // Notify the SOS page to show an urgent "no connectivity" warning
    broadcast('SOS_QUEUED_OFFLINE', {
      message: 'SOS could not be sent — no connectivity. Call 100 (Police) or 1091 (Women Helpline) directly.',
      critical: true,
    });

    return new Response(
      JSON.stringify({
        success: false,
        error: {
          code:    'SOS_OFFLINE',
          message: 'SOS could not be delivered. Call 100 directly.',
        },
      }),
      {
        status:  503,
        headers: { 'Content-Type': 'application/json' },
      },
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 11 — INDEXEDDB QUEUE (for background sync payload storage)
// Background Sync only registers the TAG — the actual request body must be
// stored separately in IndexedDB, since fetch event requests are consumed
// once and not serialisable across SW restarts.
// ─────────────────────────────────────────────────────────────────────────────

const IDB_NAME    = 'safepune-sync-queue';
const IDB_VERSION = 1;

function openSyncDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);

    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains('pending-reports')) {
        db.createObjectStore('pending-reports', {
          keyPath:       'id',
          autoIncrement: true,
        });
      }
      if (!db.objectStoreNames.contains('pending-sos')) {
        db.createObjectStore('pending-sos', {
          keyPath:       'id',
          autoIncrement: true,
        });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror   = () => reject(req.error);
  });
}

async function queueForSync(storeName, payload) {
  const db = await openSyncDb();
  return new Promise((resolve, reject) => {
    const tx    = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req   = store.add({ ...payload, createdAt: Date.now() });
    req.onsuccess = () => resolve(req.result);
    req.onerror   = () => reject(req.error);
  });
}

async function getAllQueued(storeName) {
  const db = await openSyncDb();
  return new Promise((resolve, reject) => {
    const tx    = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req   = store.getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror   = () => reject(req.error);
  });
}

async function deleteQueued(storeName, id) {
  const db = await openSyncDb();
  return new Promise((resolve, reject) => {
    const tx    = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req   = store.delete(id);
    req.onsuccess = () => resolve();
    req.onerror   = () => reject(req.error);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 12 — BACKGROUND SYNC EVENT
// Fired when the browser detects connectivity has been restored and a
// sync tag has been registered. We replay all queued requests.
// ─────────────────────────────────────────────────────────────────────────────

self.addEventListener('sync', (event) => {
  log('Background Sync fired:', event.tag);

  if (event.tag === REPORT_SYNC_TAG) {
    event.waitUntil(syncPendingReports());
  }

  if (event.tag === SOS_SYNC_TAG) {
    event.waitUntil(syncPendingSos());
  }
});

async function syncPendingReports() {
  const pending = await getAllQueued('pending-reports');
  log(`Syncing ${pending.length} pending report(s)…`);

  for (const item of pending) {
    try {
      const { id, createdAt, ...body } = item;

      const response = await fetch('/api/v1/reports', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(body),
      });

      if (response.ok) {
        await deleteQueued('pending-reports', id);
        log('Report synced successfully, id:', id);
        broadcast('REPORT_SYNCED', { success: true });
      } else {
        warn('Report sync failed — server rejected:', response.status);
        broadcast('REPORT_SYNC_FAILED', { status: response.status });
      }
    } catch (err) {
      warn('Report sync error:', err.message);
      // Re-throw so the browser knows the sync failed and may retry
      throw err;
    }
  }
}

async function syncPendingSos() {
  const pending = await getAllQueued('pending-sos');
  log(`Syncing ${pending.length} pending SOS alert(s)…`);

  for (const item of pending) {
    try {
      const { id, createdAt, ...body } = item;

      const response = await fetch('/api/v1/sos', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(body),
      });

      if (response.ok) {
        await deleteQueued('pending-sos', id);
        log('SOS synced successfully, id:', id);
        broadcast('SOS_SYNCED', {
          success: true,
          message: 'Your SOS alert has been delivered. Contacts have been notified.',
        });
      } else {
        warn('SOS sync failed — server rejected:', response.status);
      }
    } catch (err) {
      warn('SOS sync error:', err.message);
      throw err;
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 13 — PUSH NOTIFICATION EVENT
// Handles incoming push notifications when the app is closed or in the
// background. Displays a native notification via the Notifications API.
// ─────────────────────────────────────────────────────────────────────────────

self.addEventListener('push', (event) => {
  log('Push received');

  let data = {
    title:   'SafePune',
    body:    'You have a new SafePune notification',
    icon:    '/icons/icon-192.png',
    badge:   '/icons/icon-96.png',
    tag:     'safepune-general',
    data:    { url: '/dashboard' },
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      data = { ...data, ...parsed };
    } catch {
      data.body = event.data.text();
    }
  }

  event.waitUntil(
    self.registration.showNotification(data.title, {
      body:    data.body,
      icon:    data.icon,
      badge:   data.badge,
      tag:     data.tag,
      data:    data.data,
      // Vibrate pattern — long buzz for SOS-related, gentle for informational
      vibrate: data.tag?.includes('sos') ? [200, 100, 200, 100, 400] : [100],
      // Keep SOS notifications on screen until explicitly dismissed
      requireInteraction: !!data.tag?.includes('sos'),
      actions: data.actions ?? [],
    }),
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 14 — NOTIFICATION CLICK EVENT
// When the user taps a push notification, open or focus the app and
// navigate to the relevant page.
// ─────────────────────────────────────────────────────────────────────────────

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const targetUrl = event.notification.data?.url ?? '/dashboard';
  log('Notification clicked — navigating to:', targetUrl);

  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({
        type:              'window',
        includeUncontrolled: true,
      });

      // If the app is already open, focus the existing window and navigate
      for (const client of clients) {
        if ('focus' in client) {
          await client.focus();
          await client.navigate(targetUrl);
          return;
        }
      }

      // App not open — open a new window
      if (self.clients.openWindow) {
        await self.clients.openWindow(targetUrl);
      }
    })(),
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 15 — MESSAGE EVENT (commands from the page to the SW)
// The page can send messages to the SW via navigator.serviceWorker.postMessage.
// ─────────────────────────────────────────────────────────────────────────────

self.addEventListener('message', (event) => {
  const { type, payload } = event.data ?? {};
  log('Message received:', type);

  switch (type) {
    /**
     * 'SKIP_WAITING' — sent by the "Update available" toast in the UI.
     * Activates the waiting SW immediately without requiring a tab close.
     */
    case 'SKIP_WAITING':
      self.skipWaiting();
      break;

    /**
     * 'CLEAR_CACHES' — sent by the settings page or debugging tools.
     * Clears all SafePune caches so fresh data is fetched on the next load.
     */
    case 'CLEAR_CACHES':
      event.waitUntil(
        (async () => {
          const keys = await caches.keys();
          await Promise.all(
            keys
              .filter((k) => k.startsWith('safepune-'))
              .map((k) => caches.delete(k)),
          );
          broadcast('CACHES_CLEARED');
          log('All caches cleared');
        })(),
      );
      break;

    /**
     * 'GET_CACHE_STATS' — requests a summary of cache sizes.
     * The response is sent back via the BroadcastChannel.
     */
    case 'GET_CACHE_STATS':
      event.waitUntil(
        (async () => {
          const stats = {};
          for (const name of ALL_CACHES) {
            const cache = await caches.open(name);
            const keys  = await cache.keys();
            stats[name] = keys.length;
          }
          broadcast('CACHE_STATS', { stats });
        })(),
      );
      break;

    default:
      log('Unknown message type:', type);
  }
});

log('Service Worker script loaded — version:', CACHE_VERSION);