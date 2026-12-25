/**
 * SafePune — typed client for the maps / scores API
 * ===================================================
 * Endpoints and shapes: docs/api-contract.md §9. The api-client interceptor
 * converts params camel→snake and responses snake→camel, so everything here
 * is camelCase. Every fetcher takes an optional AbortSignal (React Query
 * passes one; a superseded request is cancelled).
 */

import axios from 'axios';

import { apiGet, getApiErrorMessage, isApiError } from '@/lib/api-client';

// ── Shapes (after camelising) ─────────────────────────────────────────────────

export type ScoreLevel = 'very_safe' | 'safe' | 'moderate_risk' | 'high_risk';

export interface ScoreFactor {
  name:            string;
  label:           string;
  weight:          number;
  normalisedValue: number;   // 0–1
  contribution:    number;   // points out of 100
}

export interface PlaceSummary {
  id:        string;
  name:      string;
  phone:     string | null;
  distanceM: number;
}

export interface PointScore {
  point:                { lat: number; lng: number };
  location:             { id: string; name: string; wardName: string | null; lat: number; lng: number; distanceM: number } | null;
  score:                number;
  level:                ScoreLevel;
  label:                string;
  color:                string;
  advice:               string;
  hour:                 number;
  timeWindow:           string;
  isNight:              boolean;
  timeMultiplier:       number;
  factors:              ScoreFactor[];
  nearestPoliceStation: PlaceSummary | null;
  nearestHospital:      PlaceSummary | null;
  dataBasis: {
    source:             'live' | 'stored_fallback';
    radiusM:            number;
    crimeRecords:       number;
    crimeCases:         number;
    userReports:        number;
    includesSampleData: boolean;
  };
  validUntil: string;
}

export interface Bounds { north: number; south: number; east: number; west: number }

export interface ViewportMarker {
  kind:               'location' | 'grid';
  lat:                number;
  lng:                number;
  location:           { id: string; name: string; wardName: string | null } | null;
  score:              number;
  level:              ScoreLevel;
  label:              string;
  color:              string;
  source:             'live' | 'stored_fallback';
  includesSampleData: boolean;
}

export interface ViewportScores {
  bounds:     Bounds;
  hour:       number;
  timeWindow: string;
  count:      number;
  markers:    ViewportMarker[];
}

export type EmergencyType = 'all' | 'police' | 'hospital';

export interface EmergencyService {
  id:                string;
  kind:              'police' | 'hospital';
  name:              string;
  address:           string | null;
  wardName:          string | null;
  lat:               number;
  lng:               number;
  phone:             string | null;
  is24hr:            boolean;
  distanceM:         number;
  womenHelpdesk?:    boolean;
  hospitalType?:     string;
  hasEmergencyWard?: boolean;
  hasWomenWard?:     boolean;
}

export interface EmergencyServicesResponse {
  /** Centre of the requested viewport; distanceM is measured from here. */
  origin:   { lat: number; lng: number };
  bounds:   Bounds;
  type:     EmergencyType;
  count:    number;
  /** All matches in the viewport per requested kind, even beyond the limit. */
  totals:   { police?: number; hospital?: number };
  services: EmergencyService[];
}

export type HeatmapType = 'all' | 'harassment' | 'assault' | 'theft' | 'stalking';

export interface HeatmapPoint { lat: number; lng: number; weight: number; cases: number }

export interface HeatmapResponse {
  type:               HeatmapType;
  windowMonths:       number;
  bounds:             Bounds | null;
  count:              number;
  maxWeight:          number;
  totalCases:         number;
  includesSampleData: boolean;
  points:             HeatmapPoint[];
}

// ── Fetchers ──────────────────────────────────────────────────────────────────

/** Coordinates go out at 6 dp; the server rounds to 3 dp for scoring/caching. */
const c6 = (v: number) => Number(v.toFixed(6));

export function fetchPointScore(lat: number, lng: number, signal?: AbortSignal): Promise<PointScore> {
  return apiGet<PointScore>('/scores', { lat: c6(lat), lng: c6(lng) }, { signal });
}

export function fetchViewportScores(b: Bounds, signal?: AbortSignal): Promise<ViewportScores> {
  return apiGet<ViewportScores>(
    '/scores/viewport',
    { north: c6(b.north), south: c6(b.south), east: c6(b.east), west: c6(b.west) },
    { signal },
  );
}

/** Every station inside the viewport, nearest to its centre first (at most 100). */
export function fetchEmergencyServices(
  b: Bounds, type: EmergencyType, signal?: AbortSignal,
): Promise<EmergencyServicesResponse> {
  return apiGet<EmergencyServicesResponse>(
    '/maps/emergency-services',
    { north: c6(b.north), south: c6(b.south), east: c6(b.east), west: c6(b.west), type, limit: 100 },
    { signal },
  );
}

export function fetchHeatmap(type: HeatmapType, signal?: AbortSignal): Promise<HeatmapResponse> {
  return apiGet<HeatmapResponse>('/maps/heatmap', { type }, { signal });
}

// ── Errors ────────────────────────────────────────────────────────────────────

export function isAbortError(err: unknown): boolean {
  return axios.isCancel(err) || (err instanceof Error && err.name === 'CanceledError');
}

/** A user-facing message for a failed maps/scores/search request. */
export function describeMapsError(err: unknown, context: 'score' | 'search' = 'score'): string {
  if (isApiError(err, 'OUT_OF_BOUNDS')) {
    return 'This point is outside Pune. SafePune only scores locations inside the city.';
  }
  if (isApiError(err, 'RATE_LIMITED')) {
    return 'Too many requests. Please wait a moment and try again.';
  }
  if (axios.isAxiosError(err) && !err.response) {
    return context === 'search'
      ? 'Can’t reach the SafePune server, so search is unavailable right now.'
      : 'Can’t reach the SafePune server, so no score is available right now.';
  }
  return getApiErrorMessage(err);
}

// ── Place search / reverse geocoding (server-side, OpenStreetMap) ─────────────

export interface PlaceResult {
  /** "sp:<uuid>" for seeded locations, "osm:N|W|R<id>" for OpenStreetMap places. */
  placeId:       string;
  name:          string;
  secondaryText: string;
  lat:           number;
  lng:           number;
  source:        'safepune' | 'photon' | 'nominatim';
  locationId?:   string;
}

export interface PlaceSearchResponse {
  query:    string;
  count:    number;
  provider: 'photon' | 'nominatim' | 'none';
  results:  PlaceResult[];
}

export interface ReverseGeocodeResponse {
  lat:           number;
  lng:           number;
  name:          string | null;
  secondaryText: string | null;
  source:        'safepune' | 'photon' | 'nominatim' | null;
}

export function searchPlaces(q: string, signal?: AbortSignal, limit = 8): Promise<PlaceSearchResponse> {
  return apiGet<PlaceSearchResponse>('/maps/search', { q, limit }, { signal });
}

export function reverseGeocode(lat: number, lng: number, signal?: AbortSignal): Promise<ReverseGeocodeResponse> {
  return apiGet<ReverseGeocodeResponse>('/maps/reverse', { lat: c6(lat), lng: c6(lng) }, { signal });
}
