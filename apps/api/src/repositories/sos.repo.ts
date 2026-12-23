/**
 * SafePune — SOS repository (sos_alerts, sos_location_pings, plus the reads
 * an alert needs from police_stations, emergency_contacts and users).
 * Schema: migrations 007 + 012. Parameterized SQL only.
 */

import { db } from '@/lib/db';

export type SosStatus = 'active' | 'resolving' | 'resolved' | 'cancelled';
export const SOS_STATUSES: readonly SosStatus[] = ['active', 'resolving', 'resolved', 'cancelled'];
/** Statuses that count as "the user's open alert" (one per user, enforced by uq_sos_one_open_per_user). */
export const OPEN_SOS_STATUSES: readonly SosStatus[] = ['active', 'resolving'];

export const SOS_TRIGGER_SOURCES = ['button', 'shake', 'voice_command', 'widget', 'auto_checkin_miss'] as const;
export type SosTriggerSource = (typeof SOS_TRIGGER_SOURCES)[number];

export interface SosContactNotification {
  contactId: string;
  name:      string;
  channel:   'sms';
  /** What the message said: the alert itself, or the follow-up after resolve/cancel. */
  kind:      'alert' | 'resolved' | 'cancelled';
  status:    'sent' | 'failed';
  error?:    string;
  at:        string;
}

export interface NearestPoliceStation {
  id:           string;
  name:         string;
  phonePrimary: string;
  distanceM:    number;
}

export interface SosAlert {
  id:                 string;
  userId:             string;
  status:             SosStatus;
  triggerSource:      SosTriggerSource;
  initialLat:         number;
  initialLng:         number;
  lastLat:            number | null;
  lastLng:            number | null;
  lastPingAt:         Date | null;
  nearestPoliceStation: NearestPoliceStation | null;
  contactsNotified:   SosContactNotification[];
  triggeredAt:        Date;
  resolvedAt:         Date | null;
  resolvedBy:         string | null;
  cancelledAt:        Date | null;
  cancelledReason:    string | null;
  createdAt:          Date;
  updatedAt:          Date;
}

export interface SosPingInput {
  lat:          number;
  lng:          number;
  accuracyM:    number | null;
  speedMps:     number | null;
  headingDeg:   number | null;
  batteryLevel: number | null;
  recordedAt:   Date | null;
}

export interface SosPing {
  lat:          number;
  lng:          number;
  accuracyM:    number | null;
  speedMps:     number | null;
  headingDeg:   number | null;
  batteryLevel: number | null;
  recordedAt:   Date;
}

export interface SosContact {
  id:            string;
  name:          string;
  phone:         string;
  priorityOrder: number;
}

export interface OpenAlertSummary {
  id:          string;
  userId:      string;
  userName:    string;
  status:      SosStatus;
  lastLat:     number;
  lastLng:     number;
  lastPingAt:  Date | null;
  triggeredAt: Date;
}

// ── Row mapping ──────────────────────────────────────────────────────────────

interface AlertRow {
  id: string;
  user_id: string;
  status: SosStatus;
  trigger_source: SosTriggerSource;
  latitude: string;            // NUMERIC → string in pg
  longitude: string;
  last_lat: number | null;
  last_lng: number | null;
  last_ping_at: Date | null;
  nearest_police_station_id: string | null;
  nearest_police_distance_m: number | null;
  ps_name: string | null;
  ps_phone: string | null;
  contacts_notified: SosContactNotification[];
  triggered_at: Date;
  resolved_at: Date | null;
  resolved_by: string | null;
  cancelled_at: Date | null;
  cancelled_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

const ALERT_COLUMNS = `
  a.id, a.user_id, a.status, a.trigger_source, a.latitude, a.longitude,
  a.last_lat, a.last_lng, a.last_ping_at,
  a.nearest_police_station_id, a.nearest_police_distance_m,
  ps.name AS ps_name, ps.phone_primary AS ps_phone,
  a.contacts_notified, a.triggered_at, a.resolved_at, a.resolved_by,
  a.cancelled_at, a.cancelled_reason, a.created_at, a.updated_at`;

const ALERT_FROM = `sos_alerts a LEFT JOIN police_stations ps ON ps.id = a.nearest_police_station_id`;

function toAlert(r: AlertRow): SosAlert {
  return {
    id:            r.id,
    userId:        r.user_id,
    status:        r.status,
    triggerSource: r.trigger_source,
    initialLat:    Number(r.latitude),
    initialLng:    Number(r.longitude),
    lastLat:       r.last_lat,
    lastLng:       r.last_lng,
    lastPingAt:    r.last_ping_at,
    nearestPoliceStation: r.nearest_police_station_id && r.ps_name
      ? {
          id:           r.nearest_police_station_id,
          name:         r.ps_name,
          phonePrimary: r.ps_phone ?? '',
          distanceM:    r.nearest_police_distance_m ?? 0,
        }
      : null,
    contactsNotified: r.contacts_notified ?? [],
    triggeredAt:     r.triggered_at,
    resolvedAt:      r.resolved_at,
    resolvedBy:      r.resolved_by,
    cancelledAt:     r.cancelled_at,
    cancelledReason: r.cancelled_reason,
    createdAt:       r.created_at,
    updatedAt:       r.updated_at,
  };
}

interface PingRow {
  lat: number;
  lng: number;
  accuracy_m: number | null;
  speed_mps: number | null;
  heading_deg: number | null;
  battery_level: number | null;
  recorded_at: Date;
}

function toPing(r: PingRow): SosPing {
  return {
    lat:          r.lat,
    lng:          r.lng,
    accuracyM:    r.accuracy_m,
    speedMps:     r.speed_mps,
    headingDeg:   r.heading_deg,
    batteryLevel: r.battery_level,
    recordedAt:   r.recorded_at,
  };
}

/** Postgres unique_violation — raised by uq_sos_one_open_per_user on a concurrent trigger. */
function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

// ── Queries ──────────────────────────────────────────────────────────────────

async function findNearestPoliceStation(lat: number, lng: number): Promise<NearestPoliceStation | null> {
  // KNN on the GIST index (<->), exact distance on geography (metres).
  const { rows } = await db.query<{ id: string; name: string; phone_primary: string; distance_m: number }>(
    `SELECT id, name, phone_primary,
            ROUND(ST_Distance(geom::geography, ST_SetSRID(ST_MakePoint($2::float8, $1::float8), 4326)::geography))::int AS distance_m
       FROM police_stations
      WHERE geom IS NOT NULL
      ORDER BY geom <-> ST_SetSRID(ST_MakePoint($2::float8, $1::float8), 4326)
      LIMIT 1`,
    [lat, lng],
  );
  const r = rows[0];
  return r ? { id: r.id, name: r.name, phonePrimary: r.phone_primary, distanceM: r.distance_m } : null;
}

async function findById(alertId: string): Promise<SosAlert | null> {
  const { rows } = await db.query<AlertRow>(
    `SELECT ${ALERT_COLUMNS} FROM ${ALERT_FROM} WHERE a.id = $1`,
    [alertId],
  );
  return rows[0] ? toAlert(rows[0]) : null;
}

async function findOpenByUser(userId: string): Promise<SosAlert | null> {
  const { rows } = await db.query<AlertRow>(
    `SELECT ${ALERT_COLUMNS} FROM ${ALERT_FROM}
      WHERE a.user_id = $1 AND a.status = ANY($2::sos_alert_status[])
      ORDER BY a.triggered_at DESC LIMIT 1`,
    [userId, OPEN_SOS_STATUSES],
  );
  return rows[0] ? toAlert(rows[0]) : null;
}

/**
 * Insert a new active alert. Returns null when the user already has an open
 * alert (the partial unique index caught a concurrent trigger).
 */
async function createAlert(input: {
  userId: string;
  triggerSource: SosTriggerSource;
  lat: number;
  lng: number;
  nearest: NearestPoliceStation | null;
}): Promise<SosAlert | null> {
  try {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO sos_alerts
         (user_id, trigger_source, latitude, longitude, location,
          last_lat, last_lng, nearest_police_station_id, nearest_police_distance_m, status, triggered_at)
       VALUES ($1, $2::sos_trigger_source, $3::float8, $4::float8, ST_SetSRID(ST_MakePoint($4::float8, $3::float8), 4326),
               $3::float8, $4::float8, $5::uuid, $6::int, 'active', NOW())
       RETURNING id`,
      [input.userId, input.triggerSource, input.lat, input.lng,
       input.nearest?.id ?? null, input.nearest?.distanceM ?? null],
    );
    return findById(rows[0].id);
  } catch (err) {
    if (isUniqueViolation(err)) return null;
    throw err;
  }
}

/**
 * Store a ping and move the alert's last position, in one statement, only
 * while the alert is open. Returns null when the alert is not open (or gone).
 */
async function insertPing(alertId: string, p: SosPingInput): Promise<SosPing | null> {
  const { rows } = await db.query<PingRow>(
    `WITH open_alert AS (
       UPDATE sos_alerts
          SET last_lat = $2::float8, last_lng = $3::float8, last_ping_at = COALESCE($8::timestamptz, NOW()), updated_at = NOW()
        WHERE id = $1 AND status = ANY($9::sos_alert_status[])
        RETURNING id
     )
     INSERT INTO sos_location_pings (alert_id, lat, lng, accuracy_m, speed_mps, heading_deg, battery_level, recorded_at)
     SELECT id, $2::float8, $3::float8, $4::real, $5::real, $6::real, $7::smallint, COALESCE($8::timestamptz, NOW()) FROM open_alert
     RETURNING lat, lng, accuracy_m, speed_mps, heading_deg, battery_level, recorded_at`,
    [alertId, p.lat, p.lng, p.accuracyM, p.speedMps, p.headingDeg, p.batteryLevel,
     p.recordedAt ? p.recordedAt.toISOString() : null, OPEN_SOS_STATUSES],
  );
  return rows[0] ? toPing(rows[0]) : null;
}

async function recentPings(alertId: string, limit: number): Promise<SosPing[]> {
  // Newest `limit` pings, returned oldest first (trail order).
  const { rows } = await db.query<PingRow>(
    `SELECT * FROM (
       SELECT lat, lng, accuracy_m, speed_mps, heading_deg, battery_level, recorded_at
         FROM sos_location_pings WHERE alert_id = $1
        ORDER BY recorded_at DESC, id DESC LIMIT $2
     ) t ORDER BY recorded_at ASC`,
    [alertId, limit],
  );
  return rows.map(toPing);
}

/** Close an open alert. Returns null when it is not open any more. */
async function closeAlert(
  alertId: string,
  to: 'resolved' | 'cancelled',
  opts: { resolvedBy?: string; cancelledReason?: string | null },
): Promise<SosAlert | null> {
  const { rowCount } = await db.query(
    to === 'resolved'
      ? `UPDATE sos_alerts SET status = 'resolved', resolved_at = NOW(), resolved_by = $3, updated_at = NOW()
          WHERE id = $1 AND status = ANY($2::sos_alert_status[])`
      : `UPDATE sos_alerts SET status = 'cancelled', cancelled_at = NOW(), cancelled_reason = $3, updated_at = NOW()
          WHERE id = $1 AND status = ANY($2::sos_alert_status[])`,
    [alertId, OPEN_SOS_STATUSES, to === 'resolved' ? opts.resolvedBy ?? null : opts.cancelledReason ?? null],
  );
  return rowCount ? findById(alertId) : null;
}

/** Append per-contact results; returns the full list after the append. */
async function appendContactNotifications(alertId: string, entries: SosContactNotification[]): Promise<SosContactNotification[]> {
  const { rows } = await db.query<{ contacts_notified: SosContactNotification[] }>(
    `UPDATE sos_alerts SET contacts_notified = contacts_notified || $2::jsonb, updated_at = NOW()
      WHERE id = $1 RETURNING contacts_notified`,
    [alertId, JSON.stringify(entries)],
  );
  return rows[0]?.contacts_notified ?? [];
}

async function listSosContacts(userId: string): Promise<SosContact[]> {
  const { rows } = await db.query<{ id: string; contact_name: string; contact_phone: string; priority_order: number }>(
    `SELECT id, contact_name, contact_phone, priority_order
       FROM emergency_contacts
      WHERE user_id = $1 AND notify_on_sos = TRUE
      ORDER BY priority_order ASC, created_at ASC
      LIMIT 5`,
    [userId],
  );
  return rows.map((r) => ({ id: r.id, name: r.contact_name, phone: r.contact_phone, priorityOrder: r.priority_order }));
}

async function findUserName(userId: string): Promise<string | null> {
  const { rows } = await db.query<{ full_name: string }>(
    `SELECT full_name FROM users WHERE id = $1 AND deleted_at IS NULL`,
    [userId],
  );
  return rows[0]?.full_name ?? null;
}

async function listOpen(limit: number): Promise<OpenAlertSummary[]> {
  const { rows } = await db.query<{
    id: string; user_id: string; full_name: string; status: SosStatus;
    lat: number; lng: number; last_ping_at: Date | null; triggered_at: Date;
  }>(
    `SELECT a.id, a.user_id, u.full_name, a.status,
            COALESCE(a.last_lat, a.latitude::float8)  AS lat,
            COALESCE(a.last_lng, a.longitude::float8) AS lng,
            a.last_ping_at, a.triggered_at
       FROM sos_alerts a JOIN users u ON u.id = a.user_id
      WHERE a.status = ANY($1::sos_alert_status[])
      ORDER BY a.triggered_at DESC
      LIMIT $2`,
    [OPEN_SOS_STATUSES, limit],
  );
  return rows.map((r) => ({
    id: r.id, userId: r.user_id, userName: r.full_name, status: r.status,
    lastLat: r.lat, lastLng: r.lng, lastPingAt: r.last_ping_at, triggeredAt: r.triggered_at,
  }));
}

export const sosRepository = {
  findNearestPoliceStation,
  findById,
  findOpenByUser,
  createAlert,
  insertPing,
  recentPings,
  closeAlert,
  appendContactNotifications,
  listSosContacts,
  findUserName,
  listOpen,
};
