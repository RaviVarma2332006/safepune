/**
 * SafePune — Map Store
 * ======================
 * LOCATION: apps/web/stores/map-store.ts
 *
 * Zustand store for the map dashboard. Owns all client-side map
 * state — active overlay mode, selected location, layer visibility,
 * viewport bounds, and the safety score markers.
 *
 * WHAT LIVES HERE (client-only UI state):
 *   - Active map mode (normal / heatmap / emergency)
 *   - Which layers are visible (police, hospital, score markers)
 *   - Selected location (score popup anchor)
 *   - Current viewport bounds (used to scope API requests to visible area)
 *   - Score marker data for rendered pins
 *   - Search result pin (transient — shown after a search, cleared on next search)
 *
 * WHAT DOES NOT LIVE HERE (server state — use React Query):
 *   - Raw heatmap GeoJSON (fetched and cached by React Query)
 *   - Score data for a specific location (fetched by React Query)
 *   - Emergency services lists (fetched by React Query)
 *
 * PERSISTENCE:
 *   User preferences (active layers, map mode) are persisted to localStorage
 *   so the map opens in the same state the user left it.
 *   Viewport bounds and transient markers are NOT persisted — they are
 *   reset on every mount from the live map instance.
 *
 * THE MAP INSTANCE:
 *   The live MapLibre `Map` object is stored in module-level state
 *   (outside Zustand) because it is not serialisable. Components that need
 *   to call map methods (panTo, setZoom, fitBounds) import `getMapInstance()`
 *   and `setMapInstance()` from this file.
 */

'use client';

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { Map as MapLibreMap } from 'maplibre-gl';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

export const PUNE_CENTER = { lat: 18.5204, lng: 73.8567 };
export const PUNE_BOUNDS = {
  north: 18.63, south: 18.43,
  east:  73.99, west:  73.73,
};
// MapLibre zoom levels (one lower than Google's for the same scale).
export const DEFAULT_ZOOM = 12;
export const DETAIL_ZOOM  = 15;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — TYPES
// ─────────────────────────────────────────────────────────────────────────────

export type MapMode =
  | 'normal'      // Score markers + optional layers
  | 'heatmap'     // Incident heatmap fullscreen
  | 'emergency';  // Emergency services layer fullscreen

export type HeatmapIncidentType =
  | 'all'
  | 'harassment'
  | 'assault'
  | 'theft'
  | 'stalking'
  | 'other';

export type HeatmapTimeRange = 7 | 30 | 90;

export interface LatLng {
  lat: number;
  lng: number;
}

export interface ViewportBounds {
  north: number;
  south: number;
  east:  number;
  west:  number;
}

/**
 * A safety score marker displayed as a coloured pin on the map.
 * Populated from the nearest locations API or a search result.
 */
export interface ScoreMarker {
  locationId:   string;
  name:         string;
  lat:          number;
  lng:          number;
  score:        number;        // 0–100
  category:     string;        // 'Very Safe' | 'Safe' | 'Moderate Risk' | 'High Risk'
  color:        string;        // hex colour string
  /** True if this marker is currently showing its score popup. */
  isSelected:   boolean;
}

/**
 * The full score detail shown in the bottom sheet / popup when a marker
 * is selected. Fetched lazily by React Query — this is just the cached copy.
 */
export interface SelectedLocationDetail {
  locationId:    string;
  name:          string;
  wardName:      string | null;
  lat:           number;
  lng:           number;
  score:         number;
  category:      string;
  color:         string;
  advice:        string;
  timeWindow:    string;
  isNight:       boolean;
  timeMultiplier: number;
  factors:       Record<string, {
    normalisedValue: number;
    weight:          number;
    contribution:    number;
  }>;
  validUntil:    string; // ISO 8601
}

/**
 * An emergency service marker (police station or hospital).
 */
export interface EmergencyMarker {
  id:               string;
  type:             'police' | 'hospital';
  name:             string;
  lat:              number;
  lng:              number;
  phone:            string | null;
  distanceKm:       number;
  /** Police only */
  womensHelpdesk?:  boolean;
  is24hr?:          boolean;
  /** Hospital only */
  hasEmergencyWard?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — STATE SHAPE
// ─────────────────────────────────────────────────────────────────────────────

interface MapPersistedState {
  /** Active overlay mode — persisted so the user returns to their last view. */
  mapMode:          MapMode;

  /** Which heatmap incident type filter was last active. */
  heatmapType:      HeatmapIncidentType;

  /** Which time range was last selected on the heatmap. */
  heatmapTimeRange: HeatmapTimeRange;

  /** Whether the police station layer is visible on the map. */
  showPoliceLayer:  boolean;

  /** Whether the hospital layer is visible on the map. */
  showHospitalLayer: boolean;

  /** Whether score markers are visible (can be toggled off for heatmap focus). */
  showScoreMarkers: boolean;

  /** Whether the user's current location dot is shown. */
  showUserLocation: boolean;
}

interface MapTransientState {
  /**
   * Bounding box of the currently visible map area.
   * Updated on every map idle event. Used to scope nearby-scores and
   * emergency-services API requests to only what's actually on screen.
   */
  viewportBounds: ViewportBounds | null;

  /**
   * Map zoom level. Updated on every zoom change.
   * Used to decide whether to render score text inside markers (zoom ≥ 13)
   * or just coloured dots (zoom < 13).
   */
  zoomLevel: number;

  /**
   * The currently selected location — drives the bottom sheet score detail.
   * Set when a score marker is tapped; cleared when the sheet is dismissed.
   */
  selectedLocationId: string | null;

  /**
   * Cached detail for the selected location. Populated by React Query after
   * selectedLocationId is set; stored here so the bottom sheet can render
   * immediately on subsequent opens without a loading flash.
   */
  selectedLocationDetail: SelectedLocationDetail | null;

  /**
   * Score markers currently rendered on the map.
   * Replaced (not merged) whenever the viewport changes and new markers
   * are fetched. Markers outside the viewport are removed.
   */
  scoreMarkers: ScoreMarker[];

  /**
   * Emergency service markers currently rendered.
   * Empty when showPoliceLayer and showHospitalLayer are both false.
   */
  emergencyMarkers: EmergencyMarker[];

  /**
   * A single transient "search result" pin — shown when the user navigates
   * from the search page to the map with a specific location selected.
   * Cleared when the user taps elsewhere on the map.
   */
  searchResultPin: ScoreMarker | null;

  /**
   * The user's current GPS position.
   * Updated by the useGeolocation hook — stored here (not in the auth store)
   * because it's used only by map components.
   */
  userPosition: LatLng | null;

  /** True while the map tiles are loading (used for the map skeleton). */
  isMapLoading: boolean;

  /**
   * True while a page overlay (e.g. the dashboard bottom sheet) covers the
   * bottom-right corner: MapCanvas then hides its zoom / locate buttons.
   */
  mapControlsHidden: boolean;
}

interface MapActions {
  /** Switch between normal / heatmap / emergency modes. */
  setMapMode: (mode: MapMode) => void;

  /** Change the heatmap incident type filter. */
  setHeatmapType: (type: HeatmapIncidentType) => void;

  /** Change the heatmap time range. */
  setHeatmapTimeRange: (range: HeatmapTimeRange) => void;

  /** Toggle police station markers on/off. */
  togglePoliceLayer: () => void;

  /** Toggle hospital markers on/off. */
  toggleHospitalLayer: () => void;

  /** Toggle score markers on/off. */
  toggleScoreMarkers: () => void;

  /**
   * Called by the MapCanvas component on every map `idle` event with the
   * new viewport bounds and zoom level.
   */
  onViewportChange: (bounds: ViewportBounds, zoom: number) => void;

  /**
   * Select a location — triggers the bottom sheet to open.
   * Pass null to deselect and close the sheet.
   */
  selectLocation: (locationId: string | null) => void;

  /**
   * Cache the full detail for the selected location.
   * Called by the React Query `onSuccess` callback in the score detail hook.
   */
  cacheLocationDetail: (detail: SelectedLocationDetail) => void;

  /**
   * Replace the full set of score markers.
   * Called when a new batch of scores is fetched for the current viewport.
   */
  setScoreMarkers: (markers: ScoreMarker[]) => void;

  /**
   * Update a single score marker — e.g. after a user report invalidates
   * the score for one location.
   */
  updateScoreMarker: (locationId: string, updates: Partial<ScoreMarker>) => void;

  /** Replace the emergency service markers. */
  setEmergencyMarkers: (markers: EmergencyMarker[]) => void;

  /**
   * Set the transient search result pin and pan the map to it.
   * The pan itself is done by calling `getMapInstance().panTo()` so we
   * need the map instance to be set first.
   */
  setSearchResultPin: (marker: ScoreMarker | null) => void;

  /** Update the user's current GPS position. */
  setUserPosition: (position: LatLng | null) => void;

  /** Set the map loading state. */
  setIsMapLoading: (loading: boolean) => void;

  /** Hide / show MapCanvas's zoom and locate buttons. */
  setMapControlsHidden: (hidden: boolean) => void;

  /**
   * Pan the map to a coordinate. No-op if the map instance is not yet set.
   * @param zoom Optional zoom level to set after panning.
   */
  panTo: (position: LatLng, zoom?: number) => void;

  /**
   * Fit the map viewport to a set of coordinates.
   * Used to show the full location trail on the SOS summary screen.
   */
  fitBounds: (points: LatLng[], padding?: number) => void;

  /** Reset all transient state (used on page transitions). */
  resetTransientState: () => void;
}

type MapStore = MapPersistedState & MapTransientState & MapActions;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — MODULE-LEVEL MAP INSTANCE
// The MapLibre Map object is not serialisable and must not enter Zustand.
// ─────────────────────────────────────────────────────────────────────────────

let _mapInstance: MapLibreMap | null = null;

/**
 * Store the map instance. Called by MapCanvas on map init, null on unmount.
 */
export function setMapInstance(map: MapLibreMap | null): void {
  _mapInstance = map;
}

/**
 * Retrieve the map instance. Returns null if the map hasn't
 * mounted yet (e.g. during SSR or before the API has loaded).
 */
export function getMapInstance(): MapLibreMap | null {
  return _mapInstance;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — SAFE LOCALSTORAGE ADAPTER
// ─────────────────────────────────────────────────────────────────────────────

const safeLocalStorage = {
  getItem: (name: string): string | null => {
    try {
      return typeof window !== 'undefined'
        ? window.localStorage.getItem(name)
        : null;
    } catch { return null; }
  },
  setItem: (name: string, value: string): void => {
    try {
      if (typeof window !== 'undefined')
        window.localStorage.setItem(name, value);
    } catch { /* blocked by privacy settings */ }
  },
  removeItem: (name: string): void => {
    try {
      if (typeof window !== 'undefined')
        window.localStorage.removeItem(name);
    } catch { /* ignored */ }
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — INITIAL STATE
// ─────────────────────────────────────────────────────────────────────────────

const INITIAL_PERSISTED: MapPersistedState = {
  mapMode:           'normal',
  heatmapType:       'all',
  heatmapTimeRange:  30,
  showPoliceLayer:   false,
  showHospitalLayer: false,
  showScoreMarkers:  true,
  showUserLocation:  true,
};

const INITIAL_TRANSIENT: MapTransientState = {
  viewportBounds:         null,
  zoomLevel:              DEFAULT_ZOOM,
  selectedLocationId:     null,
  selectedLocationDetail: null,
  scoreMarkers:           [],
  emergencyMarkers:       [],
  searchResultPin:        null,
  userPosition:           null,
  isMapLoading:           true,
  mapControlsHidden:      false,
};

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — STORE DEFINITION
// ─────────────────────────────────────────────────────────────────────────────

export const useMapStore = create<MapStore>()(
  persist(
    (set, get) => ({
      ...INITIAL_PERSISTED,
      ...INITIAL_TRANSIENT,

      // ── setMapMode ────────────────────────────────────────────────────────
      setMapMode: (mode) => {
        set({ mapMode: mode });

        // When switching to heatmap or emergency mode, deselect any
        // currently selected location so the bottom sheet closes
        if (mode !== 'normal') {
          set({ selectedLocationId: null, selectedLocationDetail: null });
        }
      },

      // ── setHeatmapType ────────────────────────────────────────────────────
      setHeatmapType: (type) => set({ heatmapType: type }),

      // ── setHeatmapTimeRange ───────────────────────────────────────────────
      setHeatmapTimeRange: (range) => set({ heatmapTimeRange: range }),

      // ── togglePoliceLayer ─────────────────────────────────────────────────
      togglePoliceLayer: () => {
        const next = !get().showPoliceLayer;
        set({ showPoliceLayer: next });

        // Clear emergency markers when both layers are disabled
        if (!next && !get().showHospitalLayer) {
          set({ emergencyMarkers: [] });
        }
      },

      // ── toggleHospitalLayer ───────────────────────────────────────────────
      toggleHospitalLayer: () => {
        const next = !get().showHospitalLayer;
        set({ showHospitalLayer: next });

        if (!next && !get().showPoliceLayer) {
          set({ emergencyMarkers: [] });
        }
      },

      // ── toggleScoreMarkers ────────────────────────────────────────────────
      toggleScoreMarkers: () =>
        set((s) => ({ showScoreMarkers: !s.showScoreMarkers })),

      // ── onViewportChange ──────────────────────────────────────────────────
      onViewportChange: (bounds, zoom) => {
        set({ viewportBounds: bounds, zoomLevel: zoom });
      },

      // ── selectLocation ────────────────────────────────────────────────────
      selectLocation: (locationId) => {
        // Deselect all markers, then select the chosen one
        set((state) => ({
          selectedLocationId:     locationId,
          selectedLocationDetail: locationId === state.selectedLocationId
            ? state.selectedLocationDetail   // Keep cache if re-selecting same loc
            : null,
          scoreMarkers: state.scoreMarkers.map((m) => ({
            ...m,
            isSelected: m.locationId === locationId,
          })),
        }));
      },

      // ── cacheLocationDetail ───────────────────────────────────────────────
      cacheLocationDetail: (detail) => {
        set({ selectedLocationDetail: detail });
      },

      // ── setScoreMarkers ───────────────────────────────────────────────────
      setScoreMarkers: (markers) => {
        const { selectedLocationId } = get();

        // Preserve the isSelected flag on the currently selected marker
        // even if it's being replaced in a viewport refresh
        set({
          scoreMarkers: markers.map((m) => ({
            ...m,
            isSelected: m.locationId === selectedLocationId,
          })),
        });
      },

      // ── updateScoreMarker ─────────────────────────────────────────────────
      updateScoreMarker: (locationId, updates) => {
        set((state) => ({
          scoreMarkers: state.scoreMarkers.map((m) =>
            m.locationId === locationId ? { ...m, ...updates } : m
          ),
          // If this is the selected location's detail, invalidate the cache
          // so the bottom sheet re-fetches
          selectedLocationDetail:
            state.selectedLocationDetail?.locationId === locationId
              ? null
              : state.selectedLocationDetail,
        }));
      },

      // ── setEmergencyMarkers ───────────────────────────────────────────────
      setEmergencyMarkers: (markers) => set({ emergencyMarkers: markers }),

      // ── setSearchResultPin ────────────────────────────────────────────────
      setSearchResultPin: (marker) => {
        set({ searchResultPin: marker });

        if (marker) {
          get().panTo({ lat: marker.lat, lng: marker.lng }, DETAIL_ZOOM);
        }
      },

      // ── setUserPosition ───────────────────────────────────────────────────
      setUserPosition: (position) => set({ userPosition: position }),

      // ── setIsMapLoading ───────────────────────────────────────────────────
      setIsMapLoading: (loading) => set({ isMapLoading: loading }),

      setMapControlsHidden: (hidden) => set({ mapControlsHidden: hidden }),

      // ── panTo ─────────────────────────────────────────────────────────────
      panTo: (position, zoom) => {
        const map = _mapInstance;
        if (!map) return;

        // One movement: a separate setZoom() would cancel the pan half-way.
        map.easeTo({ center: position, ...(zoom !== undefined && { zoom }) });
      },

      // ── fitBounds ─────────────────────────────────────────────────────────
      fitBounds: (points, padding = 60) => {
        const map = _mapInstance;
        if (!map || points.length === 0) return;

        const lats = points.map((p) => p.lat);
        const lngs = points.map((p) => p.lng);
        map.fitBounds(
          [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]],
          { padding, maxZoom: 17 },
        );
      },

      // ── resetTransientState ───────────────────────────────────────────────
      resetTransientState: () => set(INITIAL_TRANSIENT),
    }),

    // ── Persistence ────────────────────────────────────────────────────────
    {
      name:    'safepune-map',
      storage: createJSONStorage(() => safeLocalStorage),

      // Only persist user preferences — NOT viewport bounds, markers, or
      // loading state (those are always re-derived from the live map)
      partialize: (state): MapPersistedState => ({
        mapMode:           state.mapMode,
        heatmapType:       state.heatmapType,
        heatmapTimeRange:  state.heatmapTimeRange,
        showPoliceLayer:   state.showPoliceLayer,
        showHospitalLayer: state.showHospitalLayer,
        showScoreMarkers:  state.showScoreMarkers,
        showUserLocation:  state.showUserLocation,
      }),

      onRehydrateStorage: () => (state) => {
        if (state) {
          // Always start with a clean transient slate
          Object.assign(state, INITIAL_TRANSIENT);
        }
      },

      version: 1,
    },
  ),
);

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8 — SELECTOR HOOKS
// ─────────────────────────────────────────────────────────────────────────────

export const useMapMode            = () => useMapStore((s) => s.mapMode);
export const useHeatmapType        = () => useMapStore((s) => s.heatmapType);
export const useHeatmapTimeRange   = () => useMapStore((s) => s.heatmapTimeRange);
export const useShowPoliceLayer    = () => useMapStore((s) => s.showPoliceLayer);
export const useShowHospitalLayer  = () => useMapStore((s) => s.showHospitalLayer);
export const useShowScoreMarkers   = () => useMapStore((s) => s.showScoreMarkers);
export const useViewportBounds     = () => useMapStore((s) => s.viewportBounds);
export const useZoomLevel          = () => useMapStore((s) => s.zoomLevel);
export const useSelectedLocationId = () => useMapStore((s) => s.selectedLocationId);
export const useSelectedDetail     = () => useMapStore((s) => s.selectedLocationDetail);
export const useScoreMarkers       = () => useMapStore((s) => s.scoreMarkers);
export const useEmergencyMarkers   = () => useMapStore((s) => s.emergencyMarkers);
export const useSearchResultPin    = () => useMapStore((s) => s.searchResultPin);
export const useUserPosition       = () => useMapStore((s) => s.userPosition);
export const useIsMapLoading       = () => useMapStore((s) => s.isMapLoading);

/**
 * Derived: true if any emergency layer is active.
 * Used to conditionally fetch emergency services from the API.
 */
export const useIsEmergencyLayerActive = () =>
  useMapStore((s) => s.showPoliceLayer || s.showHospitalLayer);

/**
 * Derived: true when the zoom level is high enough to show score text
 * inside markers (rather than just coloured dots).
 */
export const useShowScoreText = () =>
  useMapStore((s) => s.zoomLevel >= 13);

/**
 * Derived: whether the location detail bottom sheet should be open.
 */
export const useIsBottomSheetOpen = () =>
  useMapStore((s) => s.selectedLocationId !== null);