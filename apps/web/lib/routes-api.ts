/**
 * SafePune — Routes API (POST /routes/suggest, GET /routes/modes, GET /routes/queue/:ticket)
 * Keys are camelCase here; the api-client converts to/from snake_case.
 */

import { apiGet, apiPost } from '@/lib/api-client';
import type { RouteQueueStatus, RouteSuggestRequest, RouteSuggestResponse, TransportMode } from '@/types/api.types';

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

/** Position of a pending POST /routes/suggest that was sent with `ticket`. */
export function getRouteQueueStatus(ticket: string, signal?: AbortSignal): Promise<RouteQueueStatus> {
  return apiGet<RouteQueueStatus>(`/routes/queue/${encodeURIComponent(ticket)}`, undefined, { signal, timeout: 5_000 });
}

export function getRouteModes(): Promise<{ provider: string; modes: TransportMode[] }> {
  return apiGet('/routes/modes');
}
