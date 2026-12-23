import { haversineM } from '@/lib/geo';
import {
  decodePolyline,
  nearestIndex,
  offsetMidpoint,
  pathLengthM,
  samplePath,
  simplifyPath,
  type LatLng,
} from '@/lib/polyline';

describe('decodePolyline', () => {
  it('decodes the reference example from Google’s polyline algorithm docs (precision 5)', () => {
    expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@')).toEqual([
      [38.5, -120.2],
      [40.7, -120.95],
      [43.252, -126.453],
    ]);
  });

  it('honours precision 6 (Valhalla)', () => {
    // Same deltas, scaled by 1e6 instead of 1e5 → coordinates 10× smaller.
    const p = decodePolyline('_p~iF~ps|U', 6);
    expect(p[0][0]).toBeCloseTo(3.85, 6);
    expect(p[0][1]).toBeCloseTo(-12.02, 6);
  });

  it('returns [] for an empty string and throws on a truncated one', () => {
    expect(decodePolyline('')).toEqual([]);
    expect(() => decodePolyline('_p~iF~ps|')).toThrow('Malformed polyline');
  });
});

// A straight ~2.2 km north–south line in Pune, with a vertex every ~111 m.
const line: LatLng[] = Array.from({ length: 21 }, (_, i) => [18.5 + i * 0.001, 73.85]);

describe('pathLengthM / samplePath', () => {
  it('measures a path', () => {
    expect(pathLengthM(line)).toBeCloseTo(haversineM(18.5, 73.85, 18.52, 73.85), 3);
  });

  it('samples about every 250 m including both ends', () => {
    const s = samplePath(line, 250, 40);
    const total = pathLengthM(line);
    expect(s[0]).toMatchObject({ lat: 18.5, lng: 73.85, atM: 0 });
    expect(s[s.length - 1].atM).toBeCloseTo(total, 6);
    expect(s.length).toBe(Math.ceil(total / 250) + 1);
    for (let i = 1; i < s.length; i++) {
      const gap = haversineM(s[i - 1].lat, s[i - 1].lng, s[i].lat, s[i].lng);
      expect(gap).toBeLessThanOrEqual(250.5);
      expect(gap).toBeGreaterThan(200);
    }
  });

  it('widens the spacing to respect maxSamples on long routes', () => {
    const long: LatLng[] = [[18.45, 73.85], [18.62, 73.85]]; // ~18.9 km
    const s = samplePath(long, 250, 40);
    expect(s.length).toBe(40);
    const gaps = s.slice(1).map((p, i) => p.atM - s[i].atM);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(1);
  });

  it('handles degenerate paths', () => {
    expect(samplePath([])).toEqual([]);
    expect(samplePath([[18.5, 73.85]])).toEqual([{ lat: 18.5, lng: 73.85, atM: 0 }]);
  });
});

describe('simplifyPath', () => {
  it('drops collinear points but keeps the ends', () => {
    expect(simplifyPath(line, 5)).toEqual([line[0], line[line.length - 1]]);
  });

  it('keeps a real corner', () => {
    const corner: LatLng[] = [[18.5, 73.85], [18.505, 73.85], [18.51, 73.85], [18.51, 73.855], [18.51, 73.86]];
    expect(simplifyPath(corner, 5)).toEqual([[18.5, 73.85], [18.51, 73.85], [18.51, 73.86]]);
  });

  it('caps the number of points', () => {
    const zigzag: LatLng[] = Array.from({ length: 500 }, (_, i) => [18.5 + i * 0.0005, 73.85 + (i % 2) * 0.001]);
    const out = simplifyPath(zigzag, 1, 100);
    expect(out.length).toBe(100);
    expect(out[0]).toEqual(zigzag[0]);
    expect(out[out.length - 1]).toEqual(zigzag[zigzag.length - 1]);
  });
});

describe('nearestIndex / offsetMidpoint', () => {
  it('finds the nearest vertex', () => {
    expect(nearestIndex(line, 18.5071, 73.8501)).toBe(7);
  });

  it('offsets perpendicular to the origin→destination line', () => {
    const a = { lat: 18.5, lng: 73.85 };
    const b = { lat: 18.52, lng: 73.85 }; // due north
    const left = offsetMidpoint(a, b, 400);
    expect(left.lat).toBeCloseTo(18.51, 6);
    expect(left.lng).toBeLessThan(73.85); // left of north = west
    expect(haversineM(18.51, 73.85, left.lat, left.lng)).toBeCloseTo(400, 0);
    expect(offsetMidpoint(a, b, -400).lng).toBeGreaterThan(73.85);
  });
});
