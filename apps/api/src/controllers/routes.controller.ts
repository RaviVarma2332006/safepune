/**
 * SafePune — Routes Controller
 *   POST /api/v1/routes/suggest   public (D4) → { origin, destination, mode, hour, provider, routes[], timing_ms }
 *   GET  /api/v1/routes/modes     public      → { provider, modes }
 *   GET  /api/v1/routes/queue/:ticket public    → { state: waiting|planning|unknown, position?, planning, waiting }
 */

import type { Request, Response } from 'express';

import { env } from '@/lib/env';
import { ROUTE_MODES } from '@/lib/routing';
import { parseOrThrow } from '@/lib/validate';
import { QueueTicketParamsSchema, SuggestRoutesSchema } from '@/schemas/routes.schema';
import { routesService } from '@/services/routes.service';

export async function suggestRoutes(req: Request, res: Response): Promise<void> {
  const started = Date.now();
  const body = parseOrThrow(SuggestRoutesSchema, req.body ?? {}, '(body)');
  // If the client disconnects while the request is still queued, drop it.
  const gone = new AbortController();
  const onClose = () => { if (!res.writableEnded) gone.abort(); };
  res.on('close', onClose);
  const result = await routesService.suggest(body, { signal: gone.signal }).finally(() => res.off('close', onClose));
  res.setHeader('X-Cache', result.cache);
  res.setHeader('X-Response-Time-Ms', String(Date.now() - started));
  res.status(200).json({ success: true, data: result.data });
}

export function getQueueStatus(req: Request, res: Response): void {
  const { ticket } = parseOrThrow(QueueTicketParamsSchema, req.params, '(path)');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ success: true, data: routesService.queueStatus(ticket) });
}

export function listRouteModes(_req: Request, res: Response): void {
  res.status(200).json({ success: true, data: { provider: env.ROUTING_PROVIDER, modes: ROUTE_MODES } });
}
