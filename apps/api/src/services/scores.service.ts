/**
 * SafePune — Safety score service
 * ================================
 * Live scoring (decision D3): a score is computed for ANY point in Pune from
 * crime_records and user_reports within SCORE_RADIUS_M, plus the nearest
 * police station / hospital and the nearest seeded location's static
 * attributes (lighting, density, transport — algorithm defaults when NULL).
 *
 * Fallback: when the point has no crime records and no user reports nearby,
 * the stored safety_scores row of the nearest seeded location (within
 * FALLBACK_RADIUS_M) is returned instead, with data_basis.source =
 * 'stored_fallback'. If there is no stored row either, the live score
 * (computed from proximity/defaults only) is returned.
 *
 * Caching: Redis, 5 minutes, key = point rounded to 3 decimals (~110 m) +
 * hour. The score is computed AT the rounded point so a cache hit returns
 * exactly what a miss would have.
 */

import {
  computeSafetyScore,
  categorise,
  isNightHour,
  computeTimeMultiplier,
  FACTOR_WEIGHTS_DAY,
  FACTOR_WEIGHTS_NIGHT,
  MODEL_VERSION,
  clamp,
  round2,
  type FactorKey,
  type SafetyScoreInputs,
  type ScoreCategory,
} from '@/lib/safetyScore';
import {
  assertInPune,
  clampBoundsToPune,
  currentIstHour,
  roundTo,
  timeWindowForHour,
  type Bounds,
  type TimeWindow,
} from '@/lib/geo';
import { notFound } from '@/lib/errors';
import { redis } from '@/lib/redis';
import { scoreLogger } from '@/lib/logger';
import { crimeRepository } from '@/repositories/crime.repo';
import { emergencyRepository, type PoliceStationRow, type HospitalRow } from '@/repositories/emergency.repo';
import { locationsRepository, type LocationRow, type StoredScoreRow } from '@/repositories/locations.repo';

// ── Tunables ──────────────────────────────────────────────────────────────────

export const SCORE_RADIUS_M      = 1000;   // crime / report search radius
export const SCORE_WINDOW_MONTHS = 12;     // look-back for crime records and reports
export const RECENCY_HALF_LIFE_M = 3;      // a record 3 months old counts half
const LOCATION_ATTR_RADIUS_M     = 1500;   // nearest seeded location for static attributes
const FALLBACK_RADIUS_M          = 2000;   // nearest seeded location for the stored fallback
const SCORE_CACHE_TTL_S          = 300;
const VIEWPORT_MAX_MARKERS       = 25;
const VIEWPORT_GRID_POINTS       = 16;     // 4 × 4
const VIEWPORT_CONCURRENCY       = 6;
const CACHE_VERSION              = 'v1';

// ── Wire types (snake_case) ───────────────────────────────────────────────────

export type ScoreLevel = 'very_safe' | 'safe' | 'moderate_risk' | 'high_risk';

export type FactorName =
  | 'harassment' | 'assault' | 'crime' | 'trafficking' | 'lighting'
  | 'police_proximity' | 'user_reports' | 'transport' | 'density' | 'hospital_proximity';

export interface ScoreFactor {
  name:             FactorName;
  label:            string;
  /** Weight from lib/safetyScore.ts for this hour (day or night set). */
  weight:           number;
  /** 0–1, 1 = best. For stored fallbacks: contribution / (weight × 100). */
  normalised_value: number;
  /** Points out of 100 this factor contributed (before the time multiplier). */
  contribution:     number;
}

export interface PlaceSummary {
  id:         string;
  name:       string;
  phone:      string | null;
  distance_m: number;
}

export interface ScoreLocation {
  id:         string;
  name:       string;
  ward_name:  string | null;
  lat:        number;
  lng:        number;
  distance_m: number;
}

export interface DataBasis {
  source:               'live' | 'stored_fallback';
  radius_m:             number;
  window_months:        number;
  crime_records:        number;
  crime_cases:          number;
  user_reports:         number;
  /** TRUE when any crime record used is synthetic demo data (seeds/06). */
  includes_sample_data: boolean;
  /** Only for stored_fallback. */
  stored_location_id?:  string;
  stored_time_window?:  string;
  stored_computed_at?:  string;
  stored_is_expired?:   boolean;
}

export interface ScoreResponse {
  point:                  { lat: number; lng: number };
  location:               ScoreLocation | null;
  score:                  number;
  level:                  ScoreLevel;
  label:                  ScoreCategory['label'];
  color:                  string;
  advice:                 string;
  hour:                   number;
  time_window:            TimeWindow;
  is_night:               boolean;
  time_multiplier:        number;
  factors:                ScoreFactor[];
  nearest_police_station: PlaceSummary | null;
  nearest_hospital:       PlaceSummary | null;
  data_basis:             DataBasis;
  model_version:          string;
  computed_at:            string;
  valid_until:            string;
}

export interface CachedResult<T> {
  data:  T;
  cache: 'HIT' | 'MISS';
}

// ── Factor naming ─────────────────────────────────────────────────────────────

const FACTOR_META: Record<FactorKey, { name: FactorName; label: string; stored: keyof StoredScoreRow }> = {
  harassment:  { name: 'harassment',         label: 'Harassment cases',        stored: 'factor_harassment' },
  assault:     { name: 'assault',            label: 'Assault cases',           stored: 'factor_assault' },
  crime:       { name: 'crime',              label: 'General crime',           stored: 'factor_crime' },
  trafficking: { name: 'trafficking',        label: 'Trafficking cases',       stored: 'factor_trafficking' },
  lighting:    { name: 'lighting',           label: 'Street lighting',         stored: 'factor_lighting' },
  police:      { name: 'police_proximity',   label: 'Police station distance', stored: 'factor_police_proximity' },
  userReports: { name: 'user_reports',       label: 'Community reports',       stored: 'factor_user_reports' },
  transport:   { name: 'transport',          label: 'Public transport',        stored: 'factor_transport' },
  density:     { name: 'density',            label: 'Population density',      stored: 'factor_density' },
  hospital:    { name: 'hospital_proximity', label: 'Hospital distance',       stored: 'factor_hospital_proximity' },
};

const LEVEL_BY_LABEL: Record<ScoreCategory['label'], ScoreLevel> = {
  'Very Safe':     'very_safe',
  'Safe':          'safe',
  'Moderate Risk': 'moderate_risk',
  'High Risk':     'high_risk',
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function police(row: PoliceStationRow | null): PlaceSummary | null {
  return row ? { id: row.id, name: row.name, phone: row.phone_primary, distance_m: row.distance_m } : null;
}

function hospital(row: HospitalRow | null): PlaceSummary | null {
  return row ? { id: row.id, name: row.name, phone: row.phone_emergency ?? row.phone_general, distance_m: row.distance_m } : null;
}

function toScoreLocation(row: LocationRow, distanceM: number): ScoreLocation {
  return { id: row.id, name: row.name, ward_name: row.ward_name, lat: row.lat, lng: row.lng, distance_m: distanceM };
}

export function categoryFields(score: number) {
  const cat = categorise(score);
  return { level: LEVEL_BY_LABEL[cat.label], label: cat.label, color: cat.color, advice: cat.advice };
}

/** Run fn over items with at most `limit` in flight. Keeps input order. */
export async function mapLimited<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

// ── Core scoring ──────────────────────────────────────────────────────────────

/**
 * Score one point (no cache). `attrLocation` supplies lighting/density/
 * transport; `location` is what the response reports as the place.
 */
async function computeAt(
  lat: number, lng: number, hour: number,
  location: ScoreLocation | null, attrLocation: LocationRow | null,
): Promise<ScoreResponse> {
  const [crime, reports, ps, hosp] = await Promise.all([
    crimeRepository.aggregateNearby(lat, lng, SCORE_RADIUS_M, SCORE_WINDOW_MONTHS, RECENCY_HALF_LIFE_M),
    crimeRepository.countUserReportsNearby(lat, lng, SCORE_RADIUS_M, SCORE_WINDOW_MONTHS),
    emergencyRepository.nearestPoliceStation(lat, lng),
    emergencyRepository.nearestHospital(lat, lng),
  ]);

  const timeWindow = timeWindowForHour(hour);
  const now        = new Date();
  const basis: DataBasis = {
    source:               'live',
    radius_m:             SCORE_RADIUS_M,
    window_months:        SCORE_WINDOW_MONTHS,
    crime_records:        crime.records,
    crime_cases:          crime.cases,
    user_reports:         reports,
    includes_sample_data: crime.sampleRecords > 0,
  };
  const common = {
    point:                  { lat, lng },
    location,
    hour,
    time_window:            timeWindow,
    is_night:               isNightHour(hour),
    nearest_police_station: police(ps),
    nearest_hospital:       hospital(hosp),
    computed_at:            now.toISOString(),
    valid_until:            new Date(now.getTime() + SCORE_CACHE_TTL_S * 1000).toISOString(),
  };

  // ── Fallback: nothing recorded nearby → stored score of the nearest location
  if (crime.records === 0 && reports === 0) {
    const nearest = await locationsRepository.findNearest(lat, lng, FALLBACK_RADIUS_M);
    const stored  = nearest ? await locationsRepository.findStoredScore(nearest.id, timeWindow) : null;
    if (nearest && stored) {
      return {
        ...common,
        location: location ?? toScoreLocation(nearest, nearest.distance_m),
        ...storedScoreFields(stored, hour),
        data_basis: {
          ...basis,
          source:             'stored_fallback',
          stored_location_id: stored.location_id,
          stored_time_window: stored.time_window,
          stored_computed_at: new Date(stored.computed_at).toISOString(),
          stored_is_expired:  new Date(stored.valid_until).getTime() < now.getTime(),
        },
      };
    }
  }

  // ── Live
  // Unknown values are left out (not set to undefined) so the algorithm's
  // INPUT_DEFAULTS apply — `{...defaults, x: undefined}` would erase them.
  const rawInputs: Partial<Record<keyof SafetyScoreInputs, number | null | undefined>> = {
    harassmentCases:    crime.harassment,
    assaultReports:     crime.assault,
    traffickingCases:   crime.trafficking,
    crimeCount:         crime.general,
    userReports:        reports,
    lightingScore:      attrLocation?.lighting_coverage_pct ?? undefined,
    populationDensity:  attrLocation?.population_density ?? undefined,
    transportScore:     attrLocation?.public_transport_score ?? undefined,
    policeDistanceKm:   ps   ? ps.distance_m / 1000   : undefined,
    hospitalDistanceKm: hosp ? hosp.distance_m / 1000 : undefined,
    hourOfDay:          hour,
  };
  const result = computeSafetyScore(
    Object.fromEntries(Object.entries(rawInputs).filter(([, v]) => v !== undefined && v !== null)),
  );

  const factors: ScoreFactor[] = (Object.keys(FACTOR_META) as FactorKey[]).map((key) => ({
    name:             FACTOR_META[key].name,
    label:            FACTOR_META[key].label,
    weight:           result.factors[key].weight,
    normalised_value: result.factors[key].normalisedValue,
    contribution:     result.factors[key].contribution,
  }));

  return {
    ...common,
    score:           result.score,
    ...categoryFields(result.score),
    time_multiplier: result.timeMultiplier,
    factors,
    data_basis:      basis,
    model_version:   result.modelVersion,
  };
}

/** Score + factors from a stored safety_scores row (D11: weights from the algorithm). */
function storedScoreFields(stored: StoredScoreRow, hour: number) {
  const weights = isNightHour(hour) ? FACTOR_WEIGHTS_NIGHT : FACTOR_WEIGHTS_DAY;
  const score   = Math.round(stored.score);
  const factors: ScoreFactor[] = (Object.keys(FACTOR_META) as FactorKey[]).map((key) => {
    const contribution = Number(stored[FACTOR_META[key].stored] ?? 0);
    const weight       = weights[key];
    return {
      name:             FACTOR_META[key].name,
      label:            FACTOR_META[key].label,
      weight,
      normalised_value: round2(clamp(contribution / (weight * 100), 0, 1)),
      contribution:     round2(contribution),
    };
  });
  return {
    score,
    ...categoryFields(score),
    time_multiplier: round2(stored.time_multiplier ?? computeTimeMultiplier(hour)),
    factors,
    model_version:   MODEL_VERSION,
  };
}

// ── Public API ────────────────────────────────────────────────────────────────

/** Score for a point. Validates Pune bounds; cached 5 min per (point@3dp, hour). */
async function scorePoint(rawLat: number, rawLng: number, hourArg?: number): Promise<CachedResult<ScoreResponse>> {
  assertInPune(rawLat, rawLng);
  const lat  = roundTo(rawLat, 3);
  const lng  = roundTo(rawLng, 3);
  const hour = hourArg ?? currentIstHour();
  const key  = `score:${CACHE_VERSION}:${lat.toFixed(3)}:${lng.toFixed(3)}:h${hour}`;

  const cached = await redis.get<ScoreResponse>(key);
  if (cached && typeof cached === 'object') {
    scoreLogger.info({ key, cache: 'HIT' }, 'score cache hit');
    return { data: cached, cache: 'HIT' };
  }

  const nearest = await locationsRepository.findNearest(lat, lng, LOCATION_ATTR_RADIUS_M);
  const data    = await computeAt(lat, lng, hour, nearest ? toScoreLocation(nearest, nearest.distance_m) : null, nearest);
  await redis.set(key, data, SCORE_CACHE_TTL_S);
  scoreLogger.info({ key, cache: 'MISS', score: data.score, source: data.data_basis.source }, 'score computed');
  return { data, cache: 'MISS' };
}

/** Score for a seeded location, computed live at its coordinates. */
async function scoreLocation(locationId: string, hourArg?: number): Promise<CachedResult<ScoreResponse>> {
  const hour = hourArg ?? currentIstHour();
  const key  = `score:${CACHE_VERSION}:loc:${locationId}:h${hour}`;

  const cached = await redis.get<ScoreResponse>(key);
  if (cached && typeof cached === 'object') {
    scoreLogger.info({ key, cache: 'HIT' }, 'score cache hit');
    return { data: cached, cache: 'HIT' };
  }

  const loc = await locationsRepository.findById(locationId);
  if (!loc) throw notFound('LOCATION_NOT_FOUND', 'No location with that id');
  assertInPune(loc.lat, loc.lng);

  const data = await computeAt(loc.lat, loc.lng, hour, toScoreLocation(loc, 0), loc);
  await redis.set(key, data, SCORE_CACHE_TTL_S);
  scoreLogger.info({ key, cache: 'MISS', score: data.score, source: data.data_basis.source }, 'score computed');
  return { data, cache: 'MISS' };
}

export interface ViewportMarker {
  kind:       'location' | 'grid';
  lat:        number;
  lng:        number;
  location:   { id: string; name: string; ward_name: string | null } | null;
  score:      number;
  level:      ScoreLevel;
  label:      ScoreCategory['label'];
  color:      string;
  source:     DataBasis['source'];
  includes_sample_data: boolean;
}

export interface ViewportResponse {
  bounds:      Bounds;
  hour:        number;
  time_window: TimeWindow;
  count:       number;
  markers:     ViewportMarker[];
}

/**
 * Markers for a map viewport: every seeded location inside the box plus a
 * 4 × 4 grid of live-scored points, at most VIEWPORT_MAX_MARKERS. Each
 * marker goes through the cached single-point path.
 */
async function scoreViewport(rawBounds: Bounds, hourArg?: number): Promise<ViewportResponse> {
  const bounds = clampBoundsToPune(rawBounds);
  const hour   = hourArg ?? currentIstHour();

  const locations = await locationsRepository.findInBounds(bounds, VIEWPORT_MAX_MARKERS);
  const gridSlots = Math.max(0, Math.min(VIEWPORT_GRID_POINTS, VIEWPORT_MAX_MARKERS - locations.length));
  const side      = Math.floor(Math.sqrt(gridSlots));

  const grid: { lat: number; lng: number }[] = [];
  for (let i = 0; i < side; i++) {
    for (let j = 0; j < side; j++) {
      grid.push({
        lat: roundTo(bounds.south + ((i + 0.5) / side) * (bounds.north - bounds.south), 3),
        lng: roundTo(bounds.west  + ((j + 0.5) / side) * (bounds.east  - bounds.west),  3),
      });
    }
  }

  const locMarkers = await mapLimited(locations, VIEWPORT_CONCURRENCY, async (loc): Promise<ViewportMarker> => {
    const { data } = await scoreLocation(loc.id, hour);
    return {
      kind: 'location', lat: loc.lat, lng: loc.lng,
      location: { id: loc.id, name: loc.name, ward_name: loc.ward_name },
      score: data.score, level: data.level, label: data.label, color: data.color,
      source: data.data_basis.source, includes_sample_data: data.data_basis.includes_sample_data,
    };
  });

  const gridMarkers = await mapLimited(grid, VIEWPORT_CONCURRENCY, async (p): Promise<ViewportMarker> => {
    const { data } = await scorePoint(p.lat, p.lng, hour);
    return {
      kind: 'grid', lat: p.lat, lng: p.lng, location: null,
      score: data.score, level: data.level, label: data.label, color: data.color,
      source: data.data_basis.source, includes_sample_data: data.data_basis.includes_sample_data,
    };
  });

  const markers = [...locMarkers, ...gridMarkers].slice(0, VIEWPORT_MAX_MARKERS);
  return { bounds, hour, time_window: timeWindowForHour(hour), count: markers.length, markers };
}

export const scoresService = {
  scorePoint,
  scoreLocation,
  scoreViewport,
} as const;
