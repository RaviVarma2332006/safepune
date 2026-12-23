/**
 * SafePune — OpenStreetMap geocoding clients (no API key)
 * ========================================================
 * Photon (komoot) is the primary provider; Nominatim is the fallback.
 *
 *   - Every upstream call has a 3 s timeout (AbortSignal.timeout).
 *   - Nominatim's usage policy allows at most 1 request/second and requires
 *     an identifying User-Agent (GEOCODER_USER_AGENT). The 1/s limit is
 *     enforced GLOBALLY through a Redis slot key (SET NX PX 1000), so it
 *     holds across API instances; if Redis is unavailable an in-process
 *     timestamp is used instead.
 *   - Results are mapped to one shape (OsmPlace); callers do bounds checks.
 *
 * Responses observed live (2026-12-23):
 *   Photon  /api?q=…           GeoJSON FeatureCollection; properties
 *           {osm_type N|W|R, osm_id, name, street, housenumber, district,
 *           city, …}; geometry.coordinates = [lng, lat]
 *   Photon  /reverse?lat&lon   same shape
 *   Nominatim /search?format=jsonv2&addressdetails=1   array of
 *           {osm_type node|way|relation, osm_id, lat "…", lon "…", name,
 *           display_name, address{road, suburb, neighbourhood, city, …}}
 *   Nominatim /reverse?format=jsonv2&addressdetails=1  single object, same fields
 */

import { env } from '@/lib/env';
import { redis } from '@/lib/redis';
import { mapsLogger } from '@/lib/logger';
import { PUNE_BOUNDS } from '@/lib/geo';

export const UPSTREAM_TIMEOUT_MS = 3000;
const NOMINATIM_SLOT_MS     = 1000;
const NOMINATIM_SLOT_KEY    = 'geocoder:nominatim:slot';
const NOMINATIM_MAX_WAIT_MS = 2500;

const PUNE_CENTRE = { lat: 18.5204, lng: 73.8567 };
const PHOTON_BBOX = `${PUNE_BOUNDS.minLng},${PUNE_BOUNDS.minLat},${PUNE_BOUNDS.maxLng},${PUNE_BOUNDS.maxLat}`;
const NOMINATIM_VIEWBOX = `${PUNE_BOUNDS.minLng},${PUNE_BOUNDS.maxLat},${PUNE_BOUNDS.maxLng},${PUNE_BOUNDS.minLat}`;

export interface OsmPlace {
  /** Stable id: "osm:" + N|W|R + osm_id. */
  placeId:       string;
  name:          string;
  secondaryText: string;
  lat:           number;
  lng:           number;
}

export class UpstreamError extends Error {
  constructor(public readonly provider: 'photon' | 'nominatim', message: string) {
    super(`${provider}: ${message}`);
    this.name = 'UpstreamError';
  }
}

// ── HTTP ──────────────────────────────────────────────────────────────────────

async function getJson(provider: 'photon' | 'nominatim', url: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': env.GEOCODER_USER_AGENT, Accept: 'application/json', 'Accept-Language': 'en' },
      signal:  AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (err) {
    const e = err as Error;
    throw new UpstreamError(provider, e.name === 'TimeoutError' ? `timed out after ${UPSTREAM_TIMEOUT_MS} ms` : e.message);
  }
  if (!res.ok) throw new UpstreamError(provider, `HTTP ${res.status}`);
  try {
    return await res.json();
  } catch {
    throw new UpstreamError(provider, 'invalid JSON');
  }
}

// ── Nominatim 1 request / second ──────────────────────────────────────────────

let localLastNominatim = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wait for the global Nominatim slot; throws if it can't be had in time. */
async function acquireNominatimSlot(): Promise<void> {
  const deadline = Date.now() + NOMINATIM_MAX_WAIT_MS;
  for (;;) {
    let acquired: boolean;
    try {
      acquired = (await redis.client.set(NOMINATIM_SLOT_KEY, '1', 'PX', NOMINATIM_SLOT_MS, 'NX')) === 'OK';
    } catch {
      // Redis down: per-process throttle.
      const wait = localLastNominatim + NOMINATIM_SLOT_MS - Date.now();
      if (wait > 0) await sleep(wait);
      localLastNominatim = Date.now();
      return;
    }
    if (acquired) return;
    if (Date.now() + 250 > deadline) throw new UpstreamError('nominatim', 'rate limit slot busy');
    await sleep(250);
  }
}

// ── Mapping ───────────────────────────────────────────────────────────────────

interface PhotonProps {
  osm_type?: string; osm_id?: number; name?: string; street?: string; housenumber?: string;
  district?: string; locality?: string; city?: string; county?: string;
}
interface PhotonFeature { properties?: PhotonProps; geometry?: { coordinates?: [number, number] } }

interface NominatimAddress {
  road?: string; neighbourhood?: string; suburb?: string; city_district?: string;
  city?: string; town?: string; village?: string;
}
interface NominatimItem {
  osm_type?: string; osm_id?: number; lat?: string; lon?: string; name?: string;
  display_name?: string; address?: NominatimAddress;
}

function joinUnique(parts: (string | undefined)[], exclude: string): string {
  const seen = new Set([exclude.toLowerCase()]);
  const out: string[] = [];
  for (const p of parts) {
    const v = p?.trim();
    if (v && !seen.has(v.toLowerCase())) { seen.add(v.toLowerCase()); out.push(v); }
  }
  return out.join(', ');
}

function osmId(type: string | undefined, id: number | undefined): string | null {
  if (!type || id === undefined) return null;
  const t = type[0].toUpperCase();               // N|W|R, or node|way|relation → N|W|R
  return ['N', 'W', 'R'].includes(t) ? `osm:${t}${id}` : null;
}

function fromPhoton(f: PhotonFeature): OsmPlace | null {
  const p = f.properties ?? {};
  const coords = f.geometry?.coordinates;
  const id = osmId(p.osm_type, p.osm_id);
  const name = p.name ?? (p.street ? [p.housenumber, p.street].filter(Boolean).join(' ') : undefined);
  if (!coords || !id || !name) return null;
  return {
    placeId: id,
    name,
    secondaryText: joinUnique([p.street, p.locality, p.district, p.city ?? p.county], name),
    lat: coords[1],
    lng: coords[0],
  };
}

function fromNominatim(x: NominatimItem): OsmPlace | null {
  const id = osmId(x.osm_type, x.osm_id);
  const lat = Number(x.lat);
  const lng = Number(x.lon);
  const a = x.address ?? {};
  const name = x.name || a.road || a.neighbourhood || a.suburb || x.display_name?.split(',')[0];
  if (!id || !name || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return {
    placeId: id,
    name,
    secondaryText: joinUnique([a.road, a.neighbourhood, a.suburb ?? a.city_district, a.city ?? a.town ?? a.village], name),
    lat,
    lng,
  };
}

// ── Public calls ──────────────────────────────────────────────────────────────

export interface SearchBias { lat: number; lng: number }

async function photonSearch(q: string, limit: number, bias?: SearchBias): Promise<OsmPlace[]> {
  const b = bias ?? PUNE_CENTRE;
  const url = `${env.PHOTON_URL}/api/?${new URLSearchParams({
    q, limit: String(limit), lang: 'en', lat: String(b.lat), lon: String(b.lng), bbox: PHOTON_BBOX,
  })}`;
  const body = await getJson('photon', url) as { features?: PhotonFeature[] };
  if (!Array.isArray(body?.features)) throw new UpstreamError('photon', 'unexpected response shape');
  return body.features.map(fromPhoton).filter((p): p is OsmPlace => p !== null);
}

async function nominatimSearch(q: string, limit: number): Promise<OsmPlace[]> {
  await acquireNominatimSlot();
  const url = `${env.NOMINATIM_URL}/search?${new URLSearchParams({
    format: 'jsonv2', q, viewbox: NOMINATIM_VIEWBOX, bounded: '1', countrycodes: 'in',
    limit: String(limit), addressdetails: '1',
  })}`;
  const body = await getJson('nominatim', url);
  if (!Array.isArray(body)) throw new UpstreamError('nominatim', 'unexpected response shape');
  return (body as NominatimItem[]).map(fromNominatim).filter((p): p is OsmPlace => p !== null);
}

async function photonReverse(lat: number, lng: number): Promise<OsmPlace | null> {
  const url = `${env.PHOTON_URL}/reverse?${new URLSearchParams({ lat: String(lat), lon: String(lng), lang: 'en', limit: '1' })}`;
  const body = await getJson('photon', url) as { features?: PhotonFeature[] };
  if (!Array.isArray(body?.features)) throw new UpstreamError('photon', 'unexpected response shape');
  return body.features.length > 0 ? fromPhoton(body.features[0]) : null;
}

async function nominatimReverse(lat: number, lng: number): Promise<OsmPlace | null> {
  await acquireNominatimSlot();
  const url = `${env.NOMINATIM_URL}/reverse?${new URLSearchParams({
    format: 'jsonv2', lat: String(lat), lon: String(lng), zoom: '17', addressdetails: '1',
  })}`;
  const body = await getJson('nominatim', url) as NominatimItem & { error?: string };
  if (body?.error) return null;          // "Unable to geocode" → nothing there
  return fromNominatim(body);
}

export function logUpstreamFailure(err: unknown, op: string): void {
  mapsLogger.warn({ op, err: err instanceof Error ? err.message : String(err) }, 'geocoder upstream failed');
}

export const osmGeocoder = {
  photonSearch,
  nominatimSearch,
  photonReverse,
  nominatimReverse,
} as const;
