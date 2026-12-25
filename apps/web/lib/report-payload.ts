/**
 * SafePune — report form state → POST /reports input.
 * Pure and free of runtime imports, so scripts/check-report-payload.mjs can test it.
 */

import type { CreateReportInput, ReportType } from '@/lib/reports-api';

export interface ReportFormState {
  type:      ReportType;
  severity:  number;
  desc:      string;
  /** yyyy-MM-ddTHH:mm in local time, from <input type="datetime-local">. */
  when:      string;
  anonymous: boolean;
  place:     { lat: number; lng: number; name: string | null };
}

export function buildReportPayload(form: ReportFormState): CreateReportInput {
  return {
    reportType:   form.type,
    severity:     form.severity,
    description:  form.desc.trim() || null,
    lat:          form.place.lat,
    lng:          form.place.lng,
    occurredAt:   new Date(form.when).toISOString(),
    locationText: form.place.name ? form.place.name.slice(0, 200) : null,
    isAnonymous:  form.anonymous,
  };
}
