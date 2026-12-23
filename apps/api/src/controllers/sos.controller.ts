/**
 * SafePune — SOS Controller   (all routes behind authenticate)
 * ==============================================================
 *   POST /api/v1/sos               → 201 { alert, is_existing: false }
 *                                    409 SOS_ALREADY_ACTIVE, data: { alert, is_existing: true }
 *   GET  /api/v1/sos/me/active     → { alert | null, recent_pings }     (owner, for resume)
 *   GET  /api/v1/sos/active        → { total, alerts }                  (admin roles)
 *   GET  /api/v1/sos/:id           → { alert, recent_pings }            (owner or admin roles)
 *   POST /api/v1/sos/:id/ping      → 201 { ping }                       (owner, ≤ 1/s)
 *   POST /api/v1/sos/:id/resolve   → { alert }                          (owner or admin roles)
 *   POST /api/v1/sos/:id/cancel    → { alert }                          (owner)
 */

import type { Request, Response } from 'express';

import { ApiError } from '@/lib/errors';
import { parseOrThrow } from '@/lib/validate';
import { toWireAlert, toWirePing } from '@/models/sos.model';
import {
  AlertIdParamsSchema,
  CancelSosSchema,
  ListActiveSosQuerySchema,
  SosPingSchema,
  TriggerSosSchema,
} from '@/schemas/sos.schema';
import { SosAlreadyActiveError, sosService, type Actor } from '@/services/sos.service';

function actorOf(req: Request): Actor {
  if (!req.user) throw new ApiError(401, 'UNAUTHORIZED', 'Authentication required');
  return { userId: req.user.sub, role: req.user.role };
}

function alertId(req: Request): string {
  return parseOrThrow(AlertIdParamsSchema, req.params, '(path)').id;
}

export async function triggerSos(req: Request, res: Response): Promise<void> {
  const actor = actorOf(req);
  const body = parseOrThrow(TriggerSosSchema, req.body ?? {}, '(body)');
  try {
    const alert = await sosService.trigger(actor, { triggerSource: body.trigger_source, lat: body.lat, lng: body.lng });
    res.status(201).json({ success: true, data: { alert: toWireAlert(alert), is_existing: false } });
  } catch (err) {
    if (err instanceof SosAlreadyActiveError) {
      // Error envelope plus the open alert, so the client can resume it.
      res.status(409).json({
        success: false,
        error:   { code: err.code, message: err.message, correlationId: req.correlationId },
        data:    { alert: toWireAlert(err.alert), is_existing: true },
      });
      return;
    }
    throw err;
  }
}

export async function pingSos(req: Request, res: Response): Promise<void> {
  const actor = actorOf(req);
  const id = alertId(req);
  const body = parseOrThrow(SosPingSchema, req.body ?? {}, '(body)');
  const ping = await sosService.recordPing(actor, id, {
    lat:          body.lat,
    lng:          body.lng,
    accuracyM:    body.accuracy_m ?? null,
    speedMps:     body.speed_mps ?? null,
    headingDeg:   body.heading_deg ?? null,
    batteryLevel: body.battery_level ?? null,
    recordedAt:   body.recorded_at ? new Date(body.recorded_at) : null,
  });
  res.status(201).json({ success: true, data: { ping: toWirePing(ping) } });
}

export async function resolveSos(req: Request, res: Response): Promise<void> {
  const alert = await sosService.resolve(actorOf(req), alertId(req));
  res.status(200).json({ success: true, data: { alert: toWireAlert(alert) } });
}

export async function cancelSos(req: Request, res: Response): Promise<void> {
  const actor = actorOf(req);
  const id = alertId(req);
  const body = parseOrThrow(CancelSosSchema, req.body ?? {}, '(body)');
  const alert = await sosService.cancel(actor, id, body.cancelled_reason || null);
  res.status(200).json({ success: true, data: { alert: toWireAlert(alert) } });
}

export async function getSos(req: Request, res: Response): Promise<void> {
  const { alert, recentPings } = await sosService.get(actorOf(req), alertId(req));
  res.status(200).json({ success: true, data: { alert: toWireAlert(alert), recent_pings: recentPings.map(toWirePing) } });
}

export async function getMyActiveSos(req: Request, res: Response): Promise<void> {
  const open = await sosService.getMyOpen(actorOf(req));
  res.status(200).json({
    success: true,
    data: open
      ? { alert: toWireAlert(open.alert), recent_pings: open.recentPings.map(toWirePing) }
      : { alert: null, recent_pings: [] },
  });
}

export async function listActiveSos(req: Request, res: Response): Promise<void> {
  const q = parseOrThrow(ListActiveSosQuerySchema, req.query);
  const alerts = await sosService.listOpen(q.limit);
  const now = Date.now();
  res.status(200).json({
    success: true,
    data: {
      total:  alerts.length,
      alerts: alerts.map((a) => ({
        id:           a.id,
        user_id:      a.userId,
        user_name:    a.userName,
        status:       a.status,
        last_lat:     a.lastLat,
        last_lng:     a.lastLng,
        last_ping_at: a.lastPingAt ? a.lastPingAt.toISOString() : null,
        triggered_at: a.triggeredAt.toISOString(),
        duration_ms:  now - a.triggeredAt.getTime(),
      })),
    },
  });
}
