/**
 * SafePune — useGeolocation
 * ==========================
 * LOCATION: apps/web/hooks/useGeolocation.ts
 *
 * React hook for tracking the user's live GPS position using the browser
 * Geolocation API. Designed specifically for SafePune's requirements:
 *
 *   - High-accuracy mode always on (GPS, not cell-tower triangulation)
 *   - Pune bounding-box validation — positions outside Pune return a
 *     'out-of-bounds' error rather than updating the store with
 *     coordinates the backend will reject
 *   - Configurable watch vs one-shot mode
 *   - Graceful permission handling: pending → granted/denied
 *   - Fallback to Pune city centre when permission is denied or unavailable
 *   - Battery-aware: reduces update frequency when batteryLevel < 20%
 *   - Position caching: re-uses the last known position (up to maxAgeMs)
 *     on remount so components don't flash "loading" every time
 *   - Retry on transient error (e.g. GPS timeout in a building)
 *
 * USAGE:
 *
 *   // One-shot — just need the user's position once
 *   const { position, error, permission } = useGeolocation({ watch: false });
 *
 *   // Continuous tracking — for the map's user dot
 *   const { position, accuracy } = useGeolocation({ watch: true });
 *
 *   // Providing a Pune fallback — for the map initial centre
 *   const { position } = useGeolocation({
 *     watch: false,
 *     fallbackToDefault: true,
 *   });
 *   // → if denied, position = { lat: 18.5204, lng: 73.8567 } (city centre)
 *
 *   // SOS mode — maximum accuracy, no caching, no fallback
 *   const { position, error } = useGeolocation({
 *     watch:             true,
 *     highAccuracy:      true,
 *     maxAgeMs:          0,
 *     fallbackToDefault: false,
 *     timeoutMs:         10_000,
 *   });
 */

'use client';

import { useState, useEffect, useRef, useCallback } from 'react';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

/** Pune city centre — used as fallback when location is unavailable. */
export const PUNE_CENTER = { lat: 18.5204, lng: 73.8567 } as const;

/** Pune city bounding box. Coordinates outside this are rejected. */
const PUNE_BOUNDS = {
  minLat: 18.43, maxLat: 18.63,
  minLng: 73.73, maxLng: 73.99,
} as const;

/** Default timeout for a geolocation fix (ms). */
const DEFAULT_TIMEOUT_MS = 10_000;

/** Default maximum age for a cached position (ms). */
const DEFAULT_MAX_AGE_MS = 30_000;

/** How long to wait before retrying after a transient geolocation error (ms). */
const RETRY_DELAY_MS = 3_000;

/** Maximum number of automatic retries on POSITION_UNAVAILABLE / TIMEOUT errors. */
const MAX_RETRIES = 3;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — TYPES
// ─────────────────────────────────────────────────────────────────────────────

export type GeolocationPermission =
  | 'pending'   // Not yet asked or awaiting browser prompt
  | 'granted'   // User allowed location access
  | 'denied'    // User blocked location access
  | 'unsupported'; // Browser does not support the Geolocation API

export type GeolocationErrorCode =
  | 'PERMISSION_DENIED'
  | 'POSITION_UNAVAILABLE'
  | 'TIMEOUT'
  | 'OUT_OF_BOUNDS'
  | 'UNSUPPORTED'
  | 'UNKNOWN';

export interface GeoPosition {
  lat:       number;
  lng:       number;
  /** Accuracy radius in metres (from the Geolocation API). */
  accuracy:  number;
  /** Heading in degrees from true north (0–360), or null if unavailable. */
  heading:   number | null;
  /** Speed in m/s, or null if unavailable. */
  speed:     number | null;
  /** Altitude in metres above sea level, or null if unavailable. */
  altitude:  number | null;
  /** Timestamp when this position was recorded. */
  timestamp: number;
  /** True if this is the synthetic Pune centre fallback, not a real GPS fix. */
  isFallback: boolean;
}

export interface GeolocationError {
  code:    GeolocationErrorCode;
  message: string;
  /** The raw GeolocationPositionError, if available. */
  raw?:    GeolocationPositionError;
}

export interface UseGeolocationOptions {
  /**
   * Whether to watch the position continuously (watchPosition) or acquire
   * it once (getCurrentPosition). Default: false (one-shot).
   */
  watch?:             boolean;

  /**
   * Request high-accuracy GPS. Increases battery usage. Default: true.
   * Set to false for background ambient updates where precision is less
   * important (e.g. updating the user dot on the map while browsing).
   */
  highAccuracy?:      boolean;

  /**
   * Maximum age of a cached position in milliseconds. 0 = always fresh.
   * Default: 30_000 (30 seconds). Set to 0 for SOS mode.
   */
  maxAgeMs?:          number;

  /**
   * Timeout in milliseconds for a geolocation fix. Default: 10_000 (10s).
   */
  timeoutMs?:         number;

  /**
   * If true and the user's real position is unavailable (denied or error),
   * `position` is set to the Pune city centre fallback with `isFallback: true`
   * rather than remaining null. Default: false.
   */
  fallbackToDefault?: boolean;

  /**
   * Callback invoked on every position update. Alternative to reading the
   * `position` return value — useful when you need to pipe updates to a
   * Zustand store (e.g. map-store's setUserPosition).
   */
  onPositionUpdate?:  (position: GeoPosition) => void;

  /**
   * Callback invoked when a geolocation error occurs.
   */
  onError?:           (error: GeolocationError) => void;

  /**
   * Skip validation against the Pune bounding box.
   * Set to true when testing outside Pune or for dev environments.
   * Default: false.
   */
  skipBoundsCheck?:   boolean;
}

export interface UseGeolocationReturn {
  /** Current position, or null if not yet acquired. */
  position:   GeoPosition | null;

  /** Most recent error, or null if no error. */
  error:      GeolocationError | null;

  /** Current permission state. */
  permission: GeolocationPermission;

  /** True while waiting for the first position fix. */
  isLoading:  boolean;

  /** True if watchPosition is active and streaming updates. */
  isWatching: boolean;

  /**
   * Re-trigger a one-shot position fetch. Has no effect in watch mode
   * (the watcher already handles continuous updates).
   */
  refresh:    () => void;

  /**
   * Request the browser permission prompt explicitly.
   * Useful for a "Grant location access" button before auto-triggering.
   */
  requestPermission: () => Promise<GeolocationPermission>;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — POSITION CACHE
// Module-level cache shared across all hook instances — prevents every
// mounted component from triggering a fresh GPS fix on mount.
// ─────────────────────────────────────────────────────────────────────────────

let _cachedPosition:   GeoPosition | null = null;
let _cachedAt:         number             = 0;

function getCachedPosition(maxAgeMs: number): GeoPosition | null {
  if (!_cachedPosition) return null;
  if (maxAgeMs === 0)   return null;
  if (Date.now() - _cachedAt > maxAgeMs) return null;
  return _cachedPosition;
}

function setCachedPosition(pos: GeoPosition): void {
  _cachedPosition = pos;
  _cachedAt       = Date.now();
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — HELPERS
// ─────────────────────────────────────────────────────────────────────────────

function isInPune(lat: number, lng: number): boolean {
  return (
    lat >= PUNE_BOUNDS.minLat && lat <= PUNE_BOUNDS.maxLat &&
    lng >= PUNE_BOUNDS.minLng && lng <= PUNE_BOUNDS.maxLng
  );
}

function mapGeolocationError(err: GeolocationPositionError): GeolocationError {
  const codeMap: Record<number, GeolocationErrorCode> = {
    [GeolocationPositionError.PERMISSION_DENIED]:   'PERMISSION_DENIED',
    [GeolocationPositionError.POSITION_UNAVAILABLE]: 'POSITION_UNAVAILABLE',
    [GeolocationPositionError.TIMEOUT]:             'TIMEOUT',
  };

  const messageMap: Record<number, string> = {
    [GeolocationPositionError.PERMISSION_DENIED]:
      'Location access was denied. Please enable location permissions in your browser settings.',
    [GeolocationPositionError.POSITION_UNAVAILABLE]:
      'Your location could not be determined. Check your GPS signal.',
    [GeolocationPositionError.TIMEOUT]:
      'Location request timed out. Move to an area with better GPS signal.',
  };

  return {
    code:    codeMap[err.code] ?? 'UNKNOWN',
    message: messageMap[err.code] ?? err.message,
    raw:     err,
  };
}

function rawPositionToGeoPosition(pos: GeolocationPosition): GeoPosition {
  return {
    lat:        pos.coords.latitude,
    lng:        pos.coords.longitude,
    accuracy:   pos.coords.accuracy,
    heading:    pos.coords.heading,
    speed:      pos.coords.speed,
    altitude:   pos.coords.altitude,
    timestamp:  pos.timestamp,
    isFallback: false,
  };
}

function buildFallbackPosition(): GeoPosition {
  return {
    lat:        PUNE_CENTER.lat,
    lng:        PUNE_CENTER.lng,
    accuracy:   5000, // 5km uncertainty for the fallback
    heading:    null,
    speed:      null,
    altitude:   null,
    timestamp:  Date.now(),
    isFallback: true,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — PERMISSION QUERY
// Use the Permissions API (where available) to check state before triggering
// the geolocation prompt, so we know upfront whether to show a permission
// education screen.
// ─────────────────────────────────────────────────────────────────────────────

async function queryPermission(): Promise<GeolocationPermission> {
  if (typeof window === 'undefined') return 'pending';
  if (!navigator.geolocation)        return 'unsupported';

  try {
    if ('permissions' in navigator) {
      const result = await navigator.permissions.query({ name: 'geolocation' });
      if (result.state === 'granted')  return 'granted';
      if (result.state === 'denied')   return 'denied';
      return 'pending'; // 'prompt'
    }
  } catch {
    // Permissions API not available (Firefox for Android, some WebViews)
  }

  return 'pending';
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — BATTERY-AWARE WATCH OPTIONS
// Reduce update frequency when the battery is low to extend SOS duration.
// ─────────────────────────────────────────────────────────────────────────────

async function buildWatchOptions(
  highAccuracy: boolean,
  maxAgeMs:     number,
  timeoutMs:    number,
): Promise<PositionOptions> {
  let effectiveHighAccuracy = highAccuracy;

  try {
    const nav = navigator as Navigator & {
      getBattery?: () => Promise<{ level: number }>;
    };
    if (typeof nav.getBattery === 'function') {
      const battery = await nav.getBattery();
      // If battery ≤ 20%, drop to lower accuracy to save power.
      // SafePune's SOS must work as long as possible.
      if (battery.level <= 0.2) effectiveHighAccuracy = false;
    }
  } catch { /* Battery API not available — use default accuracy */ }

  return {
    enableHighAccuracy: effectiveHighAccuracy,
    maximumAge:         maxAgeMs,
    timeout:            timeoutMs,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — HOOK
// ─────────────────────────────────────────────────────────────────────────────

export function useGeolocation({
  watch             = false,
  highAccuracy      = true,
  maxAgeMs          = DEFAULT_MAX_AGE_MS,
  timeoutMs         = DEFAULT_TIMEOUT_MS,
  fallbackToDefault = false,
  onPositionUpdate,
  onError,
  skipBoundsCheck   = false,
}: UseGeolocationOptions = {}): UseGeolocationReturn {

  // ── State ─────────────────────────────────────────────────────────────────
  const [position,   setPosition]   = useState<GeoPosition | null>(() => getCachedPosition(maxAgeMs));
  const [error,      setError]      = useState<GeolocationError | null>(null);
  const [permission, setPermission] = useState<GeolocationPermission>('pending');
  const [isLoading,  setIsLoading]  = useState<boolean>(!getCachedPosition(maxAgeMs));
  const [isWatching, setIsWatching] = useState<boolean>(false);

  // ── Refs (stable across renders) ─────────────────────────────────────────
  const watchIdRef        = useRef<number | null>(null);
  const retryCountRef     = useRef<number>(0);
  const retryTimerRef     = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef        = useRef<boolean>(true);
  const onUpdateRef       = useRef(onPositionUpdate);
  const onErrorRef        = useRef(onError);

  // Keep refs current without adding them to dependency arrays
  useEffect(() => { onUpdateRef.current = onPositionUpdate; }, [onPositionUpdate]);
  useEffect(() => { onErrorRef.current  = onError; }, [onError]);

  // ── Guard: only update state if still mounted ─────────────────────────────
  const safeSetPosition = useCallback((pos: GeoPosition) => {
    if (!mountedRef.current) return;
    setPosition(pos);
    setIsLoading(false);
    setError(null);
    setCachedPosition(pos);
    onUpdateRef.current?.(pos);
  }, []);

  const safeSetError = useCallback((err: GeolocationError) => {
    if (!mountedRef.current) return;
    setError(err);
    setIsLoading(false);
    onErrorRef.current?.(err);

    if (fallbackToDefault) {
      safeSetPosition(buildFallbackPosition());
    }
  }, [fallbackToDefault, safeSetPosition]);

  // ── Success handler ───────────────────────────────────────────────────────
  const handleSuccess = useCallback((raw: GeolocationPosition) => {
    if (!mountedRef.current) return;

    retryCountRef.current = 0; // Reset retry counter on success

    const pos = rawPositionToGeoPosition(raw);

    // Validate against Pune bounding box
    if (!skipBoundsCheck && !isInPune(pos.lat, pos.lng)) {
      safeSetError({
        code:    'OUT_OF_BOUNDS',
        message: `Your location (${pos.lat.toFixed(4)}, ${pos.lng.toFixed(4)}) is outside Pune city limits. SafePune only covers Pune, Maharashtra.`,
      });
      return;
    }

    setPermission('granted');
    safeSetPosition(pos);
  }, [skipBoundsCheck, safeSetError, safeSetPosition]);

  // ── Error handler ─────────────────────────────────────────────────────────
  const handleError = useCallback((raw: GeolocationPositionError) => {
    if (!mountedRef.current) return;

    const err = mapGeolocationError(raw);

    // PERMISSION_DENIED is permanent — don't retry
    if (raw.code === GeolocationPositionError.PERMISSION_DENIED) {
      setPermission('denied');
      safeSetError(err);
      return;
    }

    // POSITION_UNAVAILABLE or TIMEOUT — retry with backoff
    if (retryCountRef.current < MAX_RETRIES) {
      retryCountRef.current++;
      retryTimerRef.current = setTimeout(() => {
        if (!mountedRef.current) return;
        // Re-trigger by updating position options — triggers the effect below
        startWatchOrGet();
      }, RETRY_DELAY_MS * retryCountRef.current);
    } else {
      // Exhausted retries — surface the error
      safeSetError(err);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [safeSetError]);

  // ── Core: start watching or get once ─────────────────────────────────────
  const startWatchOrGet = useCallback(async () => {
    if (typeof window === 'undefined' || !navigator.geolocation) {
      safeSetError({ code: 'UNSUPPORTED', message: 'Geolocation is not supported by this browser.' });
      setPermission('unsupported');
      return;
    }

    const posOptions = await buildWatchOptions(highAccuracy, maxAgeMs, timeoutMs);

    if (watch) {
      // Clear any existing watcher
      if (watchIdRef.current !== null) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }

      watchIdRef.current = navigator.geolocation.watchPosition(
        handleSuccess,
        handleError,
        posOptions,
      );

      setIsWatching(true);
    } else {
      navigator.geolocation.getCurrentPosition(
        handleSuccess,
        handleError,
        posOptions,
      );
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watch, highAccuracy, maxAgeMs, timeoutMs, handleSuccess, handleError]);

  // ── Permission query on mount ─────────────────────────────────────────────
  useEffect(() => {
    queryPermission().then((perm) => {
      if (!mountedRef.current) return;
      setPermission(perm);
    });
  }, []);

  // ── Main effect: start geo on mount ──────────────────────────────────────
  useEffect(() => {
    mountedRef.current = true;

    // If we have a fresh cached position, use it immediately without loading
    const cached = getCachedPosition(maxAgeMs);
    if (cached) {
      setPosition(cached);
      setIsLoading(false);

      // In watch mode, still start the watcher even if we have a cached pos
      // so updates continue to flow in
      if (!watch) return;
    }

    setIsLoading(true);
    startWatchOrGet();

    return () => {
      mountedRef.current = false;

      // Clear watcher
      if (watchIdRef.current !== null) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }

      // Clear retry timer
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }

      setIsWatching(false);
    };
  // Intentionally not including startWatchOrGet in deps — it's stable across
  // renders via useCallback but including it would re-run the effect on every
  // option change (which we handle by requiring an explicit refresh() call).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Permission change listener (Permissions API) ─────────────────────────
  useEffect(() => {
    if (typeof window === 'undefined' || !('permissions' in navigator)) return;

    let permStatusRef: PermissionStatus | null = null;

    navigator.permissions
      .query({ name: 'geolocation' })
      .then((status) => {
        permStatusRef = status;

        const handleChange = () => {
          if (!mountedRef.current) return;

          if (status.state === 'granted') {
            setPermission('granted');
            setError(null);
            // Re-acquire position after permission is granted
            startWatchOrGet();
          } else if (status.state === 'denied') {
            setPermission('denied');
            if (watchIdRef.current !== null) {
              navigator.geolocation.clearWatch(watchIdRef.current);
              watchIdRef.current = null;
              setIsWatching(false);
            }
          }
        };

        status.addEventListener('change', handleChange);
      })
      .catch(() => { /* Permissions API unavailable */ });

    return () => {
      if (permStatusRef) {
        permStatusRef.onchange = null;
      }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── refresh() — re-trigger a one-shot fetch ───────────────────────────────
  const refresh = useCallback(() => {
    if (watch) return; // Watcher handles this automatically

    retryCountRef.current = 0;
    setIsLoading(true);
    setError(null);
    startWatchOrGet();
  }, [watch, startWatchOrGet]);

  // ── requestPermission() — explicit prompt trigger ─────────────────────────
  const requestPermission = useCallback(async (): Promise<GeolocationPermission> => {
    if (!navigator.geolocation) return 'unsupported';

    return new Promise((resolve) => {
      setIsLoading(true);

      navigator.geolocation.getCurrentPosition(
        (pos) => {
          handleSuccess(pos);
          setPermission('granted');
          resolve('granted');
        },
        (err) => {
          if (err.code === GeolocationPositionError.PERMISSION_DENIED) {
            setPermission('denied');
            resolve('denied');
          } else {
            resolve('pending');
          }
          handleError(err);
        },
        { enableHighAccuracy: highAccuracy, timeout: timeoutMs, maximumAge: 0 },
      );
    });
  }, [highAccuracy, timeoutMs, handleSuccess, handleError]);

  // ─────────────────────────────────────────────────────────────────────────
  return {
    position,
    error,
    permission,
    isLoading,
    isWatching,
    refresh,
    requestPermission,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8 — CONVENIENCE HOOKS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * One-shot hook — get the user's position once on mount with Pune fallback.
 * Suitable for the map's initial centre and the search page's "near me" filter.
 *
 * @example
 * const { position } = useCurrentPosition();
 * <MapCanvas initialCenter={position ?? PUNE_CENTER} />
 */
export function useCurrentPosition() {
  return useGeolocation({
    watch:             false,
    fallbackToDefault: true,
    maxAgeMs:          60_000, // 1-minute cache
  });
}

/**
 * Continuous tracking hook — watch the position for real-time map updates.
 * Used by the map's user-location dot and the SOS location trail.
 *
 * @example
 * const { position, accuracy } = useWatchPosition({
 *   onPositionUpdate: (pos) => mapStore.setUserPosition(pos),
 * });
 */
export function useWatchPosition(
  opts?: Pick<UseGeolocationOptions, 'onPositionUpdate' | 'onError' | 'skipBoundsCheck'>
) {
  return useGeolocation({
    watch:             true,
    highAccuracy:      true,
    maxAgeMs:          0,       // Always fresh
    fallbackToDefault: false,
    timeoutMs:         15_000,
    ...opts,
  });
}

/**
 * SOS mode — maximum accuracy, zero caching, no bounds check (user may be
 * near the city edge), very short timeout so we have *something* to send
 * even if GPS is struggling.
 *
 * @example
 * const { position, error } = useSosGeolocation();
 * if (position) await sosService.triggerSos({ lat: position.lat, lng: position.lng });
 */
export function useSosGeolocation(
  opts?: Pick<UseGeolocationOptions, 'onPositionUpdate' | 'onError'>
) {
  return useGeolocation({
    watch:             true,
    highAccuracy:      true,
    maxAgeMs:          0,
    fallbackToDefault: false,
    timeoutMs:         8_000,   // Shorter timeout — send something fast
    skipBoundsCheck:   true,    // Don't block SOS if user is at city boundary
    ...opts,
  });
}