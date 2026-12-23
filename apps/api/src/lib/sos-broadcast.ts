/**
 * SafePune — SOS socket broadcasts
 * =================================
 * Holds the socket.io server (set by lib/socket.ts at startup) so the SOS
 * service can broadcast without importing socket.ts (which imports the
 * service). Before the server exists, or in scripts/tests, emits are no-ops.
 *
 * Payloads are camelCase (contract D6). Room per alert: `sos:{alertId}`.
 */

import type { Server as SocketIOServer } from 'socket.io';

let io: SocketIOServer | null = null;

export function setBroadcastServer(server: SocketIOServer | null): void {
  io = server;
}

export function sosRoom(alertId: string): string {
  return `sos:${alertId}`;
}

export interface LocationUpdatePayload {
  sosAlertId:     string;
  lat:            number;
  lng:            number;
  accuracyMeters: number | null;
  speedMps:       number | null;
  headingDeg:     number | null;
  batteryLevel:   number | null;
  recordedAt:     string;
}

export interface StatusUpdatePayload {
  sosAlertId:  string;
  status:      string;
  resolvedAt:  string | null;
  cancelledAt: string | null;
}

export interface ContactsUpdatePayload {
  sosAlertId:       string;
  contactsNotified: Array<{
    contactId: string; name: string; channel: string; kind: string; status: string; error?: string; at: string;
  }>;
}

export function emitLocationUpdate(p: LocationUpdatePayload): void {
  io?.to(sosRoom(p.sosAlertId)).emit('sos:location_update', p);
}

export function emitStatusUpdate(p: StatusUpdatePayload): void {
  io?.to(sosRoom(p.sosAlertId)).emit('sos:status_update', p);
}

export function emitContactsUpdate(p: ContactsUpdatePayload): void {
  io?.to(sosRoom(p.sosAlertId)).emit('sos:contacts_update', p);
}
