/**
 * SafePune — MapCanvas (Fixed)
 * FILE: apps/web/components/map/MapCanvas.tsx
 */
'use client';

import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useCallback,
  type ReactNode,
} from 'react';

import {
  setMapInstance,
  useMapStore,
  type ViewportBounds,
} from '@/stores/map-store';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — MAP CONTEXT
// ─────────────────────────────────────────────────────────────────────────────

interface MapContextValue {
  map:    google.maps.Map;
  google: typeof window.google;
}

const MapContext = createContext<MapContextValue | null>(null);

export function useMapContext(): MapContextValue {
  const ctx = useContext(MapContext);
  if (!ctx) {
    throw new Error('useMapContext must be used inside a <MapCanvas>');
  }
  return ctx;
}

/**
 * Non-throwing variant: null until the map is ready. Use it in a page to
 * decide whether to mount map-bound children (which then call useMapContext).
 */
export function useOptionalMapContext(): MapContextValue | null {
  return useContext(MapContext);
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

const PUNE_CENTER   = { lat: 18.5204, lng: 73.8567 };
const DEFAULT_ZOOM  = 13;
const PUNE_BOUNDS   = { north: 18.63, south: 18.43, east: 73.99, west: 73.73 };
// Inlined by Next.js at build time; set in apps/web/.env.local (see .env.example).
const GOOGLE_API_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY ?? '';

const DARK_MAP_STYLE = [
  { elementType: 'geometry',           stylers: [{ color: '#0E1117' }] },
  { elementType: 'labels.text.fill',   stylers: [{ color: '#4B5563' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#0E1117' }] },
  { featureType: 'road',               elementType: 'geometry',         stylers: [{ color: '#161B25' }] },
  { featureType: 'road',               elementType: 'geometry.stroke',  stylers: [{ color: '#1F2937' }] },
  { featureType: 'road',               elementType: 'labels.text.fill', stylers: [{ color: '#374151' }] },
  { featureType: 'road.highway',       elementType: 'geometry',         stylers: [{ color: '#1F2937' }] },
  { featureType: 'road.highway',       elementType: 'geometry.stroke',  stylers: [{ color: '#374151' }] },
  { featureType: 'road.highway',       elementType: 'labels.text.fill', stylers: [{ color: '#4B5563' }] },
  { featureType: 'water',              elementType: 'geometry',         stylers: [{ color: '#0A0D13' }] },
  { featureType: 'water',              elementType: 'labels.text.fill', stylers: [{ color: '#1F2937' }] },
  { featureType: 'landscape',          elementType: 'geometry',         stylers: [{ color: '#111827' }] },
  { featureType: 'poi.park',           elementType: 'geometry',         stylers: [{ color: '#0D1B14' }] },
  { featureType: 'poi',                elementType: 'labels',           stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.business',       stylers:                         [{ visibility: 'off' }] },
  { featureType: 'transit',            elementType: 'geometry',         stylers: [{ color: '#161B25' }] },
];

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — INLINE MAPS LOADER
// Does NOT depend on lib/googleMaps.js — loads the script directly.
// ─────────────────────────────────────────────────────────────────────────────

let _mapsPromise: Promise<typeof window.google> | null = null;

function loadMapsScript(): Promise<typeof window.google> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('SSR'));
  }

  if (typeof window.google !== 'undefined' && window.google.maps?.Map) {
    return Promise.resolve(window.google);
  }

  if (_mapsPromise) return _mapsPromise;

  _mapsPromise = new Promise((resolve, reject) => {
    // Check if already in DOM
    const existing = document.querySelector(
      'script[src*="maps.googleapis.com/maps/api/js"]'
    );

    if (existing) {
      const check = setInterval(() => {
        if (typeof window.google !== 'undefined' && window.google.maps?.Map) {
          clearInterval(check);
          resolve(window.google);
        }
      }, 100);
      return;
    }

    const script = document.createElement('script');
    // No `places`: search and reverse geocoding are server-side (GET /maps/search, /maps/reverse).
    script.src = `https://maps.googleapis.com/maps/api/js?key=${GOOGLE_API_KEY}&libraries=geometry&v=weekly`;
    script.async = true;
    script.defer = true;

    script.onload = () => {
      console.log('[MapCanvas] ✅ Google Maps loaded');
      resolve(window.google);
    };

    script.onerror = () => {
      _mapsPromise = null;
      console.error('[MapCanvas] ❌ Google Maps failed to load');
      reject(new Error('Google Maps script failed to load'));
    };

    document.head.appendChild(script);
    console.log('[MapCanvas] Loading Google Maps script...');
  });

  return _mapsPromise;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — LOADING UI
// ─────────────────────────────────────────────────────────────────────────────

function MapSkeleton({ message }: { message: string }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0E1117]">
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          backgroundImage: `
            linear-gradient(rgba(155,143,255,0.04) 1px, transparent 1px),
            linear-gradient(90deg, rgba(155,143,255,0.04) 1px, transparent 1px)
          `,
          backgroundSize: '40px 40px',
        }}
      />
      <div className="relative mb-5">
        <div className="absolute inset-0 rounded-2xl bg-violet-500/20 animate-ping" />
        <div className="relative w-12 h-12 rounded-2xl bg-violet-600 flex items-center justify-center">
          <svg viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5"
            strokeLinecap="round" strokeLinejoin="round" className="w-6 h-6">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
          </svg>
        </div>
      </div>
      <p className="text-xs text-gray-500 font-mono">{message}</p>
    </div>
  );
}

function MapError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0E1117] p-6">
      <div className="w-10 h-10 rounded-full bg-red-500/10 border border-red-500/20
        flex items-center justify-center mb-3">
        <svg viewBox="0 0 24 24" fill="none" stroke="#E05C5C" strokeWidth="2"
          strokeLinecap="round" strokeLinejoin="round" className="w-5 h-5">
          <circle cx="12" cy="12" r="10" />
          <line x1="12" y1="8" x2="12" y2="12" />
          <line x1="12" y1="16" x2="12.01" y2="16" />
        </svg>
      </div>
      <p className="text-sm text-gray-400 text-center mb-1">Map failed to load</p>
      <p className="text-xs text-gray-600 text-center mb-4 max-w-xs">{message}</p>
      <button
        onClick={onRetry}
        className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500
          text-white text-sm font-medium transition-colors"
      >
        Retry
      </button>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — CUSTOM MAP CONTROLS
// ─────────────────────────────────────────────────────────────────────────────

function MapControls({
  onZoomIn,
  onZoomOut,
  onCenterOnUser,
}: {
  onZoomIn:       () => void;
  onZoomOut:      () => void;
  onCenterOnUser: () => void;
}) {
  return (
    <div className="absolute right-3 bottom-24 flex flex-col gap-2 z-10">
      <div className="flex flex-col rounded-xl overflow-hidden border border-white/10 shadow-xl">
        <button
          onClick={onZoomIn}
          aria-label="Zoom in"
          className="w-10 h-10 bg-[#161B25]/90 backdrop-blur-sm flex items-center
            justify-center text-gray-300 hover:text-white hover:bg-[#1F2937]/90
            transition-colors border-b border-white/10"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2.5" strokeLinecap="round" className="w-4 h-4">
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
        </button>
        <button
          onClick={onZoomOut}
          aria-label="Zoom out"
          className="w-10 h-10 bg-[#161B25]/90 backdrop-blur-sm flex items-center
            justify-center text-gray-300 hover:text-white hover:bg-[#1F2937]/90
            transition-colors"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2.5" strokeLinecap="round" className="w-4 h-4">
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
        </button>
      </div>

      <button
        onClick={onCenterOnUser}
        aria-label="Centre on my location"
        className="w-10 h-10 rounded-xl bg-[#161B25]/90 backdrop-blur-sm
          border border-white/10 shadow-xl flex items-center justify-center
          text-gray-300 hover:text-violet-400 hover:border-violet-500/40
          transition-all"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
          className="w-4 h-4">
          <circle cx="12" cy="12" r="3" />
          <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
        </svg>
      </button>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — PROPS
// ─────────────────────────────────────────────────────────────────────────────

interface MapCanvasProps {
  children?:            ReactNode;
  className?:           string;
  initialCenter?:       { lat: number; lng: number };
  initialZoom?:         number;
  onMapReady?:          (map: google.maps.Map) => void;
  onViewportChange?:    (bounds: ViewportBounds, zoom: number) => void;
  showFullscreenControl?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — MAP CANVAS COMPONENT
// ─────────────────────────────────────────────────────────────────────────────

type LoadState = 'loading-api' | 'loading-map' | 'ready' | 'error';

export default function MapCanvas({
  children,
  className = '',
  initialCenter,
  initialZoom,
  onMapReady,
  onViewportChange,
  showFullscreenControl = true,
}: MapCanvasProps) {
  const containerRef      = useRef<HTMLDivElement>(null);
  const mapRef            = useRef<google.maps.Map | null>(null);
  const idleListenerRef   = useRef<google.maps.MapsEventListener | null>(null);
  const viewportTimerRef  = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [loadState,    setLoadState]    = useState<LoadState>('loading-api');
  const [errorMsg,     setErrorMsg]     = useState('');
  const [googleNs,     setGoogleNs]     = useState<typeof window.google | null>(null);
  const [contextValue, setContextValue] = useState<MapContextValue | null>(null);

  const { onViewportChange: storeViewportChange, setIsMapLoading } =
    useMapStore.getState();
  const controlsHidden = useMapStore((s) => s.mapControlsHidden);

  // ── Load the API ──────────────────────────────────────────────────────────

  const initApi = useCallback(async () => {
    setLoadState('loading-api');
    setErrorMsg('');

    try {
      console.log('[MapCanvas] Starting Google Maps load...');
      const g = await loadMapsScript();
      console.log('[MapCanvas] Google namespace ready:', !!g?.maps);
      setGoogleNs(g);
      setLoadState('loading-map');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      console.error('[MapCanvas] Failed to load:', msg);
      setLoadState('error');
      setErrorMsg(msg);
    }
  }, []);

  useEffect(() => {
    initApi();
  }, [initApi]);

  // ── Create the map once the API is ready ──────────────────────────────────

  useEffect(() => {
    if (loadState !== 'loading-map' || !googleNs || !containerRef.current) return;
    if (mapRef.current) return;

    console.log('[MapCanvas] Creating map instance...');

    const map = new googleNs.maps.Map(containerRef.current, {
      center:     initialCenter ?? PUNE_CENTER,
      zoom:       initialZoom   ?? DEFAULT_ZOOM,
      styles:     DARK_MAP_STYLE,
      minZoom:    11,
      maxZoom:    19,
      restriction: {
        latLngBounds:  PUNE_BOUNDS,
        strictBounds:  false,
      },
      disableDefaultUI:  true,
      clickableIcons:    false,
      gestureHandling:   'greedy',
      mapTypeId:         'roadmap',
      backgroundColor:   '#0E1117',
    });

    mapRef.current = map;
    setMapInstance(map);
    setContextValue({ map, google: googleNs });

    // First idle — map is fully rendered
    googleNs.maps.event.addListenerOnce(map, 'idle', () => {
      console.log('[MapCanvas] ✅ Map is ready');
      setLoadState('ready');
      setIsMapLoading(false);
      onMapReady?.(map);
    });

    // Subsequent idles — viewport changed
    idleListenerRef.current = googleNs.maps.event.addListener(map, 'idle', () => {
      if (viewportTimerRef.current) clearTimeout(viewportTimerRef.current);

      viewportTimerRef.current = setTimeout(() => {
        const bounds = map.getBounds();
        const zoom   = map.getZoom() ?? DEFAULT_ZOOM;
        if (!bounds) return;

        const ne = bounds.getNorthEast();
        const sw = bounds.getSouthWest();

        const viewport: ViewportBounds = {
          north: ne.lat(),
          south: sw.lat(),
          east:  ne.lng(),
          west:  sw.lng(),
        };

        onViewportChange?.(viewport, zoom);
        storeViewportChange(viewport, zoom);
      }, 300);
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadState, googleNs]);

  // ── Cleanup ───────────────────────────────────────────────────────────────

  useEffect(() => {
    return () => {
      if (viewportTimerRef.current) clearTimeout(viewportTimerRef.current);
      if (idleListenerRef.current && googleNs) {
        googleNs.maps.event.removeListener(idleListenerRef.current);
      }
    };
  }, [googleNs]);

  // ── Controls ──────────────────────────────────────────────────────────────

  const handleZoomIn = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    map.setZoom((map.getZoom() ?? DEFAULT_ZOOM) + 1);
  }, []);

  const handleZoomOut = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    map.setZoom((map.getZoom() ?? DEFAULT_ZOOM) - 1);
  }, []);

  const handleCenterOnUser = useCallback(() => {
    if (!navigator.geolocation || !mapRef.current) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        mapRef.current?.panTo({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        mapRef.current?.setZoom(16);
      },
      () => {},
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }, []);

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  return (
    <div
      className={`relative w-full overflow-hidden bg-[#0E1117] ${className}`}
      style={{ minHeight: '100%' }}
    >
      {/* Google Maps container */}
      <div
        ref={containerRef}
        className={`absolute inset-0 transition-opacity duration-500 ${
          loadState === 'ready' ? 'opacity-100' : 'opacity-0'
        }`}
        style={{ width: '100%', height: '100%' }}
        aria-label="SafePune safety map"
        role="application"
      />

      {/* Loading skeleton */}
      {(loadState === 'loading-api' || loadState === 'loading-map') && (
        <MapSkeleton
          message={
            loadState === 'loading-api'
              ? 'Loading SafePune map…'
              : 'Rendering Pune city…'
          }
        />
      )}

      {/* Error state */}
      {loadState === 'error' && (
        <MapError message={errorMsg} onRetry={initApi} />
      )}

      {/* Overlay children */}
      <MapContext.Provider value={loadState === 'ready' ? contextValue : null}>
        {children}
      </MapContext.Provider>

      {/* Custom controls */}
      {loadState === 'ready' && !controlsHidden && (
        <MapControls
          onZoomIn={handleZoomIn}
          onZoomOut={handleZoomOut}
          onCenterOnUser={handleCenterOnUser}
        />
      )}

      {/* Attribution */}
      {loadState === 'ready' && (
        <div className="absolute bottom-1 left-1/2 -translate-x-1/2 pointer-events-none">
          <p className="text-[10px] text-gray-700 font-mono">
            © SafePune · Map data © Google
          </p>
        </div>
      )}
    </div>
  );
}