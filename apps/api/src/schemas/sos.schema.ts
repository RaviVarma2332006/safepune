/**
 * SafePune — SOS request schemas (REST bodies are snake_case; the socket
 * ping schema is camelCase per contract D6).
 *
 * Trigger coordinates are Pune-checked in the service. Ping coordinates are
 * only range-checked: the person may be moved out of the city.
 */

import { z } from 'zod';

import { SOS_TRIGGER_SOURCES } from '@/repositories/sos.repo';

const lat = z.number({ invalid_type_error: 'lat must be a number' }).min(-90).max(90);
const lng = z.number({ invalid_type_error: 'lng must be a number' }).min(-180).max(180);

const MAX_FUTURE_MS = 60_000;
const MAX_AGE_MS    = 60 * 60_000;

/** Client timestamp of a fix: not in the future (60 s clock skew), not older than an hour. */
const recordedAt = z.string().datetime({ offset: true }).refine((s) => {
  const t = Date.parse(s);
  const now = Date.now();
  return t <= now + MAX_FUTURE_MS && t >= now - MAX_AGE_MS;
}, 'recorded_at must be within the last hour');

export const AlertIdParamsSchema = z.object({
  id: z.string().uuid('SOS alert id must be a UUID'),
});

export const TriggerSosSchema = z.object({
  trigger_source: z.enum(SOS_TRIGGER_SOURCES).default('button'),
  lat,
  lng,
}).strict();

const pingFields = {
  accuracy: z.number().min(0).max(100_000).nullish(),
  speed:    z.number().min(0).max(150).nullish(),
  heading:  z.number().min(0).lt(360).nullish(),
  battery:  z.number().int().min(0).max(100).nullish(),
};

export const SosPingSchema = z.object({
  lat,
  lng,
  accuracy_m:    pingFields.accuracy,
  speed_mps:     pingFields.speed,
  heading_deg:   pingFields.heading,
  battery_level: pingFields.battery,
  recorded_at:   recordedAt.optional(),
}).strict();

export const SocketPingSchema = z.object({
  sosAlertId:     z.string().uuid(),
  lat,
  lng,
  accuracyMeters: pingFields.accuracy,
  speedMps:       pingFields.speed,
  headingDeg:     pingFields.heading,
  batteryLevel:   pingFields.battery,
  recordedAt:     recordedAt.optional(),
});

export const SocketJoinSchema = z.object({ sosAlertId: z.string().uuid() });

export const CancelSosSchema = z.object({
  cancelled_reason: z.string().trim().max(200).nullish(),
}).strict();

export const ListActiveSosQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
}).strict();
