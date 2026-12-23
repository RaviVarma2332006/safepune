/**
 * SafePune — SOS Service
 * ========================
 * LOCATION: apps/api/src/services/sos.service.ts
 *
 * Core business logic for the SOS emergency feature. Zero Express types —
 * pure business logic callable from controllers, tests, or scripts.
 *
 * FLOWS IMPLEMENTED:
 *   1. triggerSos         — activate an emergency alert, notify contacts
 *   2. sendLocationPing   — append a live location update to an active alert
 *   3. resolveAlert       — mark an alert resolved, notify contacts
 *   4. cancelAlert        — mark an alert cancelled (false alarm)
 *   5. getAlertStatus     — fetch the current alert with latest ping trail
 *   6. getActiveAlerts    — admin: list all currently active alerts
 *
 * EXTERNAL DEPENDENCIES (must exist with these signatures):
 *
 *   import { userRepository } from '@/repositories/user.repository';
 *     findById(id): Promise<User | null>
 *     — used to verify the triggering user exists and is active
 *
 *   import { sns } from '@/lib/sns';
 *     sendSms(phone: string, message: string): Promise<void>
 *     — used to notify emergency contacts via SMS
 *
 *   Optionally:
 *   import { fcm } from '@/lib/fcm';
 *     sendPushNotification(token: string, title: string, body: string): Promise<void>
 *     — used if the emergency contact also has a SafePune account with an FCM token.
 *     If this module does not yet exist, set ENABLE_PUSH_NOTIFICATIONS = false
 *     in the constants section below and the push path is safely skipped.
 *
 * SOS LIFECYCLE:
 *
 *   trigger()   →  status: 'active'
 *       ↓
 *   (location pings stream in via socket.ts)
 *       ↓
 *   resolve()   →  status: 'resolved'
 *    OR
 *   cancel()    →  status: 'cancelled'
 *
 *   Re-triggering while an alert is already active returns the existing
 *   alert rather than creating a parallel one (idempotent trigger).
 *
 * REDIS KEYS USED (all under the 'sp:' prefix from lib/redis.ts):
 *   sos:active:{userId}   — alertId of the user's current active/resolving
 *                           alert, TTL = SOS_ACTIVE_TTL_SECONDS. Used as a
 *                           fast pre-check before the DB query, and as a
 *                           circuit breaker: if the DB write succeeded but
 *                           the key is absent, treat as no active alert and
 *                           let the DB query confirm. Redis here is an
 *                           optimistic cache, not the source of truth.
 */

import { sosRepository, SosAlert, SosStatus, SosTriggerSource, SosContactNotification } from '@/repositories/sos.repo';
import { userRepository } from '@/repositories/user.repository';
import { sns } from '@/lib/sns';
import { redis } from '@/lib/redis';
import { db } from '@/lib/db';
import { emitSosStatusUpdate } from '@/lib/socket';
import { sosLogger } from '@/lib/logger';
import { UserRole } from '@/types/user.types';
import { UserModel } from '@/models/user.model';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * TTL for the sos:active:{userId} Redis key. Set to 24 hours — well beyond
 * any realistic SOS duration. The key is explicitly deleted on resolve/cancel,
 * so the TTL is a safety net for abandoned alerts (e.g. device died).
 */
const SOS_ACTIVE_TTL_SECONDS = 24 * 60 * 60;

/**
 * Set to false if lib/fcm.ts does not yet exist. When false, the push
 * notification branch is skipped entirely and only SMS is attempted.
 */
const ENABLE_PUSH_NOTIFICATIONS = false;

/**
 * Maximum location pings returned by getAlertStatus for the trail.
 * Keeps the payload reasonable for clients rendering the map polyline.
 */
const STATUS_TRAIL_LIMIT = 200;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — ERROR CLASSES
// ─────────────────────────────────────────────────────────────────────────────

export class SosServiceError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(message: string, code: string, status: number) {
    super(message);
    this.name  = 'SosServiceError';
    this.code  = code;
    this.status = status;
  }
}

/** The authenticated user does not exist or has been deactivated. */
export class SosUserNotFoundError extends SosServiceError {
  constructor() {
    super('User account not found or is inactive', 'USER_NOT_FOUND', 404);
    this.name = 'SosUserNotFoundError';
  }
}

/** Alert does not exist in the database. */
export class SosAlertNotFoundError extends SosServiceError {
  constructor(alertId: string) {
    super(`SOS alert ${alertId} not found`, 'ALERT_NOT_FOUND', 404);
    this.name = 'SosAlertNotFoundError';
  }
}

/**
 * An operation that requires an active alert (sendLocationPing, resolve,
 * cancel) was called but the alert is already in a terminal state.
 */
export class SosAlertNotActiveError extends SosServiceError {
  constructor(currentStatus: SosStatus) {
    super(
      `SOS alert is already ${currentStatus} — no further updates are accepted`,
      'ALERT_NOT_ACTIVE',
      409,
    );
    this.name = 'SosAlertNotActiveError';
  }
}

/**
 * The caller is not the owner of the alert and does not have sufficient
 * role to perform this action.
 */
export class SosForbiddenError extends SosServiceError {
  constructor() {
    super(
      'You do not have permission to perform this action on this alert',
      'FORBIDDEN',
      403,
    );
    this.name = 'SosForbiddenError';
  }
}

/** A location ping arrived outside the Pune city bounding box. */
export class SosOutOfBoundsError extends SosServiceError {
  constructor() {
    super(
      'Coordinates are outside the Pune city bounding box',
      'OUT_OF_BOUNDS',
      422,
    );
    this.name = 'SosOutOfBoundsError';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — SHARED TYPES
// ─────────────────────────────────────────────────────────────────────────────

export interface TriggerSosInput {
  userId:        string;
  triggerSource: SosTriggerSource;
  lat:           number;
  lng:           number;
}

export interface SendLocationPingInput {
  userId:         string;
  sosAlertId:     string;
  lat:            number;
  lng:            number;
  accuracyMeters?: number;
  batteryLevel?:   number;
}

export interface ResolveAlertInput {
  alertId:    string;
  resolvedBy: string;
  resolverRole: UserRole;
}

export interface CancelAlertInput {
  alertId:         string;
  cancelledBy:     string;
  cancellerRole:   UserRole;
  cancelledReason?: string;
}

export interface AlertStatusResult {
  alert: SosAlert;
  recentPings: Array<{
    lat:            number;
    lng:            number;
    accuracyMeters: number | null;
    batteryLevel:   number | null;
    recordedAt:     Date;
  }>;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — CONTACT NOTIFICATION (shared by trigger + resolve)
// ─────────────────────────────────────────────────────────────────────────────

interface EmergencyContactRow {
  id:               string;
  contact_name:     string;
  contact_phone:    string;
  contact_user_id:  string | null;
  fcm_token:        string | null;
}

/**
 * Fetch all emergency contacts for a user that have `notify_on_sos = TRUE`.
 * Returns raw rows because SMS and push use different fields from them.
 */
async function fetchSosContacts(userId: string): Promise<EmergencyContactRow[]> {
  const result = await db.query<EmergencyContactRow>(
    `
    SELECT
      ec.id,
      ec.contact_name,
      ec.contact_phone,
      ec.contact_user_id,
      u.fcm_token
    FROM emergency_contacts ec
    LEFT JOIN users u ON u.id = ec.contact_user_id AND u.is_active = TRUE
    WHERE ec.user_id = $1
      AND ec.notify_on_sos = TRUE
    ORDER BY ec.priority_order ASC
    LIMIT 5
    `,
    [userId],
  );
  return result.rows;
}

/**
 * Send an SMS notification to a single emergency contact and record the
 * outcome in sos_alerts.contacts_notified.
 *
 * Deliberately does NOT throw on SMS failure — a failed notification is
 * logged and recorded (delivered: false) but must not abort the overall
 * SOS activation or roll back the transaction. A failed SMS is a degraded
 * outcome, not a fatal one.
 */
async function notifyContactBySms(
  alertId:  string,
  contact:  EmergencyContactRow,
  message:  string,
): Promise<void> {
  let delivered = false;

  try {
    await sns.sendSms(contact.contact_phone, message);
    delivered = true;
    sosLogger.info(
      { alertId, contactPhone: contact.contact_phone },
      'SOS SMS notification delivered',
    );
  } catch (err) {
    sosLogger.error(
      { alertId, contactPhone: contact.contact_phone, err: (err as Error).message },
      'SOS SMS notification failed',
    );
  }

  const notification: SosContactNotification = {
    contactId:    contact.id,
    contactPhone: contact.contact_phone,
    channel:      'sms',
    notifiedAt:   new Date().toISOString(),
    delivered,
  };

  await sosRepository.recordContactNotification(alertId, notification);
}

/**
 * Attempt a Firebase push notification for contacts who are SafePune users
 * with a registered FCM token. Skipped entirely when
 * ENABLE_PUSH_NOTIFICATIONS is false.
 */
async function notifyContactByPush(
  alertId:  string,
  contact:  EmergencyContactRow,
  title:    string,
  body:     string,
): Promise<void> {
  if (!ENABLE_PUSH_NOTIFICATIONS || !contact.fcm_token) return;

  let delivered = false;

  try {
    // Dynamic import so the module is not required when push is disabled
    const { fcm } = await import('@/lib/fcm');
    await fcm.sendPushNotification(contact.fcm_token, title, body);
    delivered = true;
    sosLogger.info(
      { alertId, contactUserId: contact.contact_user_id },
      'SOS push notification delivered',
    );
  } catch (err) {
    sosLogger.error(
      { alertId, contactUserId: contact.contact_user_id, err: (err as Error).message },
      'SOS push notification failed',
    );
  }

  const notification: SosContactNotification = {
    contactId:    contact.id,
    contactPhone: contact.contact_phone,
    channel:      'push',
    notifiedAt:   new Date().toISOString(),
    delivered,
  };

  await sosRepository.recordContactNotification(alertId, notification);
}

/**
 * Notify all SOS contacts for a user. Fires SMS and push for each contact
 * concurrently (Promise.allSettled — individual failures do not abort others).
 *
 * @param alertId   The newly created or updated alert
 * @param userId    The alert owner
 * @param smsText   Full SMS message body
 * @param pushTitle Push notification title (ignored when push is disabled)
 * @param pushBody  Push notification body  (ignored when push is disabled)
 */
async function notifyAllContacts(
  alertId:   string,
  userId:    string,
  smsText:   string,
  pushTitle: string,
  pushBody:  string,
): Promise<void> {
  const contacts = await fetchSosContacts(userId);

  if (contacts.length === 0) {
    sosLogger.warn({ alertId, userId }, 'SOS triggered but user has no SOS contacts configured');
    return;
  }

  await Promise.allSettled(
    contacts.flatMap((contact) => [
      notifyContactBySms(alertId, contact, smsText),
      notifyContactByPush(alertId, contact, pushTitle, pushBody),
    ]),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — PUNE BOUNDS VALIDATION
// ─────────────────────────────────────────────────────────────────────────────

const PUNE_BOUNDS = {
  minLat: 18.43, maxLat: 18.63,
  minLng: 73.73, maxLng: 73.99,
};

function assertInPune(lat: number, lng: number): void {
  if (
    lat < PUNE_BOUNDS.minLat || lat > PUNE_BOUNDS.maxLat ||
    lng < PUNE_BOUNDS.minLng || lng > PUNE_BOUNDS.maxLng
  ) {
    throw new SosOutOfBoundsError();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — FLOW 1: TRIGGER SOS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Activate an emergency alert.
 *
 * IDEMPOTENT: if the user already has an active or resolving alert, the
 * existing alert is returned immediately without creating a duplicate, and
 * without re-notifying contacts. The client should treat the returned alert
 * as "the current SOS session" regardless of whether it was just created.
 * This handles double-taps, network retries, and brief disconnections.
 *
 * On a genuinely new alert:
 *   1. Find the nearest police station (for the alert record + UI display)
 *   2. Create the sos_alerts row
 *   3. Write the Redis key sos:active:{userId}
 *   4. Notify all SOS contacts via SMS (and push, if enabled) — concurrently,
 *      failures are logged but do not abort activation
 *
 * @returns { alert, isExisting } — isExisting = true if a prior active alert
 *          was returned rather than a new one being created
 *
 * @throws SosUserNotFoundError if the user doesn't exist / is inactive
 * @throws SosOutOfBoundsError  if the coordinates are outside Pune
 *
 * @example
 * const { alert, isExisting } = await sosService.triggerSos({
 *   userId: req.user.sub,
 *   triggerSource: SosTriggerSource.Button,
 *   lat: 18.5236,
 *   lng: 73.8478,
 * });
 */
async function triggerSos(
  input: TriggerSosInput,
): Promise<{ alert: SosAlert; isExisting: boolean }> {
  const { userId, triggerSource, lat, lng } = input;

  assertInPune(lat, lng);

  // ── Verify the user exists and is active ─────────────────────────────────
  const user = await userRepository.findById(userId);
  if (!user || !user.isActive) throw new SosUserNotFoundError();

  // ── Idempotency check — fast Redis path ──────────────────────────────────
  const cachedAlertId = await redis.get<string>(`sos:active:${userId}`);
  if (cachedAlertId) {
    const existing = await sosRepository.findById(cachedAlertId);
    if (
      existing &&
      (existing.status === SosStatus.Active || existing.status === SosStatus.Resolving)
    ) {
      sosLogger.info(
        { userId, alertId: existing.id, source: 'redis_cache' },
        'SOS trigger — returning existing active alert',
      );
      return { alert: existing, isExisting: true };
    }
    // Cache was stale (alert already resolved/cancelled) — fall through to create
    await redis.del(`sos:active:${userId}`);
  }

  // ── DB-level idempotency check ────────────────────────────────────────────
  const dbExisting = await sosRepository.findActiveAlertForUser(userId);
  if (dbExisting) {
    await redis.set(`sos:active:${userId}`, dbExisting.id, SOS_ACTIVE_TTL_SECONDS);
    sosLogger.info(
      { userId, alertId: dbExisting.id, source: 'db' },
      'SOS trigger — returning existing active alert',
    );
    return { alert: dbExisting, isExisting: true };
  }

  // ── Find nearest police station (non-blocking failure) ───────────────────
  let nearestPoliceStationId: string | null = null;
  try {
    const station = await sosRepository.findNearestPoliceStation(lat, lng);
    nearestPoliceStationId = station?.id ?? null;
  } catch (err) {
    // police_stations table may not exist yet — log but do NOT abort the SOS
    sosLogger.warn(
      { userId, lat, lng, err: (err as Error).message },
      'SOS trigger — failed to find nearest police station (non-fatal)',
    );
  }

  // ── Create the alert row ─────────────────────────────────────────────────
  const alert = await sosRepository.createAlert({
    userId,
    triggerSource,
    initialLat:             lat,
    initialLng:             lng,
    nearestPoliceStationId,
  });

  // ── Cache the new alert ID ───────────────────────────────────────────────
  await redis.set(`sos:active:${userId}`, alert.id, SOS_ACTIVE_TTL_SECONDS);

  sosLogger.info(
    { alertId: alert.id, userId, triggerSource, lat, lng },
    'SOS alert created',
  );

  // ── Notify contacts (fire-and-forget — errors are logged internally) ─────
  const gmapsLink = `https://maps.google.com/?q=${lat},${lng}`;
  const smsText = (
    `EMERGENCY — ${user.fullName} has triggered a safety SOS on SafePune.\n` +
    `Last known location: ${gmapsLink}\n` +
    `Open the SafePune app to track their live location.`
  );

  notifyAllContacts(
    alert.id,
    userId,
    smsText,
    'SafePune SOS Alert',
    `${user.fullName} has triggered an emergency SOS`,
  ).catch((err) => {
    sosLogger.error(
      { alertId: alert.id, err: (err as Error).message },
      'SOS notification batch failed unexpectedly',
    );
  });

  return { alert, isExisting: false };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — FLOW 2: SEND LOCATION PING
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Append a location ping to an active alert and broadcast it to all viewers
 * via Socket.io. This is the hot path — called every 5–10 seconds from the
 * user's device while an SOS is active.
 *
 * The actual socket.emit is handled by socket.ts's `sos:ping` event handler
 * (which also inserts the ping). This service-layer function exists for REST
 * clients (mobile apps that prefer HTTP over WebSocket for location updates,
 * or for testing). It does NOT double-insert — call ONE of:
 *   - socket.ts `sos:ping` event  (for WebSocket clients)
 *   - sosService.sendLocationPing (for REST clients)
 *
 * @throws SosAlertNotFoundError if the alertId does not exist
 * @throws SosForbiddenError     if the caller is not the alert owner
 * @throws SosAlertNotActiveError if the alert is already resolved/cancelled
 * @throws SosOutOfBoundsError   if the coordinates are outside Pune
 *
 * @example
 * const ping = await sosService.sendLocationPing({
 *   userId: req.user.sub,
 *   sosAlertId: alertId,
 *   lat: 18.524,
 *   lng: 73.851,
 *   accuracyMeters: 14.2,
 *   batteryLevel: 42,
 * });
 */
async function sendLocationPing(input: SendLocationPingInput) {
  const { userId, sosAlertId, lat, lng, accuracyMeters, batteryLevel } = input;

  assertInPune(lat, lng);

  const alert = await sosRepository.findById(sosAlertId);
  if (!alert) throw new SosAlertNotFoundError(sosAlertId);

  if (alert.userId !== userId) throw new SosForbiddenError();

  if (alert.status !== SosStatus.Active && alert.status !== SosStatus.Resolving) {
    throw new SosAlertNotActiveError(alert.status);
  }

  const ping = await sosRepository.insertLocationPing({
    sosAlertId,
    lat,
    lng,
    accuracyMeters: accuracyMeters ?? null,
    batteryLevel:   batteryLevel   ?? null,
  });

  // Broadcast to all WebSocket viewers of this alert
  try {
    const { getIO } = await import('@/lib/socket');
    getIO()
      .to(`sos:${sosAlertId}`)
      .emit('sos:location_update', {
        sosAlertId,
        lat:            ping.lat,
        lng:            ping.lng,
        accuracyMeters: ping.accuracyMeters ?? undefined,
        batteryLevel:   ping.batteryLevel   ?? undefined,
        recordedAt:     ping.recordedAt.toISOString(),
      });
  } catch (err) {
    // Socket.io not initialised (e.g. test environment) — non-fatal
    sosLogger.debug(
      { sosAlertId, err: (err as Error).message },
      'sendLocationPing — socket emit skipped (server not init)',
    );
  }

  return ping;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8 — FLOW 3: RESOLVE ALERT
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Mark an alert as resolved — the emergency is over.
 *
 * May be called by:
 *   - The alert's owner (self-resolve: "I'm safe now")
 *   - A city_admin or moderator (responder resolve)
 *
 * On success:
 *   - Status transitions to 'resolved'
 *   - Socket.io 'sos:status_update' is broadcast to the room
 *   - Contacts are notified via SMS that the user is safe
 *   - Redis key sos:active:{userId} is deleted
 *
 * @throws SosAlertNotFoundError if the alertId does not exist
 * @throws SosForbiddenError     if the caller is neither the owner nor an admin
 * @throws SosAlertNotActiveError if the alert is already in a terminal state
 *
 * @example
 * const resolved = await sosService.resolveAlert({
 *   alertId: req.params.id,
 *   resolvedBy: req.user.sub,
 *   resolverRole: req.user.role,
 * });
 */
async function resolveAlert(input: ResolveAlertInput): Promise<SosAlert> {
  const { alertId, resolvedBy, resolverRole } = input;

  const alert = await sosRepository.findById(alertId);
  if (!alert) throw new SosAlertNotFoundError(alertId);

  const isOwner = alert.userId === resolvedBy;
  const isAdmin = UserModel.hasRole(resolverRole, UserRole.CityAdmin);
  if (!isOwner && !isAdmin) throw new SosForbiddenError();

  if (alert.status === SosStatus.Resolved || alert.status === SosStatus.Cancelled) {
    throw new SosAlertNotActiveError(alert.status);
  }

  const resolved = await sosRepository.updateStatus(alertId, SosStatus.Resolved, {
    resolvedBy,
  });

  // ── Real-time broadcast ───────────────────────────────────────────────────
  emitSosStatusUpdate(alertId, SosStatus.Resolved, resolved.resolvedAt?.toISOString());

  // ── Clear Redis cache ─────────────────────────────────────────────────────
  await redis.del(`sos:active:${alert.userId}`);

  sosLogger.info({ alertId, resolvedBy, isOwner, isAdmin }, 'SOS alert resolved');

  // ── Notify contacts that the user is safe ─────────────────────────────────
  const user = await userRepository.findById(alert.userId);
  if (user) {
    const smsText = (
      `SafePune update: ${user.fullName} has marked their emergency as resolved. ` +
      `They are safe. No further action is needed.`
    );
    notifyAllContacts(
      alertId, alert.userId, smsText,
      'SafePune — Emergency Resolved',
      `${user.fullName} has resolved their SOS alert`,
    ).catch((err) => {
      sosLogger.error(
        { alertId, err: (err as Error).message },
        'Resolve-notification batch failed unexpectedly',
      );
    });
  }

  return resolved;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 9 — FLOW 4: CANCEL ALERT
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Mark an alert as cancelled — false alarm or accidental trigger.
 *
 * Only the alert's OWNER may cancel their own alert. Admins should use
 * resolveAlert() rather than cancel — cancellation implies the alert was not
 * a genuine emergency, which is not a determination an admin should make on
 * behalf of the user.
 *
 * On success:
 *   - Status transitions to 'cancelled'
 *   - Socket.io 'sos:status_update' is broadcast
 *   - A brief SMS is sent to contacts explaining the cancellation
 *   - Redis key is deleted
 *
 * @throws SosAlertNotFoundError if the alertId does not exist
 * @throws SosForbiddenError     if the caller is not the alert owner
 * @throws SosAlertNotActiveError if the alert is already in a terminal state
 *
 * @example
 * const cancelled = await sosService.cancelAlert({
 *   alertId: req.params.id,
 *   cancelledBy: req.user.sub,
 *   cancellerRole: req.user.role,
 *   cancelledReason: 'Accidental trigger',
 * });
 */
async function cancelAlert(input: CancelAlertInput): Promise<SosAlert> {
  const { alertId, cancelledBy, cancellerRole, cancelledReason } = input;

  const alert = await sosRepository.findById(alertId);
  if (!alert) throw new SosAlertNotFoundError(alertId);

  // Only the owner can cancel — admins should use resolveAlert
  if (alert.userId !== cancelledBy) throw new SosForbiddenError();

  if (alert.status === SosStatus.Resolved || alert.status === SosStatus.Cancelled) {
    throw new SosAlertNotActiveError(alert.status);
  }

  const cancelled = await sosRepository.updateStatus(alertId, SosStatus.Cancelled, {
    resolvedBy:      cancelledBy,
    cancelledReason: cancelledReason ?? 'Cancelled by user',
  });

  emitSosStatusUpdate(alertId, SosStatus.Cancelled, cancelled.resolvedAt?.toISOString());

  await redis.del(`sos:active:${alert.userId}`);

  sosLogger.info({ alertId, cancelledBy, cancelledReason }, 'SOS alert cancelled');

  const user = await userRepository.findById(alert.userId);
  if (user) {
    const reason = cancelledReason ? ` (Reason: ${cancelledReason})` : '';
    const smsText = (
      `SafePune update: ${user.fullName}'s SOS alert has been cancelled${reason}. ` +
      `They are safe. No further action is needed.`
    );
    notifyAllContacts(
      alertId, alert.userId, smsText,
      'SafePune — SOS Cancelled',
      `${user.fullName} has cancelled their SOS alert`,
    ).catch((err) => {
      sosLogger.error(
        { alertId, err: (err as Error).message },
        'Cancel-notification batch failed unexpectedly',
      );
    });
  }

  return cancelled;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 10 — FLOW 5: GET ALERT STATUS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Fetch the current state of an alert together with its most recent location
 * trail. Used by the REST polling fallback for clients that cannot maintain
 * a WebSocket connection.
 *
 * Authorization is NOT checked here — the controller must call
 * sosRepository.canUserAccessAlert() before calling this. Keeping auth
 * out of the service allows the same function to be used by the WebSocket
 * join handler (which does its own auth check) without double-querying.
 *
 * @throws SosAlertNotFoundError if no alert with this ID exists
 *
 * @example
 * // In the controller, AFTER authorization check:
 * const status = await sosService.getAlertStatus(alertId);
 * res.json({ success: true, data: status });
 */
async function getAlertStatus(alertId: string): Promise<AlertStatusResult> {
  const alert = await sosRepository.findById(alertId);
  if (!alert) throw new SosAlertNotFoundError(alertId);

  const pings = await sosRepository.findRecentPings(alertId, STATUS_TRAIL_LIMIT);

  return {
    alert,
    recentPings: pings.map((p) => ({
      lat:            p.lat,
      lng:            p.lng,
      accuracyMeters: p.accuracyMeters,
      batteryLevel:   p.batteryLevel,
      recordedAt:     p.recordedAt,
    })),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 11 — FLOW 6: GET ACTIVE ALERTS (admin only)
// ─────────────────────────────────────────────────────────────────────────────

export interface ActiveAlertsResult {
  alerts: Array<{
    id:          string;
    userId:      string;
    status:      SosStatus;
    lastLat:     number;
    lastLng:     number;
    triggeredAt: Date;
    durationMs:  number;
  }>;
  total: number;
}

/**
 * List all currently active or resolving alerts across all users.
 * Restricted to city_admin and above — enforced in the controller via
 * requireRole(), not here. Returns a lightweight summary (no ping trail)
 * so an admin dashboard can show all alerts on a map without fetching
 * hundreds of pings per alert.
 *
 * @param limit Max rows to return (default 50, max 200)
 *
 * @example
 * const { alerts, total } = await sosService.getActiveAlerts(50);
 */
async function getActiveAlerts(limit = 50): Promise<ActiveAlertsResult> {
  const clampedLimit = Math.min(Math.max(limit, 1), 200);

  const result = await db.query<{
    id:           string;
    user_id:      string;
    status:       string;
    last_lat:     string | number;
    last_lng:     string | number;
    triggered_at: Date;
    total_count:  string | number;
  }>(
    `
    SELECT
      id,
      user_id,
      status,
      last_lat,
      last_lng,
      triggered_at,
      COUNT(*) OVER () AS total_count
    FROM sos_alerts
    WHERE status IN ('active', 'resolving')
    ORDER BY triggered_at DESC
    LIMIT $1
    `,
    [clampedLimit],
  );

  const now    = Date.now();
  const total  = result.rows.length > 0 ? Number(result.rows[0].total_count) : 0;

  return {
    total,
    alerts: result.rows.map((row) => ({
      id:          row.id,
      userId:      row.user_id,
      status:      row.status as SosStatus,
      lastLat:     Number(row.last_lat),
      lastLng:     Number(row.last_lng),
      triggeredAt: row.triggered_at,
      durationMs:  now - new Date(row.triggered_at).getTime(),
    })),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 12 — NAMED EXPORT OBJECT
// ─────────────────────────────────────────────────────────────────────────────

export const sosService = {
  triggerSos,
  sendLocationPing,
  resolveAlert,
  cancelAlert,
  getAlertStatus,
  getActiveAlerts,
} as const;