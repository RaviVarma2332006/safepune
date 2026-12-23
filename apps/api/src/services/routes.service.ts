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
 *    /scores, Redis-cached per 3-dp point — at most 4 in flight per plan.
 * 4. Tag: safest (highest avg), fastest (lowest duration), balanced (best
 *    combined rank of the rest, when it beats the fastest on safety and the
 *    safest on time). Sort by avg_score desc.
 * Whole responses are cached 10 min per (provider, mode, rounded ends, hour).
 *
 * Load and failure handling (never a generic 500):
 *   - Steps 2–4 run in a per-process FIFO queue (PLAN_CONCURRENCY at once,
 *     MAX_WAITING waiting → then 503 ROUTES_BUSY). Cache hits skip the queue.
 *     The client can poll GET /routes/queue/:ticket for its position.
 *   - Provider: unreadable candidates are dropped; a failed variant is
 *     dropped; any unexpected provider failure → 502 ROUTING_PROVIDER_ERROR.
 *   - Scoring: a sample whose score lookup fails (after 2 retries on a
 *     transient DB error, e.g. the pool's 3 s connection wait) is skipped and
 *     counted in `samples_skipped`. After 12 s of scoring the routes are
 *     returned as scored so far. A route with no scored sample is dropped.
 *     Nothing scored at all → 503 SCORING_UNAVAILABLE.
 *   - Nearby police/hospitals failing or not done within the same budget → counts are null.
 *   - `partial: true` when anything above was left out; partial responses are
 *     not cached.
 */

import { isTransientDbError, mapSettledWithin, retryTransient, withDeadline } from '@/lib/concurrency';
import { ApiError, badRequest } from '@/lib/errors';
import { assertInPune, currentIstHour, haversineM, isInPune, roundTo } from '@/lib/geo';
import { mapsLogger } from '@/lib/logger';
import { PlanQueue, QueueAbortedError, QueueFullError, type TicketStatus } from '@/lib/plan-queue';
import { nearestIndex, offsetMidpoint, samplePath, simplifyPath, type LatLng } from '@/lib/polyline';
import { redis } from '@/lib/redis';
import {
  RoutingError,
  routingProvider,
  type CandidateRoute,
  type Point,
  type ProviderRoutes,
  type RouteMode,
} from '@/lib/routing';
import { emergencyRepository } from '@/repositories/emergency.repo';
import { placesService } from '@/services/places.service';
import { categoryFields, scoresService, type CachedResult } from '@/services/scores.service';

const CACHE_VERSION      = 'v1';
const CACHE_TTL_S        = 600;
const SAMPLE_SPACING_M   = 250;
const MAX_SAMPLES        = 40;
// 4 points × (1 + 4 parallel queries) per plan, 2 plans: ≤ 40 queries in flight or queued for a pool of 20.
const SCORE_CONCURRENCY  = 4;
const PLAN_CONCURRENCY   = 2;
const MAX_WAITING        = 20;
/** Mutable only so tests can shorten the scoring budget. */
export const routesTuning = { scoringBudgetMs: 12_000 };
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
  /** null when the lookup failed (see `partial`). */
  police_nearby:     number | null;
  hospitals_nearby:  number | null;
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
  /** True when something was left out: skipped/unscored samples, dropped routes, nearby counts. */
  partial:          boolean;
  /** Samples whose score lookup failed. */
  samples_skipped:  number;
  /** Samples not scored because the scoring time budget ran out. */
  samples_unscored: number;
  /** Candidate routes left out (unreadable, failed variant, or nothing scored on them). */
  routes_dropped:   number;
  /** Where this request waited in the planning queue (0 = started at once). */
  queue:            { position_at_arrival: number; waited_ms: number };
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
  // A bug or an unexpected provider body: typed, logged with its stack.
  mapsLogger.error({ err }, 'routing provider failed unexpectedly');
  throw new ApiError(502, 'ROUTING_PROVIDER_ERROR', 'The routing provider returned something SafePune could not read. Try again in a minute.');
}

const sameRoute = (a: CandidateRoute, b: CandidateRoute): boolean =>
  Math.abs(a.distanceM - b.distanceM) <= SAME_ROUTE_TOLERANCE * Math.max(a.distanceM, b.distanceM) &&
  Math.abs(a.durationS - b.durationS) <= SAME_ROUTE_TOLERANCE * Math.max(a.durationS, b.durationS);

type Candidate = CandidateRoute & { variant: boolean };

export async function candidates(origin: Point, destination: Point, mode: RouteMode): Promise<{ routes: Candidate[]; dropped: number }> {
  const provider = routingProvider();
  let base: ProviderRoutes;
  try {
    base = await provider.getRoutes(origin, destination, mode);
  } catch (err) {
    toApiError(err);
  }
  let dropped = base.dropped;
  const out: Candidate[] = base.routes.slice(0, MAX_ROUTES).map((r) => ({ ...r, variant: false }));
  if (out.length >= 2) return { routes: out, dropped };

  // Fewer than 2 routes: route through a point either side of the straight line.
  for (const side of [1, -1]) {
    if (out.length >= MAX_ROUTES) break;
    const via = offsetMidpoint(origin, destination, side * VARIANT_OFFSET_M);
    try {
      const { routes: [v] } = await provider.getRoutes(origin, destination, mode, via);
      if (v && !out.some((r) => sameRoute(r, v))) out.push({ ...v, variant: true });
    } catch (err) {
      // A failed variant is dropped: we still have the main route.
      dropped++;
      mapsLogger.warn({ err: (err as Error).message, side }, 'route variant failed');
    }
  }
  return { routes: out, dropped };
}

// ── Scoring ──────────────────────────────────────────────────────────────────

interface PointScore { score: number; name: string | null }

export interface ScoredSamples {
  /** "lat,lng" of each input point → its score; null = outside Pune, failed or not reached. */
  scores:    Map<string, PointScore | null>;
  scored:    number;
  skipped:   number;
  unscored:  number;
  timedOut:  boolean;
  /** The first lookup error, for the error log when nothing could be scored. */
  firstError: unknown;
}

export async function scoreSamples(
  points: Array<{ lat: number; lng: number }>, hour: number, budgetMs = routesTuning.scoringBudgetMs,
): Promise<ScoredSamples> {
  const keyOf = (p: { lat: number; lng: number }) => `${roundTo(p.lat, 3).toFixed(3)},${roundTo(p.lng, 3).toFixed(3)}`;
  // Outside the Pune box: unscored on purpose, not a failure.
  const unique = [...new Map(points.filter((p) => isInPune(p.lat, p.lng)).map((p) => [keyOf(p), p])).values()];
  let firstError: unknown = null;
  const run = await mapSettledWithin(unique, SCORE_CONCURRENCY, async (p): Promise<PointScore> => {
    const { data } = await retryTransient(() => scoresService.scorePoint(p.lat, p.lng, hour), isTransientDbError);
    const near = data.location && data.location.distance_m <= 500 ? data.location.name : null;
    return { score: data.score, name: near };
  }, {
    deadlineMs: budgetMs,
    onError: (err) => { firstError ??= err; },
  });
  if (run.failed || run.timedOut) {
    mapsLogger.warn({
      samples: unique.length, skipped: run.failed, unscored: run.unfinished, timedOut: run.timedOut,
      err: firstError instanceof Error ? firstError.message : undefined,
    }, 'route scoring incomplete');
  }
  const map = new Map(unique.map((p, i) => [keyOf(p), run.results[i] ?? null]));
  return {
    scores:   new Map(points.map((p) => [`${p.lat},${p.lng}`, map.get(keyOf(p)) ?? null])),
    scored:   run.results.filter((r) => r !== undefined).length,
    skipped:  run.failed,
    unscored: run.unfinished,
    timedOut: run.timedOut,
    firstError,
  };
}

/** Police stations / hospitals near a path; null when the lookup fails. */
async function nearbyServices(path: LatLng[]): Promise<{ police: number; hospitals: number } | null> {
  const thin = simplifyPath(path, 10, 300);
  try {
    const r = await retryTransient(
      () => emergencyRepository.countNearPath(thin.map((p) => p[0]), thin.map((p) => p[1]), NEARBY_RADIUS_M),
      isTransientDbError,
    );
    return { police: r.police.length, hospitals: r.hospitals.length };
  } catch (err) {
    mapsLogger.warn({ err: (err as Error).message }, 'nearby services lookup failed');
    return null;
  }
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

// ── Public ───────────────────────────────────────────────────────────────────

const planQueue = new PlanQueue(PLAN_CONCURRENCY, MAX_WAITING);

function queueStatus(ticket: string): TicketStatus {
  return planQueue.status(ticket);
}

async function suggest(
  input: { origin: string; destination: string; mode: RouteMode; hour?: number; ticket?: string },
  opts: { signal?: AbortSignal } = {},
): Promise<CachedResult<SuggestResponse>> {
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

  const fromCache = async (queue: SuggestResponse['queue']): Promise<CachedResult<SuggestResponse> | null> => {
    const cached = await redis.get<SuggestResponse>(key);
    if (!cached || typeof cached !== 'object' || !Array.isArray(cached.routes)) return null;
    mapsLogger.info({ key, cache: 'HIT' }, 'routes cache hit');
    // Same geometry; the places as this request named them, and this request's timing.
    const total = Date.now() - t0;
    return {
      data: {
        ...cached, origin, destination, queue,
        partial: false, samples_skipped: 0, samples_unscored: 0, routes_dropped: cached.routes_dropped ?? 0,
        timing_ms: { resolve: tResolved - t0, routing: 0, scoring: 0, total, samples_scored: 0 },
      },
      cache: 'HIT',
    };
  };

  const hit = await fromCache({ position_at_arrival: 0, waited_ms: 0 });
  if (hit) return hit;

  try {
    return await planQueue.run(async ({ positionAtArrival, waitedMs }) => {
      const queue = { position_at_arrival: positionAtArrival, waited_ms: waitedMs };
      // Someone may have planned the same trip while this one waited.
      if (positionAtArrival > 0) {
        const late = await fromCache(queue);
        if (late) return late;
      }
      return plan({ mode: input.mode, origin, destination, hour, provider, key, t0, tResolved, queue });
    }, { ticket: input.ticket, signal: opts.signal });
  } catch (err) {
    if (err instanceof QueueFullError) {
      throw new ApiError(503, 'ROUTES_BUSY', `SafePune is planning many routes right now (${err.waiting} waiting). Try again in a minute.`);
    }
    if (err instanceof QueueAbortedError) {
      // The client went away while waiting; nothing was computed. 499 = client closed request.
      throw new ApiError(499, 'CLIENT_CLOSED_REQUEST', err.message);
    }
    throw err;
  }
}

async function plan(ctx: {
  mode: RouteMode; origin: ResolvedPlace; destination: ResolvedPlace; hour: number; provider: 'osm' | 'google';
  key: string; t0: number; tResolved: number; queue: SuggestResponse['queue'];
}): Promise<CachedResult<SuggestResponse>> {
  const { origin, destination, hour, provider, key, t0, tResolved, queue } = ctx;
  const input = { mode: ctx.mode };
  const tStart = Date.now();

  const { routes: routesRaw, dropped: droppedByProvider } = await candidates(origin, destination, input.mode);
  const tRouted = Date.now();

  const sampled = routesRaw.map((r) => samplePath(r.path, SAMPLE_SPACING_M, MAX_SAMPLES));
  const budget = routesTuning.scoringBudgetMs;
  const [scoring, nearby] = await Promise.all([
    scoreSamples(sampled.flat(), hour, budget),
    Promise.all(routesRaw.map((r) => withDeadline(nearbyServices(r.path), budget, null))),
  ]);
  const scores = scoring.scores;
  if (scoring.scored === 0 && sampled.flat().some((p) => isInPune(p.lat, p.lng))) {
    throw Object.assign(
      new ApiError(503, 'SCORING_UNAVAILABLE', 'Safety scores could not be computed right now, so these routes cannot be ranked. Try again in a moment.'),
      { cause: scoring.firstError ?? new Error(`no sample was scored within the ${budget} ms scoring budget`) },
    );
  }
  const tScored = Date.now();

  const all = routesRaw.map((r, i) => {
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
    const near = nearby[i];
    const services = near
      ? `Passes ${[plural(near.police, 'police station', 'police stations'), plural(near.hospitals, 'hospital', 'hospitals')].join(' and ')} within ${NEARBY_RADIUS_M} m`
      : 'Nearby police stations and hospitals could not be checked';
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
      summary: `${services}; ${weakText}.`,
      police_nearby: near ? near.police : null,
      hospitals_nearby: near ? near.hospitals : null,
      weakest,
      polyline,
      samples,
    } satisfies SuggestedRoute;
  });

  // A route with no scored sample can't be ranked honestly: leave it out.
  const built = all.filter((r) => r.samples.length > 0);
  const droppedUnscored = all.length - built.length;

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

  const routesDropped = droppedByProvider + droppedUnscored;
  const partial = scoring.skipped > 0 || scoring.unscored > 0 || routesDropped > 0 || nearby.some((n) => n === null);
  const data: SuggestResponse = {
    origin,
    destination,
    mode: input.mode,
    hour,
    provider,
    routes: built,
    computed_at: new Date().toISOString(),
    partial,
    samples_skipped:  scoring.skipped,
    samples_unscored: scoring.unscored,
    routes_dropped:   routesDropped,
    queue,
    timing_ms: {
      resolve: tResolved - t0,
      routing: tRouted - tStart,
      scoring: tScored - tRouted,
      total:   Date.now() - t0,
      samples_scored: scoring.scored,
    },
  };
  // Only complete answers are cached; a partial one is recomputed next time.
  if (!partial) await redis.set(key, data, CACHE_TTL_S);
  mapsLogger.info({ key, cache: 'MISS', routes: built.length, partial, queue, timing: data.timing_ms }, 'routes computed');
  return { data, cache: 'MISS' };
}

export const routesService = { suggest, resolvePlace, queueStatus };
