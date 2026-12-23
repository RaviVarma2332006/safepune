/**
 * SafePune — SOS wire formats
 *   toWireAlert   REST (snake_case, contract section 10 / SOS)
 *   toSocketAlert socket.io ack payloads (camelCase, contract D6)
 */

import type { SosAlert, SosContactNotification, SosPing } from '@/repositories/sos.repo';

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

function wireContact(c: SosContactNotification) {
  return { contact_id: c.contactId, name: c.name, channel: c.channel, kind: c.kind, status: c.status, error: c.error ?? null, at: c.at };
}

export function toWireAlert(a: SosAlert) {
  return {
    id:               a.id,
    user_id:          a.userId,
    status:           a.status,
    trigger_source:   a.triggerSource,
    initial_lat:      a.initialLat,
    initial_lng:      a.initialLng,
    last_lat:         a.lastLat ?? a.initialLat,
    last_lng:         a.lastLng ?? a.initialLng,
    last_ping_at:     iso(a.lastPingAt),
    nearest_police_station: a.nearestPoliceStation
      ? {
          id:            a.nearestPoliceStation.id,
          name:          a.nearestPoliceStation.name,
          phone_primary: a.nearestPoliceStation.phonePrimary,
          distance_m:    a.nearestPoliceStation.distanceM,
        }
      : null,
    contacts_notified: a.contactsNotified.map(wireContact),
    triggered_at:     a.triggeredAt.toISOString(),
    resolved_at:      iso(a.resolvedAt),
    resolved_by:      a.resolvedBy,
    cancelled_at:     iso(a.cancelledAt),
    cancelled_reason: a.cancelledReason,
    updated_at:       a.updatedAt.toISOString(),
  };
}

export function toWirePing(p: SosPing) {
  return {
    lat:           p.lat,
    lng:           p.lng,
    accuracy_m:    p.accuracyM,
    speed_mps:     p.speedMps,
    heading_deg:   p.headingDeg,
    battery_level: p.batteryLevel,
    recorded_at:   p.recordedAt.toISOString(),
  };
}

export function toSocketAlert(a: SosAlert) {
  return {
    sosAlertId:  a.id,
    status:      a.status,
    initialLat:  a.initialLat,
    initialLng:  a.initialLng,
    lastLat:     a.lastLat ?? a.initialLat,
    lastLng:     a.lastLng ?? a.initialLng,
    triggeredAt: a.triggeredAt.toISOString(),
    resolvedAt:  iso(a.resolvedAt),
    cancelledAt: iso(a.cancelledAt),
    nearestPoliceStation: a.nearestPoliceStation,
    contactsNotified: a.contactsNotified.map(toSocketContact),
  };
}

export function toSocketPing(p: SosPing) {
  return {
    lat:            p.lat,
    lng:            p.lng,
    accuracyMeters: p.accuracyM,
    batteryLevel:   p.batteryLevel,
    recordedAt:     p.recordedAt.toISOString(),
  };
}

export function toSocketContact(c: SosContactNotification) {
  return { contactId: c.contactId, name: c.name, channel: c.channel, kind: c.kind, status: c.status, error: c.error, at: c.at };
}
