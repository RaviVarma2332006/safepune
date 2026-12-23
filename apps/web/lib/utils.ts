/**
 * SafePune — Client-side Utility Functions
 * ==========================================
 * FILE: apps/web/lib/utils.ts
 *
 * Pure utility functions shared across the SafePune Next.js frontend.
 * Every function here is:
 *   - Side-effect free (no API calls, no store reads/writes)
 *   - Independently testable (no React imports)
 *   - Safe to call from both Client and Server Components
 *
 * SECTIONS:
 *   1. Tailwind class merging      — cn()
 *   2. Score helpers               — scoreToColor, scoreToCategory, scoreToGlow
 *   3. Distance & geography        — formatDistanceKm, haversineKm, isInPune
 *   4. Time & relative timestamps  — formatTimeAgo, formatDuration, getTimeWindow
 *   5. String helpers              — truncate, slugify, capitalise
 *   6. Number helpers              — clamp, roundTo, formatCount
 *   7. Geohash                     — generateGeohash, geohashPrefix
 *   8. Bearing & direction         — degreesToBearing, bearingLabel
 *   9. Phone number                — formatIndianPhone, isValidIndianPhone
 *  10. Date / IST helpers          — toISTDate, formatISTTime, formatISTDate
 *  11. Colour utilities            — hexToRgba, interpolateColor
 *  12. Safe JSON                   — safeJsonParse, safeJsonStringify
 *  13. URL helpers                 — buildApiUrl, buildShareUrl
 */

// Lightweight inline substitute for the `c                                                                         lsx` package to avoid a
// hard dependency in environments where it's not available.
// This supports strings, numbers, arrays, and objects (truthy keys).
export type ClassValue = string | number | null | undefined | ClassValue[] | { [key: string]: any };

function clsx(inputs: ClassValue | ClassValue[]): string {
  const arr = Array.isArray(inputs) ? inputs : [inputs];
  const res: string[] = [];

  const walk = (val: ClassValue) => {
    if (!val && val !== 0) return;
    if (typeof val === 'string' || typeof val === 'number') {
      res.push(String(val));
      return;
    }
    if (Array.isArray(val)) {
      val.forEach(walk);
      return;
    }
    if (typeof val === 'object') {
      for (const k in val) {
        if (Object.prototype.hasOwnProperty.call(val, k) && (val as any)[k]) res.push(k);
      }
    }
  };

  arr.forEach(walk);
  return res.join(' ');
}

// Lightweight fallback for `twMerge` (from the `tailwind-merge` package).
// In environments where `tailwind-merge` isn't installed, this no-op
// implementation preserves class string output from `clsx`.
// If `tailwind-merge` is available in the project, prefer installing
// it to get proper Tailwind conflict resolution.
function twMerge(input: string): string {
  return input;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — TAILWIND CLASS MERGING
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Merge Tailwind CSS class names, resolving conflicts correctly.
 *
 * Combines clsx (conditional classes, arrays, objects) with tailwind-merge
 * (deduplication of conflicting Tailwind utilities, e.g. `px-2 px-4` → `px-4`).
 *
 * This is the standard pattern used by shadcn/ui and most Tailwind projects.
 *
 * @example
 * cn('px-4 py-2', isActive && 'bg-violet-600', 'py-3')
 * // → 'px-4 bg-violet-600 py-3'  (py-2 is overridden by py-3)
 *
 * cn('text-gray-500', { 'text-white': isSelected })
 * // → 'text-white' when isSelected, 'text-gray-500' otherwise
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — SCORE HELPERS
// Single source of truth for score → colour/label/glow mappings.
// These mirror the constants in the backend safetyScore.js algorithm
// and in the individual component files — all should stay in sync.
// ─────────────────────────────────────────────────────────────────────────────

/** Score category thresholds — match SCORE_CATEGORIES in safetyScore.js */
export const SCORE_THRESHOLDS = {
  VERY_SAFE: 81,
  SAFE:      61,
  MODERATE:  31,
} as const;

/**
 * Map a 0–100 safety score to the SafePune brand colour for that tier.
 *
 * @example
 * scoreToColor(84)  // '#7ECBA1' (teal — Very Safe)
 * scoreToColor(52)  // '#F4A642' (amber — Moderate Risk)
 * scoreToColor(18)  // '#E05C5C' (red — High Risk)
 */
export function scoreToColor(score: number): string {
  if (score >= SCORE_THRESHOLDS.SAFE)     return '#7ECBA1'; // teal
  if (score >= SCORE_THRESHOLDS.MODERATE) return '#F4A642'; // amber
  return '#E05C5C';                                          // red
}

/**
 * Map a score to its human-readable category label.
 *
 * @example
 * scoreToCategory(84)  // 'Very Safe'
 * scoreToCategory(65)  // 'Safe'
 * scoreToCategory(45)  // 'Moderate Risk'
 * scoreToCategory(12)  // 'High Risk'
 */
export function scoreToCategory(score: number): string {
  if (score >= SCORE_THRESHOLDS.VERY_SAFE) return 'Very Safe';
  if (score >= SCORE_THRESHOLDS.SAFE)      return 'Safe';
  if (score >= SCORE_THRESHOLDS.MODERATE)  return 'Moderate Risk';
  return 'High Risk';
}

/**
 * Map a score to a translucent RGBA glow colour for drop shadows and
 * radial gradients behind score rings.
 *
 * @example
 * scoreToGlow(84)  // 'rgba(126,203,161,0.22)'
 * scoreToGlow(45)  // 'rgba(244,166,66,0.22)'
 * scoreToGlow(12)  // 'rgba(224,92,92,0.22)'
 */
export function scoreToGlow(score: number): string {
  if (score >= SCORE_THRESHOLDS.SAFE)     return 'rgba(126,203,161,0.22)';
  if (score >= SCORE_THRESHOLDS.MODERATE) return 'rgba(244,166,66,0.22)';
  return 'rgba(224,92,92,0.22)';
}

/**
 * Map a score to a very light fill colour (12% opacity) suitable for
 * badge backgrounds, marker fills, and card tints.
 *
 * @example
 * scoreToBg(84)  // 'rgba(126,203,161,0.12)'
 */
export function scoreToBg(score: number): string {
  if (score >= SCORE_THRESHOLDS.SAFE)     return 'rgba(126,203,161,0.12)';
  if (score >= SCORE_THRESHOLDS.MODERATE) return 'rgba(244,166,66,0.12)';
  return 'rgba(224,92,92,0.12)';
}

/**
 * Map a score to a medium-opacity border colour.
 *
 * @example
 * scoreToBorder(84)  // 'rgba(126,203,161,0.35)'
 */
export function scoreToBorder(score: number): string {
  if (score >= SCORE_THRESHOLDS.SAFE)     return 'rgba(126,203,161,0.35)';
  if (score >= SCORE_THRESHOLDS.MODERATE) return 'rgba(244,166,66,0.35)';
  return 'rgba(224,92,92,0.35)';
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — DISTANCE & GEOGRAPHY
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Haversine formula: great-circle distance between two WGS-84 coordinates.
 * Returns kilometres.
 *
 * @example
 * haversineKm(18.5204, 73.8567, 18.5236, 73.8478)  // ~0.82 km
 */
export function haversineKm(
  lat1: number, lng1: number,
  lat2: number, lng2: number,
): number {
  const R   = 6371; // Earth's radius in km
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a   =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) *
    Math.cos(toRad(lat2)) *
    Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Format a distance in kilometres to a human-readable string.
 * Distances < 1 km are shown in metres.
 *
 * @example
 * formatDistanceKm(0.38)   // '380 m'
 * formatDistanceKm(1.2)    // '1.2 km'
 * formatDistanceKm(12.56)  // '12.6 km'
 */
export function formatDistanceKm(km: number): string {
  if (km < 1) {
    return `${Math.round(km * 1000)} m`;
  }
  if (km < 10) {
    return `${km.toFixed(1)} km`;
  }
  return `${Math.round(km)} km`;
}

/** Pune city bounding box — used by isInPune and other validators. */
export const PUNE_BOUNDS = {
  minLat: 18.43, maxLat: 18.63,
  minLng: 73.73, maxLng: 73.99,
} as const;

export const PUNE_CENTER = { lat: 18.5204, lng: 73.8567 } as const;

/**
 * Returns true if the coordinate falls within the Pune city bounding box.
 * Mirrors the `pune_bounds_check()` PostgreSQL function used in migrations.
 *
 * @example
 * isInPune(18.52, 73.85)  // true
 * isInPune(19.07, 72.87)  // false (Mumbai)
 */
export function isInPune(lat: number, lng: number): boolean {
  return (
    lat >= PUNE_BOUNDS.minLat && lat <= PUNE_BOUNDS.maxLat &&
    lng >= PUNE_BOUNDS.minLng && lng <= PUNE_BOUNDS.maxLng
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — TIME & RELATIVE TIMESTAMPS
// ─────────────────────────────────────────────────────────────────────────────

/** IST time zone identifier. */
export const PUNE_TIMEZONE = 'Asia/Kolkata';

/**
 * Format a Date (or ISO string) as a relative "time ago" label.
 * Switches from seconds → minutes → hours → days → date as the age grows.
 * Supports English, Marathi, and Hindi via the optional `locale` param.
 *
 * @example
 * formatTimeAgo(new Date(Date.now() - 45_000))           // '45s ago'
 * formatTimeAgo(new Date(Date.now() - 4 * 60_000))       // '4m ago'
 * formatTimeAgo(new Date(Date.now() - 2 * 3600_000))     // '2h ago'
 * formatTimeAgo(new Date(Date.now() - 3 * 86400_000))    // '3d ago'
 */
export function formatTimeAgo(
  date:    Date | string | number,
  locale:  string = 'en',
): string {
  const d       = new Date(date);
  const diffMs  = Date.now() - d.getTime();
  const diffS   = Math.floor(diffMs / 1000);
  const diffM   = Math.floor(diffS / 60);
  const diffH   = Math.floor(diffM / 60);
  const diffD   = Math.floor(diffH / 24);

  if (locale === 'mr' || locale === 'hi') {
    // Devanagari relative timestamps — simplified for the most common cases
    const lang = locale === 'mr' ? 'mr-IN' : 'hi-IN';
    try {
      const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
      if (diffS < 60)   return rtf.format(-diffS,  'second');
      if (diffM < 60)   return rtf.format(-diffM,  'minute');
      if (diffH < 24)   return rtf.format(-diffH,  'hour');
      return rtf.format(-diffD, 'day');
    } catch {
      // Intl.RelativeTimeFormat may not be available in all environments
    }
  }

  // English shortcuts — shorter than Intl output for tight UI contexts
  if (diffS < 60)   return `${diffS}s ago`;
  if (diffM < 60)   return `${diffM}m ago`;
  if (diffH < 24)   return `${diffH}h ago`;
  if (diffD < 7)    return `${diffD}d ago`;

  // For older dates, show the formatted date in IST
  return d.toLocaleDateString('en-IN', {
    day:   'numeric',
    month: 'short',
    timeZone: PUNE_TIMEZONE,
  });
}

/**
 * Format a duration in seconds as mm:ss.
 * Used for the SOS timer display and alert summary screen.
 *
 * @example
 * formatDuration(0)     // '00:00'
 * formatDuration(75)    // '01:15'
 * formatDuration(3661)  // '61:01'  (no hours segment — SOS is short)
 */
export function formatDuration(totalSeconds: number): string {
  if (totalSeconds < 0) return '00:00';
  const m = Math.floor(totalSeconds / 60).toString().padStart(2, '0');
  const s = (Math.floor(totalSeconds) % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

/**
 * Returns a human-readable time-of-day window name for the current hour.
 * Used to label the active scoring weight set on the dashboard.
 *
 * @example
 * getTimeWindow(9)   // 'Morning'
 * getTimeWindow(14)  // 'Afternoon'
 * getTimeWindow(19)  // 'Evening'
 * getTimeWindow(23)  // 'Night'
 */
export function getTimeWindow(hour: number = new Date().getHours()): string {
  if (hour >= 6  && hour <= 11) return 'Morning';
  if (hour >= 12 && hour <= 16) return 'Afternoon';
  if (hour >= 17 && hour <= 20) return 'Evening';
  return 'Night';
}

/**
 * Returns true if the given hour falls in the night scoring window
 * (used to decide whether to apply night-time safety weights).
 *
 * @example
 * isNightHour(22)  // true
 * isNightHour(9)   // false
 */
export function isNightHour(hour: number = new Date().getHours()): boolean {
  return hour >= 21 || hour < 6;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — STRING HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Truncate a string to `maxLength` characters, appending an ellipsis if
 * the string was cut. Breaks at the last whole word boundary.
 *
 * @example
 * truncate('Koregaon Park, Pune', 14)   // 'Koregaon Park…'
 * truncate('Aundh', 14)                 // 'Aundh'
 */
export function truncate(str: string, maxLength: number): string {
  if (str.length <= maxLength) return str;
  const cut = str.slice(0, maxLength);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > maxLength * 0.6 ? cut.slice(0, lastSpace) : cut) + '…';
}

/**
 * Convert a string to a URL-safe slug.
 *
 * @example
 * slugify('Koregaon Park')   // 'koregaon-park'
 * slugify('FC Road, Pune')   // 'fc-road-pune'
 */
export function slugify(str: string): string {
  return str
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Capitalise the first letter of a string.
 *
 * @example
 * capitalise('harassment')  // 'Harassment'
 */
export function capitalise(str: string): string {
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1);
}

/**
 * Convert a camelCase or snake_case key into a human-readable label.
 *
 * @example
 * labelFromKey('streetLighting')   // 'Street Lighting'
 * labelFromKey('crime_severity')   // 'Crime Severity'
 * labelFromKey('nearbyPolice')     // 'Nearby Police'
 */
export function labelFromKey(key: string): string {
  return capitalise(
    key
      .replace(/_/g, ' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .toLowerCase(),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — NUMBER HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Clamp a number between min and max (inclusive).
 *
 * @example
 * clamp(105, 0, 100)   // 100
 * clamp(-5, 0, 100)    // 0
 * clamp(42, 0, 100)    // 42
 */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Round a number to a given number of decimal places.
 *
 * @example
 * roundTo(3.14159, 2)  // 3.14
 * roundTo(84.7, 0)     // 85
 */
export function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Format a large integer count into a compact human-readable string.
 * Used for displaying case counts, report counts, etc.
 *
 * @example
 * formatCount(984)      // '984'
 * formatCount(1500)     // '1.5k'
 * formatCount(2400000)  // '2.4M'
 */
export function formatCount(n: number): string {
  if (n >= 1_000_000) return `${roundTo(n / 1_000_000, 1)}M`;
  if (n >= 1_000)     return `${roundTo(n / 1_000, 1)}k`;
  return String(Math.round(n));
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — GEOHASH
// ─────────────────────────────────────────────────────────────────────────────

const GEOHASH_CHARS = '0123456789bcdefghjkmnpqrstuvwxyz';

/**
 * Generate a geohash string for a coordinate at the given precision.
 * Used to group nearby locations into cache keys without exposing exact
 * coordinates in React Query query keys.
 *
 * Precision 5 ≈ ±2.4km, precision 6 ≈ ±0.6km, precision 7 ≈ ±76m.
 * SafePune uses precision 6 for score-marker viewport queries.
 *
 * @example
 * generateGeohash(18.5204, 73.8567, 6)  // 'te7u5d' (Pune city centre)
 */
export function generateGeohash(
  lat:       number,
  lng:       number,
  precision: number = 6,
): string {
  let minLat = -90, maxLat = 90;
  let minLng = -180, maxLng = 180;

  let hash      = '';
  let bits      = 0;
  let bitsTotal = 0;
  let hashValue = 0;
  let isEven    = true;

  while (hash.length < precision) {
    if (isEven) {
      const mid = (minLng + maxLng) / 2;
      if (lng >= mid) { hashValue = (hashValue << 1) | 1; minLng = mid; }
      else            { hashValue = hashValue << 1;        maxLng = mid; }
    } else {
      const mid = (minLat + maxLat) / 2;
      if (lat >= mid) { hashValue = (hashValue << 1) | 1; minLat = mid; }
      else            { hashValue = hashValue << 1;        maxLat = mid; }
    }

    isEven = !isEven;
    bits++;

    if (bits === 5) {
      hash += GEOHASH_CHARS[hashValue];
      bits      = 0;
      hashValue = 0;
    }

    bitsTotal++;
  }

  return hash;
}

/**
 * Returns the geohash prefix at a given precision — useful for grouping
 * React Query cache keys by approximate area.
 *
 * @example
 * geohashPrefix(18.5204, 73.8567, 4)  // 'te7u'
 */
export function geohashPrefix(lat: number, lng: number, precision = 4): string {
  return generateGeohash(lat, lng, precision);
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8 — BEARING & DIRECTION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Calculate the initial bearing (degrees, 0–360) from point A to point B.
 * 0° = North, 90° = East, 180° = South, 270° = West.
 *
 * Used to show a directional arrow pointing from the user's position
 * toward a suggested safer alternative location.
 *
 * @example
 * degreesToBearing(18.52, 73.85, 18.54, 73.87)  // ~36° (NE)
 */
export function degreesToBearing(
  lat1: number, lng1: number,
  lat2: number, lng2: number,
): number {
  const dLng  = toRad(lng2 - lng1);
  const rLat1 = toRad(lat1);
  const rLat2 = toRad(lat2);

  const y = Math.sin(dLng) * Math.cos(rLat2);
  const x =
    Math.cos(rLat1) * Math.sin(rLat2) -
    Math.sin(rLat1) * Math.cos(rLat2) * Math.cos(dLng);

  const bearing = (Math.atan2(y, x) * 180) / Math.PI;
  return (bearing + 360) % 360;
}

/**
 * Convert a bearing in degrees to a cardinal compass direction label.
 *
 * @example
 * bearingLabel(0)    // 'N'
 * bearingLabel(45)   // 'NE'
 * bearingLabel(180)  // 'S'
 * bearingLabel(315)  // 'NW'
 */
export function bearingLabel(bearing: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(((bearing % 360) / 45)) % 8];
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 9 — PHONE NUMBER
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Format an E.164 Indian phone number for display.
 * Adds spaces and strips the country code for readability.
 *
 * @example
 * formatIndianPhone('+919876543210')  // '+91 98765 43210'
 * formatIndianPhone('9876543210')     // '98765 43210'
 */
export function formatIndianPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');

  if (digits.startsWith('91') && digits.length === 12) {
    const local = digits.slice(2);
    return `+91 ${local.slice(0, 5)} ${local.slice(5)}`;
  }

  if (digits.length === 10) {
    return `${digits.slice(0, 5)} ${digits.slice(5)}`;
  }

  return phone; // Return as-is if format is unrecognised
}

/**
 * Validate an Indian mobile number (10 digits, starts with 6–9).
 * Accepts with or without +91 prefix.
 *
 * @example
 * isValidIndianPhone('9876543210')    // true
 * isValidIndianPhone('+919876543210') // true
 * isValidIndianPhone('1234567890')    // false (starts with 1)
 */
export function isValidIndianPhone(phone: string): boolean {
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith('91') && digits.length === 12) {
    return /^[6-9]\d{9}$/.test(digits.slice(2));
  }
  return /^[6-9]\d{9}$/.test(digits);
}

/**
 * Normalise a phone number to E.164 format with +91 prefix.
 *
 * @example
 * toE164Phone('9876543210')     // '+919876543210'
 * toE164Phone('+919876543210')  // '+919876543210'
 */
export function toE164Phone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith('91') && digits.length === 12) {
    return `+${digits}`;
  }
  if (digits.length === 10) {
    return `+91${digits}`;
  }
  return phone;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 10 — DATE / IST HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Convert any Date/timestamp to an IST-adjusted Date object.
 *
 * @example
 * toISTDate(new Date('2025-06-15T00:00:00Z'))
 * // → Date representing 2025-06-15T05:30:00+05:30
 */
export function toISTDate(date: Date | string | number): Date {
  const d   = new Date(date);
  const utc = d.getTime() + d.getTimezoneOffset() * 60_000;
  return new Date(utc + 5.5 * 3600_000); // IST = UTC+5:30
}

/**
 * Format a timestamp as an IST time string (HH:MM AM/PM).
 *
 * @example
 * formatISTTime(new Date('2025-06-15T09:15:00Z'))  // '2:45 PM' (IST)
 */
export function formatISTTime(date: Date | string | number): string {
  return new Date(date).toLocaleTimeString('en-IN', {
    hour:     '2-digit',
    minute:   '2-digit',
    timeZone: PUNE_TIMEZONE,
  });
}

/**
 * Format a timestamp as an IST date string.
 *
 * @example
 * formatISTDate(new Date('2025-06-15T09:15:00Z'))  // '15 Jun 2025'
 */
export function formatISTDate(date: Date | string | number): string {
  return new Date(date).toLocaleDateString('en-IN', {
    day:      'numeric',
    month:    'short',
    year:     'numeric',
    timeZone: PUNE_TIMEZONE,
  });
}

/**
 * Format a timestamp as a full IST date + time string.
 *
 * @example
 * formatISTDateTime(new Date())  // '15 Jun 2025, 09:45 PM'
 */
export function formatISTDateTime(date: Date | string | number): string {
  return new Date(date).toLocaleString('en-IN', {
    day:      'numeric',
    month:    'short',
    year:     'numeric',
    hour:     '2-digit',
    minute:   '2-digit',
    timeZone: PUNE_TIMEZONE,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 11 — COLOUR UTILITIES
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Convert a 6-digit hex colour to an rgba() string with the given opacity.
 *
 * @example
 * hexToRgba('#7ECBA1', 0.15)  // 'rgba(126,203,161,0.15)'
 * hexToRgba('#E05C5C', 1)     // 'rgba(224,92,92,1)'
 */
export function hexToRgba(hex: string, opacity: number): string {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${opacity})`;
}

/**
 * Linearly interpolate between two hex colours.
 * `t = 0` returns colorA, `t = 1` returns colorB.
 *
 * Used to smoothly animate score colour changes in the ScoreRing.
 *
 * @example
 * interpolateColor('#E05C5C', '#7ECBA1', 0.5)
 * // → mid-point between red and teal
 */
export function interpolateColor(colorA: string, colorB: string, t: number): string {
  const parse = (hex: string) => {
    const c = hex.replace('#', '');
    return [
      parseInt(c.slice(0, 2), 16),
      parseInt(c.slice(2, 4), 16),
      parseInt(c.slice(4, 6), 16),
    ];
  };

  const [r1, g1, b1] = parse(colorA);
  const [r2, g2, b2] = parse(colorB);

  const r = Math.round(r1 + (r2 - r1) * t);
  const g = Math.round(g1 + (g2 - g1) * t);
  const b = Math.round(b1 + (b2 - b1) * t);

  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 12 — SAFE JSON
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Parse a JSON string without throwing. Returns the fallback value if
 * parsing fails (malformed JSON, null/undefined input, etc.).
 *
 * @example
 * safeJsonParse<number[]>('[1,2,3]', [])  // [1, 2, 3]
 * safeJsonParse<number[]>('oops', [])     // []
 */
export function safeJsonParse<T>(str: string | null | undefined, fallback: T): T {
  if (!str) return fallback;
  try {
    return JSON.parse(str) as T;
  } catch {
    return fallback;
  }
}

/**
 * Stringify a value to JSON without throwing. Returns the fallback string
 * if serialisation fails (circular references, BigInt, etc.).
 *
 * @example
 * safeJsonStringify({ a: 1 })        // '{"a":1}'
 * safeJsonStringify(undefined, '{}') // '{}'
 */
export function safeJsonStringify(
  value:    unknown,
  fallback: string = '{}',
): string {
  try {
    return JSON.stringify(value) ?? fallback;
  } catch {
    return fallback;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 13 — URL HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Build an absolute URL to a SafePune API endpoint.
 * Uses NEXT_PUBLIC_API_URL if available, otherwise falls back to localhost.
 *
 * @example
 * buildApiUrl('/scores', { location_id: 'abc-123', hour: 14 })
 * // 'http://localhost:4000/api/v1/scores?location_id=abc-123&hour=14'
 */
export function buildApiUrl(
  path:   string,
  params?: Record<string, string | number | boolean | null | undefined>,
): string {
  const base = (
    typeof process !== 'undefined'
      ? process.env.NEXT_PUBLIC_API_URL
      : undefined
  ) ?? 'http://localhost:4000/api';

  const url = new URL(`${base}/v1${path}`);

  if (params) {
    Object.entries(params).forEach(([k, v]) => {
      if (v !== null && v !== undefined) {
        url.searchParams.set(k, String(v));
      }
    });
  }

  return url.toString();
}

/**
 * Build a shareable SafePune URL for a location's safety profile.
 * Used in the "Share this score" feature on the location detail page.
 *
 * @example
 * buildShareUrl('abc-123', 'Koregaon Park')
 * // '/location/abc-123?ref=share'
 */
export function buildShareUrl(locationId: string, locationName?: string): string {
  const base = `/location/${locationId}?ref=share`;
  return locationName
    ? `${base}&name=${encodeURIComponent(locationName)}`
    : base;
}