/**
 * SafePune — rotating line of recent community reports
 * FILE: apps/web/components/reports/RecentReports.tsx
 *
 * Used by the landing page and the dashboard. GET /reports/recent (public),
 * polled every 60 s. Real reports only: an empty or failed feed says so.
 *
 * All rows sit in the same grid cell and only their opacity changes, so one
 * report fades into the next: there is never an empty gap, and the height
 * does not jump. Long place names end in an ellipsis.
 */

'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';

import { fetchRecentReports, reportTypeLabel } from '@/lib/reports-api';
import { cssColor } from '@/lib/theme';

const POLL_MS   = 60_000;
const ROTATE_MS = 4_000;
const MAX_ROWS  = 5;

function severityColor(severity: number): string {
  return cssColor(severity >= 4 ? 'bad' : severity === 3 ? 'fair' : 'accent-pale');
}

function timeAgo(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (mins < 1)  return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

export default function RecentReports() {
  const { data, isError, isPending } = useQuery({
    queryKey:        ['reports', 'recent'],
    queryFn:         ({ signal }) => fetchRecentReports(signal),
    refetchInterval: POLL_MS,
    staleTime:       30_000,
    retry:           1,
  });
  const reports = (data?.reports ?? []).slice(0, MAX_ROWS);
  const count   = reports.length;

  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (count < 2) return;
    const id = setInterval(() => setTick((t) => t + 1), ROTATE_MS);
    return () => clearInterval(id);
  }, [count]);

  if (count === 0) {
    return (
      <p className="flex-1 min-w-0 truncate text-xs text-ink-400" role="status">
        {isPending ? 'Loading community reports…'
          : isError ? 'Community reports are unavailable right now'
          : 'No recent community reports'}
      </p>
    );
  }

  const current = tick % count;
  return (
    <ul className="grid flex-1 min-w-0" aria-label="Recent community reports">
      {reports.map((r, i) => (
        <li
          key={r.id}
          aria-hidden={i !== current}
          className={`[grid-area:1/1] min-w-0 flex flex-col sm:flex-row sm:items-center sm:justify-between sm:gap-3
            transition-opacity duration-500 motion-reduce:transition-none
            ${i === current ? 'opacity-100' : 'opacity-0'}`}
        >
          <span className="min-w-0 truncate text-xs leading-4 text-ink-300">
            <span style={{ color: severityColor(r.severity) }}>{reportTypeLabel(r.reportType)}</span>
            {r.area ? <> — {r.area}</> : null}
          </span>
          <span className="flex-shrink-0 truncate text-[10px] leading-4 text-ink-400">
            {timeAgo(r.createdAt)}{r.status === 'pending' ? ' · unverified' : ''}
          </span>
        </li>
      ))}
    </ul>
  );
}
