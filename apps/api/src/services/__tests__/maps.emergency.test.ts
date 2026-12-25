/**
 * GET /maps/emergency-services: query validation, then the viewport and radius
 * modes against the dev Postgres + Redis (SKIP_DB_TESTS=1 skips those).
 * Expected stations come from the tables, so the tests survive a new seed.
 */
import { db } from '@/lib/db';
import { haversineM } from '@/lib/geo';
import { redis } from '@/lib/redis';
import { EmergencyQuerySchema } from '@/schemas/maps.schema';
import { mapsService } from '@/services/maps.service';

const PUNE = { north: 18.63, south: 18.43, east: 73.99, west: 73.73 };
const str  = (o: object) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]));

describe('EmergencyQuerySchema', () => {
  const parse = (q: object) => EmergencyQuerySchema.safeParse(str(q));

  test('radius mode keeps its defaults and its limit of 25', () => {
    const r = parse({ lat: 18.52, lng: 73.85 });
    expect(r.success && r.data).toEqual({ mode: 'radius', lat: 18.52, lng: 73.85, radius_m: 3000, type: 'all', limit: 10 });
    expect(parse({ lat: 18.52, lng: 73.85, limit: 26 }).success).toBe(false);
  });

  test('viewport mode: default limit 50, at most 100', () => {
    const r = parse({ ...PUNE, type: 'police' });
    expect(r.success && r.data).toEqual({ mode: 'viewport', bounds: PUNE, type: 'police', limit: 50 });
    expect(parse({ ...PUNE, limit: 100 }).success).toBe(true);
    expect(parse({ ...PUNE, limit: 101 }).success).toBe(false);
  });

  test.each([
    ['nothing given', {}],
    ['lat without lng', { lat: 18.52 }],
    ['three sides only', { north: 18.6, south: 18.5, east: 73.9 }],
    ['both forms', { ...PUNE, lat: 18.52, lng: 73.85 }],
    ['viewport with radius_m', { ...PUNE, radius_m: 3000 }],
    ['north below south', { ...PUNE, north: 18.43, south: 18.63 }],
    ['east left of west', { ...PUNE, east: 73.73, west: 73.99 }],
    ['not a number', { ...PUNE, north: 'abc' }],
    ['unknown type', { ...PUNE, type: 'fire' }],
  ])('rejects %s', (_name, q) => {
    expect(parse(q).success).toBe(false);
  });
});

const run = process.env.SKIP_DB_TESTS === '1' ? describe.skip : describe;

run('emergency services (Postgres + Redis)', () => {
  type Point = { id: string; lat: number; lng: number };
  let police: Point[] = [];
  let hospitals: Point[] = [];
  const ids = (list: { id: string }[]) => list.map((s) => s.id).sort();

  /** Drop the cache entry a call would use, so a test starts from a MISS. */
  const clear = async (b: typeof PUNE, type: string, limit: number) =>
    redis.del(`emergency:v1:${type}:${limit}:${[b.north, b.south, b.east, b.west].map((v) => v.toFixed(4)).join(',')}`);

  beforeAll(async () => {
    await redis.checkConnection();
    police    = (await db.query<Point>('SELECT id, lat, lng FROM police_stations')).rows;
    hospitals = (await db.query<Point>('SELECT id, lat, lng FROM hospitals')).rows;
  });

  afterAll(async () => {
    await redis.closeConnection();
    await db.closePool();
  });

  test('all of Pune returns every station of the type', async () => {
    const p = (await mapsService.emergencyServicesInViewport(PUNE, 'police', 100)).data;
    expect(ids(p.services)).toEqual(ids(police));
    expect(p.totals).toEqual({ police: police.length });

    const h = (await mapsService.emergencyServicesInViewport(PUNE, 'hospital', 100)).data;
    expect(ids(h.services)).toEqual(ids(hospitals));

    const all = (await mapsService.emergencyServicesInViewport(PUNE, 'all', 100)).data;
    expect(all.count).toBe(police.length + hospitals.length);
    expect(all.totals).toEqual({ police: police.length, hospital: hospitals.length });
  });

  test('a small viewport returns exactly the stations inside, nearest to its centre first', async () => {
    const box = { north: 18.54, south: 18.5, east: 73.88, west: 73.83 };
    const { data } = await mapsService.emergencyServicesInViewport(box, 'police', 100);
    const inside = police.filter((s) => s.lat <= box.north && s.lat >= box.south && s.lng <= box.east && s.lng >= box.west);
    expect(inside.length).toBeGreaterThan(0);
    expect(ids(data.services)).toEqual(ids(inside));

    const distances = data.services.map((s) => s.distance_m);
    expect(distances).toEqual([...distances].sort((a, b) => a - b));
    for (const s of data.services) {
      const expected = haversineM(18.52, 73.855, s.lat, s.lng);
      expect(Math.abs(s.distance_m - expected)).toBeLessThan(expected * 0.01 + 2);
    }
  });

  test('limit caps the list but totals still count everything', async () => {
    const { data } = await mapsService.emergencyServicesInViewport(PUNE, 'all', 3);
    expect(data.count).toBe(3);
    expect(data.totals).toEqual({ police: police.length, hospital: hospitals.length });
  });

  test('the second identical request comes from the cache', async () => {
    const box = { north: 18.5512, south: 18.5011, east: 73.8813, west: 73.8214 };
    await clear(box, 'all', 7);
    const first  = await mapsService.emergencyServicesInViewport(box, 'all', 7);
    const second = await mapsService.emergencyServicesInViewport(box, 'all', 7);
    expect([first.cache, second.cache]).toEqual(['MISS', 'HIT']);
    expect(second.data).toEqual(first.data);
    await clear(box, 'all', 7);
  });

  test('a viewport larger than Pune is cut to Pune; one outside it is refused', async () => {
    const { data } = await mapsService.emergencyServicesInViewport({ north: 19, south: 18, east: 74.5, west: 73 }, 'police', 100);
    expect(data.bounds).toEqual(PUNE);
    expect(data.count).toBe(police.length);
    await expect(mapsService.emergencyServicesInViewport({ north: 19.2, south: 19, east: 73, west: 72.8 }, 'all', 50))
      .rejects.toMatchObject({ code: 'OUT_OF_BOUNDS' });
  });

  test('radius mode still works', async () => {
    const r = await mapsService.emergencyServices(18.5308, 73.8475, 3000, 'police', 10);
    expect(r).toMatchObject({ radius_m: 3000, type: 'police', count: r.services.length });
    expect(r.count).toBeGreaterThan(0);
    expect(r.services.every((s) => s.kind === 'police' && s.distance_m <= 3000)).toBe(true);
  });
});
