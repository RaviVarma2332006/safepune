/**
 * SafePune — Service Worker (production only)
 * =============================================
 * FILE: apps/web/public/sw.js
 * Registered by components/SwRegistration.tsx in production; in development
 * that component unregisters every worker and clears the caches instead.
 *
 * What it does, deliberately little:
 *   - Pre-caches the offline page (/offline, plus the /_next/static files its
 *     HTML references) and the app icons.
 *   - Caches static assets cache-first: /_next/static/* (content-hashed,
 *     immutable), /icons/*, /logo.svg, /favicon.ico, /manifest.json.
 *   - Page navigations always go to the network; if that fails, /offline is
 *     shown. No page HTML is cached.
 *
 * What it never touches: API requests (/api/*, any other origin such as the
 * API on :5000), /_next/data, React Server Component requests (RSC header or
 * ?_rsc=), and every non-GET request. Safety data must be live, and an SOS
 * must reach the server now or fail visibly (the page then offers Call 112),
 * never be replayed later from a queue.
 *
 * Bump CACHE_VERSION when this file's caching rules or /offline change; old caches are
 * deleted on activate.
 */

'use strict';

const CACHE_VERSION = 'v4';
const CACHE_NAME    = `safepune-static-${CACHE_VERSION}`;
const OFFLINE_URL   = '/offline';

const PRECACHE = [
  OFFLINE_URL,
  '/manifest.json',
  '/logo.svg',
  '/favicon.ico',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

const STATIC_PATH = /^\/(_next\/static\/|icons\/)|^\/(logo\.svg|favicon\.ico|manifest\.json|apple-touch-icon\.png)$/;

// ── install: offline page + its static files + icons ───────────────────────
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(PRECACHE);
    // The offline page needs its own JS/CSS to render the Retry button.
    // (Backslashes excluded: the inline RSC payload escapes quotes as \".)
    const res  = await cache.match(OFFLINE_URL);
    const html = res ? await res.text() : '';
    const assets = [...new Set(html.match(/\/_next\/static\/[^"'\s)\\]+/g) ?? [])];
    await Promise.all(assets.map((u) => cache.add(u).catch(() => undefined)));
    await self.skipWaiting();
  })());
});

// ── activate: drop caches from older versions ──────────────────────────────
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n !== CACHE_NAME).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

// ── fetch ──────────────────────────────────────────────────────────────────
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;           // API on another origin, Google Maps, fonts…
  if (url.pathname.startsWith('/api/')) return;              // never API
  if (url.pathname.startsWith('/_next/data/')) return;       // never page data
  if (request.headers.get('RSC') || url.searchParams.has('_rsc')) return;  // never RSC payloads

  // Page navigations: network only, offline page on failure.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(async () => (await caches.match(OFFLINE_URL)) ?? Response.error()),
    );
    return;
  }

  // Static assets: cache first, then network (and cache the result).
  if (STATIC_PATH.test(url.pathname)) {
    event.respondWith((async () => {
      const cached = await caches.match(request);
      if (cached) return cached;
      const res = await fetch(request);
      if (res.ok) {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, res.clone());
      }
      return res;
    })());
  }
  // Anything else: default browser behaviour.
});
