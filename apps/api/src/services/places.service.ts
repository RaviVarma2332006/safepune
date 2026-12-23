/**
 * SafePune — Place search and reverse geocoding (server-side, no Google key)
 * ===========================================================================
 * Search:  seeded `locations` (source "safepune") first, then Photon; if
 *          Photon fails, Nominatim; if both fail, the seeded matches alone.
 *          Never a 5xx for an upstream failure.
 * Reverse: Photon → Nominatim → nearest seeded location → null.
 *
 * Cache (Redis): 24 h per normalised query / per point rounded to 4 dp.
 * Answers produced while every upstream was down are cached for 60 s only,
 * so an outage is not frozen in for a day.
 */

import { assertInPune, haversineM, isInPune, roundTo } from '@/lib/geo';
import { redis } from '@/lib/redis';
import { mapsLogger } from '@/lib/logger';
import { logUpstreamFailure, osmGeocoder, type OsmPlace } from '@/lib/osm-geocoder';
import { locationsRepository } from '@/repositories/locations.repo';
import type { CachedResult } from '@/services/scores.service';

const CACHE_TTL_S          = 24 * 60 * 60;
const DEGRADED_CACHE_TTL_S = 60;
const CACHE_VERSION        = 'v1';
const DEDUPE_RADIUS_M      = 1500;   // same name within this distance = same place
const REVERSE_DB_RADIUS_M  = 3000;
const UPSTREAM_MAX_RESULTS = 15;

export type PlaceSource = 'safepune' | 'photon' | 'nominatim';

export interface PlaceResult {
  place_id:       string;
  name:           string;
  secondary_text: string;
  lat:            number;
  lng:            number;
  source:         PlaceSource;
  /** Only for source "safepune": the seeded location (→ /location/:id). */
  location_id?:   string;
}

export interface SearchResponse {
  query:    string;
  count:    number;
  /** Which upstream answered: photon | nominatim | none (both failed). */
  provider: 'photon' | 'nominatim' | 'none';
  results:  PlaceResult[];
}

export interface ReverseResponse {
  lat:            number;
  lng:            number;
  name:           string | null;
  secondary_text: string | null;
  source:         PlaceSource | null;
}

/** lowercase, trimmed, single spaces. */
export function normaliseQuery(q: string): string {
  return q.trim().toLowerCase().replace(/\s+/g, ' ');
}

const sameName = (a: string, b: string) => normaliseQuery(a) === normaliseQuery(b);

function toResult(p: OsmPlace, source: 'photon' | 'nominatim'): PlaceResult {
  return {
    place_id: p.placeId, name: p.name, secondary_text: p.secondaryText,
    lat: roundTo(p.lat, 6), lng: roundTo(p.lng, 6), source,
  };
}

/** Drop upstream places that repeat a seeded match or an earlier upstream place. */
function dedupe(seeded: PlaceResult[], upstream: PlaceResult[]): PlaceResult[] {
  const kept: PlaceResult[] = [];
  const ids = new Set<string>();
  for (const u of upstream) {
    if (ids.has(u.place_id)) continue;
    const dup = [...seeded, ...kept].some(
      (k) => sameName(k.name, u.name) && haversineM(k.lat, k.lng, u.lat, u.lng) < DEDUPE_RADIUS_M,
    );
    if (dup) continue;
    ids.add(u.place_id);
    kept.push(u);
  }
  return kept;
}

async function search(
  rawQ: string, limit: number, bias?: { lat: number; lng: number },
): Promise<CachedResult<SearchResponse>> {
  if (bias) assertInPune(bias.lat, bias.lng);
  const q   = normaliseQuery(rawQ);
  const key = `search:${CACHE_VERSION}:${q}:${limit}` + (bias ? `:${bias.lat.toFixed(2)},${bias.lng.toFixed(2)}` : '');

  const cached = await redis.get<SearchResponse>(key);
  if (cached && typeof cached === 'object') {
    mapsLogger.info({ key, cache: 'HIT' }, 'search cache hit');
    return { data: cached, cache: 'HIT' };
  }

  const seeded: PlaceResult[] = (await locationsRepository.searchByName(q, limit)).map((l) => ({
    place_id:       `sp:${l.id}`,
    name:           l.name,
    secondary_text: [l.ward_name && !sameName(l.ward_name, l.name) ? l.ward_name : null, 'Pune'].filter(Boolean).join(', '),
    lat:            l.lat,
    lng:            l.lng,
    source:         'safepune',
    location_id:    l.id,
  }));

  const want = Math.min(UPSTREAM_MAX_RESULTS, limit * 2);   // headroom for bounds filter + dedupe
  let provider: SearchResponse['provider'] = 'none';
  let upstream: PlaceResult[] = [];
  try {
    upstream = (await osmGeocoder.photonSearch(q, want, bias)).map((p) => toResult(p, 'photon'));
    provider = 'photon';
  } catch (err) {
    logUpstreamFailure(err, 'search/photon');
    try {
      upstream = (await osmGeocoder.nominatimSearch(q, want)).map((p) => toResult(p, 'nominatim'));
      provider = 'nominatim';
    } catch (err2) {
      logUpstreamFailure(err2, 'search/nominatim');
    }
  }

  const inside  = upstream.filter((p) => isInPune(p.lat, p.lng));
  const results = [...seeded, ...dedupe(seeded, inside)].slice(0, limit);
  const data: SearchResponse = { query: q, count: results.length, provider, results };

  await redis.set(key, data, provider === 'none' ? DEGRADED_CACHE_TTL_S : CACHE_TTL_S);
  mapsLogger.info({ key, cache: 'MISS', provider, count: results.length }, 'search computed');
  return { data, cache: 'MISS' };
}

async function reverse(rawLat: number, rawLng: number): Promise<CachedResult<ReverseResponse>> {
  assertInPune(rawLat, rawLng);
  const lat = roundTo(rawLat, 4);
  const lng = roundTo(rawLng, 4);
  const key = `reverse:${CACHE_VERSION}:${lat.toFixed(4)},${lng.toFixed(4)}`;

  const cached = await redis.get<ReverseResponse>(key);
  if (cached && typeof cached === 'object') {
    mapsLogger.info({ key, cache: 'HIT' }, 'reverse cache hit');
    return { data: cached, cache: 'HIT' };
  }

  let data: ReverseResponse | null = null;
  const fromOsm = (p: OsmPlace, source: 'photon' | 'nominatim'): ReverseResponse =>
    ({ lat, lng, name: p.name, secondary_text: p.secondaryText || null, source });

  try {
    const p = await osmGeocoder.photonReverse(lat, lng);
    if (p) data = fromOsm(p, 'photon');
  } catch (err) {
    logUpstreamFailure(err, 'reverse/photon');
  }
  if (!data) {
    try {
      const p = await osmGeocoder.nominatimReverse(lat, lng);
      if (p) data = fromOsm(p, 'nominatim');
    } catch (err) {
      logUpstreamFailure(err, 'reverse/nominatim');
    }
  }
  const upstreamOk = data !== null;
  if (!data) {
    const loc = await locationsRepository.findNearest(lat, lng, REVERSE_DB_RADIUS_M);
    data = loc
      ? { lat, lng, name: loc.name, secondary_text: loc.ward_name && !sameName(loc.ward_name, loc.name) ? `${loc.ward_name}, Pune` : 'Pune', source: 'safepune' }
      : { lat, lng, name: null, secondary_text: null, source: null };
  }

  await redis.set(key, data, upstreamOk ? CACHE_TTL_S : DEGRADED_CACHE_TTL_S);
  mapsLogger.info({ key, cache: 'MISS', source: data.source }, 'reverse computed');
  return { data, cache: 'MISS' };
}

export const placesService = {
  search,
  reverse,
} as const;
