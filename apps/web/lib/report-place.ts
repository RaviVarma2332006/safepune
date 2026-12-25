/**
 * SafePune — the location of a report.
 *
 * Every selection (URL, GPS, search) goes through makePlace(), which rounds
 * once to 5 decimals (about 1 m). The card, the URL and the request body all
 * use that same object, so they can't disagree.
 * Free of runtime imports, so scripts/check-report-payload.mjs can test it.
 */

const PUNE = { minLat: 18.43, maxLat: 18.63, minLng: 73.73, maxLng: 73.99 };

export type PlaceSource = 'map' | 'gps' | 'search';

export interface ChosenPlace {
  lat:    number;
  lng:    number;
  /** null until the point has been reverse-geocoded. */
  name:   string | null;
  source: PlaceSource;
}

export const inPune = (lat: number, lng: number): boolean =>
  lat >= PUNE.minLat && lat <= PUNE.maxLat && lng >= PUNE.minLng && lng <= PUNE.maxLng;

const round5 = (v: number) => Number(v.toFixed(5));

/** null when the point is outside Pune. */
export function makePlace(lat: number, lng: number, name: string | null, source: PlaceSource): ChosenPlace | null {
  return inPune(lat, lng) ? { lat: round5(lat), lng: round5(lng), name, source } : null;
}

export const coordsText = (p: { lat: number; lng: number }): string => `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;

/** Shown when reverse geocoding has no name for the point. */
export const fallbackName = (p: ChosenPlace): string =>
  `${p.source === 'gps' ? 'Current location' : 'Selected point'} (${coordsText(p)})`;

export type UrlPlace =
  | { kind: 'none' }
  | { kind: 'outside' }
  | { kind: 'ok'; place: ChosenPlace };

const CURRENT_LOCATION = /^current location$/i;
/** "18.5740, 73.9947": the map's stand-in for a point it could not name yet. */
const BARE_COORDS = /^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/;

/** ?lat&lng[&location][&via=gps|search]; `locationName` is accepted too. */
export function placeFromParams(params: { get(key: string): string | null }): UrlPlace {
  const rawLat = params.get('lat');
  const rawLng = params.get('lng');
  if (!rawLat || !rawLng) return { kind: 'none' };
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { kind: 'none' };

  const label = (params.get('location') ?? params.get('locationName') ?? '').trim();
  const via   = params.get('via');
  const isGps = via === 'gps' || CURRENT_LOCATION.test(label);
  // Stand-ins are not place names: leave them null so the point gets a real one.
  const name  = label === '' || CURRENT_LOCATION.test(label) || BARE_COORDS.test(label) ? null : label;

  const place = makePlace(lat, lng, name, isGps ? 'gps' : via === 'search' ? 'search' : 'map');
  return place ? { kind: 'ok', place } : { kind: 'outside' };
}

export function placeToQuery(p: ChosenPlace | null): string {
  if (!p) return '';
  const q = new URLSearchParams({ lat: String(p.lat), lng: String(p.lng) });
  if (p.name) q.set('location', p.name);
  if (p.source !== 'map') q.set('via', p.source);
  return q.toString();
}
