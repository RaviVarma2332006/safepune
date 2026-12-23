/**
 * SafePune — routing providers (env ROUTING_PROVIDER)
 * ====================================================
 *   osm     Public Valhalla server (keyless). Tested 2026-12-23 between
 *           Kothrud and Shivajinagar: `pedestrian` returns 3 routes with
 *           `alternates`; `auto` and `motor_scooter` return 1. Transit
 *           (`multimodal`) is NOT available on the public server.
 *   google  Routes API v2 computeRoutes (needs GOOGLE_MAPS_SERVER_KEY on a
 *           project with the Routes API enabled and billing on).
 *
 * Usage policy: identifying User-Agent (GEOCODER_USER_AGENT), 8 s timeout,
 * at most one Valhalla request per second from this process, no retries.
 *
 * Errors: RoutingError.kind
 *   unavailable  network error / timeout / 5xx   → 503 ROUTING_UNAVAILABLE
 *   provider     the provider refused (auth, billing, quota, bad request),
 *                or answered in a shape we can't read → 502 ROUTING_PROVIDER_ERROR
 *   no_route     no path between the points      → 422 NO_ROUTE
 *
 * Provider bodies are parsed defensively: a candidate with a missing field
 * or an undecodable polyline is dropped (counted in `dropped`), never thrown.
 */

import { env } from '@/lib/env';
import { mapsLogger } from '@/lib/logger';
import { decodePolyline, type LatLng } from '@/lib/polyline';

export const ROUTING_TIMEOUT_MS = 8_000;
const VALHALLA_MIN_INTERVAL_MS = 1_000;

export const ROUTE_MODES = ['walking', 'two_wheeler', 'driving'] as const;
export type RouteMode = (typeof ROUTE_MODES)[number];

export interface Point { lat: number; lng: number }

export interface CandidateRoute {
  distanceM: number;
  durationS: number;
  path:      LatLng[];
}

export interface ProviderRoutes {
  /** Usable routes, best first. */
  routes:  CandidateRoute[];
  /** Candidates the provider sent that could not be read (bad shape / polyline). */
  dropped: number;
}

export interface RoutingProvider {
  readonly name: 'osm' | 'google';
  /** Routes from origin to destination, optionally through one via point. */
  getRoutes(origin: Point, destination: Point, mode: RouteMode, via?: Point): Promise<ProviderRoutes>;
}

export class RoutingError extends Error {
  constructor(
    public readonly kind: 'unavailable' | 'provider' | 'no_route',
    public readonly provider: 'osm' | 'google',
    message: string,
  ) {
    super(message);
    this.name = 'RoutingError';
  }
}

/** Never let a key into a message or log. */
const redact = (s: string): string => s.replace(/AIza[0-9A-Za-z_-]+/g, 'AIza…').replace(/key=[^&\s]+/g, 'key=…');

async function postJson(
  provider: 'osm' | 'google', url: string, body: unknown, headers: Record<string, string>,
): Promise<{ status: number; json: unknown }> {
  let res: Response;
  try {
    res = await fetch(url, {
      method:  'POST',
      headers: { 'User-Agent': env.GEOCODER_USER_AGENT, 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
      body:    JSON.stringify(body),
      signal:  AbortSignal.timeout(ROUTING_TIMEOUT_MS),
    });
  } catch (err) {
    const e = err as Error & { cause?: { code?: string } };
    const why = e.name === 'TimeoutError' ? `timed out after ${ROUTING_TIMEOUT_MS} ms` : (e.cause?.code ?? e.message);
    throw new RoutingError('unavailable', provider, `${provider === 'osm' ? 'Valhalla' : 'Google Routes'} is unreachable (${why})`);
  }
  let json: unknown = null;
  try { json = await res.json(); } catch { /* non-JSON body */ }
  if (res.status >= 500) {
    throw new RoutingError('unavailable', provider, `${provider === 'osm' ? 'Valhalla' : 'Google Routes'} returned HTTP ${res.status}`);
  }
  return { status: res.status, json };
}

// ── Valhalla ─────────────────────────────────────────────────────────────────

const VALHALLA_COSTING: Record<RouteMode, string> = {
  walking:     'pedestrian',
  two_wheeler: 'motor_scooter',
  driving:     'auto',
};


/** Serialises requests so starts are ≥ 1 s apart (per process). */
let valhallaQueue: Promise<void> = Promise.resolve();
let valhallaLast = 0;
function valhallaSlot(): Promise<void> {
  const slot = valhallaQueue.then(async () => {
    const wait = valhallaLast + VALHALLA_MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    valhallaLast = Date.now();
  });
  valhallaQueue = slot.catch(() => undefined);
  return slot;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** A usable route has finite distance/time and a path of at least 2 points. */
function candidate(distanceM: unknown, durationS: unknown, path: LatLng[]): CandidateRoute | null {
  if (!isNum(distanceM) || !isNum(durationS) || path.length < 2) return null;
  return { distanceM: Math.round(distanceM), durationS: Math.round(durationS), path };
}

function safeDecode(encoded: unknown, precision: number): LatLng[] | null {
  if (typeof encoded !== 'string' || encoded.length === 0) return null;
  try { return decodePolyline(encoded, precision); } catch { return null; }
}

/** Valhalla trip → candidate, or null when any part is missing or malformed. */
export function tripToCandidate(t: unknown): CandidateRoute | null {
  if (!isRecord(t) || !isRecord(t.summary) || !Array.isArray(t.legs) || t.legs.length === 0) return null;
  const path: LatLng[] = [];
  for (const leg of t.legs) {
    const pts = isRecord(leg) ? safeDecode(leg.shape, 6) : null;
    if (!pts) return null;
    path.push(...(path.length ? pts.slice(1) : pts));
  }
  const length = t.summary.length;
  return candidate(isNum(length) ? length * 1000 : length, t.summary.time, path);
}

/** Google route → candidate, or null. */
export function googleToCandidate(r: unknown): CandidateRoute | null {
  if (!isRecord(r)) return null;
  const path = safeDecode(isRecord(r.polyline) ? r.polyline.encodedPolyline : undefined, 5);
  if (!path) return null;
  const duration = typeof r.duration === 'string' ? parseFloat(r.duration) : NaN;   // "165s"
  return candidate(r.distanceMeters, duration, path);
}

function collect(raw: unknown[], toCandidate: (x: unknown) => CandidateRoute | null): ProviderRoutes {
  const routes: CandidateRoute[] = [];
  for (const x of raw) {
    const c = toCandidate(x);
    if (c) routes.push(c);
  }
  return { routes, dropped: raw.length - routes.length };
}

const valhalla: RoutingProvider = {
  name: 'osm',
  async getRoutes(origin, destination, mode, via) {
    await valhallaSlot();
    const locations = [
      { lat: origin.lat, lon: origin.lng },
      ...(via ? [{ lat: via.lat, lon: via.lng, type: 'through', radius: 150 }] : []),
      { lat: destination.lat, lon: destination.lng },
    ];
    const started = Date.now();
    const { status, json } = await postJson('osm', `${env.VALHALLA_URL}/route`, {
      locations,
      costing:    VALHALLA_COSTING[mode],
      units:      'kilometers',
      ...(via ? {} : { alternates: 2 }),
      directions_type: 'none',
    }, {});
    const body = isRecord(json) ? json : null;
    const alternates = Array.isArray(body?.alternates) ? body.alternates : [];
    mapsLogger.info({ provider: 'valhalla', mode, via: !!via, status, ms: Date.now() - started, routes: body?.trip ? 1 + alternates.length : 0 }, 'routing request');
    if (status !== 200 || !body?.trip) {
      const errorCode = typeof body?.error_code === 'number' ? body.error_code : null;
      const errorText = typeof body?.error === 'string' ? body.error.slice(0, 200) : '';
      // 442 = no path, 170/171 = unconnected / no suitable edges near a point.
      if (errorCode !== null && [170, 171, 442, 443].includes(errorCode)) {
        throw new RoutingError('no_route', 'osm', `No ${mode.replace('_', '-')} route between these points (${errorText || 'no path'})`);
      }
      throw new RoutingError('provider', 'osm', `Valhalla rejected the request (HTTP ${status}${errorText ? `: ${errorText}` : ''})`);
    }
    const result = collect([body.trip, ...alternates.map((a) => (isRecord(a) ? a.trip : null))], tripToCandidate);
    if (result.routes.length === 0) {
      throw new RoutingError('provider', 'osm', 'Valhalla answered with a route in an unexpected format');
    }
    if (result.dropped) mapsLogger.warn({ provider: 'valhalla', dropped: result.dropped }, 'unreadable routes dropped');
    return result;
  },
};

// ── Google Routes API ────────────────────────────────────────────────────────

const GOOGLE_MODE: Record<RouteMode, string> = {
  walking:     'WALK',
  two_wheeler: 'TWO_WHEELER',
  driving:     'DRIVE',
};

interface GoogleError { error?: { code?: number; status?: string; message?: string; details?: Array<{ reason?: string }> } }

const latLng = (p: Point) => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });

const google: RoutingProvider = {
  name: 'google',
  async getRoutes(origin, destination, mode, via) {
    const key = env.GOOGLE_MAPS_SERVER_KEY;
    if (!key) {
      throw new RoutingError('provider', 'google', 'ROUTING_PROVIDER=google but GOOGLE_MAPS_SERVER_KEY is not set');
    }
    const started = Date.now();
    const { status, json } = await postJson('google', `${env.GOOGLE_ROUTES_URL}/directions/v2:computeRoutes`, {
      origin:      latLng(origin),
      destination: latLng(destination),
      ...(via ? { intermediates: [{ ...latLng(via), via: true }] } : {}),
      travelMode:  GOOGLE_MODE[mode],
      ...(mode === 'walking' ? {} : { routingPreference: 'TRAFFIC_UNAWARE' }),
      // Alternatives are never returned when intermediates are set.
      computeAlternativeRoutes: !via,
      polylineEncoding: 'ENCODED_POLYLINE',
      units: 'METRIC',
    }, {
      'X-Goog-Api-Key':   key,
      'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline',
    });
    mapsLogger.info({ provider: 'google-routes', mode, via: !!via, status, ms: Date.now() - started }, 'routing request');

    if (status !== 200) {
      const e = (json as GoogleError | null)?.error;
      const gStatus = e?.status ?? `HTTP ${status}`;
      const gMessage = redact(e?.message ?? '').slice(0, 300);
      // google.rpc.ErrorInfo.reason is the precise cause; the message is often generic.
      const reason = e?.details?.find((d) => typeof d.reason === 'string')?.reason ?? '';
      const owner = 'the Google Cloud project that owns GOOGLE_MAPS_SERVER_KEY';
      let need = '';
      if (reason === 'BILLING_DISABLED' || /billing/i.test(gMessage)) {
        need = `Billing is not enabled on ${owner}; enable billing (and the Routes API) to use ROUTING_PROVIDER=google.`;
      } else if (reason === 'SERVICE_DISABLED' || /not been used|SERVICE_DISABLED|not enabled/i.test(gMessage)) {
        need = `The Routes API (routes.googleapis.com) is not enabled on ${owner}.`;
      } else if (reason === 'API_KEY_SERVICE_BLOCKED') {
        need = 'GOOGLE_MAPS_SERVER_KEY has API restrictions that exclude the Routes API; add routes.googleapis.com to the key\'s allowed APIs.';
      } else if (/^API_KEY_(HTTP_REFERRER|IP_ADDRESS|ANDROID_APP|IOS_APP)_BLOCKED$/.test(reason)) {
        need = 'GOOGLE_MAPS_SERVER_KEY has application restrictions (referrer/IP/app) that block server calls; use an unrestricted or IP-restricted server key.';
      } else if (reason === 'API_KEY_INVALID' || gStatus === 'UNAUTHENTICATED' || status === 401 || /API key not valid/i.test(gMessage)) {
        need = 'GOOGLE_MAPS_SERVER_KEY is invalid.';
      } else if (reason === 'RATE_LIMIT_EXCEEDED' || gStatus === 'RESOURCE_EXHAUSTED' || status === 429) {
        need = 'The Google Routes quota is exhausted.';
      } else if (gStatus === 'PERMISSION_DENIED' || status === 403) {
        need = `${owner[0].toUpperCase()}${owner.slice(1)} may not call the Routes API: it needs billing enabled, the Routes API enabled, and the key's API restrictions must allow routes.googleapis.com. Google did not say which of these is missing.`;
      }
      const tag = reason ? `${gStatus}/${reason}` : gStatus;
      throw new RoutingError('provider', 'google', `Google Routes API refused the request (${tag}). ${need}${gMessage ? ` Google said: "${gMessage}"` : ''}`.trim());
    }
    const raw = isRecord(json) && Array.isArray(json.routes) ? json.routes : [];
    if (raw.length === 0) throw new RoutingError('no_route', 'google', `No ${mode.replace('_', '-')} route between these points`);
    const result = collect(raw, googleToCandidate);
    if (result.routes.length === 0) {
      throw new RoutingError('provider', 'google', 'Google Routes answered with a route in an unexpected format');
    }
    if (result.dropped) mapsLogger.warn({ provider: 'google-routes', dropped: result.dropped }, 'unreadable routes dropped');
    return result;
  },
};

export function routingProvider(): RoutingProvider {
  return env.ROUTING_PROVIDER === 'google' ? google : valhalla;
}
