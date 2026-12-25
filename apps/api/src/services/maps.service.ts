/**
 * SafePune — Maps service: emergency services, crime heatmap, safer alternatives
 * ================================================================================
 * Replaces the old plain-JS maps.service (mock db + legacy Places calls).
 * Search / autocomplete stay client-side (owner decision D12), so there is
 * no place search, place details or geocoding here.
 */

import { assertInPune, clampBoundsToPune, roundTo, type Bounds } from '@/lib/geo';
import { redis } from '@/lib/redis';
import { mapsLogger } from '@/lib/logger';
import { crimeRepository, HEATMAP_TYPE_GROUPS } from '@/repositories/crime.repo';
import { emergencyRepository, type HospitalRow, type PoliceStationRow } from '@/repositories/emergency.repo';
import { locationsRepository } from '@/repositories/locations.repo';
import { scoresService, type CachedResult, type ScoreLevel } from '@/services/scores.service';
import type { HeatmapType } from '@/schemas/maps.schema';

const EMERGENCY_CACHE_TTL_S = 300;
const HEATMAP_CACHE_TTL_S = 600;
const HEATMAP_MAX_POINTS  = 2000;
const ALT_MAX_CANDIDATES  = 25;
const CACHE_VERSION       = 'v1';

// ── Emergency services ────────────────────────────────────────────────────────

export interface EmergencyService {
  id:          string;
  kind:        'police' | 'hospital';
  name:        string;
  address:     string | null;
  ward_name:   string | null;
  lat:         number;
  lng:         number;
  phone:       string | null;
  is_24hr:     boolean;
  distance_m:  number;
  /** police: women_helpdesk; hospital: has_emergency_ward / has_women_ward / hospital_type */
  women_helpdesk?:     boolean;
  hospital_type?:      string;
  has_emergency_ward?: boolean;
  has_women_ward?:     boolean;
}

export interface EmergencyServicesResponse {
  origin:   { lat: number; lng: number };
  radius_m: number;
  type:     'all' | 'police' | 'hospital';
  count:    number;
  services: EmergencyService[];
}

const toPoliceService = (p: PoliceStationRow): EmergencyService => ({
  id: p.id, kind: 'police', name: p.name, address: p.address, ward_name: p.ward_name,
  lat: p.lat, lng: p.lng, phone: p.phone_primary, is_24hr: p.is_24hr, distance_m: p.distance_m,
  women_helpdesk: p.women_helpdesk,
});

const toHospitalService = (h: HospitalRow): EmergencyService => ({
  id: h.id, kind: 'hospital', name: h.name, address: h.address, ward_name: h.ward_name,
  lat: h.lat, lng: h.lng, phone: h.phone_emergency ?? h.phone_general, is_24hr: h.is_24hr,
  distance_m: h.distance_m, hospital_type: h.hospital_type,
  has_emergency_ward: h.has_emergency_ward, has_women_ward: h.has_women_ward,
});

async function emergencyServices(
  lat: number, lng: number, radiusM: number, type: 'all' | 'police' | 'hospital', limit: number,
): Promise<EmergencyServicesResponse> {
  assertInPune(lat, lng);

  const [police, hospitals] = await Promise.all([
    type === 'hospital' ? [] : emergencyRepository.findPoliceStations(lat, lng, radiusM, limit),
    type === 'police'   ? [] : emergencyRepository.findHospitals(lat, lng, radiusM, limit),
  ]);

  const services = [...police.map(toPoliceService), ...hospitals.map(toHospitalService)]
    .sort((a, b) => a.distance_m - b.distance_m)
    .slice(0, type === 'all' ? limit * 2 : limit);

  return { origin: { lat, lng }, radius_m: radiusM, type, count: services.length, services };
}

export interface EmergencyViewportResponse {
  /** Centre of the viewport; distance_m is measured from here. */
  origin:   { lat: number; lng: number };
  /** The viewport cut to the Pune box. */
  bounds:   Bounds;
  type:     'all' | 'police' | 'hospital';
  count:    number;
  /** All matches per requested kind, even when `limit` cut the list. */
  totals:   { police?: number; hospital?: number };
  services: EmergencyService[];
}

/**
 * Every station inside a map viewport, nearest to its centre first. The box is
 * rounded outwards to 4 decimals (about 11 m) so near-identical views share a
 * cache entry without losing a station at the edge.
 */
async function emergencyServicesInViewport(
  raw: Bounds, type: 'all' | 'police' | 'hospital', limit: number,
): Promise<CachedResult<EmergencyViewportResponse>> {
  const up   = (v: number) => Math.ceil(roundTo(v * 1e4, 2)) / 1e4;
  const down = (v: number) => Math.floor(roundTo(v * 1e4, 2)) / 1e4;
  const view = { north: up(raw.north), south: down(raw.south), east: up(raw.east), west: down(raw.west) };
  const bounds = clampBoundsToPune(view);
  const origin = {
    lat: roundTo((view.north + view.south) / 2, 6),
    lng: roundTo((view.east + view.west) / 2, 6),
  };

  const key = `emergency:${CACHE_VERSION}:${type}:${limit}:` +
    [view.north, view.south, view.east, view.west].map((v) => v.toFixed(4)).join(',');
  const cached = await redis.get<EmergencyViewportResponse>(key);
  if (cached && typeof cached === 'object') {
    mapsLogger.info({ key, cache: 'HIT' }, 'emergency services cache hit');
    return { data: cached, cache: 'HIT' };
  }

  const [police, hospitals] = await Promise.all([
    type === 'hospital' ? null : emergencyRepository.policeInBounds(origin, bounds, limit),
    type === 'police'   ? null : emergencyRepository.hospitalsInBounds(origin, bounds, limit),
  ]);

  const services = [
    ...(police?.rows ?? []).map(toPoliceService),
    ...(hospitals?.rows ?? []).map(toHospitalService),
  ]
    .sort((a, b) => a.distance_m - b.distance_m)
    .slice(0, limit);

  const data: EmergencyViewportResponse = {
    origin, bounds, type,
    count:  services.length,
    totals: { ...(police && { police: police.total }), ...(hospitals && { hospital: hospitals.total }) },
    services,
  };

  await redis.set(key, data, EMERGENCY_CACHE_TTL_S);
  mapsLogger.info({ key, cache: 'MISS', count: data.count }, 'emergency services computed');
  return { data, cache: 'MISS' };
}

// ── Heatmap ───────────────────────────────────────────────────────────────────

export interface HeatmapResponse {
  type:                 HeatmapType;
  window_months:        number;
  bounds:               Bounds | null;
  count:                number;
  max_weight:           number;
  total_cases:          number;
  /** TRUE when any point comes from synthetic demo data (seeds/06) — label it "Sample data". */
  includes_sample_data: boolean;
  points:               { lat: number; lng: number; weight: number; cases: number }[];
}

async function heatmap(type: HeatmapType, months: number, rawBounds: Bounds | null): Promise<CachedResult<HeatmapResponse>> {
  const bounds = rawBounds ? clampBoundsToPune(rawBounds) : null;
  const bbox   = bounds
    ? [bounds.north, bounds.south, bounds.east, bounds.west].map((v) => roundTo(v, 3).toFixed(3)).join(',')
    : 'pune';
  const key = `heatmap:${CACHE_VERSION}:${type}:${months}:${bbox}`;

  const cached = await redis.get<HeatmapResponse>(key);
  if (cached && typeof cached === 'object') {
    mapsLogger.info({ key, cache: 'HIT' }, 'heatmap cache hit');
    return { data: cached, cache: 'HIT' };
  }

  const types = type === 'all' ? null : HEATMAP_TYPE_GROUPS[type];
  const rows  = await crimeRepository.heatmapPoints(types, months, bounds, HEATMAP_MAX_POINTS);

  const data: HeatmapResponse = {
    type,
    window_months:        months,
    bounds,
    count:                rows.length,
    max_weight:           rows.reduce((m, r) => Math.max(m, roundTo(r.weight, 2)), 0),
    total_cases:          rows.reduce((s, r) => s + r.cases, 0),
    includes_sample_data: rows.some((r) => r.synthetic),
    points:               rows.map((r) => ({
      lat: roundTo(r.lat, 4), lng: roundTo(r.lng, 4), weight: roundTo(r.weight, 2), cases: r.cases,
    })),
  };

  await redis.set(key, data, HEATMAP_CACHE_TTL_S);
  mapsLogger.info({ key, cache: 'MISS', points: data.count }, 'heatmap computed');
  return { data, cache: 'MISS' };
}

// ── Safer alternatives ────────────────────────────────────────────────────────

export interface Alternative {
  location_id: string;
  name:        string;
  ward_name:   string | null;
  lat:         number;
  lng:         number;
  score:       number;
  level:       ScoreLevel;
  label:       string;
  color:       string;
  distance_m:  number;
  distance_km: number;
}

export interface AlternativesResponse {
  reference: {
    location_id: string | null;
    name:        string | null;
    lat:         number;
    lng:         number;
    score:       number;
    level:       ScoreLevel;
  };
  hour:         number;
  radius_km:    number;
  min_score:    number;
  count:        number;
  alternatives: Alternative[];
}

/**
 * Seeded locations within radiusKm that score at least minScore AND better
 * than the reference point, ranked by score (desc) then distance (asc).
 * Every score goes through the cached scores service.
 */
async function alternatives(
  ref: { lat: number; lng: number } | { location_id: string },
  radiusKm: number, minScore: number, limit: number, hour?: number,
): Promise<AlternativesResponse> {
  const { data: refScore } = 'location_id' in ref
    ? await scoresService.scoreLocation(ref.location_id, hour)
    : await scoresService.scorePoint(ref.lat, ref.lng, hour);

  const origin    = refScore.point;
  const excludeId = 'location_id' in ref ? ref.location_id : null;
  const candidates = await locationsRepository.findWithinRadius(
    origin.lat, origin.lng, radiusKm * 1000, ALT_MAX_CANDIDATES, excludeId,
  );

  const scored = await Promise.all(candidates.map(async (c) => {
    const { data } = await scoresService.scoreLocation(c.id, refScore.hour);
    return { c, data };
  }));

  const list: Alternative[] = scored
    .filter(({ data }) => data.score >= minScore && data.score > refScore.score)
    .sort((a, b) => b.data.score - a.data.score || a.c.distance_m - b.c.distance_m)
    .slice(0, limit)
    .map(({ c, data }) => ({
      location_id: c.id, name: c.name, ward_name: c.ward_name, lat: c.lat, lng: c.lng,
      score: data.score, level: data.level, label: data.label, color: data.color,
      distance_m: c.distance_m, distance_km: roundTo(c.distance_m / 1000, 2),
    }));

  return {
    reference: {
      location_id: refScore.location?.distance_m === 0 ? refScore.location.id : null,
      name:        refScore.location?.distance_m === 0 ? refScore.location.name : null,
      lat: origin.lat, lng: origin.lng, score: refScore.score, level: refScore.level,
    },
    hour:         refScore.hour,
    radius_km:    radiusKm,
    min_score:    minScore,
    count:        list.length,
    alternatives: list,
  };
}

export const mapsService = {
  emergencyServices,
  emergencyServicesInViewport,
  heatmap,
  alternatives,
} as const;
