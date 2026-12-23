/**
 * SafePune — SOS service
 * =======================
 * Lifecycle: trigger → (pings) → resolve | cancel. One open alert per user.
 *
 *   trigger  Pune-checked start position, nearest police station (PostGIS),
 *            insert, then SMS every emergency contact IN THE BACKGROUND: the
 *            HTTP response never waits for, or fails because of, an SMS.
 *            Per-contact results are appended to sos_alerts.contacts_notified
 *            and broadcast as sos:contacts_update.
 *   ping     owner only, ≤ 1 per second per alert, no Pune check (the person
 *            may be moved out of the city), broadcast sos:location_update.
 *   resolve  owner or admin roles → resolved; contacts get a short "safe" SMS.
 *   cancel   owner only → cancelled; contacts get a "false alarm" SMS.
 *
 * Push notifications (FCM) are not implemented: SMS is the only channel.
 */

import { ApiError } from '@/lib/errors';
import { assertInPune } from '@/lib/geo';
import { sosLogger } from '@/lib/logger';
import { redis } from '@/lib/redis';
import { sns } from '@/lib/sns';
import { emitContactsUpdate, emitLocationUpdate, emitStatusUpdate } from '@/lib/sos-broadcast';
import { toSocketContact } from '@/models/sos.model';
import { UserModel } from '@/models/user.model';
import {
  sosRepository,
  type NearestPoliceStation,
  type OpenAlertSummary,
  type SosAlert,
  type SosContactNotification,
  type SosPing,
  type SosPingInput,
  type SosTriggerSource,
} from '@/repositories/sos.repo';
import { UserRole } from '@/types/user.types';

const SMS_TIMEOUT_MS      = 10_000;
const PING_MIN_INTERVAL_MS = 1_000;
const RECENT_PINGS_LIMIT  = 200;

export interface Actor {
  userId: string;
  role:   UserRole;
}

/** 409 for a second trigger; carries the open alert so the client can resume it. */
export class SosAlreadyActiveError extends ApiError {
  constructor(public readonly alert: SosAlert) {
    super(409, 'SOS_ALREADY_ACTIVE', 'You already have an active SOS alert');
  }
}

const isAdmin = (role: UserRole): boolean => UserModel.hasRole(role, UserRole.CityAdmin);

// ── Access ───────────────────────────────────────────────────────────────────

async function loadForViewer(alertId: string, actor: Actor): Promise<SosAlert> {
  const alert = await sosRepository.findById(alertId);
  if (!alert) throw new ApiError(404, 'SOS_NOT_FOUND', 'SOS alert not found');
  if (alert.userId !== actor.userId && !isAdmin(actor.role)) {
    throw new ApiError(403, 'FORBIDDEN', 'You cannot access this SOS alert');
  }
  return alert;
}

async function loadForOwner(alertId: string, actor: Actor): Promise<SosAlert> {
  const alert = await sosRepository.findById(alertId);
  if (!alert) throw new ApiError(404, 'SOS_NOT_FOUND', 'SOS alert not found');
  if (alert.userId !== actor.userId) throw new ApiError(403, 'FORBIDDEN', 'Only the person who raised this SOS can do that');
  return alert;
}

/** Can this user watch the alert's live room? (owner or admin roles) */
async function canWatch(alertId: string, actor: Actor): Promise<SosAlert | null> {
  const alert = await sosRepository.findById(alertId);
  if (!alert) return null;
  return alert.userId === actor.userId || isAdmin(actor.role) ? alert : null;
}

// ── Notifications (background) ───────────────────────────────────────────────

function formatDistance(m: number): string {
  return m < 1000 ? `${m} m` : `${(m / 1000).toFixed(1)} km`;
}

function mapsLink(lat: number, lng: number): string {
  return `https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
}

export function buildAlertSms(name: string, lat: number, lng: number, station: NearestPoliceStation | null): string {
  const police = station
    ? `Nearest police: ${station.name} (${formatDistance(station.distanceM)} away, ${station.phonePrimary}).`
    : 'Nearest police station unknown.';
  return `SafePune SOS: ${name} has raised an emergency alert. Location: ${mapsLink(lat, lng)} ${police} If you cannot reach them, call 112.`;
}

function buildFollowUpSms(name: string, kind: 'resolved' | 'cancelled'): string {
  return kind === 'resolved'
    ? `SafePune: ${name} has marked themselves safe. The SOS alert is closed.`
    : `SafePune: ${name} cancelled the SOS alert (false alarm). No action needed.`;
}

async function sendWithTimeout(phone: string, message: string): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      sns.sendSms(phone, message),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`SMS timed out after ${SMS_TIMEOUT_MS} ms`)), SMS_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function notifyContacts(alert: SosAlert, kind: SosContactNotification['kind']): Promise<void> {
  const [contacts, name] = await Promise.all([
    sosRepository.listSosContacts(alert.userId),
    sosRepository.findUserName(alert.userId),
  ]);
  const who = name ?? 'A SafePune user';
  if (contacts.length === 0) {
    sosLogger.warn({ alertId: alert.id, kind }, 'SOS has no emergency contacts to notify');
    return;
  }
  const message = kind === 'alert'
    ? buildAlertSms(who, alert.lastLat ?? alert.initialLat, alert.lastLng ?? alert.initialLng, alert.nearestPoliceStation)
    : buildFollowUpSms(who, kind);

  const results = await Promise.all(contacts.map(async (c): Promise<SosContactNotification> => {
    const base = { contactId: c.id, name: c.name, channel: 'sms' as const, kind };
    try {
      await sendWithTimeout(c.phone, message);
      return { ...base, status: 'sent', at: new Date().toISOString() };
    } catch (err) {
      const error = (err as Error).message.slice(0, 200);
      sosLogger.error({ alertId: alert.id, contactId: c.id, error }, 'SOS SMS failed');
      return { ...base, status: 'failed', error, at: new Date().toISOString() };
    }
  }));

  const all = await sosRepository.appendContactNotifications(alert.id, results);
  sosLogger.info(
    { alertId: alert.id, kind, sent: results.filter((r) => r.status === 'sent').length, failed: results.filter((r) => r.status === 'failed').length },
    'SOS contacts notified',
  );
  emitContactsUpdate({ sosAlertId: alert.id, contactsNotified: all.map(toSocketContact) });
}

/** Fire and forget: never throws, never delays the caller. */
function notifyInBackground(alert: SosAlert, kind: SosContactNotification['kind']): void {
  setImmediate(() => {
    notifyContacts(alert, kind).catch((err: Error) => {
      sosLogger.error({ alertId: alert.id, kind, err: err.message }, 'SOS notification job failed');
    });
  });
}

function broadcastStatus(alert: SosAlert): void {
  emitStatusUpdate({
    sosAlertId:  alert.id,
    status:      alert.status,
    resolvedAt:  alert.resolvedAt ? alert.resolvedAt.toISOString() : null,
    cancelledAt: alert.cancelledAt ? alert.cancelledAt.toISOString() : null,
  });
}

// ── Lifecycle ────────────────────────────────────────────────────────────────

async function trigger(actor: Actor, input: { triggerSource: SosTriggerSource; lat: number; lng: number }): Promise<SosAlert> {
  assertInPune(input.lat, input.lng);

  const existing = await sosRepository.findOpenByUser(actor.userId);
  if (existing) throw new SosAlreadyActiveError(existing);

  const nearest = await sosRepository.findNearestPoliceStation(input.lat, input.lng);
  const alert = await sosRepository.createAlert({ userId: actor.userId, ...input, nearest });
  if (!alert) {
    // Lost a race with a concurrent trigger: the unique index kept one alert.
    const winner = await sosRepository.findOpenByUser(actor.userId);
    if (winner) throw new SosAlreadyActiveError(winner);
    throw new ApiError(500, 'SOS_CREATE_FAILED', 'Could not create the SOS alert');
  }

  sosLogger.warn(
    { alertId: alert.id, userId: actor.userId, source: input.triggerSource, policeStation: nearest?.name, distanceM: nearest?.distanceM },
    'SOS triggered',
  );
  notifyInBackground(alert, 'alert');
  return alert;
}

/** Throttle: at most one ping per alert per second (Redis SET NX PX; fails open). */
async function takePingSlot(alertId: string): Promise<boolean> {
  try {
    const ok = await redis.client.set(`sos:ping:${alertId}`, '1', 'PX', PING_MIN_INTERVAL_MS, 'NX');
    return ok === 'OK';
  } catch (err) {
    sosLogger.warn({ alertId, err: (err as Error).message }, 'ping throttle unavailable — allowing ping');
    return true;
  }
}

async function recordPing(actor: Actor, alertId: string, ping: SosPingInput): Promise<SosPing> {
  const alert = await loadForOwner(alertId, actor);
  if (alert.status !== 'active' && alert.status !== 'resolving') {
    throw new ApiError(409, 'SOS_NOT_OPEN', `This SOS alert is ${alert.status}`);
  }
  if (!(await takePingSlot(alertId))) {
    throw new ApiError(429, 'PING_TOO_FAST', 'At most one location ping per second');
  }
  const stored = await sosRepository.insertPing(alertId, ping);
  if (!stored) throw new ApiError(409, 'SOS_NOT_OPEN', 'This SOS alert is no longer open');

  sosLogger.info({ alertId, lat: stored.lat, lng: stored.lng, accuracyM: stored.accuracyM }, 'SOS ping');
  emitLocationUpdate({
    sosAlertId:     alertId,
    lat:            stored.lat,
    lng:            stored.lng,
    accuracyMeters: stored.accuracyM,
    speedMps:       stored.speedMps,
    headingDeg:     stored.headingDeg,
    batteryLevel:   stored.batteryLevel,
    recordedAt:     stored.recordedAt.toISOString(),
  });
  return stored;
}

async function closeOrConflict(
  alert: SosAlert,
  to: 'resolved' | 'cancelled',
  opts: { resolvedBy?: string; cancelledReason?: string | null },
): Promise<SosAlert> {
  if (alert.status !== 'active' && alert.status !== 'resolving') {
    throw new ApiError(409, 'SOS_NOT_OPEN', `This SOS alert is already ${alert.status}`);
  }
  const closed = await sosRepository.closeAlert(alert.id, to, opts);
  if (!closed) throw new ApiError(409, 'SOS_NOT_OPEN', 'This SOS alert is no longer open');
  sosLogger.info({ alertId: alert.id, status: to }, 'SOS closed');
  broadcastStatus(closed);
  notifyInBackground(closed, to);
  return closed;
}

async function resolve(actor: Actor, alertId: string): Promise<SosAlert> {
  const alert = await loadForViewer(alertId, actor);
  return closeOrConflict(alert, 'resolved', { resolvedBy: actor.userId });
}

async function cancel(actor: Actor, alertId: string, reason: string | null): Promise<SosAlert> {
  const alert = await loadForOwner(alertId, actor);
  return closeOrConflict(alert, 'cancelled', { cancelledReason: reason });
}

async function get(actor: Actor, alertId: string): Promise<{ alert: SosAlert; recentPings: SosPing[] }> {
  const alert = await loadForViewer(alertId, actor);
  return { alert, recentPings: await sosRepository.recentPings(alertId, RECENT_PINGS_LIMIT) };
}

async function getMyOpen(actor: Actor): Promise<{ alert: SosAlert; recentPings: SosPing[] } | null> {
  const alert = await sosRepository.findOpenByUser(actor.userId);
  if (!alert) return null;
  return { alert, recentPings: await sosRepository.recentPings(alert.id, RECENT_PINGS_LIMIT) };
}

async function listOpen(limit: number): Promise<OpenAlertSummary[]> {
  return sosRepository.listOpen(limit);
}

export const sosService = {
  trigger,
  recordPing,
  resolve,
  cancel,
  get,
  getMyOpen,
  listOpen,
  canWatch,
  recentPings: (alertId: string) => sosRepository.recentPings(alertId, RECENT_PINGS_LIMIT),
};
