/**
 * POST /routes/suggest fails soft (no DB / Redis / network: all mocked).
 * Each test simulates one failure from the route-planning path and checks the
 * outcome is a usable answer or a typed error, never an untyped exception.
 */
import { ApiError } from '@/lib/errors';
import type { LatLng } from '@/lib/polyline';
import { RoutingError, type CandidateRoute } from '@/lib/routing';

const mockGetRoutes = jest.fn();
const mockScorePoint = jest.fn();
const mockCountNearPath = jest.fn();
const mockRedisSet = jest.fn(async () => 'OK');

jest.mock('@/lib/logger', () => ({ mapsLogger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/lib/redis', () => ({ redis: { get: jest.fn(async () => null), set: (...a: unknown[]) => mockRedisSet(...(a as [])) } }));
jest.mock('@/lib/routing', () => {
  const actual = jest.requireActual('@/lib/routing');
  return { ...actual, routingProvider: () => ({ name: 'osm', getRoutes: mockGetRoutes }) };
});
jest.mock('@/services/scores.service', () => ({
  scoresService: { scorePoint: (...a: unknown[]) => mockScorePoint(...a) },
  categoryFields: (s: number) => ({ level: s >= 70 ? 'safe' : 'moderate', label: s >= 70 ? 'Safe' : 'Moderate', color: '#1D9E75' }),
}));
jest.mock('@/repositories/emergency.repo', () => ({
  emergencyRepository: { countNearPath: (...a: unknown[]) => mockCountNearPath(...a) },
}));
jest.mock('@/services/places.service', () => ({ placesService: { search: jest.fn() } }));

import { routesService, routesTuning } from '@/services/routes.service';

// Kothrud → Shivajinagar, as coordinates (no place search).
const ORIGIN = { lat: 18.5074, lng: 73.8077 };
const DEST   = { lat: 18.5308, lng: 73.8475 };
const body = { origin: `${ORIGIN.lat},${ORIGIN.lng}`, destination: `${DEST.lat},${DEST.lng}`, mode: 'walking' as const };

function line(offsetLng: number, n = 30): LatLng[] {
  return Array.from({ length: n }, (_, i) => [
    ORIGIN.lat + ((DEST.lat - ORIGIN.lat) * i) / (n - 1),
    ORIGIN.lng + offsetLng + ((DEST.lng - ORIGIN.lng) * i) / (n - 1),
  ] as LatLng);
}
const ROUTE_A: CandidateRoute = { distanceM: 5200, durationS: 3900, path: line(0) };
const ROUTE_B: CandidateRoute = { distanceM: 5900, durationS: 4400, path: line(0.004) };

const score = (s = 72) => ({ data: { score: s, location: null }, cache: 'MISS' });
const near = { police: [{ name: 'Deccan PS', distance_m: 120 }], hospitals: [] };

async function expectApiError(p: Promise<unknown>, status: number, code: string) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(ApiError);
  expect(err).toMatchObject({ status, code });
}

beforeEach(() => {
  jest.clearAllMocks();
  routesTuning.scoringBudgetMs = 12_000;
  mockGetRoutes.mockResolvedValue({ routes: [ROUTE_A, ROUTE_B], dropped: 0 });
  mockScorePoint.mockResolvedValue(score());
  mockCountNearPath.mockResolvedValue(near);
});

test('baseline: complete answer, cached, not partial', async () => {
  const { data } = await routesService.suggest(body);
  expect(data.routes).toHaveLength(2);
  expect(data).toMatchObject({ partial: false, samples_skipped: 0, samples_unscored: 0, routes_dropped: 0 });
  expect(data.routes[0].police_nearby).toBe(1);
  expect(mockRedisSet).toHaveBeenCalledTimes(1);
});

test('a failing sample is skipped and counted; the rest of the route still scores', async () => {
  mockScorePoint.mockRejectedValueOnce(new Error('could not compute this point'));
  const { data } = await routesService.suggest(body);
  expect(data.routes).toHaveLength(2);
  expect(data.samples_skipped).toBe(1);
  expect(data.partial).toBe(true);
  expect(mockRedisSet).not.toHaveBeenCalled();   // partial answers are not cached
});

test('the pool wait timeout (the original 500) is retried once and then succeeds', async () => {
  mockScorePoint.mockRejectedValueOnce(new Error('timeout exceeded when trying to connect'));
  const { data } = await routesService.suggest(body);
  expect(data.samples_skipped).toBe(0);
  expect(data.partial).toBe(false);
});

test('nothing could be scored → typed 503 SCORING_UNAVAILABLE, not a 500', async () => {
  // A permanent DB failure (no retries), e.g. a missing table.
  mockScorePoint.mockRejectedValue(new Error('relation \"crime_records\" does not exist'));
  await expectApiError(routesService.suggest(body), 503, 'SCORING_UNAVAILABLE');
});

test('scoring timeout returns the routes scored so far with partial: true', async () => {
  routesTuning.scoringBudgetMs = 150;
  let calls = 0;
  mockScorePoint.mockImplementation(() => (++calls <= 6 ? Promise.resolve(score()) : new Promise(() => undefined)));
  const started = Date.now();
  const { data } = await routesService.suggest(body);
  expect(Date.now() - started).toBeLessThan(3000);
  expect(data.partial).toBe(true);
  expect(data.samples_unscored).toBeGreaterThan(0);
  // Route A's samples come first and were scored; route B got none and is dropped.
  expect(data.routes).toHaveLength(1);
  expect(data.routes_dropped).toBe(1);
  expect(mockRedisSet).not.toHaveBeenCalled();
});

test('a failed variant is dropped and counted; the main route is returned', async () => {
  mockGetRoutes.mockImplementation(async (_o: unknown, _d: unknown, _m: unknown, via?: unknown) => {
    if (via) throw new RoutingError('unavailable', 'osm', 'Valhalla timed out');
    return { routes: [ROUTE_A], dropped: 0 };
  });
  const { data } = await routesService.suggest(body);
  expect(data.routes).toHaveLength(1);
  expect(data.routes_dropped).toBe(2);   // both sides failed
  expect(data.partial).toBe(true);
});

test('unreadable candidates reported by the provider count as dropped', async () => {
  mockGetRoutes.mockResolvedValue({ routes: [ROUTE_A, ROUTE_B], dropped: 1 });
  const { data } = await routesService.suggest(body);
  expect(data.routes).toHaveLength(2);
  expect(data).toMatchObject({ routes_dropped: 1, partial: true });
});

test('an unexpected exception from the provider → typed 502, not a 500', async () => {
  mockGetRoutes.mockRejectedValue(new TypeError("Cannot read properties of undefined (reading 'legs')"));
  await expectApiError(routesService.suggest(body), 502, 'ROUTING_PROVIDER_ERROR');
});

test('provider down → 503 ROUTING_UNAVAILABLE', async () => {
  mockGetRoutes.mockRejectedValue(new RoutingError('unavailable', 'osm', 'Valhalla is unreachable (timed out after 8000 ms)'));
  await expectApiError(routesService.suggest(body), 503, 'ROUTING_UNAVAILABLE');
});

test('nearby police/hospital lookup failing → null counts, partial, route still returned', async () => {
  mockCountNearPath.mockRejectedValue(new Error('canceling statement due to statement timeout'));
  const { data } = await routesService.suggest(body);
  expect(data.routes).toHaveLength(2);
  expect(data.routes[0].police_nearby).toBeNull();
  expect(data.routes[0].summary).toContain('could not be checked');
  expect(data.partial).toBe(true);
});

test('a nearby lookup that hangs is cut off at the scoring budget → null counts', async () => {
  routesTuning.scoringBudgetMs = 150;
  mockCountNearPath.mockImplementation(() => new Promise(() => undefined));
  const started = Date.now();
  const { data } = await routesService.suggest(body);
  expect(Date.now() - started).toBeLessThan(3000);
  expect(data.routes).toHaveLength(2);
  expect(data.routes[0].police_nearby).toBeNull();
  expect(data.partial).toBe(true);
});

test('a client that disconnects while queued gets 499 and its plan never runs; tickets show the position', async () => {
  const gates: Array<() => void> = [];
  mockGetRoutes.mockImplementation(() => new Promise((resolve) => {
    gates.push(() => resolve({ routes: [ROUTE_A, ROUTE_B], dropped: 0 }));
  }));
  const running = [routesService.suggest(body), routesService.suggest(body)];   // fill both slots
  await new Promise((r) => setImmediate(r));

  const ac = new AbortController();
  const ticket = '7d5f9de5-0a0b-422f-85bf-0ba0c93458b4';
  const queued = routesService.suggest({ ...body, ticket }, { signal: ac.signal });
  await new Promise((r) => setImmediate(r));
  expect(routesService.queueStatus(ticket)).toMatchObject({ state: 'waiting', position: 1, planning: 2 });

  ac.abort();
  await expectApiError(queued, 499, 'CLIENT_CLOSED_REQUEST');
  expect(mockGetRoutes).toHaveBeenCalledTimes(2);

  while (gates.length < 2) await new Promise((r) => setImmediate(r));
  gates.forEach((open) => open());
  const done = await Promise.all(running);
  expect(done.map((d) => d.data.routes.length)).toEqual([2, 2]);
  expect(routesService.queueStatus(ticket).state).toBe('unknown');
});
