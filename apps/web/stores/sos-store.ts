/**
 * SafePune — SOS Store
 * ======================
 * LOCATION: apps/web/stores/sos-store.ts
 *
 * Zustand store for the SOS emergency feature. Owns all client-side state
 * for an active SOS event — trigger status, live location trail, contact
 * notification receipts, and the Socket.io connection lifecycle.
 *
 * ARCHITECTURE:
 *
 *   ┌─────────────────────────────────────────────────────┐
 *   │  SOS Button (FAB)  →  triggerSos()                  │
 *   │         ↓                                           │
 *   │  sosStore.status = 'triggering'                     │
 *   │         ↓                                           │
 *   │  POST /api/v1/sos  →  receives alertId              │
 *   │         ↓                                           │
 *   │  connectSocket(alertId)  →  socket joins room       │
 *   │         ↓                                           │
 *   │  startLocationPolling()  →  emits sos:ping events   │
 *   │         ↓    ↑                                      │
 *   │  socket receives sos:location_update → appendPing   │
 *   │         ↓                                           │
 *   │  resolveAlert() / cancelAlert()                     │
 *   │         ↓                                           │
 *   │  socket receives sos:status_update → status = done  │
 *   │         ↓                                           │
 *   │  disconnectSocket() + stopLocationPolling()          │
 *   └─────────────────────────────────────────────────────┘
 *
 * PERSISTENCE:
 *   The active alertId and location trail are persisted to sessionStorage
 *   so an SOS survives an accidental page refresh. The socket reconnects
 *   automatically on the next mount if an alertId is found in storage.
 *   Persisted state is cleared when the alert reaches a terminal status
 *   (resolved / cancelled) or when the user explicitly dismisses the
 *   post-SOS summary screen.
 *
 * SOCKET LIFECYCLE:
 *   The Socket.io connection is NOT persisted — it is a live object that
 *   must be re-established on every mount. `connectSocket()` checks for an
 *   existing connection before creating a new one (idempotent). The socket
 *   is stored in module-level state (outside Zustand) because Socket.io
 *   Socket objects are not serialisable and must not enter the store.
 *
 * GEOLOCATION POLLING:
 *   The Geolocation watchPosition API is started by `startLocationPolling()`
 *   and stopped by `stopLocationPolling()`. The watch ID is kept in module-
 *   level state alongside the socket. Each position update is debounced to
 *   MIN_PING_INTERVAL_MS before being emitted to the server — matching the
 *   server-side throttle in socket.ts.
 */

'use client';

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { io, Socket } from 'socket.io-client';
import type { SosAlertWireResponse } from '@/types/api.types';

interface BatteryManager {
  readonly level: number;
  addEventListener(type: 'levelchange', listener: () => void): void;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

/** Minimum milliseconds between emitted location pings. Matches server throttle. */
const MIN_PING_INTERVAL_MS = 5_000;

/** Maximum location pings kept in the trail (memory + sessionStorage budget). */
const MAX_TRAIL_LENGTH = 500;

/** Socket.io server URL. Points at the Express API, not the Next.js app. */
const SOCKET_URL = process.env.NEXT_PUBLIC_API_URL?.replace('/api', '') ?? 'http://localhost:5000';

/** How long to wait for a geolocation fix before giving up (ms). */
const GEO_TIMEOUT_MS = 10_000;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — TYPES
// ─────────────────────────────────────────────────────────────────────────────

export type SosTriggerStatus =
  | 'idle'          // No active SOS
  | 'triggering'    // POST /api/v1/sos in flight
  | 'active'        // Alert is live, socket connected, pings streaming
  | 'resolving'     // Server-side status is 'resolving' (responder en route)
  | 'resolved'      // Alert has been resolved — show summary screen
  | 'cancelled'     // Alert was cancelled — show brief confirmation
  | 'error';        // Something went wrong during trigger/connect

export type SosSocketStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'error';

export interface SosLocationPoint {
  lat:            number;
  lng:            number;
  accuracyMeters: number | null;
  batteryLevel:   number | null;
  recordedAt:     string; // ISO 8601
}

export interface SosContactNotificationStatus {
  contactId:    string;
  contactPhone: string;
  channel:      'sms' | 'push' | 'call';
  notifiedAt:   string;
  delivered:    boolean;
}

export interface NearestPoliceStation {
  id:           string;
  name:         string;
  phonePrimary: string | null;
  distanceKm:   number;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — STATE SHAPE
// ─────────────────────────────────────────────────────────────────────────────

interface SosPersistedState {
  /** UUID of the current/most-recent alert. Null when idle. */
  activeAlertId:        string | null;

  /** Client-side trigger status (mirrors but leads the server status). */
  triggerStatus:        SosTriggerStatus;

  /** Live location trail — append-only during an active SOS. */
  locationTrail:        SosLocationPoint[];

  /** Contact notification receipts populated from the alert's contacts_notified. */
  contactNotifications: SosContactNotificationStatus[];

  /** Nearest police station resolved when the alert was triggered. */
  nearestPoliceStation: NearestPoliceStation | null;

  /** Timestamp when the alert was triggered (ISO 8601). */
  triggeredAt:          string | null;

  /** Timestamp when the alert reached a terminal status. */
  resolvedAt:           string | null;
}

interface SosTransientState {
  /** Socket.io connection status (not persisted — re-established on mount). */
  socketStatus: SosSocketStatus;

  /** Most recent error message, if triggerStatus === 'error'. */
  errorMessage: string | null;

  /** Whether `startLocationPolling()` is currently running. */
  isPollingLocation: boolean;

  /** The most recent GPS position — kept for the UI compass / accuracy ring. */
  currentPosition: SosLocationPoint | null;
}

interface SosActions {
  /**
   * Trigger an SOS alert. Calls POST /api/v1/sos, then connects the socket.
   *
   * @param triggerSource  How the SOS was activated (mirrors SosTriggerSource)
   * @param accessToken    JWT access token to authenticate the socket handshake
   */
  triggerSos: (
    triggerSource: string,
    accessToken:   string,
  ) => Promise<void>;

  /**
   * Mark the alert as resolved. Calls POST /api/v1/sos/:id/resolve.
   * On success, tears down the socket and stops location polling.
   */
  resolveAlert: () => Promise<void>;

  /**
   * Mark the alert as cancelled. Calls POST /api/v1/sos/:id/cancel.
   */
  cancelAlert: (reason?: string) => Promise<void>;

  /**
   * Connect the Socket.io client to the SOS room for `alertId`.
   * Idempotent — safe to call if already connected.
   *
   * @param alertId     UUID of the alert to join
   * @param accessToken JWT access token for socket handshake authentication
   */
  connectSocket: (alertId: string, accessToken: string) => void;

  /** Disconnect the Socket.io client and clean up event listeners. */
  disconnectSocket: () => void;

  /**
   * Start the browser Geolocation watchPosition loop.
   * Each position update emits a `sos:ping` event via the socket and
   * appends the point to the local trail.
   */
  startLocationPolling: () => void;

  /** Stop the Geolocation watchPosition loop. */
  stopLocationPolling: () => void;

  /**
   * Append a location ping to the local trail. Called both by the
   * Geolocation callback (owner's device) and by `sos:location_update`
   * socket events (viewer's store — watching someone else's trail).
   */
  appendPing: (ping: SosLocationPoint) => void;

  /**
   * Update contact notification statuses from the full
   * contacts_notified JSONB array returned by the API.
   */
  setContactNotifications: (notifications: SosContactNotificationStatus[]) => void;

  /**
   * If an alertId is present in persisted state on mount, reconnect the
   * socket and resume polling. Called by the SOS provider on mount.
   *
   * @param accessToken JWT access token for socket handshake
   */
  rehydrateSosSession: (accessToken: string) => Promise<void>;

  /**
   * Clear all SOS state — called after the user dismisses the post-SOS
   * summary screen, or on logout.
   */
  resetSos: () => void;
}

type SosStore = SosPersistedState & SosTransientState & SosActions;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — MODULE-LEVEL SOCKET STATE
// Not in Zustand — Socket objects are not serialisable.
// ─────────────────────────────────────────────────────────────────────────────

let _socket:           Socket | null = null;
let _watchId:          number | null = null;
let _lastPingAt:       number        = 0;
let _currentAlertId:   string | null = null;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — SAFE SESSIONSTORAGE ADAPTER
// ─────────────────────────────────────────────────────────────────────────────

const safeSessionStorage = {
  getItem: (name: string): string | null => {
    try {
      return typeof window !== 'undefined'
        ? window.sessionStorage.getItem(name)
        : null;
    } catch { return null; }
  },
  setItem: (name: string, value: string): void => {
    try {
      if (typeof window !== 'undefined')
        window.sessionStorage.setItem(name, value);
    } catch { /* blocked by privacy settings */ }
  },
  removeItem: (name: string): void => {
    try {
      if (typeof window !== 'undefined')
        window.sessionStorage.removeItem(name);
    } catch { /* ignored */ }
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — INITIAL STATE
// ─────────────────────────────────────────────────────────────────────────────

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
  isPollingLocation: false,
  currentPosition:   null,
};

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — STORE DEFINITION
// ─────────────────────────────────────────────────────────────────────────────

export const useSosStore = create<SosStore>()(
  persist(
    (set, get) => ({
      ...INITIAL_PERSISTED,
      ...INITIAL_TRANSIENT,

      // ── triggerSos ────────────────────────────────────────────────────────
      triggerSos: async (triggerSource, accessToken) => {
        if (typeof window === 'undefined') return;

        // Idempotency — if already active, reconnect the socket and resume
        const { triggerStatus, activeAlertId } = get();
        if (
          (triggerStatus === 'active' || triggerStatus === 'resolving') &&
          activeAlertId
        ) {
          get().connectSocket(activeAlertId, accessToken);
          get().startLocationPolling();
          return;
        }

        set({ triggerStatus: 'triggering', errorMessage: null });

        try {
          // Get current position before triggering
          const position = await getCurrentPositionAsync();

          const { apiPost } = await import('@/lib/api-client');

          const response = await apiPost<{
            alert: {
              id:                        string;
              nearest_police_station_id: string | null;
              triggered_at:              string;
              contacts_notified:         SosContactNotificationStatus[];
            };
          }>('/sos', {
            trigger_source: triggerSource,
            lat:            position.coords.latitude,
            lng:            position.coords.longitude,
          });

          const alert = response.alert;

          set({
            activeAlertId:        alert.id,
            triggerStatus:        'active',
            triggeredAt:          alert.triggered_at,
            contactNotifications: alert.contacts_notified ?? [],
            locationTrail:        [{
              lat:            position.coords.latitude,
              lng:            position.coords.longitude,
              accuracyMeters: position.coords.accuracy ?? null,
              batteryLevel:   null,
              recordedAt:     new Date().toISOString(),
            }],
          });

          _currentAlertId = alert.id;

          get().connectSocket(alert.id, accessToken);
          get().startLocationPolling();

        } catch (err) {
          set({
            triggerStatus: 'error',
            errorMessage:  err instanceof Error
              ? err.message
              : 'Failed to trigger SOS. Please call emergency services directly.',
          });
        }
      },

      // ── resolveAlert ──────────────────────────────────────────────────────
      resolveAlert: async () => {
        const { activeAlertId } = get();
        if (!activeAlertId) return;

        try {
          const { apiPost } = await import('@/lib/api-client');
          await apiPost<SosAlertWireResponse>(`/sos/${activeAlertId}/resolve`);

          set({
            triggerStatus: 'resolved',
            resolvedAt:    new Date().toISOString(),
          });

          get().stopLocationPolling();
          // Socket stays connected briefly so the summary screen can show
          // the final status update from sos:status_update
          setTimeout(() => get().disconnectSocket(), 3000);

        } catch (err) {
          set({
            errorMessage: err instanceof Error ? err.message : 'Failed to resolve alert',
          });
        }
      },

      // ── cancelAlert ───────────────────────────────────────────────────────
      cancelAlert: async (reason) => {
        const { activeAlertId } = get();
        if (!activeAlertId) return;

        try {
          const { apiPost } = await import('@/lib/api-client');
          await apiPost<SosAlertWireResponse>(`/sos/${activeAlertId}/cancel`, {
            cancelled_reason: reason ?? 'Cancelled by user',
          });

          set({
            triggerStatus: 'cancelled',
            resolvedAt:    new Date().toISOString(),
          });

          get().stopLocationPolling();
          setTimeout(() => get().disconnectSocket(), 3000);

        } catch (err) {
          set({
            errorMessage: err instanceof Error ? err.message : 'Failed to cancel alert',
          });
        }
      },

      // ── connectSocket ─────────────────────────────────────────────────────
      connectSocket: (alertId, accessToken) => {
        // Idempotency — don't create a second socket for the same alert
        if (_socket?.connected && _currentAlertId === alertId) return;

        // Tear down any existing stale socket
        if (_socket) {
          _socket.removeAllListeners();
          _socket.disconnect();
          _socket = null;
        }

        set({ socketStatus: 'connecting' });
        _currentAlertId = alertId;

        const socket = io(SOCKET_URL, {
          auth:        { token: accessToken },
          transports:  ['websocket', 'polling'],
          reconnection: true,
          reconnectionAttempts: 10,
          reconnectionDelay:    1000,
          reconnectionDelayMax: 8000,
        });

        _socket = socket;

        // ── Socket lifecycle events ─────────────────────────────────────────

        socket.on('connect', () => {
          set({ socketStatus: 'connected' });

          // Join the alert room
          socket.emit(
            'sos:join',
            { sosAlertId: alertId },
            (ack: { ok: boolean; data?: { recentPings: SosLocationPoint[] } }) => {
              if (ack.ok && ack.data?.recentPings) {
                // Populate the trail with the server's history on join
                set({ locationTrail: ack.data.recentPings });
              }
            },
          );
        });

        socket.on('disconnect', (reason) => {
          set({ socketStatus: 'disconnected' });

          // If the server forcibly disconnected us, the alert may have been
          // resolved server-side — re-fetch status on next reconnect
          if (reason === 'io server disconnect') {
            socket.connect();
          }
        });

        socket.on('connect_error', (err: Error) => {
          set({
            socketStatus: 'error',
            errorMessage: `Connection failed: ${err.message}`,
          });
        });

        // ── SOS domain events ───────────────────────────────────────────────

        socket.on('sos:location_update', (payload: {
          sosAlertId:      string;
          lat:             number;
          lng:             number;
          accuracyMeters?: number;
          batteryLevel?:   number;
          recordedAt:      string;
        }) => {
          if (payload.sosAlertId !== alertId) return;

          get().appendPing({
            lat:            payload.lat,
            lng:            payload.lng,
            accuracyMeters: payload.accuracyMeters ?? null,
            batteryLevel:   payload.batteryLevel ?? null,
            recordedAt:     payload.recordedAt,
          });
        });

        socket.on('sos:status_update', (payload: {
          sosAlertId: string;
          status:     string;
          resolvedAt?: string;
        }) => {
          if (payload.sosAlertId !== alertId) return;

          const terminalStatuses = ['resolved', 'cancelled'] as const;
          const isTerminal = terminalStatuses.includes(
            payload.status as typeof terminalStatuses[number]
          );

          set({
            triggerStatus: payload.status as SosTriggerStatus,
            ...(payload.resolvedAt ? { resolvedAt: payload.resolvedAt } : {}),
          });

          if (isTerminal) {
            get().stopLocationPolling();
          }
        });

        socket.on('sos:error', (payload: { code: string; message: string }) => {
          set({ errorMessage: payload.message });
        });
      },

      // ── disconnectSocket ──────────────────────────────────────────────────
      disconnectSocket: () => {
        if (!_socket) return;

        const alertId = _currentAlertId;
        if (alertId) {
          _socket.emit('sos:leave', { sosAlertId: alertId });
        }

        _socket.removeAllListeners();
        _socket.disconnect();
        _socket        = null;
        _currentAlertId = null;

        set({ socketStatus: 'disconnected' });
      },

      // ── startLocationPolling ──────────────────────────────────────────────
      startLocationPolling: () => {
        if (typeof window === 'undefined' || !navigator.geolocation) return;
        if (_watchId !== null) return; // Already polling

        set({ isPollingLocation: true });

        _watchId = navigator.geolocation.watchPosition(
          (position) => {
            const now = Date.now();

            const point: SosLocationPoint = {
              lat:            position.coords.latitude,
              lng:            position.coords.longitude,
              accuracyMeters: position.coords.accuracy ?? null,
              batteryLevel:   null,
              recordedAt:     new Date().toISOString(),
            };

            // Always update current position (for the accuracy ring UI)
            set({ currentPosition: point });

            // Debounce actual ping emission
            if (now - _lastPingAt < MIN_PING_INTERVAL_MS) return;
            _lastPingAt = now;

            const { activeAlertId } = get();
            if (!activeAlertId || !_socket?.connected) return;

            const batteryLevel = getBatteryLevel();

            _socket.emit(
              'sos:ping',
              {
                sosAlertId:      activeAlertId,
                lat:             position.coords.latitude,
                lng:             position.coords.longitude,
                accuracyMeters:  position.coords.accuracy ?? undefined,
                batteryLevel:    batteryLevel ?? undefined,
              },
              (ack: { ok: boolean }) => {
                if (!ack.ok) {
                  // Server rejected the ping — log for debugging but
                  // don't surface to the user (the SOS remains active)
                  console.warn('[SOS] ping rejected by server');
                }
              },
            );
          },
          (err) => {
            set({
              isPollingLocation: false,
              errorMessage: `Location error: ${err.message}`,
            });
            _watchId = null;
          },
          {
            enableHighAccuracy: true,
            timeout:            GEO_TIMEOUT_MS,
            maximumAge:         0,       // Never use cached position during SOS
          },
        );
      },

      // ── stopLocationPolling ────────────────────────────────────────────────
      stopLocationPolling: () => {
        if (_watchId !== null) {
          navigator.geolocation.clearWatch(_watchId);
          _watchId = null;
        }
        set({ isPollingLocation: false });
      },

      // ── appendPing ────────────────────────────────────────────────────────
      appendPing: (ping) => {
        set((state) => {
          const trail = [...state.locationTrail, ping];
          // Trim to max length from the front (oldest entries removed)
          return {
            locationTrail: trail.length > MAX_TRAIL_LENGTH
              ? trail.slice(trail.length - MAX_TRAIL_LENGTH)
              : trail,
          };
        });
      },

      // ── setContactNotifications ───────────────────────────────────────────
      setContactNotifications: (notifications) => {
        set({ contactNotifications: notifications });
      },

      // ── rehydrateSosSession ───────────────────────────────────────────────
      rehydrateSosSession: async (accessToken) => {
        const { activeAlertId, triggerStatus } = get();

        // Only rehydrate if there is a persisted active/resolving session
        if (
          !activeAlertId ||
          (triggerStatus !== 'active' && triggerStatus !== 'resolving')
        ) return;

        try {
          const { apiGet } = await import('@/lib/api-client');

          const response = await apiGet<{
            alert: {
              status:            string;
              contacts_notified: SosContactNotificationStatus[];
              resolved_at:       string | null;
            };
          }>(`/sos/${activeAlertId}`);

          const { alert } = response;

          // If the server says it's terminal, don't reconnect
          if (alert.status === 'resolved' || alert.status === 'cancelled') {
            set({
              triggerStatus:        alert.status as SosTriggerStatus,
              resolvedAt:           alert.resolved_at,
              contactNotifications: alert.contacts_notified ?? [],
            });
            return;
          }

          // Still active — reconnect
          set({
            triggerStatus:        alert.status as SosTriggerStatus,
            contactNotifications: alert.contacts_notified ?? [],
          });

          get().connectSocket(activeAlertId, accessToken);
          get().startLocationPolling();

        } catch {
          // If we can't reach the API on rehydration, leave the persisted
          // state intact — the user may be in a tunnel. The socket will
          // reconnect when connectivity is restored.
        }
      },

      // ── resetSos ─────────────────────────────────────────────────────────
      resetSos: () => {
        get().stopLocationPolling();
        get().disconnectSocket();

        _lastPingAt     = 0;
        _currentAlertId = null;

        set({
          ...INITIAL_PERSISTED,
          ...INITIAL_TRANSIENT,
        });
      },
    }),

    // ── Persistence ────────────────────────────────────────────────────────
    {
      name:    'safepune-sos',
      storage: createJSONStorage(() => safeSessionStorage),

      partialize: (state): SosPersistedState => ({
        activeAlertId:        state.activeAlertId,
        triggerStatus:        state.triggerStatus,
        locationTrail:        state.locationTrail,
        contactNotifications: state.contactNotifications,
        nearestPoliceStation: state.nearestPoliceStation,
        triggeredAt:          state.triggeredAt,
        resolvedAt:           state.resolvedAt,
      }),

      onRehydrateStorage: () => (state) => {
        if (state) {
          // Always reset transient fields on rehydration
          state.socketStatus      = 'disconnected';
          state.errorMessage      = null;
          state.isPollingLocation = false;
          state.currentPosition   = null;
        }
      },

      version: 1,
    },
  ),
);

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8 — INTERNAL HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Promisified wrapper around the Geolocation API's one-shot `getCurrentPosition`.
 * Used to get the initial position before triggering the SOS alert.
 */
function getCurrentPositionAsync(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !navigator.geolocation) {
      reject(new Error('Geolocation is not available on this device'));
      return;
    }

    navigator.geolocation.getCurrentPosition(
      resolve,
      (err) => reject(new Error(`Could not get your location: ${err.message}`)),
      { enableHighAccuracy: true, timeout: GEO_TIMEOUT_MS, maximumAge: 0 },
    );
  });
}

/**
 * Read the battery level from the Battery Status API (where available).
 * Returns a 0–100 integer, or null if the API is not supported.
 * Used to populate the `battery_level` field in location pings so contacts
 * can see if the user's device is about to die.
 */
function getBatteryLevel(): number | null {
  try {
    const nav = navigator as Navigator & {
      // Battery API returns a BatteryManager which includes events like
      // levelchange in addition to the level property.
      getBattery?: () => Promise<BatteryManager>;
    };
    // Battery API is async — we use a cached level if available.
    // The initial call to getBattery() is made by the SOS provider on mount
    // and the result is stored in a module-level cache here.
    const cached = _cachedBatteryLevel;
    if (cached !== null) return cached;

    // Kick off the async fetch for next time
    if (typeof nav.getBattery === 'function') {
      nav.getBattery().then((battery) => {
        _cachedBatteryLevel = Math.round(battery.level * 100);
      }).catch(() => { _cachedBatteryLevel = null; });
    }

    return null;
  } catch {
    return null;
  }
}

let _cachedBatteryLevel: number | null = null;

/**
 * Pre-fetch the battery level so it's available synchronously when the
 * first location ping fires. Called once by the SOS provider on mount.
 */
export async function prefetchBatteryLevel(): Promise<void> {
  try {
    const nav = navigator as Navigator & {
      getBattery?: () => Promise<BatteryManager>;
    };
    if (typeof nav.getBattery === 'function') {
      const battery         = await nav.getBattery();
      _cachedBatteryLevel   = Math.round(battery.level * 100);

      // Update cache whenever the battery level changes
      battery.addEventListener('levelchange', () => {
        _cachedBatteryLevel = Math.round(battery.level * 100);
      });
    }
  } catch {
    _cachedBatteryLevel = null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 9 — SELECTOR HOOKS
// ─────────────────────────────────────────────────────────────────────────────

export const useSosStatus       = () => useSosStore((s) => s.triggerStatus);
export const useSosAlertId      = () => useSosStore((s) => s.activeAlertId);
export const useSosSocketStatus = () => useSosStore((s) => s.socketStatus);
export const useSosTrail        = () => useSosStore((s) => s.locationTrail);
export const useSosLastPosition = () => useSosStore((s) =>
  s.locationTrail.length > 0
    ? s.locationTrail[s.locationTrail.length - 1]
    : null
);
export const useSosCurrentPosition  = () => useSosStore((s) => s.currentPosition);
export const useSosContacts         = () => useSosStore((s) => s.contactNotifications);
export const useSosErrorMessage     = () => useSosStore((s) => s.errorMessage);
export const useSosIsPolling        = () => useSosStore((s) => s.isPollingLocation);
export const useSosTriggeredAt      = () => useSosStore((s) => s.triggeredAt);
export const useSosResolvedAt       = () => useSosStore((s) => s.resolvedAt);

/** True when an alert is in a live, non-terminal state. */
export const useSosIsActive = () =>
  useSosStore((s) => s.triggerStatus === 'active' || s.triggerStatus === 'resolving');

/** True when the SOS is in a terminal state — show the summary screen. */
export const useSosIsTerminal = () =>
  useSosStore((s) => s.triggerStatus === 'resolved' || s.triggerStatus === 'cancelled');

/** Derived: duration string for the SOS timer display. */
export const useSosDuration = () =>
  useSosStore((s) => {
    if (!s.triggeredAt) return null;
    const startMs = new Date(s.triggeredAt).getTime();
    const endMs   = s.resolvedAt
      ? new Date(s.resolvedAt).getTime()
      : Date.now();
    return Math.floor((endMs - startMs) / 1000); // seconds
  });