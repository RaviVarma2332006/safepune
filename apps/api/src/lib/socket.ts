/**
 * SafePune — Socket.io server (live SOS)
 * =======================================
 * Attached to the same HTTP server as Express (server.ts → initSocketServer).
 *
 * AUTH (contract D2): the handshake is authenticated from the httpOnly
 *   `access_token` cookie (browsers: `withCredentials: true`). Tools may pass
 *   `auth: { token }` instead. Missing/invalid tokens are rejected with a
 *   connect_error whose message is the error code and `data` is
 *   `{ code, message }`.
 * CORS: lib/origins.ts with credentials, same rule as the REST API.
 * ROOMS: `sos:{alertId}`. Only the alert's owner or admin roles
 *   (city_admin, moderator, super_admin) may join.
 *
 * EVENTS (camelCase payloads, contract D6)
 *   client → server
 *     sos:join  { sosAlertId }                      ack { ok, alert, recentPings } | { ok:false, error }
 *     sos:leave { sosAlertId }                      ack { ok }
 *     sos:ping  { sosAlertId, lat, lng, accuracyMeters?, speedMps?, headingDeg?, batteryLevel?, recordedAt? }
 *                                                   ack { ok, ping } | { ok:false, error }
 *   server → room
 *     sos:location_update { sosAlertId, lat, lng, accuracyMeters, speedMps, headingDeg, batteryLevel, recordedAt }
 *     sos:status_update   { sosAlertId, status, resolvedAt, cancelledAt }
 *     sos:contacts_update { sosAlertId, contactsNotified[] }
 *   (broadcasts live in lib/sos-broadcast.ts; REST pings and socket pings
 *    both go through sosService.recordPing, so both broadcast.)
 */

import type { Server as HttpServer } from 'http';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import type { ZodTypeAny, z } from 'zod';

import { env } from '@/lib/env';
import { ApiError } from '@/lib/errors';
import { jwt, AuthTokenError } from '@/lib/jwt';
import { sosLogger } from '@/lib/logger';
import { corsOrigin } from '@/lib/origins';
import { redis } from '@/lib/redis';
import { isAccessTokenRevoked } from '@/lib/token-denylist';
import { setBroadcastServer, sosRoom } from '@/lib/sos-broadcast';
import { toSocketAlert, toSocketPing } from '@/models/sos.model';
import { SocketJoinSchema, SocketPingSchema } from '@/schemas/sos.schema';
import { sosService } from '@/services/sos.service';
import type { JwtPayload } from '@/types/user.types';

const ACCESS_COOKIE = 'access_token';

interface SocketData {
  user: JwtPayload;
}

type SosSocket = Socket<Record<string, never>, Record<string, never>, Record<string, never>, SocketData>;

interface AckError { ok: false; error: { code: string; message: string } }
type Ack = (response: object) => void;

let io: SocketIOServer | null = null;
let pubClient: ReturnType<typeof redis.client.duplicate> | null = null;
let subClient: ReturnType<typeof redis.client.duplicate> | null = null;

// ── Handshake auth ───────────────────────────────────────────────────────────

/** Read one cookie from a raw Cookie header (no dependency needed for one value). */
export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const raw = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(raw) || null;
    } catch {
      return raw || null;
    }
  }
  return null;
}

function handshakeToken(socket: Socket): string | null {
  const explicit: unknown = socket.handshake.auth?.token;
  if (typeof explicit === 'string' && explicit.trim() !== '') return explicit.trim();
  return readCookie(socket.handshake.headers.cookie, ACCESS_COOKIE);
}

function authError(code: string, message: string): Error & { data: { code: string; message: string } } {
  return Object.assign(new Error(code), { data: { code, message } });
}

function authenticateSocket(socket: Socket, next: (err?: Error) => void): void {
  const token = handshakeToken(socket);
  if (!token) {
    sosLogger.warn({ socketId: socket.id }, 'socket rejected: no access token');
    next(authError('UNAUTHENTICATED', 'Log in first: no access_token cookie or auth.token in the handshake'));
    return;
  }
  let payload: JwtPayload;
  try {
    payload = jwt.verifyAccessToken(token);
  } catch (err) {
    const code = err instanceof AuthTokenError ? err.code : 'INVALID_TOKEN';
    sosLogger.warn({ socketId: socket.id, code }, 'socket rejected: bad access token');
    next(authError(code, 'Access token is invalid or expired'));
    return;
  }
  // Logged-out tokens (lib/token-denylist.ts) can't open a socket either.
  void isAccessTokenRevoked(payload).then((revoked) => {
    if (revoked) {
      sosLogger.warn({ socketId: socket.id }, 'socket rejected: access token revoked');
      next(authError('TOKEN_REVOKED', 'This session has been logged out'));
      return;
    }
    (socket as SosSocket).data.user = payload;
    next();
  });
}

// ── Handlers ─────────────────────────────────────────────────────────────────

function toAckError(err: unknown): AckError {
  if (err instanceof ApiError) return { ok: false, error: { code: err.code, message: err.message } };
  sosLogger.error({ err: (err as Error).message }, 'socket handler failed');
  return { ok: false, error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } };
}

function parsePayload<S extends ZodTypeAny>(schema: S, payload: unknown): z.output<S> {
  const r = schema.safeParse(payload);
  if (!r.success) {
    const first = r.error.issues[0];
    throw new ApiError(400, 'VALIDATION_ERROR', first ? `${first.path.join('.') || 'payload'}: ${first.message}` : 'Invalid payload');
  }
  return r.data;
}

/** socket.io acks are optional; ignore calls without one. */
function safeAck(ack: unknown): Ack {
  return typeof ack === 'function' ? (ack as Ack) : () => undefined;
}

function registerHandlers(socket: SosSocket): void {
  const user = socket.data.user;
  const actor = { userId: user.sub, role: user.role };

  socket.on('sos:join', async (payload: unknown, ackFn: unknown) => {
    const ack = safeAck(ackFn);
    try {
      const { sosAlertId } = parsePayload(SocketJoinSchema, payload);
      const alert = await sosService.canWatch(sosAlertId, actor);
      if (!alert) {
        sosLogger.warn({ userId: user.sub, sosAlertId }, 'socket join refused');
        ack({ ok: false, error: { code: 'FORBIDDEN', message: 'You cannot watch this SOS alert' } });
        return;
      }
      await socket.join(sosRoom(sosAlertId));
      const pings = await sosService.recentPings(sosAlertId);
      sosLogger.info({ userId: user.sub, role: user.role, sosAlertId }, 'socket joined SOS room');
      ack({ ok: true, alert: toSocketAlert(alert), recentPings: pings.map(toSocketPing) });
    } catch (err) {
      ack(toAckError(err));
    }
  });

  socket.on('sos:leave', async (payload: unknown, ackFn: unknown) => {
    const ack = safeAck(ackFn);
    try {
      const { sosAlertId } = parsePayload(SocketJoinSchema, payload);
      await socket.leave(sosRoom(sosAlertId));
      ack({ ok: true });
    } catch (err) {
      ack(toAckError(err));
    }
  });

  socket.on('sos:ping', async (payload: unknown, ackFn: unknown) => {
    const ack = safeAck(ackFn);
    try {
      const p = parsePayload(SocketPingSchema, payload);
      const ping = await sosService.recordPing(actor, p.sosAlertId, {
        lat:          p.lat,
        lng:          p.lng,
        accuracyM:    p.accuracyMeters ?? null,
        speedMps:     p.speedMps ?? null,
        headingDeg:   p.headingDeg ?? null,
        batteryLevel: p.batteryLevel ?? null,
        recordedAt:   p.recordedAt ? new Date(p.recordedAt) : null,
      });
      ack({ ok: true, ping: toSocketPing(ping) });
    } catch (err) {
      ack(toAckError(err));
    }
  });
}

// ── Lifecycle ────────────────────────────────────────────────────────────────

async function attachRedisAdapter(server: SocketIOServer): Promise<void> {
  try {
    // Dedicated connections: a subscriber can't run normal commands. No key
    // prefix: adapter channels are not keys.
    pubClient = redis.client.duplicate({ keyPrefix: '' });
    subClient = redis.client.duplicate({ keyPrefix: '' });
    await Promise.all([pubClient.connect(), subClient.connect()]);
    server.adapter(createAdapter(pubClient, subClient));
    sosLogger.info('socket.io Redis adapter attached');
  } catch (err) {
    sosLogger.warn({ err: (err as Error).message }, 'socket.io Redis adapter unavailable — using in-memory adapter (single instance only)');
    pubClient?.disconnect();
    subClient?.disconnect();
    pubClient = subClient = null;
  }
}

export async function initSocketServer(httpServer: HttpServer): Promise<SocketIOServer> {
  if (io) return io;
  io = new SocketIOServer(httpServer, {
    cors: { origin: corsOrigin, credentials: true },
    pingInterval: 25_000,
    pingTimeout:  20_000,
  });
  await attachRedisAdapter(io);

  io.use(authenticateSocket);
  io.on('connection', (socket) => {
    const s = socket as SosSocket;
    sosLogger.info({ socketId: s.id, userId: s.data.user.sub }, 'socket connected');
    registerHandlers(s);
    s.on('disconnect', (reason) => sosLogger.debug({ socketId: s.id, reason }, 'socket disconnected'));
  });

  setBroadcastServer(io);
  return io;
}

/** Disconnect clients and close socket.io (this also closes the HTTP server it is attached to). */
export async function closeSocketServer(): Promise<void> {
  if (!io) return;
  const server = io;
  io = null;
  setBroadcastServer(null);
  server.disconnectSockets(true);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await Promise.allSettled([pubClient?.quit(), subClient?.quit()]);
  pubClient = subClient = null;
  sosLogger.info('socket.io server closed');
}
