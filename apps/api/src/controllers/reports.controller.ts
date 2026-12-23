/**
 * SafePune — Reports Controller
 * ==============================
 *   POST /api/v1/reports         authenticate                → 201 { report }
 *   GET  /api/v1/reports/recent  public                      → { count, reports }
 *   GET  /api/v1/reports         city_admin, moderator, super_admin → paginated list
 */

import type { Request, Response } from 'express';

import { ApiError } from '@/lib/errors';
import { parseOrThrow } from '@/lib/validate';
import { CreateReportSchema, ListReportsQuerySchema } from '@/schemas/report.schema';
import { ReportQuotaError, reportsService } from '@/services/reports.service';

export async function createReport(req: Request, res: Response): Promise<void> {
  if (!req.user) throw new ApiError(401, 'UNAUTHORIZED', 'Authentication required');
  const body = parseOrThrow(CreateReportSchema, req.body ?? {}, '(body)');
  try {
    const data = await reportsService.create(req.user.sub, body);
    res.status(201).json({ success: true, data });
  } catch (err) {
    if (err instanceof ReportQuotaError && err.retryAfterS > 0) {
      res.setHeader('Retry-After', String(err.retryAfterS));
    }
    throw err;
  }
}

export async function getRecentReports(_req: Request, res: Response): Promise<void> {
  const result = await reportsService.recent();
  res.setHeader('X-Cache', result.cache);
  res.status(200).json({ success: true, data: result.data });
}

export async function listReports(req: Request, res: Response): Promise<void> {
  const q = parseOrThrow(ListReportsQuerySchema, req.query);
  const data = await reportsService.listForModeration(q);
  res.status(200).json({ success: true, data });
}
