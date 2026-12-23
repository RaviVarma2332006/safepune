/**
 * SafePune — Maps & Geospatial Type Definitions
 * ================================================
 * FILE: apps/web/types/maps.types.ts
 *
 * TypeScript interfaces and types for everything geospatial in SafePune:
 * Google Maps integration, coordinate shapes, GeoJSON, place search results,
 * heatmap data, route polylines, and map store state geometry.
 *
 * WHY A SEPARATE FILE FROM api.types.ts:
 *   api.types.ts owns the wire shapes (what the API returns).
 *   maps.types.ts owns the client-side geospatial shapes — the processed
 *   forms used by Google Maps components, Zustand map-store, and utility
 *   functions after the raw API response has been transformed. Some types
 *   here mirror api.types.ts intentionally (they represent the same data
 *   at a different layer) and some are purely client-side with no API
 *   counterpart (e.g. MapLoadState, ViewportBounds, MarkerIconConfig).
 *
 * GOOGLE MAPS TYPE DEPENDENCY:
 *   Types that reference google.maps.* are either:
 *     a) Wrapped in `typeof google.maps.*` so they work without the API
 *        being loaded at import time (TypeScript only — the @types/googlemaps
 *        package provides ambient declarations), or
 *     b) Avoided in favour of plain coordinate interfaces (LatLng, LatLngBounds)
 *        so utilities can be used in non-browser environments (tests, SSR).
 *
 * SECTIONS:
 *   1.  Core coordinate types
 *   2.  Viewport & bounds
 *   3.  Map configuration
 *   4.  Map load & render state
 *   5.  Score markers
 *   6.  Emergency service markers
 *   7.  Heatmap
 *   8.  Route polylines
 *   9.  Place search & autocomplete
 *  10.  GeoJSON (standard RFC 7946 subset)
 *  11.  Marker icon configuration
 *  12.  Map event payloads
 *  13.  Geolocation
 *  14.  Clustering
 *  15.  Type guards
 */

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — CORE COORDINATE TYPES
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A plain latitude/longitude pair — the most primitive geospatial type.
 * Preferred over google.maps.LatLng in props and store state because it is
 * serialisable (can be stored in Zustand / sessionStorage) and does not
 * require the Maps API to be loaded.
 */
export interface LatLng {
  lat: number;
  lng: number;
}

/**
 * LatLng with an optional altitude. Used for 3D route polylines if the
 * Elevation API is integrated in a future sprint.
 */
export interface LatLngAlt extends LatLng {
  altitude?: number;
}

/**
 * LatLng with an associated accuracy radius — returned by the Geolocation
 * API and stored in the SOS location trail.
 */
export interface LatLngAccuracy extends LatLng {
  /** Accuracy radius in metres (from navigator.geolocation) */
  accuracy: number;
}

/**
 * A coordinate pair with a timestamp. The atom of the SOS location trail —
 * every watchPosition callback produces one of these.
 */
export interface TimestampedLatLng extends LatLng {
  timestamp: number; // Unix epoch ms
}

/**
 * A named coordinate — a LatLng with a human-readable label.
 * Used in the route planner for origin/destination display.
 */
export interface NamedLatLng extends LatLng {
  name:    string;
  address?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — VIEWPORT & BOUNDS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The bounding box of the currently visible map area.
 * Updated on every Google Maps 'idle' event and stored in map-store.
 * Used to scope API requests to only what's visible.
 */
export interface ViewportBounds {
  north: number;
  south: number;
  east:  number;
  west:  number;
}

/**
 * A rectangular lat/lng bounding box used for the Pune city restriction.
 * Mirrors google.maps.LatLngBoundsLiteral for use without the API loaded.
 */
export interface LatLngBoundsLiteral {
  north: number;
  south: number;
  east:  number;
  west:  number;
}

/** Pune city bounding box — also defined in lib/googleMaps.js and lib/utils.ts */
export const PUNE_BOUNDS_LITERAL: LatLngBoundsLiteral = {
  north: 18.63,
  south: 18.43,
  east:  73.99,
  west:  73.73,
};

/** Pune city centre coordinates */
export const PUNE_CENTER_COORDS: LatLng = {
  lat: 18.5204,
  lng: 73.8567,
};

/** Default map zoom level when no location is selected */
export const DEFAULT_MAP_ZOOM = 13;

/** Zoom level used when a location is selected / navigated to */
export const DETAIL_MAP_ZOOM = 16;

/** Zoom level used for the SOS active trail view */
export const SOS_MAP_ZOOM = 15;

/**
 * Returns true if the viewport bounds fall entirely within the Pune city limits.
 * Used to warn the user when they have panned too far from covered territory.
 */
export function isViewportInPune(bounds: ViewportBounds): boolean {
  return (
    bounds.south >= PUNE_BOUNDS_LITERAL.south &&
    bounds.north <= PUNE_BOUNDS_LITERAL.north &&
    bounds.west  >= PUNE_BOUNDS_LITERAL.west  &&
    bounds.east  <= PUNE_BOUNDS_LITERAL.east
  );
}

/**
 * Returns true if a LatLng coordinate is within the Pune city bounding box.
 */
export function isLatLngInPune(coord: LatLng): boolean {
  return (
    coord.lat >= PUNE_BOUNDS_LITERAL.south &&
    coord.lat <= PUNE_BOUNDS_LITERAL.north &&
    coord.lng >= PUNE_BOUNDS_LITERAL.west  &&
    coord.lng <= PUNE_BOUNDS_LITERAL.east
  );
}

/**
 * Expand a ViewportBounds by a given factor to pre-fetch markers just
 * outside the visible area (reduces visible pop-in during panning).
 *
 * @param bounds  Current viewport
 * @param factor  How much to expand — 0.2 = 20% padding on each edge
 */
export function expandBounds(bounds: ViewportBounds, factor = 0.2): ViewportBounds {
  const latDelta = (bounds.north - bounds.south) * factor;
  const lngDelta = (bounds.east  - bounds.west)  * factor;
  return {
    north: Math.min(bounds.north + latDelta, 90),
    south: Math.max(bounds.south - latDelta, -90),
    east:  Math.min(bounds.east  + lngDelta, 180),
    west:  Math.max(bounds.west  - lngDelta, -180),
  };
}

/**
 * Returns true if two ViewportBounds are approximately equal within a
 * given tolerance (degrees). Used to avoid refetching markers when the
 * map only moved by a pixel or two.
 */
export function boundsAreEqual(
  a:         ViewportBounds,
  b:         ViewportBounds,
  tolerance: number = 0.001,
): boolean {
  return (
    Math.abs(a.north - b.north) < tolerance &&
    Math.abs(a.south - b.south) < tolerance &&
    Math.abs(a.east  - b.east)  < tolerance &&
    Math.abs(a.west  - b.west)  < tolerance
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — MAP CONFIGURATION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The active overlay mode on the map.
 * Controls which layers are rendered and which UI panels are shown.
 */
export type MapMode =
  | 'normal'      // Default: score markers + optional police/hospital layers
  | 'heatmap'     // Crime density heatmap fullscreen
  | 'emergency';  // Emergency services layer fullscreen

/**
 * Which incident type the heatmap is currently showing.
 * 'all' = aggregated across all crime types.
 */
export type HeatmapIncidentType =
  | 'all'
  | 'harassment'
  | 'assault'
  | 'theft'
  | 'stalking'
  | 'other';

/** Time range for heatmap data — number of days of history */
export type HeatmapTimeRange = 7 | 30 | 90;

/**
 * Google Maps custom style rule.
 * Mirrors google.maps.MapTypeStyle without requiring the API to be loaded.
 */
export interface MapStyleRule {
  featureType?: string;
  elementType?: string;
  stylers:      Array<Record<string, string | number>>;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — MAP LOAD & RENDER STATE
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The sequential loading states of the MapCanvas component.
 * 'ready' is the only state in which the google.maps.Map instance exists
 * and MapContext is available to child components.
 */
export type MapLoadState =
  | 'loading-api'   // Waiting for the Maps JS API script to finish loading
  | 'loading-map'   // API ready; map DOM container mounted; first idle pending
  | 'ready'         // Map fully interactive; MapContext available
  | 'error';        // Unrecoverable load failure

/**
 * The value provided by MapContext to child overlay components.
 */
export interface MapContextValue {
  /** The live google.maps.Map instance */
  map:    google.maps.Map;
  /** The google namespace — avoids global references in child components */
  google: typeof window.google;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — SCORE MARKERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A safety score marker rendered on the map.
 * Stored in map-store.scoreMarkers and passed to ScoreBubble components.
 */
export interface ScoreMarker {
  locationId:  string;
  name:        string;
  lat:         number;
  lng:         number;
  score:       number;       // 0–100
  category:    string;       // 'Very Safe' | 'Safe' | 'Moderate Risk' | 'High Risk'
  color:       string;       // Hex colour string derived from score
  /** True when this marker's InfoWindow / bottom sheet is currently open */
  isSelected:  boolean;
}

/**
 * The full score detail for the selected location.
 * Fetched via React Query after a marker is tapped and cached in map-store.
 */
export interface SelectedLocationDetail {
  locationId:      string;
  name:            string;
  wardName:        string | null;
  lat:             number;
  lng:             number;
  score:           number;
  rawScore:        number;
  category:        string;
  color:           string;
  advice:          string;
  timeWindow:      string;
  isNight:         boolean;
  timeMultiplier:  number;
  factors:         Record<string, {
    normalisedValue: number;
    weight:          number;
    contribution:    number;
  }>;
  validUntil:      string; // ISO 8601
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — EMERGENCY SERVICE MARKERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * An emergency service marker rendered on the map.
 * Stored in map-store.emergencyMarkers and passed to EmergencyPin components.
 */
export interface EmergencyMarker {
  id:               string;
  type:             'police' | 'hospital';
  name:             string;
  lat:              number;
  lng:              number;
  phone:            string | null;
  distanceKm:       number;
  /** Police — dedicated women's helpdesk (Nirbhaya cell) */
  womensHelpdesk?:  boolean;
  /** Police / hospital — open 24 hours */
  is24hr?:          boolean;
  /** Hospital — has emergency / casualty ward */
  hasEmergencyWard?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — HEATMAP
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A single weighted heatmap point for google.maps.visualization.HeatmapLayer.
 * `weight` is the aggregated severity_weight × case_count from crime_records.
 */
export interface HeatmapDataPoint {
  lat:    number;
  lng:    number;
  weight: number;
}

/**
 * Colour stop in a heatmap gradient.
 * Each string is an rgba() value; order is low intensity → high intensity.
 */
export type HeatmapGradient = string[];

/**
 * Configuration for a HeatmapLayer instance.
 */
export interface HeatmapLayerConfig {
  points:        HeatmapDataPoint[];
  gradient?:     HeatmapGradient;
  radius?:       number;
  opacity?:      number;
  maxIntensity?: number;
  visible?:      boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8 — ROUTE POLYLINES
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A decoded route polyline — an ordered array of LatLng coordinates.
 * Produced by decoding a Google-encoded polyline string from the routes API.
 */
export type RoutePolyline = LatLng[];

/**
 * A coloured polyline overlay on the map.
 * Used to draw route alternatives with different colours per rank.
 */
export interface PolylineOverlay {
  id:          string;
  path:        LatLng[];
  strokeColor: string;
  strokeWidth: number;
  opacity:     number;
  /** If true, a dashed pattern is applied (used for non-selected routes) */
  dashed?:     boolean;
  zIndex?:     number;
}

/**
 * A SOS location trail polyline.
 * Rendered during an active SOS to show the user's movement.
 */
export interface SosTrailPolyline {
  alertId: string;
  path:    LatLng[];
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 9 — PLACE SEARCH & AUTOCOMPLETE
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A Google Places Autocomplete prediction — the lightweight suggestion shown
 * in the dropdown before the user selects a result.
 */
export interface PlacePrediction {
  placeId:       string;
  mainText:      string;
  secondaryText: string;
  /** Types from the Places API, e.g. ['locality', 'political'] */
  types?:        string[];
}

/**
 * A resolved place — a search result with its address and coordinates
 * (search is server-side: GET /maps/search).
 */
export interface ResolvedPlace {
  placeId:  string;
  name:     string;
  address:  string;
  lat:      number;
  lng:      number;
}

/**
 * A SafePune-enriched search result — a ResolvedPlace with a safety score
 * overlay. Used by the search results page.
 */
export interface EnrichedSearchResult extends ResolvedPlace {
  locationId?:  string; // Null if this place is not yet in the SafePune DB
  score?:       number;
  category?:    string;
  color?:       string;
  wardName?:    string;
}

/**
 * The transient "search result pin" shown on the map when the user
 * navigates from the search page with a selected location.
 */
export interface SearchResultPin extends ScoreMarker {
  /** True means the score is estimated / derived from nearby areas */
  isEstimated: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 10 — GEOJSON (RFC 7946 subset)
// ─────────────────────────────────────────────────────────────────────────────

/** GeoJSON geometry types used within SafePune */
export type GeoJsonGeometryType =
  | 'Point'
  | 'LineString'
  | 'Polygon'
  | 'MultiPoint'
  | 'MultiLineString'
  | 'MultiPolygon';

export interface GeoJsonPoint {
  type:        'Point';
  coordinates: [number, number]; // [lng, lat] — GeoJSON is lng-first
}

export interface GeoJsonLineString {
  type:        'LineString';
  coordinates: Array<[number, number]>;
}

export interface GeoJsonPolygon {
  type:        'Polygon';
  coordinates: Array<Array<[number, number]>>;
}

export interface GeoJsonMultiPoint {
  type:        'MultiPoint';
  coordinates: Array<[number, number]>;
}

export interface GeoJsonMultiLineString {
  type:        'MultiLineString';
  coordinates: Array<Array<[number, number]>>;
}

export interface GeoJsonMultiPolygon {
  type:        'MultiPolygon';
  coordinates: Array<Array<Array<[number, number]>>>;
}

export type GeoJsonGeometry =
  | GeoJsonPoint
  | GeoJsonLineString
  | GeoJsonPolygon
  | GeoJsonMultiPoint
  | GeoJsonMultiLineString
  | GeoJsonMultiPolygon;

export interface GeoJsonFeature<
  G extends GeoJsonGeometry = GeoJsonGeometry,
  P = Record<string, unknown>,
> {
  type:       'Feature';
  geometry:   G;
  properties: P | null;
}

export interface GeoJsonFeatureCollection<
  G extends GeoJsonGeometry = GeoJsonGeometry,
  P = Record<string, unknown>,
> {
  type:     'FeatureCollection';
  features: Array<GeoJsonFeature<G, P>>;
}

/** Properties on a heatmap GeoJSON feature */
export interface HeatmapFeatureProperties {
  weight:    number;
  crimeType: string;
  count:     number;
}

/** A GeoJSON FeatureCollection of heatmap points */
export type HeatmapGeoJson = GeoJsonFeatureCollection<
  GeoJsonPoint,
  HeatmapFeatureProperties
>;

/**
 * Convert a GeoJSON Point (lng-first) to a SafePune LatLng (lat-first).
 */
export function geoJsonPointToLatLng(point: GeoJsonPoint): LatLng {
  return {
    lat: point.coordinates[1],
    lng: point.coordinates[0],
  };
}

/**
 * Convert a SafePune LatLng (lat-first) to a GeoJSON Point (lng-first).
 */
export function latLngToGeoJsonPoint(coord: LatLng): GeoJsonPoint {
  return {
    type:        'Point',
    coordinates: [coord.lng, coord.lat],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 11 — MARKER ICON CONFIGURATION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * All the inputs needed to generate a SafePune SVG marker data-URI.
 * Passed to the icon builder functions in lib/googleMaps.js.
 */
export interface MarkerIconConfig {
  size:        number;
  color:       string;
  glow:        string;
  strokeWidth: number;
  /** Whether to render the score number inside the bubble */
  showText:    boolean;
  /** The text to show (score number as string) */
  text?:       string;
  /** Font size for the score number */
  fontSize?:   number;
}

/**
 * The shape of a google.maps.Icon object — without requiring the API loaded.
 * Used as the return type of icon builder functions.
 */
export interface GoogleMapsIconLiteral {
  url:        string; // Data URI or URL
  size:       { width: number; height: number };
  scaledSize: { width: number; height: number };
  anchor:     { x: number; y: number };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 12 — MAP EVENT PAYLOADS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Payload emitted by MapCanvas's onViewportChange callback.
 * Received by the map-store and individual page components.
 */
export interface ViewportChangeEvent {
  bounds:   ViewportBounds;
  zoom:     number;
  center:   LatLng;
}

/**
 * Payload emitted when a score marker is clicked.
 */
export interface MarkerClickEvent {
  locationId:  string;
  lat:         number;
  lng:         number;
  score:       number;
}

/**
 * Payload emitted when a map area is long-pressed (mobile) or right-clicked
 * (desktop) — used to initiate an incident report at that coordinate.
 */
export interface MapLongPressEvent {
  lat:     number;
  lng:     number;
  /** Pixel offset from the map container origin */
  pixel?: { x: number; y: number };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 13 — GEOLOCATION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The browser's geolocation permission state.
 * 'pending' means either not yet asked, or the browser prompt is showing.
 */
export type GeolocationPermission =
  | 'pending'
  | 'granted'
  | 'denied'
  | 'unsupported';

/**
 * A SafePune geolocation position — a superset of the browser's
 * GeolocationCoordinates, with Pune bounding box validation metadata.
 */
export interface GeoPosition extends LatLng {
  accuracy:    number;
  heading:     number | null;
  speed:       number | null;
  altitude:    number | null;
  timestamp:   number;
  /** True if this is the synthetic Pune centre fallback position */
  isFallback:  boolean;
}

/**
 * A geolocation error with a SafePune-specific error code.
 */
export interface GeoError {
  code:     'PERMISSION_DENIED' | 'POSITION_UNAVAILABLE' | 'TIMEOUT' | 'OUT_OF_BOUNDS' | 'UNSUPPORTED' | 'UNKNOWN';
  message:  string;
  raw?:     GeolocationPositionError;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 14 — CLUSTERING
// For future use when score marker count exceeds ~50 visible at once.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A cluster of score markers collapsed into a single representative marker.
 * Used by a marker-clustering algorithm when many markers overlap at low zoom.
 */
export interface MarkerCluster {
  id:          string;
  center:      LatLng;
  count:       number;
  /** Average safety score across all markers in this cluster */
  avgScore:    number;
  /** The bounding box that contains all markers in this cluster */
  bounds:      LatLngBoundsLiteral;
  /** Individual markers within this cluster */
  markers:     ScoreMarker[];
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 15 — TYPE GUARDS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Returns true if `value` is a valid LatLng with numeric lat and lng.
 *
 * @example
 * isLatLng({ lat: 18.52, lng: 73.85 })  // true
 * isLatLng({ lat: 'x',  lng: 73.85 })   // false
 * isLatLng(null)                          // false
 */
export function isLatLng(value: unknown): value is LatLng {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as LatLng).lat === 'number' &&
    typeof (value as LatLng).lng === 'number' &&
    !isNaN((value as LatLng).lat) &&
    !isNaN((value as LatLng).lng)
  );
}

/**
 * Returns true if `value` is a valid ViewportBounds with all four edges.
 *
 * @example
 * isViewportBounds({ north: 18.63, south: 18.43, east: 73.99, west: 73.73 }) // true
 */
export function isViewportBounds(value: unknown): value is ViewportBounds {
  if (typeof value !== 'object' || value === null) return false;
  const b = value as ViewportBounds;
  return (
    typeof b.north === 'number' && typeof b.south === 'number' &&
    typeof b.east  === 'number' && typeof b.west  === 'number' &&
    b.north > b.south && b.east > b.west
  );
}

/**
 * Returns true if `value` is a valid GeoJSON Point.
 *
 * @example
 * isGeoJsonPoint({ type: 'Point', coordinates: [73.85, 18.52] }) // true
 */
export function isGeoJsonPoint(value: unknown): value is GeoJsonPoint {
  if (typeof value !== 'object' || value === null) return false;
  const p = value as GeoJsonPoint;
  return (
    p.type === 'Point' &&
    Array.isArray(p.coordinates) &&
    p.coordinates.length >= 2 &&
    typeof p.coordinates[0] === 'number' &&
    typeof p.coordinates[1] === 'number'
  );
}

/**
 * Returns true if `value` is a ScoreMarker with the required fields.
 *
 * @example
 * isScoreMarker({ locationId: '...', lat: 18.52, lng: 73.85, score: 74, ... }) // true
 */
export function isScoreMarker(value: unknown): value is ScoreMarker {
  if (typeof value !== 'object' || value === null) return false;
  const m = value as ScoreMarker;
  return (
    typeof m.locationId === 'string' &&
    typeof m.lat        === 'number' &&
    typeof m.lng        === 'number' &&
    typeof m.score      === 'number' &&
    m.score >= 0 && m.score <= 100
  );
}

/**
 * Returns true if `value` is an EmergencyMarker.
 */
export function isEmergencyMarker(value: unknown): value is EmergencyMarker {
  if (typeof value !== 'object' || value === null) return false;
  const m = value as EmergencyMarker;
  return (
    typeof m.id   === 'string' &&
    typeof m.lat  === 'number' &&
    typeof m.lng  === 'number' &&
    (m.type === 'police' || m.type === 'hospital')
  );
}

/**
 * Narrow a GeoJSON geometry to a specific type.
 *
 * @example
 * if (isGeoJsonGeometryType(feature.geometry, 'Point')) {
 *   const [lng, lat] = feature.geometry.coordinates;
 * }
 */
export function isGeoJsonGeometryType<T extends GeoJsonGeometryType>(
  geometry: GeoJsonGeometry,
  type:     T,
): geometry is Extract<GeoJsonGeometry, { type: T }> {
  return geometry.type === type;
}