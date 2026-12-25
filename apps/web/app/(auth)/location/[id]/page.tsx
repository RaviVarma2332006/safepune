/**
 * SafePune — Location Detail Page
 * ==================================
 * FILE: apps/web/app/(auth)/location/[id]/page.tsx
 *
 * Safety score detail for a specific named Pune location.
 * Shows the animated score ring, per-factor breakdown bar chart,
 * time-of-day toggle, and safer nearby alternatives.
 *
 * Rendering: Client component (needs React Query + interactivity).
 * The [id] param is the location UUID from the database.
 */

'use client';

import { useState, useEffect, useRef } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useQuery }              from '@tanstack/react-query';
import { apiGet, getApiErrorMessage } from '@/lib/api-client';
import { useHideMapControls } from '@/hooks/useHideMapControls';
import { cssColor, fillColor, withAlpha } from '@/lib/theme';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — TYPES
// ─────────────────────────────────────────────────────────────────────────────

// Wire shapes after the client's snake→camel interceptor (docs/api-contract.md).
interface Factor {
  name:            string;
  label:           string;
  normalisedValue: number;   // 0–1
  weight:          number;
  contribution:    number;   // points out of 100
}

interface ScoreResponse {
  point:          { lat: number; lng: number };
  location:       { id: string; name: string; wardName: string | null; lat: number; lng: number; distanceM: number } | null;
  score:          number;
  level:          string;
  label:          string;
  color:          string;
  advice:         string;
  timeWindow:     string;
  isNight:        boolean;
  timeMultiplier: number;
  factors:        Factor[];
  dataBasis:      { source: 'live' | 'stored_fallback'; includesSampleData: boolean };
  validUntil:     string;
}

/** What the page renders: the score plus the place it belongs to. */
interface LocationDetail extends Omit<ScoreResponse, 'location'> {
  name:     string;
  wardName: string | null;
  lat:      number;
  lng:      number;
}

function toDetail(r: ScoreResponse): LocationDetail {
  const { location, ...rest } = r;
  return {
    ...rest,
    name:     location?.name ?? `${r.point.lat}, ${r.point.lng}`,
    wardName: location?.wardName ?? null,
    lat:      location?.lat ?? r.point.lat,
    lng:      location?.lng ?? r.point.lng,
  };
}

interface Alternative {
  locationId:  string;
  name:        string;
  wardName:    string | null;
  score:       number;
  level:       string;
  color:       string;
  distanceM:   number;
  distanceKm:  number;
}

type TimeHour = 9 | 14 | 18 | 22;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — DESIGN TOKENS
// ─────────────────────────────────────────────────────────────────────────────

function scoreToColor(score: number): string {
  if (score >= 61) return cssColor('good');
  if (score >= 31) return cssColor('fair');
  return cssColor('bad');
}

function scoreToCategory(score: number): string {
  if (score >= 81) return 'Very Safe';
  if (score >= 61) return 'Safe';
  if (score >= 31) return 'Moderate Risk';
  return 'High Risk';
}

function scoreToGlow(score: number): string {
  return withAlpha(scoreToColor(score), 0.2);
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — SCORE RING
// ─────────────────────────────────────────────────────────────────────────────

function ScoreRing({ score, size = 140 }: { score: number; size?: number }) {
  const [displayed, setDisplayed] = useState(0);
  const r      = (size - 10) / 2;
  const circ   = r * 2 * Math.PI;
  const color  = scoreToColor(displayed);
  const offset = circ - (displayed / 100) * circ;

  useEffect(() => {
    const t = setTimeout(() => setDisplayed(score), 150);
    return () => clearTimeout(t);
  }, [score]);

  return (
    <div
      className="relative flex-shrink-0"
      style={{ width: size, height: size }}
    >
      {/* Glow behind ring */}
      <div
        className="absolute inset-0 rounded-full"
        style={{
          background: `radial-gradient(circle, ${scoreToGlow(displayed)} 0%, transparent 70%)`,
        }}
        aria-hidden="true"
      />

      <svg
        width={size}
        height={size}
        style={{ transform: 'rotate(-90deg)' }}
        aria-hidden="true"
      >
        {/* Track */}
        <circle
          cx={size / 2} cy={size / 2} r={r}
          fill="none"
          stroke={withAlpha(cssColor('overlay'), 0.06)}
          strokeWidth="8"
        />
        {/* Fill */}
        <circle
          cx={size / 2} cy={size / 2} r={r}
          fill="none"
          stroke={fillColor(color)}
          strokeWidth="8"
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          style={{
            transition: 'stroke-dashoffset 1.3s cubic-bezier(.4,0,.2,1), stroke .5s ease',
          }}
        />
      </svg>

      {/* Labels */}
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span
          className="font-mono font-bold leading-none"
          style={{ fontSize: size * 0.24, color }}
        >
          {Math.round(displayed)}
        </span>
        <span className="text-ink-600 mt-1" style={{ fontSize: size * 0.08 }}>
          / 100
        </span>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — FACTOR BAR
// ─────────────────────────────────────────────────────────────────────────────

function FactorBar({
  label,
  value,
  weight,
  color,
}: {
  label:  string;
  value:  number;
  weight: number;
  color:  string;
}) {
  const [width, setWidth] = useState(0);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const obs = new IntersectionObserver(
      ([e]) => { if (e.isIntersecting) { setTimeout(() => setWidth(value), 100); obs.disconnect(); } },
      { threshold: 0.3 },
    );
    if (ref.current) obs.observe(ref.current);
    return () => obs.disconnect();
  }, [value]);

  return (
    <div ref={ref} className="flex items-center gap-3">
      {/* Label */}
      <span className="text-xs text-ink-500 w-24 flex-shrink-0 capitalize">
        {label.replace(/([A-Z])/g, ' $1').trim()}
      </span>

      {/* Bar */}
      <div className="flex-1 h-1.5 bg-overlay/[0.05] rounded-full overflow-hidden">
        <div
          className="h-full rounded-full"
          style={{
            width: `${width}%`,
            background: fillColor(color),
            transition: 'width 1s cubic-bezier(.4,0,.2,1)',
          }}
        />
      </div>

      {/* Values */}
      <div className="flex gap-2 flex-shrink-0">
        <span
          className="text-[10px] font-mono w-6 text-right"
          style={{ color }}
        >
          {value}
        </span>
        <span className="text-[10px] text-ink-700 w-8 text-right">
          ×{weight.toFixed(2)}
        </span>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — TIME OF DAY TOGGLE
// ─────────────────────────────────────────────────────────────────────────────

const TIME_OPTIONS: { hour: TimeHour; label: string; icon: string }[] = [
  { hour: 9,  label: 'Morning',   icon: '🌅' },
  { hour: 14, label: 'Afternoon', icon: '☀️' },
  { hour: 18, label: 'Evening',   icon: '🌆' },
  { hour: 22, label: 'Night',     icon: '🌙' },
];

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — SKELETON
// ─────────────────────────────────────────────────────────────────────────────

function DetailSkeleton() {
  return (
    <div className="flex flex-col gap-4 animate-pulse p-4">
      <div className="h-8 bg-overlay/[0.05] rounded-xl w-3/4" />
      <div className="flex gap-4 items-center">
        <div className="w-36 h-36 rounded-full bg-overlay/[0.05] flex-shrink-0" />
        <div className="flex-1 flex flex-col gap-3">
          <div className="h-4 bg-overlay/[0.05] rounded-lg w-full" />
          <div className="h-4 bg-overlay/[0.05] rounded-lg w-3/4" />
          <div className="h-6 bg-overlay/[0.05] rounded-xl w-1/2" />
        </div>
      </div>
      {[1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="h-4 bg-overlay/[0.05] rounded-lg w-full" />
      ))}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — PAGE
// ─────────────────────────────────────────────────────────────────────────────

export default function LocationDetailPage() {
  const router                  = useRouter();
  useHideMapControls();
  const params                  = useParams();
  const locationId              = params.id as string;
  const [selectedHour, setHour] = useState<TimeHour>(
    (() => {
      const h = new Date().getHours();
      if (h >= 6  && h <= 11) return 9;
      if (h >= 12 && h <= 16) return 14;
      if (h >= 17 && h <= 20) return 18;
      return 22;
    })()
  );

  // ── Fetch location detail ─────────────────────────────────────────────────
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['location-detail', locationId, selectedHour],
    queryFn:  () =>
      apiGet<ScoreResponse>('/scores', {
        location_id: locationId,
        hour:        selectedHour,
      }).then(toDetail),
    staleTime:   5 * 60_000,
    enabled:     !!locationId,
    retry:       1,
  });

  // ── Fetch safer alternatives ──────────────────────────────────────────────
  const { data: altsData } = useQuery({
    queryKey: ['alternatives', locationId, selectedHour],
    queryFn:  () =>
      apiGet<{ alternatives: Alternative[] }>('/maps/alternatives', {
        locationId,
        hour:      selectedHour,
        radiusKm:  2,
        minScore:  61,
      }),
    enabled:   !!data,
    staleTime: 5 * 60_000,
  });

  const detail  = data;
  const color   = detail ? scoreToColor(detail.score) : cssColor('ink-500');
  const factors = detail?.factors ?? [];

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  return (
    <div
      className="pointer-events-auto absolute inset-0 bg-canvas overflow-y-auto md:px-24"
      style={{ paddingBottom: 'calc(var(--nav-h) + var(--fab-room) + 16px)' }}
    >
      {/* ── Header ─────────────────────────────────────────────────────── */}
      <div className="flex items-center gap-3 p-4 border-b border-line/[0.06] sticky top-0 bg-canvas/95 backdrop-blur-md z-10">
        <button
          onClick={() => router.back()}
          aria-label="Go back"
          className="w-9 h-9 rounded-xl bg-overlay/[0.05] border border-line/10
            flex items-center justify-center text-ink-400
            hover:text-ink transition-colors flex-shrink-0
            focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            className="w-4 h-4" aria-hidden="true">
            <polyline points="15 18 9 12 15 6"/>
          </svg>
        </button>

        <div className="flex-1 min-w-0">
          <h1 className="text-base font-semibold text-ink truncate">
            {detail?.name ?? 'Loading…'}
          </h1>
          {detail?.wardName && (
            <p className="text-xs text-ink-500">{detail.wardName}</p>
          )}
        </div>

        {/* Directions shortcut */}
        {detail && (
          <a
            href={`https://maps.google.com/?q=${detail.lat},${detail.lng}`}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Open in Google Maps"
            className="w-9 h-9 rounded-xl bg-overlay/[0.05] border border-line/10
              flex items-center justify-center text-ink-400
              hover:text-accent-400 hover:border-accent-500/40 transition-all"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
              className="w-4 h-4" aria-hidden="true">
              <polygon points="3 11 22 2 13 21 11 13 3 11"/>
            </svg>
          </a>
        )}
      </div>

      {/* ── Loading ─────────────────────────────────────────────────────── */}
      {isLoading && <DetailSkeleton />}

      {/* ── Error ───────────────────────────────────────────────────────── */}
      {isError && (
        <div className="flex flex-col items-center justify-center gap-4 p-8">
          <div className="w-12 h-12 rounded-full bg-danger-500/10 border border-danger-500/20
            flex items-center justify-center">
            <svg viewBox="0 0 24 24" fill="none" stroke={cssColor('bad')}
              strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
              className="w-5 h-5" aria-hidden="true">
              <circle cx="12" cy="12" r="10"/>
              <line x1="12" y1="8" x2="12" y2="12"/>
              <line x1="12" y1="16" x2="12.01" y2="16"/>
            </svg>
          </div>
          <div className="text-center">
            <p className="text-sm font-medium text-ink mb-1">Failed to load</p>
            <p className="text-xs text-ink-500 max-w-xs">
              {getApiErrorMessage(error)}
            </p>
          </div>
          <button
            onClick={() => router.back()}
            className="px-4 py-2 rounded-xl bg-overlay/[0.05] border border-line/10
              text-sm text-ink-400 hover:text-ink transition-colors"
          >
            Go back
          </button>
        </div>
      )}

      {/* ── Detail content ──────────────────────────────────────────────── */}
      {detail && (
        <div className="flex flex-col gap-0">

          {/* Score hero */}
          <div className="flex items-center gap-5 p-5 border-b border-line/[0.06]">
            <ScoreRing score={detail.score} size={120} />

            <div className="flex-1 min-w-0">
              {/* Category badge */}
              <span
                className="inline-block text-xs font-semibold px-3 py-1
                  rounded-full border mb-3"
                style={{
                  color,
                  borderColor: withAlpha(color, 0.251),
                  background:  withAlpha(color, 0.071),
                }}
              >
                {scoreToCategory(detail.score)}
              </span>

              {/* Advice */}
              <p className="text-xs text-ink-500 leading-relaxed mb-3">
                {detail.advice}
              </p>

              {/* Meta row */}
              <div className="flex items-center gap-3 flex-wrap">
                <span className="text-[10px] font-mono text-ink-700 bg-overlay/[0.04]
                  px-2 py-0.5 rounded-md border border-line/[0.06]">
                  {detail.timeWindow} weights
                </span>
                <span className="text-[10px] font-mono text-ink-700 bg-overlay/[0.04]
                  px-2 py-0.5 rounded-md border border-line/[0.06]">
                  ×{detail.timeMultiplier} multiplier
                </span>
                {detail.isNight && (
                  <span className="text-[10px] font-mono text-warn-600 bg-warn-500/10
                    px-2 py-0.5 rounded-md border border-warn-500/20">
                    Night mode
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Time of day toggle */}
          <div className="p-4 border-b border-line/[0.06]">
            <p className="text-[10px] font-medium text-ink-600 uppercase tracking-widest mb-3">
              Score by time of day
            </p>
            <div
              className="grid grid-cols-4 gap-2"
              role="group"
              aria-label="Select time of day"
            >
              {TIME_OPTIONS.map((opt) => (
                <button
                  key={opt.hour}
                  onClick={() => setHour(opt.hour)}
                  aria-pressed={selectedHour === opt.hour}
                  className={`flex flex-col items-center gap-1 py-2.5 rounded-xl
                    text-xs font-medium border transition-all
                    focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500
                    ${selectedHour === opt.hour
                      ? 'bg-accent-600/15 border-accent-500/50 text-accent-300'
                      : 'bg-overlay/[0.03] border-line/[0.06] text-ink-600 hover:border-line/20'}`}
                >
                  <span className="text-base" aria-hidden="true">{opt.icon}</span>
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Factor breakdown */}
          {factors.length > 0 && (
            <div className="p-4 border-b border-line/[0.06]">
              <p className="text-[10px] font-medium text-ink-600 uppercase tracking-widest mb-4">
                Factor breakdown
              </p>
              <div className="flex flex-col gap-3.5">
                {/* Column headers */}
                <div className="flex items-center gap-3 mb-1">
                  <span className="text-[9px] text-ink-700 w-24 flex-shrink-0">Factor</span>
                  <span className="flex-1 text-[9px] text-ink-700">Score</span>
                  <div className="flex gap-2 flex-shrink-0">
                    <span className="text-[9px] text-ink-700 w-6 text-right">Val</span>
                    <span className="text-[9px] text-ink-700 w-8 text-right">Wt</span>
                  </div>
                </div>

                {[...factors]
                  .sort((a, b) => b.contribution - a.contribution)
                  .map((factor) => (
                    <FactorBar
                      key={factor.name}
                      label={factor.label}
                      value={Math.round(factor.normalisedValue * 100)}
                      weight={factor.weight}
                      color={color}
                    />
                  ))}
              </div>

              {/* Legend */}
              <p className="text-[10px] text-ink-700 mt-4 leading-relaxed">
                Val = normalised factor score (0–100). Wt = weight in today's scoring formula.
                Night weights differ from day weights.
              </p>
            </div>
          )}

          {/* Safer alternatives */}
          {(altsData?.alternatives?.length ?? 0) > 0 && (
            <div className="p-4 border-b border-line/[0.06]">
              <p className="text-[10px] font-medium text-ink-600 uppercase tracking-widest mb-3">
                Safer nearby alternatives
              </p>
              <div className="flex flex-col gap-2">
                {altsData!.alternatives.map((alt) => (
                  <button
                    key={alt.locationId}
                    onClick={() => router.push(`/location/${alt.locationId}`)}
                    className="flex items-center gap-3 p-3 rounded-xl
                      bg-overlay/[0.03] border border-line/[0.06]
                      hover:border-line/20 transition-all text-left
                      focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
                    aria-label={`View ${alt.name} — score ${alt.score}`}
                  >
                    {/* Mini score ring */}
                    <div
                      className="w-10 h-10 rounded-full flex items-center justify-center
                        border-2 flex-shrink-0"
                      style={{
                        borderColor: scoreToColor(alt.score),
                        background:  withAlpha(scoreToColor(alt.score), 0.071),
                      }}
                      aria-hidden="true"
                    >
                      <span
                        className="text-xs font-bold font-mono"
                        style={{ color: scoreToColor(alt.score) }}
                      >
                        {alt.score}
                      </span>
                    </div>

                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-ink truncate">
                        {alt.name}
                      </p>
                      {alt.wardName && (
                        <p className="text-xs text-ink-500">{alt.wardName}</p>
                      )}
                    </div>

                    <div className="text-right flex-shrink-0">
                      <p
                        className="text-xs font-medium"
                        style={{ color: scoreToColor(alt.score) }}
                      >
                        {scoreToCategory(alt.score)}
                      </p>
                      <p className="text-[10px] text-ink-600">
                        {alt.distanceM < 1000 ? `${alt.distanceM} m` : `${alt.distanceKm} km`} away
                      </p>
                    </div>

                    <svg viewBox="0 0 24 24" fill="none" stroke={cssColor('icon-faint')}
                      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                      className="w-4 h-4 flex-shrink-0" aria-hidden="true">
                      <polyline points="9 18 15 12 9 6"/>
                    </svg>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Action buttons */}
          <div className="p-4 flex flex-col gap-3">
            <button
              onClick={() => router.push(`/routes?destination=${detail.lat},${detail.lng}`)}
              className="w-full h-12 rounded-2xl font-semibold text-sm
                flex items-center justify-center gap-2
                bg-accent-600 hover:bg-accent-500 text-on-accent transition-colors
                focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
              aria-label={`Plan a safe route to ${detail.name}`}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                className="w-4 h-4" aria-hidden="true">
                <polygon points="3 11 22 2 13 21 11 13 3 11"/>
              </svg>
              Plan safe route here
            </button>

            <button
              onClick={() =>
                router.push(`/report?lat=${detail.lat}&lng=${detail.lng}&location=${encodeURIComponent(detail.name)}`)
              }
              className="w-full h-11 rounded-2xl text-sm font-medium
                flex items-center justify-center gap-2
                bg-overlay/[0.04] border border-line/10 text-ink-400
                hover:border-line/20 hover:text-ink-300 transition-all
                focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
              aria-label={`Report an incident at ${detail.name}`}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                className="w-4 h-4" aria-hidden="true">
                <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/>
                <line x1="12" y1="9" x2="12" y2="13"/>
                <line x1="12" y1="17" x2="12.01" y2="17"/>
              </svg>
              Report an incident here
            </button>
          </div>

          {/* Last updated */}
          {detail.validUntil && (
            <p className="text-[10px] text-center text-ink-700 pb-4">
              Score valid until{' '}
              {new Date(detail.validUntil).toLocaleTimeString('en-IN', {
                hour:   '2-digit',
                minute: '2-digit',
              })}
            </p>
          )}
        </div>
      )}
    </div>
  );
}