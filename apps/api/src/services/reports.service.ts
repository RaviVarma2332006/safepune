/**
 * SafePune — Reports Service
 * ===========================
 * POST /reports         create (authenticated; 5 per user per hour)
 * GET  /reports/recent  public feed (no user ids or names, 3-dp coordinates)
 * GET  /reports         moderation list (city_admin and above)
 *
 * Anonymous reports still store reporter_user_id (abuse control and the
 * per-user quota); it is only ever returned by the moderation list.
 */

import { ApiError } from '@/lib/errors';
import { assertInPune } from '@/lib/geo';
import { consumeQuota } from '@/lib/rate-limit';
import { redis } from '@/lib/redis';
import { locationsRepository } from '@/repositories/locations.repo';
import { reportsRepository, type OwnReportRow, type RecentReportRow } from '@/repositories/reports.repository';
import type { CreateReportBody, ListReportsQuery } from '@/schemas/report.schema';

export const REPORTS_PER_HOUR = 5;
const QUOTA_WINDOW_S   = 3600;
const RECENT_LIMIT     = 20;
const RECENT_CACHE_KEY = 'reports:recent:v1';
const RECENT_CACHE_S   = 30;
const SHORT_DESC_CHARS = 140;
/** A report is linked to the nearest seeded location within this distance. */
const LOCATION_LINK_RADIUS_M = 1000;

/** 429 with the seconds until the user's window resets (controller sets Retry-After). */
export class ReportQuotaError extends ApiError {
  constructor(public readonly retryAfterS: number) {
    const minutes = Math.max(1, Math.ceil(retryAfterS / 60));
    super(429, 'RATE_LIMITED',
      `You can submit at most ${REPORTS_PER_HOUR} reports per hour. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`);
  }
}

function toOwnReport(r: OwnReportRow) {
  return {
    id:            r.id,
    status:        r.status,
    report_type:   r.report_type,
    severity:      r.severity,
    description:   r.description,
    lat:           r.lat,
    lng:           r.lng,
    location_text: r.location_text,
    location:      r.location_id ? { id: r.location_id, name: r.location_name } : null,
    occurred_at:   r.occurred_at,
    is_anonymous:  r.is_anonymous,
    created_at:    r.created_at,
  };
}

/** Trim to ~140 chars on a word boundary, with an ellipsis. */
export function shortDescription(text: string | null): string | null {
  if (!text) return null;
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= SHORT_DESC_CHARS) return flat;
  const cut = flat.slice(0, SHORT_DESC_CHARS - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > SHORT_DESC_CHARS * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function toRecent(r: RecentReportRow) {
  return {
    id:          r.id,
    report_type: r.report_type,
    severity:    r.severity,
    status:      r.status,
    description: shortDescription(r.description),
    lat:         r.lat,
    lng:         r.lng,
    area:        r.area,
    occurred_at: r.occurred_at,
    created_at:  r.created_at,
  };
}

async function create(userId: string, body: CreateReportBody) {
  assertInPune(body.lat, body.lng);

  const quota = await consumeQuota(`reports:create:${userId}`, REPORTS_PER_HOUR, QUOTA_WINDOW_S);
  if (!quota.allowed) throw new ReportQuotaError(quota.retryAfterS);

  const nearest = await locationsRepository.findNearest(body.lat, body.lng, LOCATION_LINK_RADIUS_M);

  const row = await reportsRepository.insert({
    reporterUserId: userId,
    locationId:     nearest?.id ?? null,
    lat:            body.lat,
    lng:            body.lng,
    reportType:     body.report_type,
    description:    body.description ?? null,
    severity:       body.severity,
    occurredAt:     body.occurred_at ? new Date(body.occurred_at) : new Date(),
    isAnonymous:    body.is_anonymous,
    locationText:   body.location_text ?? null,
  });

  // The public feed should show the new report on its next poll.
  await redis.del(RECENT_CACHE_KEY).catch(() => 0);

  return { report: toOwnReport(row) };
}

async function recent(): Promise<{ data: unknown; cache: 'HIT' | 'MISS' }> {
  const cached = await redis.get<unknown>(RECENT_CACHE_KEY).catch(() => null);
  if (cached) return { data: cached, cache: 'HIT' };

  const rows = await reportsRepository.recent(RECENT_LIMIT);
  const data = { count: rows.length, reports: rows.map(toRecent) };
  await redis.set(RECENT_CACHE_KEY, data, RECENT_CACHE_S).catch(() => undefined);
  return { data, cache: 'MISS' };
}

async function listForModeration(q: ListReportsQuery) {
  const { rows, total } = await reportsRepository.listForModeration((q.page - 1) * q.limit, q.limit, q.status);
  return {
    page:        q.page,
    limit:       q.limit,
    total,
    total_pages: Math.ceil(total / q.limit),
    status:      q.status ?? null,
    reports: rows.map((r) => ({
      ...toOwnReport(r),
      ward_name:        r.ward_name,
      reporter_user_id: r.reporter_user_id,
      upvote_count:     r.upvote_count,
      downvote_count:   r.downvote_count,
      fraud_flagged:    r.fraud_flagged,
      reviewed_at:      r.reviewed_at,
      moderation_note:  r.moderation_note,
    })),
  };
}

export const reportsService = { create, recent, listForModeration } as const;
