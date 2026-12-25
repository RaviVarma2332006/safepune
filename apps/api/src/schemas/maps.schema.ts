/**
 * SafePune — Zod schemas for /api/v1/scores and /api/v1/maps query strings
 * =========================================================================
 * Query-string values arrive as strings: numbers are coerced, and an empty
 * string is treated as "not given". Field names are the wire (snake_case)
 * names. Pune bounds are checked in the services (lib/geo.ts) so a far-away
 * point gets 400 OUT_OF_BOUNDS rather than a generic validation error.
 */

import { z } from 'zod';

/** '' / undefined → undefined, else z.coerce.number() with the given checks. */
const num = (schema: z.ZodNumber) =>
  z.preprocess((v) => (v === '' || v === undefined || v === null ? undefined : v), z.coerce.number().pipe(schema));

const optionalNum = (schema: z.ZodNumber) => num(schema).optional();

const lat  = z.number().finite().min(-90).max(90);
const lng  = z.number().finite().min(-180).max(180);
const hour = optionalNum(z.number().int().min(0).max(23));
const uuid = z.preprocess((v) => (v === '' ? undefined : v), z.string().uuid().optional());

/** Either lat+lng or location_id — exactly one form. */
function pointOrLocation<T extends z.ZodRawShape>(extra: T) {
  return z
    .object({ lat: optionalNum(lat), lng: optionalNum(lng), location_id: uuid, ...extra })
    .superRefine((q, ctx) => {
      const hasPoint = q.lat !== undefined || q.lng !== undefined;
      if (hasPoint && q.location_id !== undefined) {
        ctx.addIssue({ code: 'custom', path: ['location_id'], message: 'Give either lat/lng or location_id, not both' });
      } else if (!hasPoint && q.location_id === undefined) {
        ctx.addIssue({ code: 'custom', path: ['lat'], message: 'lat and lng (or location_id) are required' });
      } else if (hasPoint && (q.lat === undefined || q.lng === undefined)) {
        ctx.addIssue({ code: 'custom', path: [q.lat === undefined ? 'lat' : 'lng'], message: 'lat and lng must be given together' });
      }
    });
}

export const ScoreQuerySchema = pointOrLocation({ hour });
export type ScoreQuery = z.infer<typeof ScoreQuerySchema>;

const boundsShape = {
  north: num(lat),
  south: num(lat),
  east:  num(lng),
  west:  num(lng),
};

function checkBoxOrder(q: { north: number; south: number; east: number; west: number }, ctx: z.RefinementCtx) {
  if (q.north <= q.south) ctx.addIssue({ code: 'custom', path: ['north'], message: 'north must be greater than south' });
  if (q.east  <= q.west)  ctx.addIssue({ code: 'custom', path: ['east'],  message: 'east must be greater than west' });
}

export const ViewportQuerySchema = z.object({ ...boundsShape, hour }).superRefine(checkBoxOrder);
export type ViewportQuery = z.infer<typeof ViewportQuerySchema>;

export const EMERGENCY_TYPES = ['all', 'police', 'hospital'] as const;

/**
 * Two forms, never mixed:
 *   radius:   lat, lng [, radius_m = 3000, limit = 10 (max 25)]
 *   viewport: north, south, east, west [, limit = 50 (max 100)]
 */
export const EmergencyQuerySchema = z
  .object({
    lat:      optionalNum(lat),
    lng:      optionalNum(lng),
    radius_m: optionalNum(z.number().int().min(100).max(10_000)),
    north:    optionalNum(lat),
    south:    optionalNum(lat),
    east:     optionalNum(lng),
    west:     optionalNum(lng),
    type:     z.preprocess((v) => (v === '' ? undefined : v), z.enum(EMERGENCY_TYPES).default('all')),
    limit:    optionalNum(z.number().int().min(1).max(100)),
  })
  .transform((q, ctx) => {
    const { lat: pLat, lng: pLng, north, south, east, west, type } = q;
    const issue = (path: string, message: string) => {
      ctx.addIssue({ code: 'custom', path: [path], message });
      return z.NEVER;
    };

    if ([north, south, east, west].some((v) => v !== undefined)) {
      if (pLat !== undefined || pLng !== undefined || q.radius_m !== undefined) {
        return issue('north', 'Give either lat/lng/radius_m or north/south/east/west, not both');
      }
      if (north === undefined || south === undefined || east === undefined || west === undefined) {
        return issue('north', 'north, south, east and west must be given together');
      }
      const bounds = { north, south, east, west };
      checkBoxOrder(bounds, ctx);
      return { mode: 'viewport' as const, bounds, type, limit: q.limit ?? 50 };
    }

    if (pLat === undefined) return issue('lat', 'lat and lng (or north, south, east, west) are required');
    if (pLng === undefined) return issue('lng', 'lat and lng must be given together');
    if (q.limit !== undefined && q.limit > 25) return issue('limit', 'limit must be at most 25 with lat/lng');
    return { mode: 'radius' as const, lat: pLat, lng: pLng, radius_m: q.radius_m ?? 3000, type, limit: q.limit ?? 10 };
  });
export type EmergencyQuery = z.infer<typeof EmergencyQuerySchema>;

export const HEATMAP_TYPES = ['all', 'harassment', 'assault', 'theft', 'stalking'] as const;
export type HeatmapType = (typeof HEATMAP_TYPES)[number];

export const HeatmapQuerySchema = z
  .object({
    type:   z.preprocess((v) => (v === '' ? undefined : v), z.enum(HEATMAP_TYPES).default('all')),
    months: num(z.number().int().min(1).max(24)).default(6),
    north:  optionalNum(lat),
    south:  optionalNum(lat),
    east:   optionalNum(lng),
    west:   optionalNum(lng),
  })
  .superRefine((q, ctx) => {
    const given = [q.north, q.south, q.east, q.west].filter((v) => v !== undefined).length;
    if (given !== 0 && given !== 4) {
      ctx.addIssue({ code: 'custom', path: ['north'], message: 'Give all of north, south, east, west or none' });
    } else if (given === 4) {
      checkBoxOrder(q as { north: number; south: number; east: number; west: number }, ctx);
    }
  });
export type HeatmapQuery = z.infer<typeof HeatmapQuerySchema>;

export const AlternativesQuerySchema = pointOrLocation({
  hour,
  radius_km: num(z.number().min(0.5).max(5)).default(2),
  min_score: num(z.number().min(0).max(100)).default(61),
  limit:     num(z.number().int().min(1).max(10)).default(5),
});
export type AlternativesQuery = z.infer<typeof AlternativesQuerySchema>;

export const SearchQuerySchema = z
  .object({
    q:     z.preprocess(
      (v) => (typeof v === 'string' ? v.trim() : v),
      z.string({ required_error: 'q is required' })
        .min(2, 'q must be at least 2 characters')
        .max(100, 'q must be at most 100 characters'),
    ),
    limit: num(z.number().int().min(1).max(15)).default(8),
    lat:   optionalNum(lat),
    lng:   optionalNum(lng),
  })
  .superRefine((q, ctx) => {
    if ((q.lat === undefined) !== (q.lng === undefined)) {
      ctx.addIssue({ code: 'custom', path: [q.lat === undefined ? 'lat' : 'lng'], message: 'lat and lng must be given together' });
    }
  });
export type SearchQuery = z.infer<typeof SearchQuerySchema>;

export const ReverseQuerySchema = z.object({
  lat: num(lat),
  lng: num(lng),
});
export type ReverseQuery = z.infer<typeof ReverseQuerySchema>;
