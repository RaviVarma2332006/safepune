/**
 * SafePune — Heatmap Page (TEMPORARY STUB)
 * FILE: apps/web/app/(auth)/heatmap/page.tsx
 *
 * The previous version used google.maps.visualization.HeatmapLayer, which
 * Google removed in May 2026 (see CLAUDE.md), so it no longer compiled or ran.
 * This placeholder keeps the route and the build working until the heatmap
 * is rewritten. The old implementation is in git history:
 *   git show 813e694:"apps/web/app/(auth)/heatmap/page.tsx"
 */

'use client';

import Link from 'next/link';

export default function HeatmapPage() {
  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center p-6 pointer-events-none">
      <div
        role="status"
        className="pointer-events-auto max-w-sm w-full rounded-2xl border border-white/15
          bg-[#0E1117]/90 backdrop-blur-md p-6 text-center shadow-lg"
      >
        <h1 className="text-lg font-bold text-gray-100 mb-2">Crime heatmap is being rebuilt</h1>
        <p className="text-sm text-gray-400 mb-5">
          The incident heatmap is coming back soon. You can still check safety scores on the map.
        </p>
        <Link
          href="/dashboard"
          className="inline-flex items-center justify-center h-10 px-5 rounded-full
            text-sm font-semibold text-white bg-[#1D9E75] hover:bg-[#0F6E56] transition-colors"
        >
          Back to map
        </Link>
      </div>
    </div>
  );
}
