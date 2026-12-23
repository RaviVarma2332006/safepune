/**
 * SafePune — polyline helpers (pure; no I/O)
 * ===========================================
 *   decodePolyline   Google/Valhalla encoded polyline → [lat, lng][]
 *                    (precision 5 = Google, 6 = Valhalla)
 *   pathLengthM      total length in metres
 *   samplePath       points about every `spacingM` along the path, at most
 *                    `maxSamples` (spacing widens for long routes)
 *   simplifyPath     Douglas–Peucker in metres, then a hard point cap
 *   nearestIndex     index of the path vertex closest to a point
 *   offsetMidpoint   point `offsetM` metres perpendicular to the straight
 *                    origin→destination line at its middle (route variants)
 */

import { haversineM } from '@/lib/geo';

export type LatLng = [number, number];

export function decodePolyline(encoded: string, precision = 5): LatLng[] {
  const factor = 10 ** precision;
  const points: LatLng[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    for (const which of [0, 1] as const) {
      let result = 0;
      let shift = 0;
      let byte: number;
      do {
        if (index >= encoded.length) throw new Error('Malformed polyline');
        byte = encoded.charCodeAt(index++) - 63;
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += delta;
      else lng += delta;
    }
    points.push([lat / factor, lng / factor]);
  }
  return points;
}

export function pathLengthM(path: readonly LatLng[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i++) total += haversineM(path[i - 1][0], path[i - 1][1], path[i][0], path[i][1]);
  return total;
}

export interface PathSample {
  lat: number;
  lng: number;
  /** Distance from the start, metres. */
  atM: number;
}

/**
 * Points every `spacingM` metres along the path (interpolated), always
 * including the start and end. If that would exceed `maxSamples`, the
 * spacing is widened so the samples still cover the whole path evenly.
 */
export function samplePath(path: readonly LatLng[], spacingM = 250, maxSamples = 40): PathSample[] {
  if (path.length === 0) return [];
  if (maxSamples < 2) throw new Error('maxSamples must be ≥ 2');
  const total = pathLengthM(path);
  if (path.length === 1 || total === 0) return [{ lat: path[0][0], lng: path[0][1], atM: 0 }];

  const intervals = Math.max(1, Math.min(maxSamples - 1, Math.ceil(total / spacingM)));
  const step = total / intervals;

  const samples: PathSample[] = [{ lat: path[0][0], lng: path[0][1], atM: 0 }];
  let target = step;
  let walked = 0;
  for (let i = 1; i < path.length && samples.length < intervals; i++) {
    const [aLat, aLng] = path[i - 1];
    const [bLat, bLng] = path[i];
    const seg = haversineM(aLat, aLng, bLat, bLng);
    while (seg > 0 && walked + seg >= target && samples.length < intervals) {
      const t = (target - walked) / seg;
      samples.push({ lat: aLat + (bLat - aLat) * t, lng: aLng + (bLng - aLng) * t, atM: target });
      target += step;
    }
    walked += seg;
  }
  const last = path[path.length - 1];
  samples.push({ lat: last[0], lng: last[1], atM: total });
  return samples;
}

/** Perpendicular distance (m) from p to segment a–b, on a local flat projection. */
function perpendicularM(p: LatLng, a: LatLng, b: LatLng): number {
  const mPerDegLat = 111_320;
  const mPerDegLng = 111_320 * Math.cos((a[0] * Math.PI) / 180);
  const ax = a[1] * mPerDegLng, ay = a[0] * mPerDegLat;
  const bx = b[1] * mPerDegLng, by = b[0] * mPerDegLat;
  const px = p[1] * mPerDegLng, py = p[0] * mPerDegLat;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Douglas–Peucker with tolerance `toleranceM`, then uniform thinning to `maxPoints`. Keeps both ends. */
export function simplifyPath(path: readonly LatLng[], toleranceM = 5, maxPoints = 200): LatLng[] {
  if (path.length <= 2) return path.slice();
  const keep = new Uint8Array(path.length);
  keep[0] = 1;
  keep[path.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, path.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let maxD = 0;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = perpendicularM(path[i], path[s], path[e]);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (idx !== -1 && maxD > toleranceM) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  let out = path.filter((_, i) => keep[i] === 1);
  if (out.length > maxPoints) {
    const stride = (out.length - 1) / (maxPoints - 1);
    out = Array.from({ length: maxPoints }, (_, i) => out[Math.round(i * stride)]);
  }
  return out;
}

export function nearestIndex(path: readonly LatLng[], lat: number, lng: number): number {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < path.length; i++) {
    const d = (path[i][0] - lat) ** 2 + ((path[i][1] - lng) * Math.cos((lat * Math.PI) / 180)) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

/** Midpoint of a→b shifted `offsetM` metres to the left (positive) or right (negative) of the a→b direction. */
export function offsetMidpoint(a: { lat: number; lng: number }, b: { lat: number; lng: number }, offsetM: number): { lat: number; lng: number } {
  const midLat = (a.lat + b.lat) / 2;
  const midLng = (a.lng + b.lng) / 2;
  const mPerDegLat = 111_320;
  const mPerDegLng = 111_320 * Math.cos((midLat * Math.PI) / 180);
  const dx = (b.lng - a.lng) * mPerDegLng;
  const dy = (b.lat - a.lat) * mPerDegLat;
  const len = Math.hypot(dx, dy);
  if (len === 0) return { lat: midLat, lng: midLng };
  // Left normal of (dx, dy) is (-dy, dx).
  return {
    lat: midLat + ((dx / len) * offsetM) / mPerDegLat,
    lng: midLng + ((-dy / len) * offsetM) / mPerDegLng,
  };
}
