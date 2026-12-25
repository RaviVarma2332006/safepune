/**
 * SafePune — MapCanvas (MapLibre GL JS)
 * FILE: apps/web/components/map/MapCanvas.tsx
 *
 * The only place that loads maplibre-gl and creates a map. Pages get both
 * through useMapContext() / useOptionalMapContext().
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
import type { Map as MapLibreMap, VectorTileSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';

import { BASEMAP_SOURCE, BASEMAP_URL, mapStyle } from '@/lib/map-style';
import { cssColor, currentTheme, useTheme, withAlpha, type Theme } from '@/lib/theme';
import { changeMapStyle, keepOverlaysOnStyleChange } from './map-overlays';
import {
  DEFAULT_ZOOM,
  DETAIL_ZOOM,
  PUNE_BOUNDS,
  PUNE_CENTER,
  setMapInstance,
  useMapStore,
  type ViewportBounds,
} from '@/stores/map-store';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — MAP CONTEXT
// ─────────────────────────────────────────────────────────────────────────────

/** The maplibre-gl module (loaded on demand, browser only). */
export type MapLibre = typeof import('maplibre-gl');

interface MapContextValue {
  map: MapLibreMap;
  gl:  MapLibre;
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

/** How far past Pune the view may go: room for panels and wide screens. */
const PAN_MARGIN_DEG = 0.15;
const BASEMAP_RETRY_MS = 5000;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — LOADER
// ─────────────────────────────────────────────────────────────────────────────

function describeLoadError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/webgl/i.test(msg)) return 'This browser has WebGL turned off, which the map needs.';
  if (/chunk/i.test(msg)) return 'Could not download the map. Check your connection and try again.';
  return msg;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — LOADING UI
// ─────────────────────────────────────────────────────────────────────────────

function MapSkeleton({ message }: { message: string }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center bg-canvas">
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          backgroundImage: `
            linear-gradient(${withAlpha(cssColor('grid-line'), 0.04)} 1px, transparent 1px),
            linear-gradient(90deg, ${withAlpha(cssColor('grid-line'), 0.04)} 1px, transparent 1px)
          `,
          backgroundSize: '40px 40px',
        }}
      />
      <div className="relative mb-5">
        <div className="absolute inset-0 rounded-2xl bg-accent-500/20 animate-ping" />
        <div className="relative w-12 h-12 rounded-2xl bg-accent-600 flex items-center justify-center">
          <svg viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5"
            strokeLinecap="round" strokeLinejoin="round" className="w-6 h-6">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
          </svg>
        </div>
      </div>
      <p className="text-xs text-ink-500 font-mono">{message}</p>
    </div>
  );
}

function MapError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center bg-canvas p-6">
      <div className="w-10 h-10 rounded-full bg-danger-500/10 border border-danger-500/20
        flex items-center justify-center mb-3">
        <svg viewBox="0 0 24 24" fill="none" stroke={cssColor('bad')} strokeWidth="2"
          strokeLinecap="round" strokeLinejoin="round" className="w-5 h-5">
          <circle cx="12" cy="12" r="10" />
          <line x1="12" y1="8" x2="12" y2="12" />
          <line x1="12" y1="16" x2="12.01" y2="16" />
        </svg>
      </div>
      <p className="text-sm text-ink-400 text-center mb-1">Map failed to load</p>
      <p className="text-xs text-ink-600 text-center mb-4 max-w-xs">{message}</p>
      <button
        onClick={onRetry}
        className="px-4 py-2 rounded-lg bg-accent-600 hover:bg-accent-500
          text-on-accent text-sm font-medium transition-colors"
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
    // Above the SOS button's corner (--fab-room is 0 where there is no floating button).
    <div className="absolute right-3 flex flex-col gap-2 z-10"
      style={{ bottom: 'calc(var(--nav-h) + var(--fab-room) + 16px)' }}>
      <div className="flex flex-col rounded-xl overflow-hidden border border-line/10 shadow-xl">
        <button
          onClick={onZoomIn}
          aria-label="Zoom in"
          className="w-10 h-10 bg-surface/90 backdrop-blur-sm flex items-center
            justify-center text-ink-300 hover:text-ink hover:bg-raised/90
            transition-colors border-b border-line/10"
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
          className="w-10 h-10 bg-surface/90 backdrop-blur-sm flex items-center
            justify-center text-ink-300 hover:text-ink hover:bg-raised/90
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
        className="w-10 h-10 rounded-xl bg-surface/90 backdrop-blur-sm
          border border-line/10 shadow-xl flex items-center justify-center
          text-ink-300 hover:text-accent-400 hover:border-accent-500/40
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
  onMapReady?:          (map: MapLibreMap) => void;
  onViewportChange?:    (bounds: ViewportBounds, zoom: number) => void;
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
}: MapCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef       = useRef<MapLibreMap | null>(null);
  const { theme }     = useTheme();
  const styleThemeRef = useRef<Theme | null>(null);   // theme of the style on the map

  const [loadState,    setLoadState]    = useState<LoadState>('loading-api');
  const [errorMsg,     setErrorMsg]     = useState('');
  const [attempt,      setAttempt]      = useState(0);
  const [contextValue, setContextValue] = useState<MapContextValue | null>(null);

  const controlsHidden = useMapStore((s) => s.mapControlsHidden);

  // The map outlives re-renders: always call the latest callbacks.
  const callbacksRef = useRef({ onMapReady, onViewportChange });
  callbacksRef.current = { onMapReady, onViewportChange };

  // ── Load the library, create the map; destroy it on unmount ───────────────

  useEffect(() => {
    let cancelled = false;
    let map: MapLibreMap | null = null;
    let viewportTimer: ReturnType<typeof setTimeout> | undefined;
    let retryTimer:    ReturnType<typeof setTimeout> | undefined;
    const store = useMapStore.getState();

    setLoadState('loading-api');
    setErrorMsg('');

    const start = async () => {
      const gl = await import('maplibre-gl');
      if (cancelled || !containerRef.current) return;
      setLoadState('loading-map');

      styleThemeRef.current = currentTheme();
      const m = new gl.Map({
        container: containerRef.current,
        style:     mapStyle(currentTheme()),
        center:    initialCenter ?? PUNE_CENTER,
        zoom:      initialZoom   ?? DEFAULT_ZOOM,
        minZoom:   10,
        maxZoom:   18,
        maxBounds: [
          [PUNE_BOUNDS.west - PAN_MARGIN_DEG, PUNE_BOUNDS.south - PAN_MARGIN_DEG],
          [PUNE_BOUNDS.east + PAN_MARGIN_DEG, PUNE_BOUNDS.north + PAN_MARGIN_DEG],
        ],
        attributionControl: false,   // rendered below, above the bottom nav
        dragRotate:         false,
        pitchWithRotate:    false,
        touchPitch:         false,
        renderWorldCopies:  false,
      });
      map = m;
      mapRef.current = m;
      keepOverlaysOnStyleChange(m);
      m.touchZoomRotate.disableRotation();
      m.keyboard.disableRotation();

      const reportViewport = () => {
        clearTimeout(viewportTimer);
        viewportTimer = setTimeout(() => {
          const b = m.getBounds();
          const viewport: ViewportBounds = {
            north: b.getNorth(), south: b.getSouth(), east: b.getEast(), west: b.getWest(),
          };
          callbacksRef.current.onViewportChange?.(viewport, m.getZoom());
          store.onViewportChange(viewport, m.getZoom());
        }, 300);
      };

      // The bundled style is usable before any tile arrives, so a slow or
      // unreachable tile server never blocks markers, routes or SOS.
      m.once('style.load', () => {
        if (cancelled) return;
        setMapInstance(m);
        setContextValue({ map: m, gl });
        setLoadState('ready');
        store.setIsMapLoading(false);
        callbacksRef.current.onMapReady?.(m);
        reportViewport();
      });
      m.on('moveend', reportViewport);

      // MapLibre does not retry the tile index by itself.
      let basemapReady = false;
      m.on('styledataloading', () => { basemapReady = false; });   // new style (theme change)
      m.on('sourcedata', (e) => {
        if (e.sourceId === BASEMAP_SOURCE && e.sourceDataType === 'metadata') basemapReady = true;
      });
      m.on('error', (e) => {
        console.warn('[MapCanvas]', e.error?.message ?? e);
        if (basemapReady) return;
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => {
          m.getSource<VectorTileSource>(BASEMAP_SOURCE)?.setUrl(BASEMAP_URL);
        }, BASEMAP_RETRY_MS);
      });
    };

    start().catch((err: unknown) => {
      if (cancelled) return;
      console.error('[MapCanvas] Failed to load:', err);
      setErrorMsg(describeLoadError(err));
      setLoadState('error');
    });

    return () => {
      cancelled = true;
      clearTimeout(viewportTimer);
      clearTimeout(retryTimer);
      setMapInstance(null);
      setContextValue(null);
      mapRef.current = null;
      map?.remove();
    };
  // initialCenter / initialZoom only matter when the map is created.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  // ── Theme change: swap the style, keep the view, markers and page layers ──

  useEffect(() => {
    if (!mapRef.current || styleThemeRef.current === theme) return;
    styleThemeRef.current = theme;
    changeMapStyle(mapRef.current, mapStyle(theme));
  }, [theme, contextValue]);

  // ── Controls ──────────────────────────────────────────────────────────────

  const handleRetry   = useCallback(() => setAttempt((n) => n + 1), []);
  const handleZoomIn  = useCallback(() => { mapRef.current?.zoomIn(); }, []);
  const handleZoomOut = useCallback(() => { mapRef.current?.zoomOut(); }, []);

  const handleCenterOnUser = useCallback(() => {
    if (!navigator.geolocation || !mapRef.current) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        mapRef.current?.easeTo({
          center: [pos.coords.longitude, pos.coords.latitude],
          zoom:   DETAIL_ZOOM,
        });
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
      className={`relative w-full overflow-hidden bg-canvas ${className}`}
      style={{ minHeight: '100%' }}
    >
      {/* Map container. isolate: marker z-indexes must not rise above the page UI. */}
      <div
        ref={containerRef}
        className={`isolate transition-opacity duration-500 ${
          loadState === 'ready' ? 'opacity-100' : 'opacity-0'
        }`}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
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
        <MapError message={errorMsg} onRetry={handleRetry} />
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

      {/* Attribution (required by OpenStreetMap / OpenFreeMap) */}
      {loadState === 'ready' && (
        <p className="absolute left-1 z-[1] rounded bg-canvas/70 px-1.5 text-[10px] text-ink-400"
          style={{ bottom: 'calc(var(--nav-h) + 8px)' }}>
          <a href="https://openfreemap.org" target="_blank" rel="noopener noreferrer">OpenFreeMap</a>
          {' © '}
          <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener noreferrer">OpenMapTiles</a>
          {' · Data © '}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>
        </p>
      )}
    </div>
  );
}
