/**
 * SafePune — geography helpers (pure; no DB)
 */

import { badRequest } from '@/lib/errors';

/** Pune city bounding box — the same box pune_bounds_check() enforces in SQL. */
export const PUNE_BOUNDS = Object.freeze({
  minLat: 18.43, maxLat: 18.63,
  minLng: 73.73, maxLng: 73.99,
});

export interface Bounds {
  north: number;
  south: number;
  east:  number;
  west:  number;
}

export function isInPune(lat: number, lng: number): boolean {
  return lat >= PUNE_BOUNDS.minLat && lat <= PUNE_BOUNDS.maxLat
      && lng >= PUNE_BOUNDS.minLng && lng <= PUNE_BOUNDS.maxLng;
}

/** Throws 400 OUT_OF_BOUNDS unless the point is inside the Pune box. */
export function assertInPune(lat: number, lng: number): void {
  if (!isInPune(lat, lng)) {
    throw badRequest(
      'OUT_OF_BOUNDS',
      `Coordinates (${lat}, ${lng}) are outside Pune (lat ${PUNE_BOUNDS.minLat}–${PUNE_BOUNDS.maxLat}, lng ${PUNE_BOUNDS.minLng}–${PUNE_BOUNDS.maxLng})`,
    );
  }
}

/**
 * Intersect a viewport with the Pune box. Throws 400 OUT_OF_BOUNDS when they
 * don't overlap at all, so every coordinate we work with is inside Pune.
 */
export function clampBoundsToPune(b: Bounds): Bounds {
  const clamped = {
    north: Math.min(b.north, PUNE_BOUNDS.maxLat),
    south: Math.max(b.south, PUNE_BOUNDS.minLat),
    east:  Math.min(b.east,  PUNE_BOUNDS.maxLng),
    west:  Math.max(b.west,  PUNE_BOUNDS.minLng),
  };
  if (clamped.north <= clamped.south || clamped.east <= clamped.west) {
    throw badRequest('OUT_OF_BOUNDS', 'The requested area does not overlap Pune');
  }
  return clamped;
}

export function roundTo(value: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}

/** Current hour (0–23) in Asia/Kolkata, independent of the server's TZ. */
export function currentIstHour(now: Date = new Date()): number {
  const hour = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23',
  }).format(now);
  return Number(hour);
}

/** score_time_window enum value for an hour (matches safetyScore getTimeWindowLabel). */
export type TimeWindow = 'morning' | 'afternoon' | 'evening' | 'night';

export function timeWindowForHour(hour: number): TimeWindow {
  if (hour >= 6  && hour <= 11) return 'morning';
  if (hour >= 12 && hour <= 16) return 'afternoon';
  if (hour >= 17 && hour <= 20) return 'evening';
  return 'night';
}

/** Great-circle distance in metres. */
export function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
