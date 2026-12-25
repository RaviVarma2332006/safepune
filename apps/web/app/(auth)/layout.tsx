/**
 * SafePune — Authenticated Shell Layout (Fixed click-through)
 * FILE: apps/web/app/(auth)/layout.tsx
 */

'use client';

import React, {
  useEffect,
  useRef,
  useState,
  useCallback,
  type ReactNode,
} from 'react';
import { useRouter, usePathname } from 'next/navigation';

import BottomNav from '@/components/nav/BottomNav';
import MapCanvas from '@/components/map/MapCanvas';

import { useAuthStore }                   from '@/stores/auth-store';
import { isProtectedPath, loginUrl }       from '@/lib/access';
import { clearSessionHint }                from '@/lib/auth-session';
import { useMapStore }                    from '@/stores/map-store';
import { useSosIsActive, prefetchBatteryLevel } from '@/stores/sos-store';
import { useWatchPosition }               from '@/hooks/useGeolocation';
import type { GeoPosition }               from '@/hooks/useGeolocation';
import type { ViewportBounds }            from '@/stores/map-store';

// ─────────────────────────────────────────────────────────────────────────────
// GEOLOCATION WATCHER
// ─────────────────────────────────────────────────────────────────────────────

function GeolocationWatcher() {
  const setUserPosition = useMapStore((s) => s.setUserPosition);
  const handleUpdate = useCallback((pos: GeoPosition) => {
    setUserPosition({ lat: pos.lat, lng: pos.lng });
  }, [setUserPosition]);
  useWatchPosition({ onPositionUpdate: handleUpdate });
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// LOADING SKELETON
// ─────────────────────────────────────────────────────────────────────────────

function AuthLoadingSkeleton() {
  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center
      justify-center bg-canvas" role="status" aria-label="Loading">
      <div className="relative mb-6">
        <div className="absolute inset-0 rounded-3xl bg-accent-500/20 animate-ping scale-150" />
        <div className="relative w-16 h-16 rounded-3xl bg-accent-600
          flex items-center justify-center">
          <svg viewBox="0 0 24 24" fill="none" stroke="white"
            strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
            className="w-8 h-8">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
          </svg>
        </div>
      </div>
      <p className="text-xs text-ink-600 font-mono tracking-widest uppercase">
        Loading SafePune
      </p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SOS FAB
// ─────────────────────────────────────────────────────────────────────────────

/**
 * From 768 px only: below that the bottom bar has a permanent SOS button, and
 * a second floating one would cover whatever scrolls under it. Its corner is
 * reserved by --fab-room and md:px-24 (see globals.css).
 */
function SosFab() {
  const router   = useRouter();
  const pathname = usePathname();
  const isActive = useSosIsActive();

  if (pathname.startsWith('/sos')) return null;

  return (
    <div
      className="hidden md:block fixed right-4 z-30 pointer-events-auto"
      style={{ bottom: 'calc(var(--nav-h) + 16px)' }}
    >
      {isActive && (
        <span className="absolute inset-0 rounded-full bg-danger-500/25 animate-ping pointer-events-none" />
      )}
      <button
        onClick={() => router.push('/sos')}
        aria-label={isActive ? 'View active SOS' : 'Open SOS'}
        className={[
          'relative w-14 h-14 rounded-full flex items-center justify-center',
          'shadow-2xl transition-all duration-200 focus:outline-none',
          isActive
            ? 'bg-danger-500 scale-105 shadow-danger-500/50'
            : 'bg-danger-600 shadow-danger-600/30 hover:bg-danger-500 active:scale-95',
        ].join(' ')}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="white"
          strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
          className="w-6 h-6">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
          <line x1="12" y1="9"  x2="12" y2="13"/>
          <line x1="12" y1="16" x2="12.01" y2="16"/>
        </svg>
      </button>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// AUTH LAYOUT
// ─────────────────────────────────────────────────────────────────────────────

export default function AuthLayout({ children }: { children: ReactNode }) {
  const router = useRouter();

  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const isAuthLoading   = useAuthStore((s) => s.isLoading);
  const initializeAuth  = useAuthStore((s) => s.initializeAuth);
  const onViewportChange = useMapStore((s) => s.onViewportChange);

  const [hydrated,  setHydrated]  = useState(false);
  const [mapReady,  setMapReady]  = useState(false);
  const initCalledRef = useRef(false);

  // Soft auth init — won't block if backend is offline
  useEffect(() => {
    if (initCalledRef.current) return;
    initCalledRef.current = true;
    initializeAuth()
      .catch(() => {})
      .finally(() => setHydrated(true));
  }, [initializeAuth]);

  // Page-level guard for protected pages (/sos, /profile; every page when
  // NEXT_PUBLIC_REQUIRE_AUTH=true). middleware.ts already redirects when
  // there is no session signal; this catches a stale signal once the API
  // has said "logged out". expired=1 stops middleware bouncing /login back.
  const pathname  = usePathname();
  const initError = useAuthStore((s) => s.initError);
  useEffect(() => {
    if (!hydrated || isAuthLoading || isAuthenticated) return;
    if (initError) return;   // API unreachable: don't log the user out over a network error
    if (!isProtectedPath(pathname)) return;
    clearSessionHint();
    router.replace(loginUrl(pathname + window.location.search, true));
  }, [hydrated, isAuthLoading, isAuthenticated, initError, pathname, router]);

  useEffect(() => {
    prefetchBatteryLevel().catch(() => {});
  }, []);

  const handleViewportChange = useCallback(
    (bounds: ViewportBounds, zoom: number) => {
      onViewportChange(bounds, zoom);
    },
    [onViewportChange],
  );

  if (!hydrated && isAuthLoading) return <AuthLoadingSkeleton />;

  return (
    /*
     * ROOT CONTAINER — fixed, fills viewport
     * The map sits at z-0, page overlays at z-10, nav/FAB at z-30+
     *
     * CRITICAL: pointer-events work as follows:
     *   - Root wrapper: pointer-events-none (passes clicks to map)
     *   - Map layer: pointer-events-auto (receives all map clicks)
     *   - Page overlay wrapper: pointer-events-none (passes through)
     *   - Individual UI elements (buttons, chips): pointer-events-auto
     *
     * This ensures clicks on the empty map area reach the map,
     * while buttons/chips/sheets still receive clicks.
     */
    <div className="fixed inset-0 overflow-hidden bg-canvas pointer-events-none">

      {/* ── MAP LAYER (z-0) — receives all clicks not caught by UI ──── */}
      <div className="absolute inset-0 z-0 pointer-events-auto">
        <MapCanvas
          className="w-full h-full"
          onViewportChange={handleViewportChange}
          onMapReady={() => setMapReady(true)}
        >
          {/*
            PAGE CONTENT — must live INSIDE <MapCanvas> so pages can call
            useMapContext(). Rendered outside it, every page's context lookup
            throws, so click-to-select, circles and heat overlays never mount.
            The wrapper passes clicks through to the map; interactive elements
            inside pages set pointer-events-auto themselves.
          */}
          <div className="absolute inset-0 z-10 pointer-events-none">
            {children}
          </div>
        </MapCanvas>
      </div>

      {/* ── GPS WATCHER ────────────────────────────────────────────── */}
      <GeolocationWatcher />

      {/* ── SOS FAB (z-30) ────────────────────────────────────────── */}
      <SosFab />

      {/* ── BOTTOM NAV (z-30) ─────────────────────────────────────── */}
      <div className="absolute bottom-0 left-0 right-0 z-30 pointer-events-auto">
        <BottomNav notificationCount={0} />
      </div>

    </div>
  );
}