/**
 * SafePune — User Reports Repository
 * ===================================
 * All SQL for `user_reports` (migrations 010 + 011). geom and time_of_day
 * are filled by trg_report_pre_insert.
 *
 * reporter_user_id is stored for every report (anonymous ones too, for abuse
 * control) but only listForModeration selects it.
 */

import { db } from '@/lib/db';
import type { ReportStatus, ReportType } from '@/schemas/report.schema';

export interface ReportInsert {
  reporterUserId: string;
  locationId:     string | null;
  lat:            number;
  lng:            number;
  reportType:     ReportType;
  description:    string | null;
  severity:       number;
  occurredAt:     Date;
  isAnonymous:    boolean;
  locationText:   string | null;
}

/** What the reporter gets back. No reporter id. */
export interface OwnReportRow {
  id:            string;
  status:        ReportStatus;
  report_type:   ReportType;
  severity:      number;
  description:   string | null;
  lat:           number;
  lng:           number;
  location_text: string | null;
  location_id:   string | null;
  location_name: string | null;
  occurred_at:   Date;
  is_anonymous:  boolean;
  created_at:    Date;
}

/** Public feed row: no user ids, no names; coordinates already rounded to 3 dp. */
export interface RecentReportRow {
  id:            string;
  report_type:   ReportType;
  severity:      number;
  status:        ReportStatus;
  description:   string | null;
  lat:           number;
  lng:           number;
  area:          string | null;
  occurred_at:   Date;
  created_at:    Date;
}

export interface ModerationReportRow extends OwnReportRow {
  reporter_user_id: string | null;
  ward_name:        string | null;
  upvote_count:     number;
  downvote_count:   number;
  fraud_flagged:    boolean;
  reviewed_at:      Date | null;
  moderation_note:  string | null;
}

async function insert(r: ReportInsert): Promise<OwnReportRow> {
  const result = await db.query<OwnReportRow>(
    `WITH ins AS (
       INSERT INTO user_reports
              (reporter_user_id, location_id, lat, lng, report_type, description,
               severity, occurred_at, is_anonymous, location_text)
       VALUES ($1, $2, $3, $4, $5::report_type, $6, $7, $8, $9, $10)
    RETURNING id, status, report_type, severity, description, lat, lng, location_text,
              location_id, occurred_at, is_anonymous, created_at
     )
     SELECT ins.*, l.name AS location_name
       FROM ins
  LEFT JOIN locations l ON l.id = ins.location_id`,
    [r.reporterUserId, r.locationId, r.lat, r.lng, r.reportType, r.description,
     r.severity, r.occurredAt, r.isAnonymous, r.locationText],
  );
  return result.rows[0];
}

/** Latest verified-or-pending, not fraud-flagged reports for the public feed. */
async function recent(limit: number): Promise<RecentReportRow[]> {
  const result = await db.query<RecentReportRow>(
    `SELECT r.id, r.report_type, r.severity, r.status, r.description,
            ROUND(r.lat::numeric, 3)::float8 AS lat,
            ROUND(r.lng::numeric, 3)::float8 AS lng,
            COALESCE(l.name, r.location_text) AS area,
            r.occurred_at, r.created_at
       FROM user_reports r
  LEFT JOIN locations l ON l.id = r.location_id
      WHERE r.status IN ('verified', 'pending')
        AND r.fraud_flagged = FALSE
      ORDER BY r.created_at DESC
      LIMIT $1`,
    [limit],
  );
  return result.rows;
}

async function listForModeration(
  offset: number,
  limit: number,
  status: ReportStatus | undefined,
): Promise<{ rows: ModerationReportRow[]; total: number }> {
  const where = `($1::report_status IS NULL OR r.status = $1::report_status)`;
  const [rows, count] = await Promise.all([
    db.query<ModerationReportRow>(
      `SELECT r.id, r.status, r.report_type, r.severity, r.description, r.lat, r.lng,
              r.location_text, r.location_id, l.name AS location_name, l.ward_name,
              r.occurred_at, r.is_anonymous, r.created_at, r.reporter_user_id,
              r.upvote_count, r.downvote_count, r.fraud_flagged, r.reviewed_at, r.moderation_note
         FROM user_reports r
    LEFT JOIN locations l ON l.id = r.location_id
        WHERE ${where}
        ORDER BY r.created_at DESC, r.id
        LIMIT $2 OFFSET $3`,
      [status ?? null, limit, offset],
    ),
    db.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM user_reports r WHERE ${where}`,
      [status ?? null],
    ),
  ]);
  return { rows: rows.rows, total: Number(count.rows[0].total) };
}

export const reportsRepository = { insert, recent, listForModeration } as const;
