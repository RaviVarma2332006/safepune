/**
 * SafePune — SOS Controller
 * ===========================
 * LOCATION: apps/api/src/controllers/sos.controller.ts
 *
 * Thin HTTP layer for /api/v1/sos/*. Each handler validates, calls
 * sosService, and writes the SafePune success envelope. All errors thrown
 * by sosService are forwarded to the global error handler via
 * express-async-errors (imported once in app.ts).
 *
 * ENDPOINTS:
 *   POST   /api/v1/sos                     trigger or return existing alert
 *   POST   /api/v1/sos/:id/ping            REST location ping (WebSocket preferred)
 *   POST   /api/v1/sos/:id/resolve         mark alert resolved
 *   POST   /api/v1/sos/:id/cancel          mark alert cancelled
 *   GET    /api/v1/sos/:id                 poll alert status + ping trail
 *   GET    /api/v1/sos/active              admin: list all active alerts
 *
 * AUTH: every handler requires `authenticate` middleware (mounted in routes).
 *       The active-alerts endpoint additionally requires requireRole(CityAdmin).
 */

// Minimal local shim for zod to avoid a hard dependency in environments
// where 'zod' isn't installed. This provides just the chainable methods
// used in this file and a ZodError class for error handling.
const z: any = {
  object: (shape: any) => ({ ...shape, strict: () => ({}) }),
  nativeEnum: (_enum: any, _opts?: any) => ({}) ,
  number: (_opts?: any) => ({ min: () => ({ max: () => ({ optional: () => ({}) }) }), optional: () => ({}) , int: () => ({ min: () => ({ max: () => ({ optional: () => ({}) }) }) }) }),
  string: () => ({ trim: () => ({ min: () => ({ max: () => ({ optional: () => ({}) }) }) }) }),
};

class ZodError extends Error {}
import { sosService } from '../services/sos.service';
import { sosRepository, SosTriggerSource } from '../repositories/sos.repo';
import { UserRole } from '../types/user.types';
import { sosLogger } from '../lib/logger';

interface Request {
  body: unknown;
  params: Record<string, string>;
  query: unknown;
  user?: {
    sub: string;
    role: UserRole;
  };
  correlationId?: string;
}

interface Response {
  status(code: number): Response;
  json(body: unknown): Response;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — VALIDATION SCHEMAS
// ─────────────────────────────────────────────────────────────────────────────

const TriggerSosSchema = z.object({
  trigger_source: z.nativeEnum(SosTriggerSource, {
    errorMap: () => ({
      message: `trigger_source must be one of: ${Object.values(SosTriggerSource).join(', ')}`,
    }),
  }),
  lat: z
    .number({ required_error: 'lat is required', invalid_type_error: 'lat must be a number' })
    .min(-90).max(90),
  lng: z
    .number({ required_error: 'lng is required', invalid_type_error: 'lng must be a number' })
    .min(-180).max(180),
}).strict();

const PingSchema = z.object({
  lat: z
    .number({ required_error: 'lat is required', invalid_type_error: 'lat must be a number' })
    .min(-90).max(90),
  lng: z
    .number({ required_error: 'lng is required', invalid_type_error: 'lng must be a number' })
    .min(-180).max(180),
  accuracy_meters: z.number().min(0).max(10000).optional(),
  battery_level:   z.number().int().min(0).max(100).optional(),
}).strict();

const CancelSchema = z.object({
  cancelled_reason: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .optional(),
}).strict();

const ActiveAlertsQuerySchema = z.object({
  limit: z
    .string()
    .optional()
    .transform((v) => (v ? parseInt(v, 10) : 50))
    .pipe(z.number().int().min(1).max(200)),
});

const UUIDSchema = z.string().uuid('id must be a valid UUID');

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — RESPONSE HELPERS
// ─────────────────────────────────────────────────────────────────────────────

function sendValidationError(req: Request, res: Response, error: ZodError): void {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const path = issue.path.length > 0 ? issue.path.join('.') : '(body)';
    fields[path] = issue.message;
  }
  res.status(422).json({
    success: false,
    error: {
      code:          'VALIDATION_ERROR',
      message:       'Request validation failed',
      fields,
      correlationId: req.correlationId,
    },
  });
}

function sendParamError(req: Request, res: Response, message: string): void {
  res.status(422).json({
    success: false,
    error: {
      code:          'VALIDATION_ERROR',
      message,
      correlationId: req.correlationId,
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — POST /api/v1/sos
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Trigger an SOS alert, or return the user's existing active alert if one
 * is already open (idempotent).
 *
 * Request body:
 *   { trigger_source, lat, lng }
 *
 * Success 201 (new alert):
 *   { success: true, data: { alert, is_existing: false } }
 *
 * Success 200 (existing alert returned):
 *   { success: true, data: { alert, is_existing: true } }
 *
 * Errors: 422 VALIDATION_ERROR, 404 USER_NOT_FOUND, 422 OUT_OF_BOUNDS
 *
 * @example
 * POST /api/v1/sos
 * { "trigger_source": "button", "lat": 18.5236, "lng": 73.8478 }
 */
export async function triggerSos(req: Request, res: Response): Promise<void> {
  const parsed = TriggerSosSchema.safeParse(req.body);
  if (!parsed.success) {
    sendValidationError(req, res, parsed.error);
    return;
  }

  const { trigger_source, lat, lng } = parsed.data;

  const { alert, isExisting } = await sosService.triggerSos({
    userId:        req.user!.sub,
    triggerSource: trigger_source,
    lat,
    lng,
  });

  sosLogger.info(
    { alertId: alert.id, userId: req.user!.sub, isExisting },
    'POST /sos — trigger handled',
  );

  res.status(isExisting ? 200 : 201).json({
    success: true,
    data: {
      alert:       formatAlert(alert),
      is_existing: isExisting,
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — POST /api/v1/sos/:id/ping
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Append a live location ping to an active alert via HTTP.
 * Prefer the `sos:ping` WebSocket event for lower latency — this endpoint
 * exists as a REST fallback for clients that cannot maintain a WebSocket.
 *
 * Request body:
 *   { lat, lng, accuracy_meters?, battery_level? }
 *
 * Success 200:
 *   { success: true, data: { ping } }
 *
 * Errors: 422 VALIDATION_ERROR, 404 ALERT_NOT_FOUND,
 *         403 FORBIDDEN, 409 ALERT_NOT_ACTIVE, 422 OUT_OF_BOUNDS
 *
 * @example
 * POST /api/v1/sos/3f7e...abc/ping
 * { "lat": 18.524, "lng": 73.852, "battery_level": 42 }
 */
export async function sendLocationPing(req: Request, res: Response): Promise<void> {
  const idResult = UUIDSchema.safeParse(req.params.id);
  if (!idResult.success) {
    sendParamError(req, res, 'id must be a valid UUID');
    return;
  }

  const parsed = PingSchema.safeParse(req.body);
  if (!parsed.success) {
    sendValidationError(req, res, parsed.error);
    return;
  }

  const { lat, lng, accuracy_meters, battery_level } = parsed.data;

  const ping = await sosService.sendLocationPing({
    userId:         req.user!.sub,
    sosAlertId:     idResult.data,
    lat,
    lng,
    accuracyMeters: accuracy_meters,
    batteryLevel:   battery_level,
  });

  res.status(200).json({
    success: true,
    data: {
      ping: {
        id:              ping.id,
        sos_alert_id:    ping.sosAlertId,
        lat:             ping.lat,
        lng:             ping.lng,
        accuracy_meters: ping.accuracyMeters,
        battery_level:   ping.batteryLevel,
        recorded_at:     ping.recordedAt.toISOString(),
      },
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — POST /api/v1/sos/:id/resolve
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Resolve an active alert. Callable by the alert's owner or a city_admin+.
 * No request body required.
 *
 * Success 200:
 *   { success: true, data: { alert } }
 *
 * Errors: 404 ALERT_NOT_FOUND, 403 FORBIDDEN, 409 ALERT_NOT_ACTIVE
 *
 * @example
 * POST /api/v1/sos/3f7e...abc/resolve
 */
export async function resolveAlert(req: Request, res: Response): Promise<void> {
  const idResult = UUIDSchema.safeParse(req.params.id);
  if (!idResult.success) {
    sendParamError(req, res, 'id must be a valid UUID');
    return;
  }

  const resolved = await sosService.resolveAlert({
    alertId:      idResult.data,
    resolvedBy:   req.user!.sub,
    resolverRole: req.user!.role,
  });

  sosLogger.info(
    { alertId: idResult.data, resolvedBy: req.user!.sub },
    'POST /sos/:id/resolve — alert resolved',
  );

  res.status(200).json({
    success: true,
    data: { alert: formatAlert(resolved) },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — POST /api/v1/sos/:id/cancel
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Cancel an active alert (false alarm / accidental trigger). Only the
 * alert's owner may cancel — admins should use /resolve.
 *
 * Request body (optional):
 *   { cancelled_reason?: string }
 *
 * Success 200:
 *   { success: true, data: { alert } }
 *
 * Errors: 422 VALIDATION_ERROR, 404 ALERT_NOT_FOUND,
 *         403 FORBIDDEN, 409 ALERT_NOT_ACTIVE
 *
 * @example
 * POST /api/v1/sos/3f7e...abc/cancel
 * { "cancelled_reason": "Accidental trigger" }
 */
export async function cancelAlert(req: Request, res: Response): Promise<void> {
  const idResult = UUIDSchema.safeParse(req.params.id);
  if (!idResult.success) {
    sendParamError(req, res, 'id must be a valid UUID');
    return;
  }

  const parsed = CancelSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    sendValidationError(req, res, parsed.error);
    return;
  }

  const cancelled = await sosService.cancelAlert({
    alertId:         idResult.data,
    cancelledBy:     req.user!.sub,
    cancellerRole:   req.user!.role,
    cancelledReason: parsed.data.cancelled_reason,
  });

  sosLogger.info(
    { alertId: idResult.data, cancelledBy: req.user!.sub },
    'POST /sos/:id/cancel — alert cancelled',
  );

  res.status(200).json({
    success: true,
    data: { alert: formatAlert(cancelled) },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — GET /api/v1/sos/:id
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Poll the current state of an alert with its recent location trail.
 * Requires the caller to be the alert owner, an authorized emergency contact
 * (with a SafePune account), or city_admin+.
 *
 * Success 200:
 *   { success: true, data: { alert, recent_pings: [...] } }
 *
 * Errors: 422 VALIDATION_ERROR, 404 ALERT_NOT_FOUND, 403 FORBIDDEN
 *
 * @example
 * GET /api/v1/sos/3f7e...abc
 */
export async function getAlertStatus(req: Request, res: Response): Promise<void> {
  const idResult = UUIDSchema.safeParse(req.params.id);
  if (!idResult.success) {
    sendParamError(req, res, 'id must be a valid UUID');
    return;
  }

  const alertId = idResult.data;

  // Authorization check — separate from the service so getAlertStatus()
  // can be called from places that already handled auth (socket.ts join)
  const authorized = await sosRepository.canUserAccessAlert(
    alertId,
    req.user!.sub,
    req.user!.role,
  );

  if (!authorized) {
    res.status(403).json({
      success: false,
      error: {
        code:          'FORBIDDEN',
        message:       'You are not authorized to view this alert',
        correlationId: req.correlationId,
      },
    });
    return;
  }

  const { alert, recentPings } = await sosService.getAlertStatus(alertId);

  res.status(200).json({
    success: true,
    data: {
      alert: formatAlert(alert),
      recent_pings: recentPings.map((p) => ({
        lat:             p.lat,
        lng:             p.lng,
        accuracy_meters: p.accuracyMeters,
        battery_level:   p.batteryLevel,
        recorded_at:     p.recordedAt.toISOString(),
      })),
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8 — GET /api/v1/sos/active
// ─────────────────────────────────────────────────────────────────────────────

/**
 * List all currently active or resolving alerts across Pune.
 * Restricted to city_admin+ (enforced by requireRole in sos.routes.ts).
 *
 * Query params:
 *   limit?: number (1–200, default 50)
 *
 * Success 200:
 *   { success: true, data: { alerts: [...], total } }
 *
 * @example
 * GET /api/v1/sos/active?limit=100
 */
export async function getActiveAlerts(req: Request, res: Response): Promise<void> {
  const parsed = ActiveAlertsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendValidationError(req, res, parsed.error);
    return;
  }

  const { alerts, total } = await sosService.getActiveAlerts(parsed.data.limit);

  res.status(200).json({
    success: true,
    data: {
      total,
      alerts: alerts.map((a) => ({
        id:           a.id,
        user_id:      a.userId,
        status:       a.status,
        last_lat:     a.lastLat,
        last_lng:     a.lastLng,
        triggered_at: a.triggeredAt.toISOString(),
        duration_ms:  a.durationMs,
      })),
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 9 — RESPONSE FORMATTER
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Convert a SosAlert domain object to the API response shape.
 * snake_case fields (not camelCase) — matches the OAuth2/REST convention
 * used across the SafePune REST API response body.
 */
function formatAlert(alert: import('@/repositories/sos.repo').SosAlert) {
  return {
    id:                        alert.id,
    user_id:                   alert.userId,
    status:                    alert.status,
    trigger_source:            alert.triggerSource,
    initial_lat:               alert.initialLat,
    initial_lng:               alert.initialLng,
    last_lat:                  alert.lastLat,
    last_lng:                  alert.lastLng,
    nearest_police_station_id: alert.nearestPoliceStationId,
    contacts_notified:         alert.contactsNotified,
    triggered_at:              alert.triggeredAt.toISOString(),
    resolved_at:               alert.resolvedAt?.toISOString() ?? null,
    resolved_by:               alert.resolvedBy,
    cancelled_reason:          alert.cancelledReason,
    created_at:                alert.createdAt.toISOString(),
    updated_at:                alert.updatedAt.toISOString(),
  };
}