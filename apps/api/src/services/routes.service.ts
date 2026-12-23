/**
 * SafePune — safe-route suggestions (POST /routes/suggest)
 * =========================================================
 * 1. Resolve origin/destination: "lat,lng" or free text via the same search
 *    as GET /maps/search (seeded locations + Photon/Nominatim, Pune only).
 * 2. Ask the routing provider (lib/routing.ts) for candidates. If it gives
 *    fewer than 2, add "variant" routes through a point ~400 m either side of
 *    the straight origin→destination line (the router snaps it to a road).
 * 3. Sample each route about every 250 m (≤ 40 samples) and score every
 *    sample with scoresService.scorePoint — the same live score as GET
 *    /scores, Redis-cached per 3-dp point — at most 8 in flight.
 * 4. Tag: safest (highest avg), fastest (lowest duration), balanced (best
 *    combined rank of the rest, when it beats the fastest on safety and the
 *    safest on time). Sort by avg_score desc.
 * Whole responses are cached 10 min per (provider, mode, rounded ends, hour).
 */

import { ApiError, badRequest } from '@/lib/errors';
import { assertInPune, currentIstHour, haversineM, isInPune, roundTo } from '@/lib/geo';
import { mapsLogger } from '@/lib/logger';
import { nearestIndex, offsetMidpoint, samplePath, simplifyPath, type LatLng } from '@/lib/polyline';
import { redis } from '@/lib/redis';
import {
  RoutingError,
  routingProvider,
  type CandidateRoute,
  type Point,
  type RouteMode,
} from '@/lib/routing';
import { emergencyRepository } from '@/repositories/emergency.repo';
import { placesService } from '@/services/places.service';
import { categoryFields, mapLimited, scoresService, type CachedResult } from '@/services/scores.service';

const CACHE_VERSION      = 'v1';
const CACHE_TTL_S        = 600;
const SAMPLE_SPACING_M   = 250;
const MAX_SAMPLES        = 40;
const SCORE_CONCURRENCY  = 8;
const MAX_ROUTES         = 3;
const VARIANT_OFFSET_M   = 400;
const NEARBY_RADIUS_M    = 300;
const MAX_POLYLINE_POINTS = 200;
const SAME_ROUTE_TOLERANCE = 0.02;   // variants within 2% distance and time of another route are dropped

export type RouteTag = 'safest' | 'fastest' | 'balanced';

export interface ResolvedPlace {
  query:  string;
  name:   string;
  lat:    number;
  lng:    number;
  source: 'coordinates' | 'safepune' | 'photon' | 'nominatim';
}

export interface RouteSample {
  lat:            number;
  lng:            number;
  score:          number;
  color:          string;
  /** Index into `polyline` where this sample's stretch starts. */
  polyline_index: number;
}

export interface SuggestedRoute {
  id:                string;
  rank:              number;
  mode:              RouteMode;
  variant:           boolean;
  tags:              RouteTag[];
  distance_m:        number;
  duration_s:        number;
  avg_score:         number;
  min_score:         number;
  level:             string;
  label:             string;
  color:             string;
  summary:           string;
  police_nearby:     number;
  hospitals_nearby:  number;
  weakest:           { lat: number; lng: number; score: number; name: string | null } | null;
  polyline:          LatLng[];
  samples:           RouteSample[];
}

export interface SuggestResponse {
  origin:      ResolvedPlace;
  destination: ResolvedPlace;
  mode:        RouteMode;
  hour:        number;
  provider:    'osm' | 'google';
  routes:      SuggestedRoute[];
  computed_at: string;
  timing_ms:   { resolve: number; routing: number; scoring: number; total: number; samples_scored: number };
}

// ── Endpoints ────────────────────────────────────────────────────────────────

const COORD_RE = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;

async function resolvePlace(raw: string, which: 'origin' | 'destination'): Promise<ResolvedPlace> {
  const query = raw.trim();
  const m = COORD_RE.exec(query);
  if (m) {
    const lat = Number(m[1]);
    const lng = Number(m[2]);
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      throw badRequest('VALIDATION_ERROR', `The ${which} "${query}" is not a valid lat,lng`, { [which]: 'invalid coordinates' });
    }
    if (!isInPune(lat, lng)) {
      throw badRequest('OUT_OF_BOUNDS', `The ${which} (${lat}, ${lng}) is outside Pune. SafePune routes work inside Pune only.`, { [which]: 'outside Pune' });
    }
    return { query, name: `${lat.toFixed(5)}, ${lng.toFixed(5)}`, lat, lng, source: 'coordinates' };
  }

  const { data } = await placesService.search(query, 3);
  const best = data.results[0];
  if (!best) {
    if (data.provider === 'none') {
      throw new ApiError(503, 'GEOCODER_UNAVAILABLE', `Place search is unavailable right now, so "${query}" could not be looked up. Try again, or enter coordinates.`);
    }
    throw badRequest('PLACE_NOT_FOUND', `No place called "${query}" was found in Pune. SafePune routes work inside Pune only.`, { [which]: 'not found in Pune' });
  }
  assertInPune(best.lat, best.lng);   // search already filters; belt and braces
  return { query, name: best.name, lat: best.lat, lng: best.lng, source: best.source };
}

// ── Routing ──────────────────────────────────────────────────────────────────

function toApiError(err: unknown): never {
  if (err instanceof RoutingError) {
    if (err.kind === 'no_route')    throw new ApiError(422, 'NO_ROUTE', err.message);
    if (err.kind === 'unavailable') throw new ApiError(503, 'ROUTING_UNAVAILABLE', `The routing service is down or unreachable: ${err.message}. Try again in a minute.`);
    throw new ApiError(502, 'ROUTING_PROVIDER_ERROR', err.message);
  }
  throw err;
}

const sameRoute = (a: CandidateRoute, b: CandidateRoute): boolean =>
  Math.abs(a.distanceM - b.distanceM) <= SAME_ROUTE_TOLERANCE * Math.max(a.distanceM, b.distanceM) &&
  Math.abs(a.durationS - b.durationS) <= SAME_ROUTE_TOLERANCE * Math.max(a.durationS, b.durationS);

async function candidates(origin: Point, destination: Point, mode: RouteMode): Promise<Array<CandidateRoute & { variant: boolean }>> {
  const provider = routingProvider();
  let base: CandidateRoute[];
  try {
    base = await provider.getRoutes(origin, destination, mode);
  } catch (err) {
    toApiError(err);
  }
  const out = base.slice(0, MAX_ROUTES).map((r) => ({ ...r, variant: false }));
  if (out.length >= 2) return out;

  // Fewer than 2 routes: route through a point either side of the straight line.
  for (const side of [1, -1]) {
    if (out.length >= MAX_ROUTES) break;
    const via = offsetMidpoint(origin, destination, side * VARIANT_OFFSET_M);
    try {
      const [v] = await provider.getRoutes(origin, destination, mode, via);
      if (v && !out.some((r) => sameRoute(r, v))) out.push({ ...v, variant: true });
    } catch (err) {
      // A failed variant is not fatal: we still have the main route.
      mapsLogger.warn({ err: (err as Error).message, side }, 'route variant failed');
    }
  }
  return out;
}

// ── Scoring ──────────────────────────────────────────────────────────────────

interface PointScore { score: number; name: string | null }

async function scoreSamples(points: Array<{ lat: number; lng: number }>, hour: number): Promise<Map<string, PointScore | null>> {
  const keyOf = (p: { lat: number; lng: number }) => `${roundTo(p.lat, 3).toFixed(3)},${roundTo(p.lng, 3).toFixed(3)}`;
  const unique = [...new Map(points.map((p) => [keyOf(p), p])).values()];
  const results = await mapLimited(unique, SCORE_CONCURRENCY, async (p): Promise<[string, PointScore | null]> => {
    if (!isInPune(p.lat, p.lng)) return [keyOf(p), null];   // part of the route leaves the Pune box: unscored
    const { data } = await scoresService.scorePoint(p.lat, p.lng, hour);
    const near = data.location && data.location.distance_m <= 500 ? data.location.name : null;
    return [keyOf(p), { score: data.score, name: near }];
  });
  const map = new Map(results);
  return new Map(points.map((p) => [`${p.lat},${p.lng}`, map.get(keyOf(p)) ?? null]));
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

// ── Public ───────────────────────────────────────────────────────────────────

async function suggest(input: { origin: string; destination: string; mode: RouteMode; hour?: number }): Promise<CachedResult<SuggestResponse>> {
  const t0 = Date.now();
  const [origin, destination] = await Promise.all([
    resolvePlace(input.origin, 'origin'),
    resolvePlace(input.destination, 'destination'),
  ]);
  if (haversineM(origin.lat, origin.lng, destination.lat, destination.lng) < 50) {
    throw badRequest('SAME_PLACE', 'Origin and destination are the same place');
  }
  const hour = input.hour ?? currentIstHour();
  const provider = routingProvider().name;
  const key = `routes:${CACHE_VERSION}:${provider}:${input.mode}:` +
    `${origin.lat.toFixed(3)},${origin.lng.toFixed(3)}:${destination.lat.toFixed(3)},${destination.lng.toFixed(3)}:h${hour}`;
  const tResolved = Date.now();

  const cached = await redis.get<SuggestResponse>(key);
  if (cached && typeof cached === 'object') {
    mapsLogger.info({ key, cache: 'HIT' }, 'routes cache hit');
    // Same geometry; the places as this request named them, and this request's timing.
    const total = Date.now() - t0;
    return {
      data: { ...cached, origin, destination, timing_ms: { resolve: tResolved - t0, routing: 0, scoring: 0, total, samples_scored: 0 } },
      cache: 'HIT',
    };
  }

  const routesRaw = await candidates(origin, destination, input.mode);
  const tRouted = Date.now();

  const sampled = routesRaw.map((r) => samplePath(r.path, SAMPLE_SPACING_M, MAX_SAMPLES));
  const scores = await scoreSamples(sampled.flat(), hour);
  const nearby = await Promise.all(routesRaw.map((r) => {
    const thin = simplifyPath(r.path, 10, 300);
    return emergencyRepository.countNearPath(thin.map((p) => p[0]), thin.map((p) => p[1]), NEARBY_RADIUS_M);
  }));
  const tScored = Date.now();

  const built = routesRaw.map((r, i) => {
    const polyline = simplifyPath(r.path, 4, MAX_POLYLINE_POINTS);
    const samples: RouteSample[] = [];
    let weakest: SuggestedRoute['weakest'] = null;
    for (const s of sampled[i]) {
      const sc = scores.get(`${s.lat},${s.lng}`);
      if (!sc) continue;
      samples.push({
        lat: roundTo(s.lat, 5), lng: roundTo(s.lng, 5), score: sc.score,
        color: categoryFields(sc.score).color, polyline_index: nearestIndex(polyline, s.lat, s.lng),
      });
      if (!weakest || sc.score < weakest.score) weakest = { lat: roundTo(s.lat, 5), lng: roundTo(s.lng, 5), score: sc.score, name: sc.name };
    }
    // Samples are in path order, so their polyline indices must not go backwards.
    for (let k = 1; k < samples.length; k++) {
      if (samples[k].polyline_index < samples[k - 1].polyline_index) samples[k].polyline_index = samples[k - 1].polyline_index;
    }
    const avg = samples.length ? Math.round(samples.reduce((a, s) => a + s.score, 0) / samples.length) : 0;
    const min = samples.length ? Math.min(...samples.map((s) => s.score)) : 0;
    const band = categoryFields(avg);
    const services = [plural(nearby[i].police.length, 'police station', 'police stations'), plural(nearby[i].hospitals.length, 'hospital', 'hospitals')].join(' and ');
    const weakText = weakest
      ? `weakest stretch ${weakest.name ? `near ${weakest.name}` : `at ${weakest.lat.toFixed(4)}, ${weakest.lng.toFixed(4)}`} (score ${weakest.score})`
      : 'no scored stretch';
    return {
      id: `${provider}-${input.mode}-${i + 1}${r.variant ? 'v' : ''}`,
      rank: 0,
      mode: input.mode,
      variant: r.variant,
      tags: [] as RouteTag[],
      distance_m: r.distanceM,
      duration_s: r.durationS,
      avg_score: avg,
      min_score: min,
      level: band.level,
      label: band.label,
      color: band.color,
      summary: `Passes ${services} within ${NEARBY_RADIUS_M} m; ${weakText}.`,
      police_nearby: nearby[i].police.length,
      hospitals_nearby: nearby[i].hospitals.length,
      weakest,
      polyline,
      samples,
    } satisfies SuggestedRoute;
  });

  // Tags
  if (built.length) {
    const safest = [...built].sort((a, b) => b.avg_score - a.avg_score || a.duration_s - b.duration_s)[0];
    const fastest = [...built].sort((a, b) => a.duration_s - b.duration_s || b.avg_score - a.avg_score)[0];
    safest.tags.push('safest');
    fastest.tags.push('fastest');   // may be the same route as safest
    if (safest !== fastest) {
      const rest = built.filter((r) => r !== safest && r !== fastest);
      const rankBy = (arr: typeof built, f: (r: SuggestedRoute) => number) => new Map([...arr].sort((a, b) => f(a) - f(b)).map((r, i) => [r, i]));
      const byScore = rankBy(built, (r) => -r.avg_score);
      const byTime = rankBy(built, (r) => r.duration_s);
      const balanced = rest
        .filter((r) => r.avg_score >= fastest.avg_score && r.duration_s <= safest.duration_s)
        .sort((a, b) => (byScore.get(a)! + byTime.get(a)!) - (byScore.get(b)! + byTime.get(b)!))[0];
      if (balanced) balanced.tags.push('balanced');
    }
  }
  built.sort((a, b) => b.avg_score - a.avg_score || a.duration_s - b.duration_s);
  built.forEach((r, i) => { r.rank = i + 1; });

  const samplesScored = scores.size;
  const data: SuggestResponse = {
    origin,
    destination,
    mode: input.mode,
    hour,
    provider,
    routes: built,
    computed_at: new Date().toISOString(),
    timing_ms: {
      resolve: tResolved - t0,
      routing: tRouted - tResolved,
      scoring: tScored - tRouted,
      total:   Date.now() - t0,
      samples_scored: samplesScored,
    },
  };
  await redis.set(key, data, CACHE_TTL_S);
  mapsLogger.info({ key, cache: 'MISS', routes: built.length, timing: data.timing_ms }, 'routes computed');
  return { data, cache: 'MISS' };
}

export const routesService = { suggest, resolvePlace };
