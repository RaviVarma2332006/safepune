/**
 * SafePune — Report schemas (POST /reports, GET /reports)
 * ========================================================
 * report_type mirrors the `report_type` enum in migration 010.
 * There is no media upload: media fields are rejected explicitly.
 */

import { z } from 'zod';

export const REPORT_TYPES = [
  'harassment',
  'stalking',
  'assault',
  'robbery',
  'theft',
  'suspicious_activity',
  'poor_lighting',
  'broken_cctv',
  'unsafe_road',
  'trafficking_suspicion',
  'other',
] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

export const REPORT_STATUSES = ['pending', 'verified', 'rejected', 'escalated', 'resolved'] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

/** Allowed clock skew between the phone and the server for occurred_at. */
const FUTURE_TOLERANCE_MS = 60_000;
/** Reports are about recent incidents; older ones go through the police. */
const MAX_AGE_DAYS = 365;

const unsupported = (message: string) => z.unknown().refine((v) => v === undefined, { message }).optional();

const optionalText = (max: number, label: string) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z.string().trim().max(max, `${label} must be ${max} characters or fewer`).nullable().optional(),
  );

export const CreateReportSchema = z
  .object({
    report_type: z.enum(REPORT_TYPES, {
      errorMap: () => ({ message: `report_type must be one of: ${REPORT_TYPES.join(', ')}` }),
    }),
    description:   optionalText(2000, 'description'),
    severity:      z.number().int().min(1).max(5).optional().default(3),
    lat:           z.number({ required_error: 'lat is required' }).finite().min(-90).max(90),
    lng:           z.number({ required_error: 'lng is required' }).finite().min(-180).max(180),
    occurred_at:   z.string().datetime({ offset: true, message: 'occurred_at must be an ISO 8601 date-time' }).optional(),
    location_text: optionalText(200, 'location_text'),
    is_anonymous:  z.boolean().optional().default(false),
    media:         unsupported('Media upload is not supported'),
    media_urls:    unsupported('Media upload is not supported'),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.occurred_at === undefined) return;
    const t = Date.parse(b.occurred_at);
    if (t > Date.now() + FUTURE_TOLERANCE_MS) {
      ctx.addIssue({ code: 'custom', path: ['occurred_at'], message: 'occurred_at cannot be in the future' });
    } else if (t < Date.now() - MAX_AGE_DAYS * 86_400_000) {
      ctx.addIssue({ code: 'custom', path: ['occurred_at'], message: `occurred_at must be within the last ${MAX_AGE_DAYS} days` });
    }
  });
export type CreateReportBody = z.infer<typeof CreateReportSchema>;

const intParam = (def: number, min: number, max: number) =>
  z.preprocess(
    (v) => (v === '' || v === undefined ? undefined : v),
    z.coerce.number().int().min(min).max(max).optional().default(def),
  );

/** GET /reports (moderation) */
export const ListReportsQuerySchema = z.object({
  page:   intParam(1, 1, 10_000),
  limit:  intParam(20, 1, 50),
  status: z.preprocess((v) => (v === '' ? undefined : v), z.enum(REPORT_STATUSES).optional()),
});
export type ListReportsQuery = z.infer<typeof ListReportsQuerySchema>;
