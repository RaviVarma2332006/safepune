/**
 * SafePune — Reports API (POST /reports, GET /reports/recent)
 * Keys are camelCase here; the api-client converts to/from snake_case.
 */

import { apiGet, apiPost } from '@/lib/api-client';

export const REPORT_TYPES = [
  { id: 'harassment',            label: 'Harassment',      emoji: '⚠️' },
  { id: 'stalking',              label: 'Stalking',        emoji: '👁️' },
  { id: 'assault',               label: 'Assault',         emoji: '🚨' },
  { id: 'robbery',               label: 'Robbery',         emoji: '🗡️' },
  { id: 'theft',                 label: 'Theft',           emoji: '💼' },
  { id: 'suspicious_activity',   label: 'Suspicious',      emoji: '🕵️' },
  { id: 'poor_lighting',         label: 'Poor lighting',   emoji: '💡' },
  { id: 'broken_cctv',           label: 'Broken CCTV',     emoji: '📷' },
  { id: 'unsafe_road',           label: 'Unsafe road',     emoji: '🚧' },
  { id: 'trafficking_suspicion', label: 'Trafficking',     emoji: '🚩' },
  { id: 'other',                 label: 'Other',           emoji: '📋' },
] as const;

export type ReportType = (typeof REPORT_TYPES)[number]['id'];

export function reportTypeLabel(type: string): string {
  return REPORT_TYPES.find((t) => t.id === type)?.label ?? type.replace(/_/g, ' ');
}

export interface CreateReportInput {
  reportType:    ReportType;
  description?:  string | null;
  severity:      number;
  lat:           number;
  lng:           number;
  occurredAt:    string;          // ISO 8601
  locationText?: string | null;
  isAnonymous:   boolean;
}

export interface OwnReport {
  id:           string;
  status:       string;
  reportType:   ReportType;
  severity:     number;
  description:  string | null;
  lat:          number;
  lng:          number;
  locationText: string | null;
  location:     { id: string; name: string | null } | null;
  occurredAt:   string;
  isAnonymous:  boolean;
  createdAt:    string;
}

export interface RecentReport {
  id:          string;
  reportType:  ReportType;
  severity:    number;
  status:      'pending' | 'verified';
  description: string | null;
  lat:         number;
  lng:         number;
  area:        string | null;
  occurredAt:  string;
  createdAt:   string;
}

export function createReport(input: CreateReportInput): Promise<{ report: OwnReport }> {
  return apiPost<{ report: OwnReport }>('/reports', input);
}

export function fetchRecentReports(signal?: AbortSignal): Promise<{ count: number; reports: RecentReport[] }> {
  return apiGet<{ count: number; reports: RecentReport[] }>('/reports/recent', undefined, { signal });
}
