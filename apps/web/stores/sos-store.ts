/**
 * SafePune — SOS Store
 * ======================
 * LOCATION: apps/web/stores/sos-store.ts
 *
 * Client state for the user's own SOS alert: lifecycle status, live trail,
 * contact notification results and the socket.io connection.
 *
 *   triggerSos()   GPS fix → POST /sos → (201 new | 409 resume existing)
 *                  → connect socket, join room `sos:{id}` → watchPosition
 *   pings          every PING_INTERVAL_MS while live: socket `sos:ping`, or
 *                  REST POST /sos/:id/ping when the socket is down
 *   resolveAlert() "I'm safe" → POST /sos/:id/resolve → resolved
 *   cancelAlert()  POST /sos/:id/cancel → cancelled
 *   resumeActive() on page load: GET /sos/me/active → resume an open alert
 *                  instead of creating another
 *
 * Wire formats: REST goes through api-client (snake ↔ camel conversion);
 * socket payloads are camelCase both ways (contract D6), no conversion.
 *
 * Socket auth (contract D2): the httpOnly access_token cookie is sent with
 * the handshake (`withCredentials: true`); JavaScript never sees a token.
 * Every (re)connect re-joins the alert room, so a dropped connection
 * resubscribes by itself. Reconnects back off from 1 s up to 10 s.
 *
 * The status shown is the server's: every REST response, join ack and
 * sos:status_update overwrites it.
 */

'use client';

import axios from 'axios';
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { io, type Socket } from 'socket.io-client';

import { camelizeKeys } from '@/lib/case';
import type {
  SosAlert,
  SosContactNotification,
  SosLocationPing,
  SosNearestPoliceStation,
  SosPingResponse,
  SosStatus,
  SosStatusResponse,
  SosTriggerSource,
  TriggerSosResponse,
} from '@/types/api.types';

interface BatteryManager {
  readonly level: number;
  addEventListener(type: 'levelchange', listener: () => void): void;
}

// ─────────────────────────────────────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

/** How often the owner's device sends a ping while live. The server allows ≤ 1/s. */
const PING_INTERVAL_MS = 5_000;

/** Maximum location points kept in the trail (memory + sessionStorage budget). */
const MAX_TRAIL_LENGTH = 500;

/** How long to wait for a geolocation fix before giving up (ms). */
const GEO_TIMEOUT_MS = 15_000;

/**
 * Socket.io server: the API origin. NEXT_PUBLIC_API_URL is the REST base
 * (e.g. http://localhost:5000/api); the socket lives at its origin, path /socket.io/.
 */
function socketUrl(): string {
  const api = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api';
  try {
    return new URL(api).origin;
  } catch {
    return api.replace(/\/api\/?$/, '');
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// TYPES
// ─────────────────────────────────────────────────────────────────────────────

export type SosTriggerStatus =
  | 'idle'          // No alert
  | 'triggering'    // Getting a GPS fix / POST /sos in flight
  | 'active'        // Alert is live
  | 'resolving'     // Server status 'resolving' (responder acknowledged), still live
  | 'resolved'      // Terminal — summary screen
  | 'cancelled'     // Terminal — summary screen
  | 'error';        // Trigger failed (see errorKind)

export type SosSocketStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

/** Why the last action failed — the page shows a specific message per kind. */
export type SosErrorKind =
  | 'geo_denied'        // location permission refused
  | 'geo_unavailable'   // no fix / timeout / no geolocation API
  | 'offline'           // browser offline
  | 'unauthenticated'   // not logged in / session expired
  | 'out_of_bounds'     // trigger position outside Pune
  | 'server';           // anything else

export interface SosLocationPoint {
  lat:            number;
  lng:            number;
  accuracyMeters: number | null;
  batteryLevel:   number | null;
  recordedAt:     string; // ISO 8601
}

export type NearestPoliceStation = SosNearestPoliceStation;

interface SosPersistedState {
  activeAlertId:        string | null;
  triggerStatus:        SosTriggerStatus;
  locationTrail:        SosLocationPoint[];
  contactNotifications: SosContactNotification[];
  nearestPoliceStation: NearestPoliceStation | null;
  triggeredAt:          string | null;
  resolvedAt:           string | null;
}

interface SosTransientState {
  socketStatus:      SosSocketStatus;
  errorMessage:      string | null;
  errorKind:         SosErrorKind | null;
  isPollingLocation: boolean;
  currentPosition:   SosLocationPoint | null;
  /** True when the current alert was found already open (page load or 409), not just created. */
  resumed:           boolean;
  /** ISO time of the last ping the server accepted. */
  lastPingAt:        string | null;
  /** Server-confirmed pings sent from this device during this page session. */
  pingsSent:         number;
}

interface SosActions {
  triggerSos:           (triggerSource?: SosTriggerSource) => Promise<void>;
  resolveAlert:         () => Promise<void>;
  cancelAlert:          (reason?: string) => Promise<void>;
  resumeActive:         () => Promise<void>;
  connectSocket:        (alertId: string) => void;
  disconnectSocket:     () => void;
  startLocationPolling: () => void;
  stopLocationPolling:  () => void;
  appendPing:           (ping: SosLocationPoint) => void;
  clearError:           () => void;
  resetSos:             () => void;
}

type SosStore = SosPersistedState & SosTransientState & SosActions;

// ─────────────────────────────────────────────────────────────────────────────
// MODULE-LEVEL STATE (not serialisable, kept out of Zustand)
// ─────────────────────────────────────────────────────────────────────────────

let _socket:         Socket | null = null;
let _socketAlertId:  string | null = null;
let _watchId:        number | null = null;
let _lastPingSentMs  = 0;
let _pingInFlight    = false;
let _authRetries     = 0;
let _disconnectTimer: ReturnType<typeof setTimeout> | null = null;

const safeSessionStorage = {
  getItem: (name: string): string | null => {
    try { return typeof window !== 'undefined' ? window.sessionStorage.getItem(name) : null; } catch { return null; }
  },
  setItem: (name: string, value: string): void => {
    try { if (typeof window !== 'undefined') window.sessionStorage.setItem(name, value); } catch { /* blocked */ }
  },
  removeItem: (name: string): void => {
    try { if (typeof window !== 'undefined') window.sessionStorage.removeItem(name); } catch { /* ignored */ }
  },
};

const INITIAL_PERSISTED: SosPersistedState = {
  activeAlertId:        null,
  triggerStatus:        'idle',
  locationTrail:        [],
  contactNotifications: [],
  nearestPoliceStation: null,
  triggeredAt:          null,
  resolvedAt:           null,
};

const INITIAL_TRANSIENT: SosTransientState = {
  socketStatus:      'disconnected',
  errorMessage:      null,
  errorKind:         null,
  isPollingLocation: false,
  currentPosition:   null,
  resumed:           false,
  lastPingAt:        null,
  pingsSent:         0,
};

const isLive = (s: SosStatus | SosTriggerStatus): boolean => s === 'active' || s === 'resolving';
const isTerminal = (s: SosStatus | SosTriggerStatus): boolean => s === 'resolved' || s === 'cancelled';

function toPoint(p: SosLocationPing): SosLocationPoint {
  return { lat: p.lat, lng: p.lng, accuracyMeters: p.accuracyM, batteryLevel: p.batteryLevel, recordedAt: p.recordedAt };
}

function mergeTrail(a: SosLocationPoint[], b: SosLocationPoint[]): SosLocationPoint[] {
  const byTime = new Map<string, SosLocationPoint>();
  for (const p of [...a, ...b]) byTime.set(`${p.recordedAt}|${p.lat}|${p.lng}`, p);
  const all = [...byTime.values()].sort((x, y) => x.recordedAt.localeCompare(y.recordedAt));
  return all.length > MAX_TRAIL_LENGTH ? all.slice(all.length - MAX_TRAIL_LENGTH) : all;
}

/** Classify an api-client (axios) error. */
function describeError(err: unknown, fallback: string): { kind: SosErrorKind; message: string; code?: string } {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { kind: 'offline', message: 'You are offline. Call 112 now — the alert could not be sent.' };
  }
  if (axios.isAxiosError(err)) {
    const status = err.response?.status;
    const body = err.response?.data as { error?: { code?: string; message?: string } } | undefined;
    const code = body?.error?.code;
    if (!err.response) return { kind: 'offline', message: 'Cannot reach SafePune. Call 112 now.' };
    if (status === 401) return { kind: 'unauthenticated', message: 'Your session has ended. Log in again to use SOS.', code };
    if (code === 'OUT_OF_BOUNDS') return { kind: 'out_of_bounds', message: 'SOS alerts work inside Pune only. Call 112.', code };
    return { kind: 'server', message: body?.error?.message ?? fallback, code };
  }
  return { kind: 'server', message: err instanceof Error ? err.message : fallback };
}

class GeoError extends Error {
  constructor(public readonly kind: 'geo_denied' | 'geo_unavailable', message: string) { super(message); }
}

function getCurrentPositionAsync(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !navigator.geolocation) {
      reject(new GeoError('geo_unavailable', 'This device has no location service.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      resolve,
      (err) => reject(err.code === err.PERMISSION_DENIED
        ? new GeoError('geo_denied', 'Location permission is blocked.')
        : new GeoError('geo_unavailable', `Could not get your location (${err.message || 'timeout'}).`)),
      { enableHighAccuracy: true, timeout: GEO_TIMEOUT_MS, maximumAge: 10_000 },
    );
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// STORE
// ─────────────────────────────────────────────────────────────────────────────

export const useSosStore = create<SosStore>()(
  persist(
    (set, get) => {
      /** Make the store reflect a server alert; start/stop the live machinery. */
      const adoptAlert = (alert: SosAlert, recentPings: SosLocationPing[] | null, resumed: boolean): void => {
        const sameAlert = get().activeAlertId === alert.id;
        set((s) => ({
          activeAlertId:        alert.id,
          triggerStatus:        alert.status,
          triggeredAt:          alert.triggeredAt,
          resolvedAt:           alert.resolvedAt ?? alert.cancelledAt,
          contactNotifications: alert.contactsNotified ?? [],
          nearestPoliceStation: alert.nearestPoliceStation,
          locationTrail: recentPings
            ? mergeTrail(sameAlert ? s.locationTrail : [], recentPings.map(toPoint))
            : sameAlert ? s.locationTrail : [{
                lat: alert.lastLat, lng: alert.lastLng, accuracyMeters: null, batteryLevel: null, recordedAt: alert.triggeredAt,
              }],
          resumed:      resumed || (sameAlert && s.resumed),
          errorMessage: null,
          errorKind:    null,
        }));
        if (isLive(alert.status)) {
          get().connectSocket(alert.id);
          get().startLocationPolling();
        } else {
          finishLive();
        }
      };

      /** Stop pings now; keep the socket briefly so the last updates arrive. */
      const finishLive = (): void => {
        get().stopLocationPolling();
        if (_disconnectTimer) clearTimeout(_disconnectTimer);
        _disconnectTimer = setTimeout(() => get().disconnectSocket(), 3_000);
      };

      /** Re-read the alert from the server (after a 409 / failed ack) and adopt it. */
      const syncFromServer = async (alertId: string): Promise<void> => {
        try {
          const { apiGet } = await import('@/lib/api-client');
          const r = await apiGet<SosStatusResponse>(`/sos/${alertId}`);
          if (r.alert) adoptAlert(r.alert, r.recentPings, false);
        } catch { /* keep current state; next event or reload will fix it */ }
      };

      const sendPing = async (position: GeolocationPosition): Promise<void> => {
        const { activeAlertId, triggerStatus } = get();
        if (!activeAlertId || !isLive(triggerStatus) || _pingInFlight) return;
        _pingInFlight = true;
        const payload = {
          lat:          position.coords.latitude,
          lng:          position.coords.longitude,
          accuracy:     Number.isFinite(position.coords.accuracy) ? Math.min(position.coords.accuracy, 100_000) : null,
          speed:        position.coords.speed !== null && position.coords.speed >= 0 ? position.coords.speed : null,
          heading:      position.coords.heading !== null && position.coords.heading >= 0 && position.coords.heading < 360 ? position.coords.heading : null,
          batteryLevel: _cachedBatteryLevel,
          recordedAt:   new Date(position.timestamp || Date.now()).toISOString(),
        };
        const accepted = (recordedAt: string) => set((s) => ({ lastPingAt: recordedAt, pingsSent: s.pingsSent + 1 }));
        try {
          if (_socket?.connected) {
            const ack = await new Promise<{ ok: boolean; error?: { code: string } }>((resolve) => {
              _socket!.timeout(8_000).emit('sos:ping', {
                sosAlertId:     activeAlertId,
                lat:            payload.lat,
                lng:            payload.lng,
                accuracyMeters: payload.accuracy,
                speedMps:       payload.speed,
                headingDeg:     payload.heading,
                batteryLevel:   payload.batteryLevel,
                recordedAt:     payload.recordedAt,
              }, (err: Error | null, res: { ok: boolean; error?: { code: string } }) => {
                resolve(err ? { ok: false, error: { code: 'ACK_TIMEOUT' } } : res);
              });
            });
            if (ack.ok) accepted(payload.recordedAt);
            else if (ack.error?.code === 'SOS_NOT_OPEN') await syncFromServer(activeAlertId);
            return;
          }
          // Socket down: REST fallback. The broadcast won't reach us, so add the point locally.
          const { apiPost } = await import('@/lib/api-client');
          const r = await apiPost<SosPingResponse>(`/sos/${activeAlertId}/ping`, {
            lat:          payload.lat,
            lng:          payload.lng,
            accuracyM:    payload.accuracy,
            speedMps:     payload.speed,
            headingDeg:   payload.heading,
            batteryLevel: payload.batteryLevel,
            recordedAt:   payload.recordedAt,
          });
          accepted(r.ping.recordedAt);
          get().appendPing(toPoint(r.ping));
        } catch (err) {
          const e = describeError(err, 'Ping failed');
          if (e.code === 'SOS_NOT_OPEN') await syncFromServer(activeAlertId);
          // Otherwise transient (offline, 429): the next position retries.
        } finally {
          _pingInFlight = false;
        }
      };

      return {
        ...INITIAL_PERSISTED,
        ...INITIAL_TRANSIENT,

        triggerSos: async (triggerSource = 'button') => {
          if (typeof window === 'undefined') return;
          const { triggerStatus, activeAlertId } = get();
          if (isLive(triggerStatus) && activeAlertId) {
            get().connectSocket(activeAlertId);
            get().startLocationPolling();
            return;
          }

          set({ triggerStatus: 'triggering', errorMessage: null, errorKind: null, resumed: false });

          if (!navigator.onLine) {
            set({ triggerStatus: 'error', errorKind: 'offline', errorMessage: 'You are offline. Call 112 now — the alert could not be sent.' });
            return;
          }

          let position: GeolocationPosition;
          try {
            position = await getCurrentPositionAsync();
          } catch (err) {
            const kind = err instanceof GeoError ? err.kind : 'geo_unavailable';
            set({ triggerStatus: 'error', errorKind: kind, errorMessage: (err as Error).message });
            return;
          }
          set({ currentPosition: {
            lat: position.coords.latitude, lng: position.coords.longitude,
            accuracyMeters: position.coords.accuracy ?? null, batteryLevel: _cachedBatteryLevel,
            recordedAt: new Date().toISOString(),
          } });

          try {
            const { apiPost } = await import('@/lib/api-client');
            const r = await apiPost<TriggerSosResponse>('/sos', {
              triggerSource,
              lat: position.coords.latitude,
              lng: position.coords.longitude,
            });
            set({ locationTrail: [], pingsSent: 0, lastPingAt: null });
            adoptAlert(r.alert, null, false);
          } catch (err) {
            // 409: an alert is already open — resume it instead of creating another.
            if (axios.isAxiosError(err) && err.response?.status === 409) {
              const body = err.response.data as { data?: unknown } | undefined;
              const data = body?.data ? (camelizeKeys(body.data) as TriggerSosResponse) : null;
              if (data?.alert) {
                adoptAlert(data.alert, null, true);
                void syncFromServer(data.alert.id); // pull the trail
                return;
              }
            }
            const e = describeError(err, 'Failed to send the SOS. Call 112 now.');
            set({ triggerStatus: 'error', errorKind: e.kind, errorMessage: e.message });
          }
        },

        resolveAlert: async () => {
          const { activeAlertId } = get();
          if (!activeAlertId) return;
          try {
            const { apiPost } = await import('@/lib/api-client');
            const r = await apiPost<{ alert: SosAlert }>(`/sos/${activeAlertId}/resolve`);
            adoptAlert(r.alert, null, false);
          } catch (err) {
            const e = describeError(err, 'Could not mark you safe. Try again.');
            if (e.code === 'SOS_NOT_OPEN') { await syncFromServer(activeAlertId); return; }
            set({ errorKind: e.kind, errorMessage: e.message });
          }
        },

        cancelAlert: async (reason) => {
          const { activeAlertId } = get();
          if (!activeAlertId) return;
          try {
            const { apiPost } = await import('@/lib/api-client');
            const r = await apiPost<{ alert: SosAlert }>(`/sos/${activeAlertId}/cancel`, {
              cancelledReason: reason ?? 'Cancelled by user',
            });
            adoptAlert(r.alert, null, false);
          } catch (err) {
            const e = describeError(err, 'Could not cancel the alert. Try again.');
            if (e.code === 'SOS_NOT_OPEN') { await syncFromServer(activeAlertId); return; }
            set({ errorKind: e.kind, errorMessage: e.message });
          }
        },

        resumeActive: async () => {
          try {
            const { apiGet } = await import('@/lib/api-client');
            const r = await apiGet<SosStatusResponse>('/sos/me/active');
            if (r.alert) {
              adoptAlert(r.alert, r.recentPings, true);
              return;
            }
            // Nothing open on the server: drop a stale live state from sessionStorage.
            const { triggerStatus, activeAlertId } = get();
            if (isLive(triggerStatus) && activeAlertId) await syncFromServer(activeAlertId);
            else if (triggerStatus === 'triggering') set({ triggerStatus: 'idle' });
          } catch {
            // Offline or logged out: keep what we have; the page shows the reason.
          }
        },

        connectSocket: (alertId) => {
          if (_disconnectTimer) { clearTimeout(_disconnectTimer); _disconnectTimer = null; }
          if (_socket && _socketAlertId === alertId) {
            if (!_socket.connected && !_socket.active) _socket.connect();
            return;
          }
          if (_socket) { _socket.removeAllListeners(); _socket.disconnect(); _socket = null; }

          set({ socketStatus: 'connecting' });
          _socketAlertId = alertId;
          _authRetries = 0;

          const socket = io(socketUrl(), {
            withCredentials:      true,     // sends the httpOnly access_token cookie (D2)
            transports:           ['websocket', 'polling'],
            reconnection:         true,
            reconnectionAttempts: Infinity,
            reconnectionDelay:    1_000,
            reconnectionDelayMax: 10_000,
            randomizationFactor:  0.5,
          });
          _socket = socket;

          // Every connect, including reconnects, (re)joins the alert room.
          socket.on('connect', () => {
            _authRetries = 0;
            set({ socketStatus: 'connected' });
            socket.timeout(8_000).emit('sos:join', { sosAlertId: alertId }, (err: Error | null, ack: {
              ok: boolean;
              alert?: { status: SosStatus; resolvedAt: string | null; cancelledAt: string | null; contactsNotified: SosContactNotification[] };
              recentPings?: SosLocationPoint[];
              error?: { code: string; message: string };
            }) => {
              if (err || !ack) return; // the next reconnect retries
              if (!ack.ok) {
                set({ errorKind: 'server', errorMessage: ack.error?.message ?? 'Could not join the live alert' });
                return;
              }
              set((s) => ({
                triggerStatus:        ack.alert?.status ?? s.triggerStatus,
                contactNotifications: ack.alert?.contactsNotified ?? s.contactNotifications,
                locationTrail:        mergeTrail(s.locationTrail, ack.recentPings ?? []),
              }));
              if (ack.alert && isTerminal(ack.alert.status)) {
                set({ resolvedAt: ack.alert.resolvedAt ?? ack.alert.cancelledAt });
                finishLive();
              }
            });
          });

          socket.on('disconnect', () => set({ socketStatus: 'disconnected' }));

          // Handshake rejected (cookie missing/expired). socket.io does not retry
          // these by itself: refresh the session through api-client, then retry.
          socket.on('connect_error', async (err: Error) => {
            set({ socketStatus: 'error' });
            if (socket.active) return; // transport error — built-in backoff handles it
            if (_authRetries >= 5) {
              set({ errorKind: 'unauthenticated', errorMessage: 'Live updates need you to log in again.' });
              return;
            }
            _authRetries += 1;
            try {
              const { apiGet } = await import('@/lib/api-client');
              await apiGet('/users/me'); // 401 → api-client refreshes the cookie
            } catch { /* still retry with backoff */ }
            const delay = Math.min(10_000, 1_000 * 2 ** (_authRetries - 1));
            setTimeout(() => { if (_socket === socket) socket.connect(); }, delay);
            if (err.message !== 'UNAUTHENTICATED' && err.message !== 'TOKEN_EXPIRED') {
              set({ errorMessage: `Live connection failed: ${err.message}` });
            }
          });

          socket.on('sos:location_update', (p: {
            sosAlertId: string; lat: number; lng: number;
            accuracyMeters: number | null; batteryLevel: number | null; recordedAt: string;
          }) => {
            if (p.sosAlertId !== alertId) return;
            get().appendPing({ lat: p.lat, lng: p.lng, accuracyMeters: p.accuracyMeters, batteryLevel: p.batteryLevel, recordedAt: p.recordedAt });
          });

          socket.on('sos:status_update', (p: { sosAlertId: string; status: SosStatus; resolvedAt: string | null; cancelledAt: string | null }) => {
            if (p.sosAlertId !== alertId) return;
            set({ triggerStatus: p.status, ...(isTerminal(p.status) ? { resolvedAt: p.resolvedAt ?? p.cancelledAt } : {}) });
            if (isTerminal(p.status)) finishLive();
          });

          socket.on('sos:contacts_update', (p: { sosAlertId: string; contactsNotified: SosContactNotification[] }) => {
            if (p.sosAlertId !== alertId) return;
            set({ contactNotifications: p.contactsNotified });
          });
        },

        disconnectSocket: () => {
          if (_disconnectTimer) { clearTimeout(_disconnectTimer); _disconnectTimer = null; }
          if (!_socket) return;
          if (_socketAlertId && _socket.connected) _socket.emit('sos:leave', { sosAlertId: _socketAlertId });
          _socket.removeAllListeners();
          _socket.disconnect();
          _socket = null;
          _socketAlertId = null;
          set({ socketStatus: 'disconnected' });
        },

        startLocationPolling: () => {
          if (typeof window === 'undefined' || !navigator.geolocation) {
            set({ errorKind: 'geo_unavailable', errorMessage: 'This device has no location service.' });
            return;
          }
          if (_watchId !== null) return;
          set({ isPollingLocation: true });
          _watchId = navigator.geolocation.watchPosition(
            (position) => {
              set({ currentPosition: {
                lat:            position.coords.latitude,
                lng:            position.coords.longitude,
                accuracyMeters: position.coords.accuracy ?? null,
                batteryLevel:   _cachedBatteryLevel,
                recordedAt:     new Date().toISOString(),
              } });
              const now = Date.now();
              if (now - _lastPingSentMs < PING_INTERVAL_MS) return;
              _lastPingSentMs = now;
              void sendPing(position);
            },
            (err) => {
              if (err.code === err.PERMISSION_DENIED) {
                set({ isPollingLocation: false, errorKind: 'geo_denied', errorMessage: 'Location permission was turned off, so location updates have stopped. Your contacts only get the place where your alert was sent, not live updates.' });
                if (_watchId !== null) navigator.geolocation.clearWatch(_watchId);
                _watchId = null;
              }
              // Timeouts / no fix: watchPosition keeps trying.
            },
            { enableHighAccuracy: true, timeout: GEO_TIMEOUT_MS, maximumAge: 0 },
          );
        },

        stopLocationPolling: () => {
          if (_watchId !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
            navigator.geolocation.clearWatch(_watchId);
          }
          _watchId = null;
          set({ isPollingLocation: false });
        },

        appendPing: (ping) => set((s) => ({ locationTrail: mergeTrail(s.locationTrail, [ping]) })),

        clearError: () => set((s) => ({
          errorMessage: null,
          errorKind:    null,
          triggerStatus: s.triggerStatus === 'error' ? 'idle' : s.triggerStatus,
        })),

        resetSos: () => {
          get().stopLocationPolling();
          get().disconnectSocket();
          _lastPingSentMs = 0;
          set({ ...INITIAL_PERSISTED, ...INITIAL_TRANSIENT });
        },
      };
    },
    {
      name:    'safepune-sos',
      storage: createJSONStorage(() => safeSessionStorage),
      partialize: (state): SosPersistedState => ({
        activeAlertId:        state.activeAlertId,
        triggerStatus:        state.triggerStatus === 'triggering' || state.triggerStatus === 'error' ? 'idle' : state.triggerStatus,
        locationTrail:        state.locationTrail,
        contactNotifications: state.contactNotifications,
        nearestPoliceStation: state.nearestPoliceStation,
        triggeredAt:          state.triggeredAt,
        resolvedAt:           state.resolvedAt,
      }),
      // v1 stored a different contact-notification shape; start clean.
      version: 2,
      migrate: () => ({ ...INITIAL_PERSISTED }),
    },
  ),
);

// ─────────────────────────────────────────────────────────────────────────────
// BATTERY
// ─────────────────────────────────────────────────────────────────────────────

let _cachedBatteryLevel: number | null = null;

/** Pre-fetch the battery level so pings can include it. Called once on mount. */
export async function prefetchBatteryLevel(): Promise<void> {
  try {
    const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryManager> };
    if (typeof nav.getBattery === 'function') {
      const battery = await nav.getBattery();
      _cachedBatteryLevel = Math.round(battery.level * 100);
      battery.addEventListener('levelchange', () => {
        _cachedBatteryLevel = Math.round(battery.level * 100);
      });
    }
  } catch {
    _cachedBatteryLevel = null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SELECTORS
// ─────────────────────────────────────────────────────────────────────────────

export const useSosStatus           = () => useSosStore((s) => s.triggerStatus);
export const useSosAlertId          = () => useSosStore((s) => s.activeAlertId);
export const useSosSocketStatus     = () => useSosStore((s) => s.socketStatus);
export const useSosTrail            = () => useSosStore((s) => s.locationTrail);
export const useSosLastPosition     = () => useSosStore((s) =>
  s.locationTrail.length > 0 ? s.locationTrail[s.locationTrail.length - 1] : null);
export const useSosCurrentPosition  = () => useSosStore((s) => s.currentPosition);
export const useSosContacts         = () => useSosStore((s) => s.contactNotifications);
export const useSosErrorMessage     = () => useSosStore((s) => s.errorMessage);
export const useSosErrorKind        = () => useSosStore((s) => s.errorKind);
export const useSosIsPolling        = () => useSosStore((s) => s.isPollingLocation);
export const useSosTriggeredAt      = () => useSosStore((s) => s.triggeredAt);
export const useSosResolvedAt       = () => useSosStore((s) => s.resolvedAt);
export const useSosNearestPolice    = () => useSosStore((s) => s.nearestPoliceStation);
export const useSosResumed          = () => useSosStore((s) => s.resumed);
export const useSosPingsSent        = () => useSosStore((s) => s.pingsSent);
export const useSosLastPingAt       = () => useSosStore((s) => s.lastPingAt);

/** True when an alert is live (active or resolving). */
export const useSosIsActive = () => useSosStore((s) => isLive(s.triggerStatus));

/** True when the SOS is terminal — show the summary screen. */
export const useSosIsTerminal = () => useSosStore((s) => isTerminal(s.triggerStatus));

/** Seconds since trigger (until resolve). */
export const useSosDuration = () =>
  useSosStore((s) => {
    if (!s.triggeredAt) return null;
    const endMs = s.resolvedAt ? new Date(s.resolvedAt).getTime() : Date.now();
    return Math.floor((endMs - new Date(s.triggeredAt).getTime()) / 1000);
  });
