/**
 * SafePune — Safe Route Planner Page
 * =====================================
 * FILE: apps/web/app/(auth)/routes/page.tsx
 *
 * Enter origin + destination, pick transport mode, and get up to 3
 * route options ranked by safety score. The safest route is highlighted.
 *
 * Rendering: Client component (Google Maps Directions + React Query).
 * Pre-fills destination from ?destination=lat,lng query param when
 * navigated from the location detail page.
 */

'use client';

import { useState, useEffect, useCallback, useRef, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { apiPost, getApiErrorMessage } from '@/lib/api-client';
import { useUserPosition } from '@/stores/map-store';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — TYPES
// ─────────────────────────────────────────────────────────────────────────────

type TransportMode = 'walking' | 'transit' | 'driving';

interface RouteWaypoint {
  lat:     number;
  lng:     number;
  score:   number;
  address: string;
}

interface RouteOption {
  id:            string;
  rank:          number;          // 1 = safest
  avgScore:      number;
  minScore:      number;
  routeCategory: string;
  routeColor:    string;
  distanceKm:    number;
  durationMins:  number;
  mode:          TransportMode;
  polyline:      string;          // encoded Google polyline
  waypoints:     RouteWaypoint[];
  summary:       string;          // e.g. "Via MG Road and FC Road"
}

interface RouteSuggestResponse {
  routes:      RouteOption[];
  origin:      string;
  destination: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

const TRANSPORT_MODES: { id: TransportMode; label: string; icon: string }[] = [
  { id: 'walking', label: 'Walk',    icon: '🚶' },
  { id: 'transit', label: 'Transit', icon: '🚌' },
  { id: 'driving', label: 'Drive',   icon: '🚗' },
];

function scoreToColor(score: number): string {
  if (score >= 61) return '#7ECBA1';
  if (score >= 31) return '#F4A642';
  return '#E05C5C';
}

function scoreToCategory(score: number): string {
  if (score >= 81) return 'Very Safe';
  if (score >= 61) return 'Safe';
  if (score >= 31) return 'Moderate Risk';
  return 'High Risk';
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — LOCATION INPUT WITH AUTOCOMPLETE
// ─────────────────────────────────────────────────────────────────────────────

interface LocationInputProps {
  id:          string;
  label:       string;
  placeholder: string;
  value:       string;
  onChange:    (val: string) => void;
  icon:        React.ReactNode;
}

function LocationInput({
  id, label, placeholder, value, onChange, icon,
}: LocationInputProps) {
  return (
    <div>
      <label
        htmlFor={id}
        className="block text-[10px] font-medium text-gray-600
          uppercase tracking-widest mb-1.5"
      >
        {label}
      </label>
      <div className="flex items-center gap-2 h-11 rounded-xl
        bg-[#161B25] border border-white/10
        focus-within:border-violet-500/60 focus-within:ring-1
        focus-within:ring-violet-500/30 transition-all px-3">
        <span className="text-gray-600 flex-shrink-0" aria-hidden="true">
          {icon}
        </span>
        <input
          id={id}
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="flex-1 bg-transparent text-sm text-gray-100
            placeholder:text-gray-600 outline-none"
          autoComplete="off"
        />
        {value && (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label={`Clear ${label}`}
            className="text-gray-600 hover:text-gray-400 transition-colors"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="2" strokeLinecap="round" className="w-3.5 h-3.5" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18"/>
              <line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — ROUTE CARD
// ─────────────────────────────────────────────────────────────────────────────

interface RouteCardProps {
  route:     RouteOption;
  selected:  boolean;
  onSelect:  () => void;
}

function RouteCard({ route, selected, onSelect }: RouteCardProps) {
  const color    = scoreToColor(route.avgScore);
  const isSafest = route.rank === 1;

  return (
    <button
      onClick={onSelect}
      aria-pressed={selected}
      aria-label={`Route ${route.rank}: avg safety ${route.avgScore}, ${route.distanceKm} km, ${route.durationMins} min`}
      className={`w-full text-left p-4 rounded-2xl border transition-all
        focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500
        ${selected
          ? 'bg-[#161B25] border-violet-500/50 shadow-lg shadow-violet-500/10'
          : 'bg-white/[0.03] border-white/[0.07] hover:border-white/20'}`}
    >
      {/* Header row */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <span
            className="text-[10px] font-bold font-mono px-2 py-0.5 rounded-full"
            style={{
              color,
              background: `${color}15`,
              border:     `1px solid ${color}40`,
            }}
            aria-hidden="true"
          >
            #{route.rank}
          </span>

          {isSafest && (
            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full
              bg-teal-500/10 border border-teal-500/30 text-teal-400">
              Safest
            </span>
          )}
        </div>

        {/* Duration + distance */}
        <div className="text-right">
          <span className="text-sm font-semibold text-white">
            {route.durationMins} min
          </span>
          <span className="text-xs text-gray-600 ml-1.5">
            {route.distanceKm} km
          </span>
        </div>
      </div>

      {/* Safety score bar */}
      <div className="mb-2.5">
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-xs text-gray-500">Safety score</span>
          <span className="text-xs font-mono font-bold" style={{ color }}>
            {route.avgScore} avg
          </span>
        </div>
        <div className="h-2 bg-white/[0.05] rounded-full overflow-hidden">
          <div
            className="h-full rounded-full transition-all duration-700"
            style={{ width: `${route.avgScore}%`, background: color }}
          />
        </div>
      </div>

      {/* Min score warning */}
      {route.minScore < 31 && (
        <div className="flex items-center gap-1.5 text-[10px] text-red-400 mb-2.5">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            className="w-3 h-3 flex-shrink-0" aria-hidden="true">
            <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/>
            <line x1="12" y1="9" x2="12" y2="13"/>
          </svg>
          Passes through high-risk area (min {route.minScore})
        </div>
      )}

      {/* Route summary */}
      <p className="text-xs text-gray-600 truncate">{route.summary}</p>
    </button>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — ROUTE PAGE
// ─────────────────────────────────────────────────────────────────────────────

function RoutesPageContent() {
  const router       = useRouter();
  const searchParams = useSearchParams();
  const userPosition = useUserPosition();

  const [origin,      setOrigin]      = useState('');
  const [destination, setDestination] = useState('');
  const [mode,        setMode]        = useState<TransportMode>('walking');
  const [selectedIdx, setSelectedIdx] = useState(0);

  // Pre-fill destination from query param (e.g. navigated from location detail)
  useEffect(() => {
    const dest = searchParams.get('destination');
    if (dest) setDestination(dest);

    // Pre-fill origin with user position if available
    if (userPosition && !origin) {
      setOrigin(`${userPosition.lat.toFixed(5)}, ${userPosition.lng.toFixed(5)}`);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const canSearch = origin.trim().length >= 3 && destination.trim().length >= 3;

  // ── React Query ───────────────────────────────────────────────────────────
  const {
    data,
    isFetching,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ['routes', origin, destination, mode],
    queryFn:  () =>
      apiPost<RouteSuggestResponse>('/routes/suggest', {
        origin,
        destination,
        mode,
      }),
    enabled:   false,     // manual trigger only
    retry:     1,
    staleTime: 5 * 60_000,
  });

  const handleSearch = useCallback(() => {
    if (!canSearch) return;
    setSelectedIdx(0);
    refetch();
  }, [canSearch, refetch]);

  const routes       = data?.routes ?? [];
  const selectedRoute = routes[selectedIdx];

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  return (
    <div
      className="pointer-events-auto absolute inset-0 flex flex-col bg-[#0E1117]"
      style={{ paddingBottom: 'calc(env(safe-area-inset-bottom,0px) + 80px)' }}
    >
      {/* ── Header ─────────────────────────────────────────────────────── */}
      <div className="flex items-center gap-3 p-4 border-b border-white/[0.06]
        sticky top-0 bg-[#0E1117]/95 backdrop-blur-md z-10">
        <button
          onClick={() => router.push('/dashboard')}
          aria-label="Back to map"
          className="w-9 h-9 rounded-xl bg-white/[0.05] border border-white/10
            flex items-center justify-center text-gray-400
            hover:text-white transition-colors flex-shrink-0
            focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            className="w-4 h-4" aria-hidden="true">
            <polyline points="15 18 9 12 15 6"/>
          </svg>
        </button>
        <div>
          <h1 className="text-base font-semibold text-white">Safe route planner</h1>
          <p className="text-xs text-gray-500">Routes ranked by safety score</p>
        </div>
      </div>

      {/* ── Scrollable content ──────────────────────────────────────────── */}
      <div className="flex-1 overflow-y-auto">
        <div className="flex flex-col gap-5 p-4">

          {/* Inputs */}
          <div className="flex flex-col gap-3">
            <LocationInput
              id="origin"
              label="From"
              placeholder="Your location or enter address…"
              value={origin}
              onChange={setOrigin}
              icon={
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                  className="w-4 h-4">
                  <circle cx="12" cy="12" r="3"/>
                  <path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>
                </svg>
              }
            />

            {/* Swap button */}
            <div className="flex items-center justify-center">
              <button
                onClick={() => {
                  const tmp = origin;
                  setOrigin(destination);
                  setDestination(tmp);
                }}
                aria-label="Swap origin and destination"
                className="w-8 h-8 rounded-full bg-white/[0.05] border border-white/10
                  flex items-center justify-center text-gray-500
                  hover:text-white hover:border-white/20 transition-all
                  focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                  className="w-3.5 h-3.5" aria-hidden="true">
                  <polyline points="17 1 21 5 17 9"/>
                  <path d="M3 11V9a4 4 0 014-4h14"/>
                  <polyline points="7 23 3 19 7 15"/>
                  <path d="M21 13v2a4 4 0 01-4 4H3"/>
                </svg>
              </button>
            </div>

            <LocationInput
              id="destination"
              label="To"
              placeholder="Destination in Pune…"
              value={destination}
              onChange={setDestination}
              icon={
                <svg viewBox="0 0 24 24" fill="none" stroke="#E05C5C"
                  strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                  className="w-4 h-4">
                  <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0118 0z"/>
                  <circle cx="12" cy="10" r="3"/>
                </svg>
              }
            />
          </div>

          {/* Transport mode chips */}
          <div>
            <p className="text-[10px] font-medium text-gray-600 uppercase tracking-widest mb-2">
              Transport mode
            </p>
            <div className="flex gap-2" role="group" aria-label="Transport mode">
              {TRANSPORT_MODES.map((m) => (
                <button
                  key={m.id}
                  onClick={() => setMode(m.id)}
                  aria-pressed={mode === m.id}
                  className={`flex-1 flex items-center justify-center gap-2
                    h-10 rounded-xl text-sm font-medium border transition-all
                    focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500
                    ${mode === m.id
                      ? 'bg-violet-600/15 border-violet-500/50 text-violet-300'
                      : 'bg-white/[0.03] border-white/[0.06] text-gray-500 hover:border-white/20'}`}
                >
                  <span aria-hidden="true">{m.icon}</span>
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* Search button */}
          <button
            onClick={handleSearch}
            disabled={!canSearch || isFetching}
            aria-label="Find safe routes"
            className={`w-full h-12 rounded-2xl font-semibold text-sm
              flex items-center justify-center gap-2 transition-all
              focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500
              ${!canSearch || isFetching
                ? 'bg-white/[0.05] border border-white/10 text-gray-600 cursor-not-allowed'
                : 'bg-violet-600 hover:bg-violet-500 text-white active:scale-[0.98]'}`}
          >
            {isFetching ? (
              <>
                <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24"
                  fill="none" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" stroke="currentColor"
                    strokeWidth="3" strokeDasharray="31.4"
                    strokeDashoffset="10" strokeLinecap="round"/>
                </svg>
                Finding safe routes…
              </>
            ) : (
              <>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                  className="w-4 h-4" aria-hidden="true">
                  <polygon points="3 11 22 2 13 21 11 13 3 11"/>
                </svg>
                Find safe routes
              </>
            )}
          </button>

          {/* Error */}
          {isError && (
            <div className="flex items-start gap-3 p-4 rounded-2xl
              bg-red-500/10 border border-red-500/20"
              role="alert">
              <svg viewBox="0 0 24 24" fill="none" stroke="#E05C5C"
                strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true">
                <circle cx="12" cy="12" r="10"/>
                <line x1="12" y1="8" x2="12" y2="12"/>
                <line x1="12" y1="16" x2="12.01" y2="16"/>
              </svg>
              <p className="text-sm text-red-400">{getApiErrorMessage(error)}</p>
            </div>
          )}

          {/* Route results */}
          {routes.length > 0 && (
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <p className="text-[10px] font-medium text-gray-600 uppercase tracking-widest">
                  {routes.length} route{routes.length !== 1 ? 's' : ''} found
                </p>
                <p className="text-[10px] text-gray-700">
                  {data?.origin} → {data?.destination}
                </p>
              </div>

              {routes.map((route, i) => (
                <RouteCard
                  key={route.id}
                  route={route}
                  selected={selectedIdx === i}
                  onSelect={() => setSelectedIdx(i)}
                />
              ))}

              {/* Selected route CTA */}
              {selectedRoute && (
                <a
                  href={`https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(destination)}&travelmode=${selectedRoute.mode}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full h-12 rounded-2xl font-semibold text-sm
                    flex items-center justify-center gap-2
                    border border-violet-500/30 text-violet-400
                    hover:bg-violet-600/10 transition-all mt-2"
                  aria-label="Open selected route in Google Maps"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
                    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                    className="w-4 h-4" aria-hidden="true">
                    <path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/>
                    <polyline points="15 3 21 3 21 9"/>
                    <line x1="10" y1="14" x2="21" y2="3"/>
                  </svg>
                  Open in Google Maps
                </a>
              )}
            </div>
          )}

          {/* Empty state */}
          {!isFetching && !isError && routes.length === 0 && (
            <div className="flex flex-col items-center gap-3 py-10">
              <div className="w-14 h-14 rounded-2xl bg-white/[0.04] border border-white/[0.08]
                flex items-center justify-center" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="#374151"
                  strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
                  className="w-7 h-7">
                  <circle cx="12" cy="12" r="10"/>
                  <path d="M12 8v4l3 3"/>
                </svg>
              </div>
              <div className="text-center">
                <p className="text-sm font-medium text-gray-400 mb-1">
                  Enter origin and destination
                </p>
                <p className="text-xs text-gray-600 max-w-xs leading-relaxed">
                  SafePune will suggest up to 3 routes ranked by average safety score,
                  so you always know which path is safest.
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// useSearchParams() in RoutesPageContent requires a Suspense boundary for static prerendering (Next.js 14).
export default function RoutesPage() {
  return (
    <Suspense fallback={null}>
      <RoutesPageContent />
    </Suspense>
  );
}
