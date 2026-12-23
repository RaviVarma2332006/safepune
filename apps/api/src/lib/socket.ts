/**
 * SafePune — Socket.io Real-Time Server
 * ========================================
 * LOCATION: apps/api/src/lib/socket.ts
 *
 * Real-time transport for the SOS feature: live location sharing from the
 * alert owner's device to authorized viewers (emergency contacts, admins),
 * and status broadcasts (active → resolving → resolved/cancelled).
 *
 * ARCHITECTURE:
 *   - One Socket.io server attached to the same HTTP server as Express.
 *   - Redis adapter (@socket.io/redis-adapter) for horizontal scaling —
 *     `io.to(room).emit(...)` reaches sockets connected to ANY API instance,
 *     not just the one that received the emit call. Uses two dedicated
 *     duplicated Redis connections (pub/sub), since ioredis connections in
 *     subscribe mode cannot also issue normal commands.
 *   - JWT authentication via Socket.io middleware — reuses lib/jwt.ts, the
 *     same access tokens used by the REST API.
 *   - Room-per-alert model: room name `sos:{alertId}`. The alert owner's
 *     device and any authorized viewers join this room. Location pings and
 *     status changes are broadcast to the room.
 *
 * CLIENT CONNECTION:
 *   import { io } from 'socket.io-client';
 *   const socket = io(API_URL, { auth: { token: accessToken } });
 *
 * EVENTS (client → server):
 *   sos:join  { sosAlertId }                                  → ack
 *   sos:leave { sosAlertId }                                   (no ack)
 *   sos:ping  { sosAlertId, lat, lng, accuracyMeters?, batteryLevel? } → ack
 *
 * EVENTS (server → client):
 *   sos:location_update { sosAlertId, lat, lng, accuracyMeters?, recordedAt }
 *   sos:status_update   { sosAlertId, status, resolvedAt? }
 *   sos:error           { code, message }   (connection-level / unsolicited)
 *
 * SERVER-SIDE EMIT HELPERS (for REST controllers):
 *   emitSosStatusUpdate(alertId, payload) — call after updateStatus() so
 *   viewers see the change immediately without polling.
 *
 * USAGE IN server.ts (not yet wired — see note at bottom of file):
 *   import { initSocketServer, closeSocketServer } from '@/lib/socket';
 *   await initSocketServer(httpServer);
 *   // ... on shutdown:
 *   await closeSocketServer();
 */

import { Server as HttpServer } from 'http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';

import { env } from '@/lib/env';
import { redis } from '@/lib/redis';
import { jwt, AuthTokenError } from '@/lib/jwt';
import { sosLogger } from '@/lib/logger';
import { JwtPayload } from '@/types/user.types';
import {
  sosRepository,
  SosStatus,
  SosLocationPing,
} from '@/repositories/sos.repo';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Allowed CORS origins for Socket.io's initial handshake.
 * Kept in sync with the Express CORS configuration in app.ts — if you
 * change one, change the other. (A future refactor could move this to a
 * shared `lib/cors-origins.ts`.)
 */
const ALLOWED_ORIGINS = env.NODE_ENV === 'production'
  ? ['https://safepune.in', 'https://www.safepune.in', 'https://admin.safepune.in']
  : ['http://localhost:3000', 'http://localhost:3001'];

/** Pune city bounding box — same bounds enforced by pune_bounds_check() in SQL. */
const PUNE_BOUNDS = {
  minLat: 18.43, maxLat: 18.63,
  minLng: 73.73, maxLng: 73.99,
};

/**
 * Minimum time between accepted `sos:ping` events from a single socket.
 * A soft, per-instance throttle — protects the database from a buggy client
 * sending pings every animation frame. The mobile app should send pings
 * every 5–10 seconds; 2 seconds gives generous headroom.
 */
const MIN_PING_INTERVAL_MS = 2000;

/** Default number of historical pings sent to a viewer on `sos:join`. */
const JOIN_PING_TRAIL_LIMIT = 100;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — TYPED EVENT CONTRACTS
// Strongly typing the Socket.io server catches event-name typos and payload
// shape mismatches at compile time on both server and (if shared) client.
// ─────────────────────────────────────────────────────────────────────────────

/** Error codes emitted via 'sos:error' and ack failures. */
export type SosSocketErrorCode =
  | 'INVALID_PAYLOAD'
  | 'OUT_OF_BOUNDS'
  | 'ALERT_NOT_FOUND'
  | 'ALERT_NOT_ACTIVE'
  | 'FORBIDDEN'
  | 'SERVER_ERROR';

/** Generic acknowledgement shape for events that pass a callback. */
export interface SocketAck<T = undefined> {
  ok:    boolean;
  data?: T;
  error?: { code: SosSocketErrorCode; message: string };
}

export interface SosPingPayload {
  sosAlertId:      string;
  lat:             number;
  lng:             number;
  accuracyMeters?: number;
  batteryLevel?:   number;
}

export interface SosJoinPayload {
  sosAlertId: string;
}

export interface SosLeavePayload {
  sosAlertId: string;
}

export interface SosLocationUpdateEvent {
  sosAlertId:      string;
  lat:             number;
  lng:             number;
  accuracyMeters?: number;
  batteryLevel?:   number;
  recordedAt:      string; // ISO 8601
}

export interface SosStatusUpdateEvent {
  sosAlertId: string;
  status:     SosStatus;
  resolvedAt?: string; // ISO 8601, present for resolved/cancelled
}

export interface SosJoinAckData {
  status:     SosStatus;
  initialLat: number;
  initialLng: number;
  lastLat:    number;
  lastLng:    number;
  triggeredAt: string; // ISO 8601
  /** Location trail so far, oldest first — render immediately on join. */
  recentPings: Array<{
    lat: number;
    lng: number;
    accuracyMeters: number | null;
    recordedAt: string;
  }>;
}

/** Events the client may emit. */
interface ClientToServerEvents {
  'sos:join':  (payload: SosJoinPayload, ack: (response: SocketAck<SosJoinAckData>) => void) => void;
  'sos:leave': (payload: SosLeavePayload) => void;
  'sos:ping':  (payload: SosPingPayload, ack: (response: SocketAck) => void) => void;
}

/** Events the server may emit. */
interface ServerToClientEvents {
  'sos:location_update': (payload: SosLocationUpdateEvent) => void;
  'sos:status_update':   (payload: SosStatusUpdateEvent) => void;
  'sos:error':           (payload: { code: SosSocketErrorCode; message: string }) => void;
}

/** No inter-server events are used — the Redis adapter handles cross-instance routing transparently. */
type InterServerEvents = Record<string, never>;

/** Data attached to each authenticated socket. */
interface SocketData {
  user: JwtPayload;
}

/** Fully-typed Socket.io server type used throughout this module. */
type TypedSocketServer = SocketIOServer<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;

/** Fully-typed individual socket type. */
type TypedSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — MODULE STATE
// ─────────────────────────────────────────────────────────────────────────────

let io: TypedSocketServer | null = null;

/**
 * Redis connections dedicated to the Socket.io adapter. Created by
 * duplicating the shared client from lib/redis.ts (same connection options,
 * independent sockets) — a subscribing connection cannot also run normal
 * commands, so it cannot share the connection used by lib/redis.ts's
 * get/set/incr helpers.
 */
let pubClient: ReturnType<typeof redis.client.duplicate> | null = null;
let subClient: ReturnType<typeof redis.client.duplicate> | null = null;

/** Per-socket last-ping timestamp, for the MIN_PING_INTERVAL_MS throttle. */
const lastPingAt = new Map<string, number>();

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/** Room name for an alert's live channel. */
function roomForAlert(alertId: string): string {
  return `sos:${alertId}`;
}

/**
 * Extract a bearer token from a Socket.io handshake.
 * Checks `handshake.auth.token` (the documented client usage) first, then
 * falls back to an `Authorization: Bearer <token>` header for clients that
 * prefer setting headers (e.g. some WebView wrappers).
 */
function extractHandshakeToken(socket: TypedSocket): string | null {
  const authToken = socket.handshake.auth?.token;
  if (typeof authToken === 'string' && authToken.length > 0) {
    return authToken;
  }

  const header = socket.handshake.headers.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    return header.slice('Bearer '.length).trim();
  }

  return null;
}

/** Validate that a lat/lng pair falls within the Pune city bounding box. */
function isInPune(lat: number, lng: number): boolean {
  return (
    lat >= PUNE_BOUNDS.minLat && lat <= PUNE_BOUNDS.maxLat &&
    lng >= PUNE_BOUNDS.minLng && lng <= PUNE_BOUNDS.maxLng
  );
}

/** Build a typed ack error response. */
function ackError<T = undefined>(code: SosSocketErrorCode, message: string): SocketAck<T> {
  return { ok: false, error: { code, message } };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — AUTHENTICATION MIDDLEWARE
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Socket.io middleware: verify the access token and attach the decoded
 * payload to `socket.data.user`. Mirrors auth.middleware.ts's `authenticate`
 * but operates on the handshake rather than an HTTP request.
 *
 * On failure, calls `next(err)` with an Error whose `.data` field carries a
 * machine-readable code — the client receives this on the `connect_error`
 * event as `err.message` / `(err as any).data`.
 */
function socketAuthMiddleware(
  socket: TypedSocket,
  next: (err?: Error) => void,
): void {
  const token = extractHandshakeToken(socket);

  if (!token) {
    const err = new Error('Authentication required');
    (err as Error & { data?: unknown }).data = { code: 'MISSING_TOKEN' };
    next(err);
    return;
  }

  try {
    socket.data.user = jwt.verifyAccessToken(token);
    next();
  } catch (e) {
    const code = e instanceof AuthTokenError ? e.code : 'INVALID_TOKEN';
    const err  = new Error('Authentication failed');
    (err as Error & { data?: unknown }).data = { code };
    next(err);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — EVENT HANDLERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Handle `sos:join`. Authorizes the requester, joins the room, and replies
 * with the alert's current state + recent location trail so the viewer can
 * render immediately without a separate REST call.
 */
async function handleJoin(
  socket: TypedSocket,
  payload: SosJoinPayload,
  ack: (response: SocketAck<SosJoinAckData>) => void,
): Promise<void> {
  const { sosAlertId } = payload;

  if (!sosAlertId || typeof sosAlertId !== 'string') {
    ack(ackError('INVALID_PAYLOAD', 'sosAlertId is required'));
    return;
  }

  const alert = await sosRepository.findById(sosAlertId);
  if (!alert) {
    ack(ackError('ALERT_NOT_FOUND', 'No SOS alert exists with this ID'));
    return;
  }

  const authorized = await sosRepository.canUserAccessAlert(
    sosAlertId,
    socket.data.user.sub,
    socket.data.user.role,
  );

  if (!authorized) {
    sosLogger.warn(
      { userId: socket.data.user.sub, sosAlertId },
      'sos:join rejected — not authorized',
    );
    ack(ackError('FORBIDDEN', 'You are not authorized to view this alert'));
    return;
  }

  await socket.join(roomForAlert(sosAlertId));

  const recentPings = await sosRepository.findRecentPings(sosAlertId, JOIN_PING_TRAIL_LIMIT);

  sosLogger.info(
    { userId: socket.data.user.sub, sosAlertId, role: socket.data.user.role },
    'sos:join — viewer joined alert room',
  );

  ack({
    ok: true,
    data: {
      status:      alert.status,
      initialLat:  alert.initialLat,
      initialLng:  alert.initialLng,
      lastLat:     alert.lastLat,
      lastLng:     alert.lastLng,
      triggeredAt: alert.triggeredAt.toISOString(),
      recentPings: recentPings.map((p: SosLocationPing) => ({
        lat:            p.lat,
        lng:            p.lng,
        accuracyMeters: p.accuracyMeters,
        recordedAt:     p.recordedAt.toISOString(),
      })),
    },
  });
}

/**
 * Handle `sos:leave`. No authorization check needed — leaving a room you're
 * not in is a harmless no-op, and socket.io handles that natively.
 */
function handleLeave(socket: TypedSocket, payload: SosLeavePayload): void {
  if (!payload?.sosAlertId) return;
  socket.leave(roomForAlert(payload.sosAlertId));
}

/**
 * Handle `sos:ping`. Only the alert's OWNER may send pings — viewers are
 * read-only. Validates coordinates, applies the per-socket rate throttle,
 * persists the ping, and broadcasts it to everyone in the room (including
 * the sender, so the owner's own app can confirm the ping was received).
 */
async function handlePing(
  socket: TypedSocket,
  payload: SosPingPayload,
  ack: (response: SocketAck) => void,
): Promise<void> {
  const { sosAlertId, lat, lng, accuracyMeters, batteryLevel } = payload;

  // ── Payload validation ────────────────────────────────────────────────
  if (
    !sosAlertId ||
    typeof lat !== 'number' || typeof lng !== 'number' ||
    Number.isNaN(lat) || Number.isNaN(lng)
  ) {
    ack(ackError('INVALID_PAYLOAD', 'sosAlertId, lat, and lng are required numeric fields'));
    return;
  }

  if (!isInPune(lat, lng)) {
    ack(ackError('OUT_OF_BOUNDS', 'Coordinates are outside the Pune city bounding box'));
    return;
  }

  // ── Per-socket throttle ────────────────────────────────────────────────
  const now  = Date.now();
  const last = lastPingAt.get(socket.id) ?? 0;
  if (now - last < MIN_PING_INTERVAL_MS) {
    // Silently accept but don't process — avoids penalising a client that's
    // simply configured to send slightly too often. The ack still says ok
    // so the client doesn't treat this as an error and retry aggressively.
    ack({ ok: true });
    return;
  }
  lastPingAt.set(socket.id, now);

  // ── Ownership + status checks ────────────────────────────────────────
  const alert = await sosRepository.findById(sosAlertId);
  if (!alert) {
    ack(ackError('ALERT_NOT_FOUND', 'No SOS alert exists with this ID'));
    return;
  }

  if (alert.userId !== socket.data.user.sub) {
    sosLogger.warn(
      { userId: socket.data.user.sub, sosAlertId, ownerId: alert.userId },
      'sos:ping rejected — sender is not the alert owner',
    );
    ack(ackError('FORBIDDEN', 'Only the alert owner can send location pings'));
    return;
  }

  if (alert.status !== SosStatus.Active && alert.status !== SosStatus.Resolving) {
    ack(ackError('ALERT_NOT_ACTIVE', `Alert is ${alert.status} — pings are no longer accepted`));
    return;
  }

  // ── Persist and broadcast ────────────────────────────────────────────
  const ping = await sosRepository.insertLocationPing({
    sosAlertId,
    lat,
    lng,
    accuracyMeters: accuracyMeters ?? null,
    batteryLevel:   batteryLevel ?? null,
  });

  // The owner's own socket joins the room on first ping so they receive
  // the same broadcast (useful for multi-device — e.g. owner also has a
  // tablet open watching their own trail).
  await socket.join(roomForAlert(sosAlertId));

  const event: SosLocationUpdateEvent = {
    sosAlertId,
    lat:            ping.lat,
    lng:            ping.lng,
    accuracyMeters: ping.accuracyMeters ?? undefined,
    batteryLevel:   ping.batteryLevel ?? undefined,
    recordedAt:     ping.recordedAt.toISOString(),
  };

  // io.to() rather than socket.to() — reaches every socket in the room
  // across all instances via the Redis adapter, including this one.
  getIO().to(roomForAlert(sosAlertId)).emit('sos:location_update', event);

  ack({ ok: true });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — CONNECTION LIFECYCLE
// ─────────────────────────────────────────────────────────────────────────────

function registerConnectionHandlers(socketIo: TypedSocketServer): void {
  socketIo.on('connection', (socket: TypedSocket) => {
    sosLogger.info(
      { socketId: socket.id, userId: socket.data.user.sub },
      'Socket connected',
    );

    socket.on('sos:join', (payload, ack) => {
      handleJoin(socket, payload, ack).catch((err) => {
        sosLogger.error({ err, socketId: socket.id }, 'sos:join handler error');
        ack(ackError('SERVER_ERROR', 'An unexpected error occurred'));
      });
    });

    socket.on('sos:leave', (payload) => {
      handleLeave(socket, payload);
    });

    socket.on('sos:ping', (payload, ack) => {
      handlePing(socket, payload, ack).catch((err) => {
        sosLogger.error({ err, socketId: socket.id }, 'sos:ping handler error');
        ack(ackError('SERVER_ERROR', 'An unexpected error occurred'));
      });
    });

    socket.on('disconnect', (reason) => {
      lastPingAt.delete(socket.id);
      sosLogger.info(
        { socketId: socket.id, userId: socket.data.user.sub, reason },
        'Socket disconnected',
      );
    });
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8 — INITIALIZATION / SHUTDOWN
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Initialize the Socket.io server, attach it to the shared HTTP server, set
 * up the Redis adapter, register auth middleware, and wire connection
 * handlers.
 *
 * Must be called exactly once, after `db.checkConnection()` and
 * `redis.checkConnection()` have succeeded (it depends on `redis.client`
 * being connected so it can be duplicated).
 *
 * @param httpServer The shared http.Server instance (same one Express listens on)
 * @returns          The initialized Socket.io server
 *
 * @example
 * // in server.ts, after redis.checkConnection():
 * const server = http.createServer(app);
 * await initSocketServer(server);
 * server.listen(PORT);
 */
export async function initSocketServer(httpServer: HttpServer): Promise<TypedSocketServer> {
  if (io) {
    sosLogger.warn('initSocketServer called more than once — returning existing instance');
    return io;
  }

  io = new SocketIOServer<
    ClientToServerEvents,
    ServerToClientEvents,
    InterServerEvents,
    SocketData
  >(httpServer, {
    cors: {
      origin:      ALLOWED_ORIGINS,
      credentials: true,
    },
    // Allow both transports — some corporate/mobile networks block WebSocket
    // upgrades, in which case Socket.io falls back to long-polling.
    transports: ['websocket', 'polling'],
  });

  // ── Redis adapter for multi-instance broadcast ──────────────────────────
  pubClient = redis.client.duplicate();
  subClient = redis.client.duplicate();

  pubClient.on('error', (err: Error) => sosLogger.error({ err }, 'Socket.io Redis pub client error'));
  subClient.on('error', (err: Error) => sosLogger.error({ err }, 'Socket.io Redis sub client error'));

  await Promise.all([pubClient.connect(), subClient.connect()]);

  io.adapter(createAdapter(pubClient, subClient));

  // ── Auth + handlers ──────────────────────────────────────────────────────
  io.use(socketAuthMiddleware);
  registerConnectionHandlers(io);

  sosLogger.info('Socket.io server initialized with Redis adapter');
  console.log('✅  Socket.io ready (SOS real-time channel)');

  return io;
}

/**
 * Retrieve the initialized Socket.io server. Used by REST controllers
 * (e.g. sos.controller.ts) to emit events outside of a socket event handler.
 *
 * @throws Error if called before initSocketServer()
 *
 * @example
 * import { getIO } from '@/lib/socket';
 * getIO().to(`sos:${alertId}`).emit('sos:status_update', { sosAlertId: alertId, status: 'resolved' });
 */
export function getIO(): TypedSocketServer {
  if (!io) {
    throw new Error('Socket.io server has not been initialized — call initSocketServer() first');
  }
  return io;
}

/**
 * Broadcast a status change to everyone watching an alert.
 * Call this from sos.controller.ts immediately after
 * `sosRepository.updateStatus(...)` so viewers update in real time.
 *
 * @param alertId UUID of the alert
 * @param status  New status
 * @param resolvedAt ISO timestamp, required when status is resolved/cancelled
 *
 * @example
 * const updated = await sosRepository.updateStatus(alertId, SosStatus.Resolved, { resolvedBy: userId });
 * emitSosStatusUpdate(alertId, updated.status, updated.resolvedAt?.toISOString());
 */
export function emitSosStatusUpdate(
  alertId: string,
  status: SosStatus,
  resolvedAt?: string,
): void {
  getIO().to(roomForAlert(alertId)).emit('sos:status_update', {
    sosAlertId: alertId,
    status,
    ...(resolvedAt ? { resolvedAt } : {}),
  });
}

/**
 * Gracefully shut down the Socket.io server and its dedicated Redis
 * connections. Call from server.ts's graceful shutdown sequence, before
 * `redis.closeConnection()` and `db.closePool()`.
 *
 * @example
 * // in server.ts shutdown handler:
 * await closeSocketServer();
 * await redis.closeConnection();
 * await db.closePool();
 */
export async function closeSocketServer(): Promise<void> {
  if (!io) return;

  await new Promise<void>((resolve) => io!.close(() => resolve()));

  await Promise.all([
    pubClient?.quit(),
    subClient?.quit(),
  ]);

  io = null;
  pubClient = null;
  subClient = null;

  sosLogger.info('Socket.io server closed');
  console.log('✅  Socket.io closed');
}