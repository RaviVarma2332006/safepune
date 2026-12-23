/**
 * SafePune — Routes API (POST /routes/suggest, GET /routes/modes)
 * Keys are camelCase here; the api-client converts to/from snake_case.
 */

import { apiGet, apiPost } from '@/lib/api-client';
import type { RouteSuggestRequest, RouteSuggestResponse, TransportMode } from '@/types/api.types';

export const ROUTE_MODES: { id: TransportMode; label: string; icon: string }[] = [
  { id: 'walking',     label: 'Walk',        icon: '🚶' },
  { id: 'two_wheeler', label: 'Two-wheeler', icon: '🛵' },
  { id: 'driving',     label: 'Drive',       icon: '🚗' },
];

export const isRouteMode = (v: string | null): v is TransportMode =>
  ROUTE_MODES.some((m) => m.id === v);

export function suggestRoutes(body: RouteSuggestRequest, signal?: AbortSignal): Promise<RouteSuggestResponse> {
  return apiPost<RouteSuggestResponse>('/routes/suggest', body, { signal, timeout: 30_000 });
}

export function getRouteModes(): Promise<{ provider: string; modes: TransportMode[] }> {
  return apiGet('/routes/modes');
}
