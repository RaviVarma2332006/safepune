/**
 * SafePune — Dashboard
 * FILE: apps/web/app/(auth)/dashboard/page.tsx
 *
 *   - Tap the map → GET /scores?lat&lng → bottom sheet (loading / error / score).
 *     No invented score: if the API is down the sheet says so.
 *   - Viewport markers → GET /scores/viewport for the visible bounds
 *     (map-store), debounced 500 ms, superseded requests aborted, ≤ 25 markers.
 *   - Police / Hospital chips → GET /maps/emergency-services for the visible
 *     bounds: all stations in view as <EmergencyPin> (click → name, distance
 *     from the map centre, phone), and their number on the chip.
 *   - Community reports ticker → GET /reports/recent every 60 s (real reports
 *     only; an empty state when there are none or the API is down).
 */

'use client';

import React, {
  useState,
  useEffect,
  useRef,
  useCallback,
  useMemo,
  type ReactNode,
  Suspense,
} from 'react';
import type { MapMouseEvent } from 'maplibre-gl';
import { useRouter, useSearchParams } from 'next/navigation';
import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { useMapContext, useOptionalMapContext } from '@/components/map/MapCanvas';
import EmergencyPin from '@/components/map/EmergencyPin';
import { addIconMarker, svgUrl, type IconMarker } from '@/components/map/map-overlays';
import { useMapStore, type EmergencyMarker, type ViewportBounds } from '@/stores/map-store';
import { useSosIsActive } from '@/stores/sos-store';
import { useUser }        from '@/stores/auth-store';
import HeaderMenu from '@/components/nav/HeaderMenu';
import RecentReports from '@/components/reports/RecentReports';
import BackButton from '@/components/ui/BackButton';
import ThemeToggle from '@/components/ui/ThemeToggle';
import {
  describeMapsError,
  fetchEmergencyServices,
  fetchPointScore,
  fetchViewportScores,
  reverseGeocode,
  type EmergencyType,
  type PointScore,
  type ViewportMarker,
} from '@/lib/maps-api';
import { cssColor, currentTheme, fillColor, fillToken, hexColor, rgbaColor, scoreToken, useTheme, withAlpha } from '@/lib/theme';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — CONSTANTS / TYPES
// ─────────────────────────────────────────────────────────────────────────────

const VIEWPORT_DEBOUNCE_MS  = 500;
const MAX_VIEWPORT_MARKERS  = 25;
/** On top of MapCanvas's own 300 ms after the map stops: about 400 ms in all. */
const EMERGENCY_DEBOUNCE_MS = 100;
/** More stations than this in view are drawn as small dots. */
const EMERGENCY_FULL_PINS   = 30;
const PUNE = { north: 18.63, south: 18.43, east: 73.99, west: 73.73 };

/** The tapped / searched point. `nonce` distinguishes repeated taps. */
interface Selection {
  lat:   number;
  lng:   number;
  name:  string;
  nonce: number;
}

const NEUTRAL = 'ink-500';

function formatDistance(m: number): string {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
}

function useDebouncedValue<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Place name for a point from GET /maps/reverse (server-side, OpenStreetMap). */
async function placeNameFor(lat: number, lng: number): Promise<string | null> {
  try {
    return (await reverseGeocode(lat, lng)).name;
  } catch {
    return null;   // outside Pune / API down: the sheet keeps the coordinates
  }
}

function pinSvg(token: string, text: string): string {
  const color = hexColor(token);
  return `
<svg xmlns="http://www.w3.org/2000/svg" width="36" height="48" viewBox="0 0 36 48">
  <path d="M18 0C8.06 0 0 8.06 0 18c0 13.5 18 30 18 30s18-16.5 18-30C36 8.06 27.94 0 18 0z"
    fill="${color}" opacity="0.95"/>
  <circle cx="18" cy="18" r="9" fill="white" opacity="0.9"/>
  <text x="18" y="22" text-anchor="middle" font-family="JetBrains Mono,monospace"
    font-size="9" font-weight="700" fill="${color}">${text}</text>
</svg>`.trim();
}

function markerSvg(token: string, score: number, isArea: boolean): string {
  const color = hexColor(token);
  const r = isArea ? 13 : 11;
  const s = r * 2 + 4;
  return `
<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}">
  <circle cx="${s / 2}" cy="${s / 2}" r="${r}" fill="${hexColor('marker')}" fill-opacity="${currentTheme() === 'light' ? 1 : 0.85}"
    stroke="${hexColor(fillToken(token))}" stroke-width="${isArea ? 2.5 : 1.5}"/>
  <text x="${s / 2}" y="${s / 2 + 3.5}" text-anchor="middle" font-family="JetBrains Mono,monospace"
    font-size="${isArea ? 10 : 9}" font-weight="700" fill="${color}">${score}</text>
</svg>`.trim();
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — MAP-BOUND RENDERLESS COMPONENTS
// ─────────────────────────────────────────────────────────────────────────────

/** Forwards map taps to the page. */
function MapClickHandler({ onPick }: { onPick: (lat: number, lng: number) => void }) {
  const { map } = useMapContext();
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;

  useEffect(() => {
    const onClick = (e: MapMouseEvent) => onPickRef.current(e.lngLat.lat, e.lngLat.lng);
    map.on('click', onClick);
    return () => { map.off('click', onClick); };
  }, [map]);

  return null;
}

/** The selected-point pin. Grey "…" while loading, score colour when ready. */
function SelectedPinMarker({ sel, token, text }: { sel: Selection; token: string; text: string }) {
  const { theme }   = useTheme();
  const { map, gl } = useMapContext();
  const markerRef = useRef<IconMarker | null>(null);
  const latest = useRef({ sel, token, text });
  latest.current = { sel, token, text };

  useEffect(() => {
    const now = latest.current;
    const marker = addIconMarker(gl, map, {
      position: now.sel, url: svgUrl(pinSvg(now.token, now.text)), width: 36, height: 48,
      anchor: 'bottom', title: 'Selected location', zIndex: 50,
    });
    markerRef.current = marker;
    return () => { marker.remove(); markerRef.current = null; };
  }, [map, gl]);

  useEffect(() => {
    markerRef.current?.setPosition({ lat: sel.lat, lng: sel.lng });
    // Leave room for the bottom sheet.
    map.panTo({ lat: sel.lat - 0.003, lng: sel.lng });
  }, [sel.lat, sel.lng, sel.nonce, map]);

  useEffect(() => {
    markerRef.current?.setIcon(svgUrl(pinSvg(token, text)), 36, 48);
  }, [token, text, theme]);

  return null;
}

/** Score markers for the visible area from GET /scores/viewport. */
function ViewportScoreMarkers({ onSelect }: { onSelect: (lat: number, lng: number, name?: string) => void }) {
  const { map, gl } = useMapContext();
  const { theme } = useTheme();   // marker images are drawn in its colours
  const rawBounds = useMapStore((s) => s.viewportBounds);
  // 4 dp ≈ 11 m: ignore sub-pixel jitter so identical views share a cache entry.
  const key = rawBounds
    ? [rawBounds.north, rawBounds.south, rawBounds.east, rawBounds.west].map((v) => v.toFixed(4)).join(',')
    : null;
  const debouncedKey = useDebouncedValue(key, VIEWPORT_DEBOUNCE_MS);
  const bounds: ViewportBounds | null = useMemo(() => {
    if (!debouncedKey) return null;
    const [north, south, east, west] = debouncedKey.split(',').map(Number);
    return { north, south, east, west };
  }, [debouncedKey]);

  const { data } = useQuery({
    queryKey: ['viewport-scores', debouncedKey],
    // React Query aborts the signal when the key changes (a newer viewport).
    queryFn:  ({ signal }) => fetchViewportScores(bounds as ViewportBounds, signal),
    enabled:  bounds !== null,
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
    retry:     false,
  });

  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  useEffect(() => {
    const markers: ViewportMarker[] = (data?.markers ?? []).slice(0, MAX_VIEWPORT_MARKERS);
    const created = markers.map((m) => {
      const isArea = m.kind === 'location';
      const size   = isArea ? 30 : 26;
      return addIconMarker(gl, map, {
        position: { lat: m.lat, lng: m.lng },
        url:      svgUrl(markerSvg(scoreToken(m.color), m.score, isArea)),
        width:    size,
        height:   size,
        title:    `${m.location?.name ?? 'Area'}: ${m.score} (${m.label})`,
        zIndex:   isArea ? 6 : 5,
        onClick:  () => onSelectRef.current(m.lat, m.lng, m.location?.name),
      });
    });
    return () => created.forEach((mk) => mk.remove());
  }, [data, map, gl, theme]);

  return null;
}

/**
 * Stations inside the visible map for the chips that are on. Used by the pins
 * and by the chip counts; React Query makes one request for both.
 */
function useEmergencyServices() {
  const showPolice   = useMapStore((s) => s.showPoliceLayer);
  const showHospital = useMapStore((s) => s.showHospitalLayer);
  const rawBounds    = useMapStore((s) => s.viewportBounds);

  const key = rawBounds
    ? [rawBounds.north, rawBounds.south, rawBounds.east, rawBounds.west].map((v) => v.toFixed(4)).join(',')
    : null;
  const debouncedKey = useDebouncedValue(key, EMERGENCY_DEBOUNCE_MS);
  const bounds = useMemo<ViewportBounds | null>(() => {
    if (!debouncedKey) return null;
    const [north, south, east, west] = debouncedKey.split(',').map(Number);
    return { north, south, east, west };
  }, [debouncedKey]);

  const type: EmergencyType | null =
    showPolice && showHospital ? 'all' : showPolice ? 'police' : showHospital ? 'hospital' : null;
  // The API refuses a view that is entirely outside Pune: nothing to show there.
  const overlapsPune = bounds !== null &&
    bounds.north > PUNE.south && bounds.south < PUNE.north &&
    bounds.east > PUNE.west && bounds.west < PUNE.east;
  const enabled = type !== null && overlapsPune;

  const { data } = useQuery({
    queryKey: ['emergency-services', type, debouncedKey],
    // React Query aborts the signal when the key changes (a newer viewport).
    queryFn:  ({ signal }) => fetchEmergencyServices(bounds as ViewportBounds, type as EmergencyType, signal),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
    retry:     false,
  });

  const outside = bounds !== null && !overlapsPune;
  const current = enabled ? data : undefined;
  const services = useMemo(
    // Placeholder data may still hold the kind whose chip was just turned off.
    () => (current?.services ?? []).filter((s) => (s.kind === 'police' ? showPolice : showHospital)),
    [current, showPolice, showHospital],
  );

  return {
    services,
    /** undefined = chip off, still loading, or the request failed. */
    policeCount:   showPolice   ? (outside ? 0 : current?.totals.police)   : undefined,
    hospitalCount: showHospital ? (outside ? 0 : current?.totals.hospital) : undefined,
  };
}

/** Police / hospital pins for everything in view, filtered by the chips. */
function EmergencyLayer() {
  const { services } = useEmergencyServices();
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Out of view or chip off: don't reopen its popup when it comes back.
  const selectedGone = selectedId !== null && !services.some((s) => s.id === selectedId);
  useEffect(() => { if (selectedGone) setSelectedId(null); }, [selectedGone]);

  const pins = useMemo<EmergencyMarker[]>(() => services.map((s) => ({
    id: s.id, type: s.kind, name: s.name, lat: s.lat, lng: s.lng, phone: s.phone,
    distanceKm: s.distanceM / 1000, womensHelpdesk: s.womenHelpdesk, is24hr: s.is24hr,
    hasEmergencyWard: s.hasEmergencyWard,
  })), [services]);

  return (
    <>
      {pins.map((s) => (
        <EmergencyPin
          key={s.id}
          service={s}
          compact={pins.length > EMERGENCY_FULL_PINS}
          isSelected={selectedId === s.id}
          onSelect={setSelectedId}
          onDeselect={() => setSelectedId(null)}
        />
      ))}
    </>
  );
}

const userDotUrl = () => svgUrl(`
<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20">
  <circle cx="10" cy="10" r="9" fill="${rgbaColor('brand', 0.15)}" stroke="${rgbaColor('brand', 0.4)}" stroke-width="1"/>
  <circle cx="10" cy="10" r="5" fill="${hexColor('brand')}" stroke="white" stroke-width="1.5"/>
</svg>`);

function UserLocationDot() {
  const { theme }    = useTheme();
  const { map, gl }  = useMapContext();
  const userPosition = useMapStore((s) => s.userPosition);
  const markerRef    = useRef<IconMarker | null>(null);

  useEffect(() => {
    if (!userPosition) return;
    if (markerRef.current) {
      markerRef.current.setPosition(userPosition);
    } else {
      markerRef.current = addIconMarker(gl, map, {
        position: userPosition, url: userDotUrl(), width: 20, height: 20, title: 'Your location', zIndex: 30,
      });
    }
  }, [userPosition, map, gl]);

  useEffect(() => { markerRef.current?.setIcon(userDotUrl(), 20, 20); }, [theme]);
  useEffect(() => () => { markerRef.current?.remove(); markerRef.current = null; }, [map]);
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — TOP BAR + LAYER CHIPS
// ─────────────────────────────────────────────────────────────────────────────

function TopBar({ onSearchTap }: { onSearchTap: () => void }) {
  const user = useUser();
  return (
    <div className="pointer-events-auto relative z-10 flex items-center gap-2 md:gap-3">
      <BackButton href="/" label="Home" ariaLabel="Back to homepage" variant="floating" compact />
      <button
        onClick={onSearchTap}
        aria-label="Search a location"
        className="flex-1 min-w-0 flex items-center gap-3 h-12 rounded-2xl
          bg-surface/95 backdrop-blur-md border border-line/10
          px-4 shadow-xl hover:border-line/20 transition-all
          focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke={cssColor('ink-500')} strokeWidth="2"
          strokeLinecap="round" strokeLinejoin="round"
          className="w-4 h-4 flex-shrink-0" aria-hidden="true">
          <circle cx="11" cy="11" r="8"/>
          <line x1="21" y1="21" x2="16.65" y2="16.65"/>
        </svg>
        <span className="text-sm text-ink-500 flex-1 min-w-0 truncate text-left">Search any location…</span>
        <span className="hidden sm:inline text-[10px] font-mono text-ink-700 bg-overlay/[0.04]
          px-2 py-0.5 rounded-md border border-line/[0.06]">Pune</span>
      </button>

      <HeaderMenu
        label="Profile and theme"
        items={[{ label: 'Profile', href: '/profile' }]}
        footer={<ThemeToggle variant="menu" />}
        buttonClassName="w-12 h-12 rounded-2xl bg-surface/95 backdrop-blur-md
          border border-line/10 flex items-center justify-center
          shadow-xl hover:border-line/20 transition-all shrink-0"
      >
        <span className="text-base font-semibold text-accent-400">
          {user?.fullName?.charAt(0).toUpperCase() ?? '?'}
        </span>
      </HeaderMenu>
    </div>
  );
}

function LayerChip({
  label, active, color, icon, count, onToggle,
}: {
  label: string; active: boolean; color: string; count?: number;
  icon: ReactNode; onToggle: () => void;
}) {
  return (
    <button
      onClick={onToggle}
      aria-pressed={active}
      aria-label={count === undefined ? label : `${label} ${count}`}
      className={`pointer-events-auto flex items-center gap-1.5 h-8 px-3
        rounded-full text-xs font-medium transition-all duration-200
        border backdrop-blur-md shadow-lg
        focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500
        ${active
          ? 'bg-surface/95 border-current text-current scale-105'
          : 'bg-surface/80 border-line/10 text-ink-500 hover:border-line/20'}`}
      style={active ? { color, borderColor: withAlpha(color, 0.376) } : {}}
    >
      <span aria-hidden="true">{icon}</span>
      {label}
      {count !== undefined && <span className="font-mono tabular-nums">{count}</span>}
    </button>
  );
}

function LayerChips() {
  const router         = useRouter();
  const showPolice     = useMapStore((s) => s.showPoliceLayer);
  const showHospital   = useMapStore((s) => s.showHospitalLayer);
  const togglePolice   = useMapStore((s) => s.togglePoliceLayer);
  const toggleHospital = useMapStore((s) => s.toggleHospitalLayer);
  const { policeCount, hospitalCount } = useEmergencyServices();

  return (
    <div className="flex items-center gap-2 overflow-x-auto pb-0.5 scrollbar-none">
      <LayerChip
        label="Heatmap" active={false} color={cssColor('fair')}
        onToggle={() => router.push('/heatmap')}
        icon={
          <svg viewBox="0 0 24 24" fill="currentColor" className="w-3.5 h-3.5" aria-hidden="true">
            <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10
              10-4.48 10-10S17.52 2 12 2zm-1 15v-4H7l5-8v4h4l-5 8z"/>
          </svg>
        }
      />
      <LayerChip
        label="Police" active={showPolice} color={cssColor('police')} count={policeCount}
        onToggle={togglePolice}
        icon={
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            className="w-3.5 h-3.5" aria-hidden="true">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
          </svg>
        }
      />
      <LayerChip
        label="Hospitals" active={showHospital} color={cssColor('bad')} count={hospitalCount}
        onToggle={toggleHospital}
        icon={
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            className="w-3.5 h-3.5" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="2"/>
            <path d="M12 8v8M8 12h8"/>
          </svg>
        }
      />
      <LayerChip
        label="Report" active={false} color={cssColor('good')}
        onToggle={() => router.push('/report')}
        icon={
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            className="w-3.5 h-3.5" aria-hidden="true">
            <path d="M12 5v14M5 12h14"/>
          </svg>
        }
      />
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — SCORE RING
// ─────────────────────────────────────────────────────────────────────────────

function ScoreRing({ score, color, size = 72 }: { score: number; color: string; size?: number }) {
  const [displayed, setDisplayed] = useState(0);
  const r      = (size - 8) / 2;
  const circ   = r * 2 * Math.PI;
  const offset = circ - (displayed / 100) * circ;

  useEffect(() => {
    const t = setTimeout(() => setDisplayed(score), 100);
    return () => clearTimeout(t);
  }, [score]);

  return (
    <div className="relative flex-shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }} aria-hidden="true">
        <circle cx={size/2} cy={size/2} r={r} fill="none" stroke={withAlpha(cssColor('overlay'), 0.06)} strokeWidth="7"/>
        <circle cx={size/2} cy={size/2} r={r} fill="none"
          stroke={fillColor(color)} strokeWidth="7" strokeLinecap="round"
          strokeDasharray={circ} strokeDashoffset={offset}
          style={{ transition: 'stroke-dashoffset 1.2s cubic-bezier(.4,0,.2,1), stroke .5s ease' }}/>
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-base font-bold font-mono leading-none" style={{ color }}>
          {Math.round(displayed)}
        </span>
        <span className="text-[9px] text-ink-600 mt-0.5">/ 100</span>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — BOTTOM SHEET
// ─────────────────────────────────────────────────────────────────────────────

type SheetSnap = 'hidden' | 'peek' | 'expanded';

interface SheetProps {
  sel:       Selection | null;
  score:     PointScore | undefined;
  isLoading: boolean;
  error:     unknown;
  onRetry:   () => void;
  onClose:   () => void;
}

function BottomSheet({ sel, score, isLoading, error, onRetry, onClose }: SheetProps) {
  const [snap, setSnap] = useState<SheetSnap>('hidden');
  const dragStartY      = useRef<number | null>(null);
  const router          = useRouter();

  useEffect(() => {
    setSnap(sel ? 'peek' : 'hidden');
  }, [sel?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // The sheet stands on top of the bottom bar (the page container's padding).
  // Handle and action buttons keep their size and the part between them
  // scrolls, so both buttons are on screen at every height.
  const HEIGHTS: Record<SheetSnap, string> = { hidden: '0px', peek: '300px', expanded: '68vh' };

  const handleTouchStart = (e: React.TouchEvent) => { dragStartY.current = e.touches[0].clientY; };
  const handleTouchEnd = (e: React.TouchEvent) => {
    if (dragStartY.current === null) return;
    const dy = dragStartY.current - e.changedTouches[0].clientY;
    dragStartY.current = null;
    if (dy > 40) setSnap('expanded');
    else if (dy < -40) {
      if (snap === 'expanded') setSnap('peek');
      else { setSnap('hidden'); onClose(); }
    }
  };

  const color = cssColor(score ? scoreToken(score.color) : NEUTRAL);
  const topFactors = score
    ? [...score.factors].sort((a, b) => b.contribution - a.contribution).slice(0, 4)
    : [];

  return (
    <div
      className="pointer-events-auto absolute left-0 right-0 bottom-0
        rounded-t-3xl border-t border-line/[0.08] shadow-2xl
        bg-canvas/98 backdrop-blur-xl overflow-hidden
        flex flex-col transition-[height] duration-300 ease-out"
      style={{ height: HEIGHTS[snap] }}
      role="region"
      aria-label="Location safety detail"
      aria-busy={isLoading}
    >
      {/* Drag handle */}
      <div
        className="flex-shrink-0 flex justify-center pt-3 pb-2 cursor-grab active:cursor-grabbing"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onClick={() => setSnap(snap === 'expanded' ? 'peek' : 'expanded')}
        role="button"
        tabIndex={0}
        aria-label={snap === 'expanded' ? 'Collapse' : 'Expand'}
        onKeyDown={(e) => e.key === 'Enter' && setSnap(snap === 'expanded' ? 'peek' : 'expanded')}
      >
        <div className={`rounded-full bg-overlay/10 transition-all ${snap === 'expanded' ? 'w-12 h-1' : 'w-10 h-1'}`} />
      </div>

      {sel && (
        <>
        <div className="flex-1 min-h-0 overflow-y-auto md:px-24">
          {/* Header */}
          <div className="flex items-start gap-4 px-5 py-3 border-b border-line/[0.06]">
            {score ? (
              <ScoreRing score={score.score} color={color} />
            ) : (
              <div className="w-[72px] h-[72px] rounded-full border-[7px] border-line/[0.06] flex-shrink-0
                flex items-center justify-center" aria-hidden="true">
                {isLoading
                  ? <span className="w-5 h-5 rounded-full border-2 border-accent-500/30 border-t-accent-400 animate-spin" />
                  : <span className="text-ink-600 font-mono text-sm">—</span>}
              </div>
            )}

            <div className="flex-1 min-w-0">
              <h2 className="text-base font-semibold text-ink truncate">{sel.name}</h2>

              {isLoading && (
                <p className="text-xs text-ink-500 mt-2" role="status">Calculating safety score…</p>
              )}

              {!isLoading && error !== null && error !== undefined && (
                <div className="mt-2" role="alert">
                  <p className="text-xs text-danger-300/90 leading-relaxed">{describeMapsError(error)}</p>
                  <button
                    onClick={onRetry}
                    className="mt-2 h-7 px-3 rounded-lg text-[11px] font-medium bg-overlay/[0.06]
                      border border-line/10 text-ink-300 hover:border-line/20"
                  >
                    Try again
                  </button>
                </div>
              )}

              {score && (
                <>
                  <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                    <span
                      className="text-xs font-semibold px-2.5 py-0.5 rounded-full border"
                      style={{ color, borderColor: withAlpha(color, 0.251), background: withAlpha(color, 0.071) }}
                    >
                      {score.label}
                    </span>
                    <span className="text-[10px] font-mono text-ink-700 bg-overlay/[0.04]
                      px-2 py-0.5 rounded-md border border-line/[0.06]">
                      {score.dataBasis.source === 'live' ? 'Live score' : 'Stored score'}
                    </span>
                    {score.dataBasis.includesSampleData && (
                      <span className="text-[10px] font-mono text-warn-400/80 bg-warn-400/[0.06]
                        px-2 py-0.5 rounded-md border border-warn-400/20">
                        Sample data
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-ink-500 mt-2 leading-relaxed line-clamp-2">{score.advice}</p>
                </>
              )}
            </div>

            <button
              onClick={onClose}
              aria-label="Close"
              className="w-7 h-7 rounded-full bg-overlay/[0.05] flex items-center
                justify-center hover:bg-overlay/10 transition-colors flex-shrink-0
                focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
                className="w-3.5 h-3.5 text-ink-500" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18"/>
                <line x1="6" y1="6" x2="18" y2="18"/>
              </svg>
            </button>
          </div>

          {/* Expanded content */}
          {snap === 'expanded' && score && (
            <div className="px-5 py-4 border-b border-line/[0.04]">
              <p className="text-[10px] font-medium text-ink-600 uppercase tracking-widest mb-3">
                Top safety factors
              </p>
              {topFactors.map((f) => {
                const value = Math.round(f.normalisedValue * 100);
                return (
                  <div key={f.name} className="flex items-center gap-2 mb-2.5">
                    <span className="text-xs text-ink-600 w-32 flex-shrink-0 truncate">{f.label}</span>
                    <div className="flex-1 h-1.5 bg-overlay/[0.05] rounded-full overflow-hidden">
                      <div className="h-full rounded-full"
                        style={{ width: `${value}%`, background: fillColor(color), transition: 'width 1s ease' }} />
                    </div>
                    <span className="text-[10px] font-mono w-6 text-right" style={{ color }}>{value}</span>
                  </div>
                );
              })}
              <div className="mt-3 flex flex-col gap-1 text-[11px] text-ink-500">
                {score.nearestPoliceStation && (
                  <p>Police: {score.nearestPoliceStation.name} · {formatDistance(score.nearestPoliceStation.distanceM)}</p>
                )}
                {score.nearestHospital && (
                  <p>Hospital: {score.nearestHospital.name} · {formatDistance(score.nearestHospital.distanceM)}</p>
                )}
                <p className="text-ink-700">
                  Based on {score.dataBasis.crimeRecords} crime records and {score.dataBasis.userReports} reports
                  within {formatDistance(score.dataBasis.radiusM)}.
                </p>
              </div>
            </div>
          )}

          {/* Area detail link (D8) */}
          {score?.location && (
            <button
              onClick={() => router.push(`/location/${score.location!.id}`)}
              className="mx-5 my-3 h-9 rounded-xl text-xs font-medium
                flex items-center justify-between px-3
                bg-overlay/[0.04] border border-line/10 text-ink-300
                hover:border-line/20 transition-all"
              style={{ width: 'calc(100% - 40px)' }}
              aria-label={`View details for ${score.location.name}`}
            >
              <span>Area details: {score.location.name}</span>
              <span className="text-ink-600 font-mono">{formatDistance(score.location.distanceM)} →</span>
            </button>
          )}
        </div>

          {/* Action buttons: outside the scrolling part, clear of the SOS button's corner */}
          <div className="flex-shrink-0 px-5 md:px-[116px] py-3 flex gap-3 border-t border-line/[0.06]">
            <a
              href={`https://maps.google.com/?q=${sel.lat},${sel.lng}`}
              target="_blank" rel="noopener noreferrer"
              className="flex-1 h-9 rounded-xl text-xs font-medium
                flex items-center justify-center gap-1.5
                bg-overlay/[0.04] border border-line/10 text-ink-400
                hover:border-line/20 hover:text-ink-300 transition-all"
              aria-label="Open in Google Maps"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                className="w-3.5 h-3.5" aria-hidden="true">
                <polygon points="3 11 22 2 13 21 11 13 3 11"/>
              </svg>
              Directions
            </a>
            <button
              onClick={() => router.push(
                `/report?lat=${sel.lat}&lng=${sel.lng}&location=${encodeURIComponent(sel.name)}`,
              )}
              className="flex-1 h-9 rounded-xl text-xs font-medium
                bg-accent-600/90 hover:bg-accent-500 transition-colors
                flex items-center justify-center gap-1.5 text-on-accent"
              aria-label="Report an incident here"
            >
              Report incident
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — HINT + COMMUNITY REPORTS
// ─────────────────────────────────────────────────────────────────────────────

const HINT_MS = 5_000;

/** Sits under the chips and fades out after 5 seconds or the first tap. */
function TapHint({ dismissed }: { dismissed: boolean }) {
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setTimedOut(true), HINT_MS);
    return () => clearTimeout(id);
  }, []);
  const hidden = dismissed || timedOut;

  return (
    <div
      data-testid="tap-hint"
      aria-hidden={hidden}
      className={`self-center flex items-center gap-2 bg-surface/90 backdrop-blur-md
        border border-line/10 rounded-full px-4 py-2 shadow-lg
        transition-opacity duration-500 motion-reduce:transition-none
        ${hidden ? 'opacity-0' : 'opacity-100'}`}
    >
      <svg viewBox="0 0 24 24" fill="none" stroke={cssColor('ink-400')}
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
        className="w-3.5 h-3.5 flex-shrink-0" aria-hidden="true">
        <path d="M9 11l3 3L22 4"/>
        <path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/>
      </svg>
      <span className="text-xs text-ink-400">Tap anywhere on the map to check safety</span>
    </div>
  );
}

/** Bottom left, above the map credit; mr-16 leaves room for the zoom buttons. */
function ReportsTicker() {
  return (
    <div
      data-testid="reports-ticker"
      className="ml-3 mr-16 mb-7 max-w-md flex items-center gap-3 rounded-xl px-3 py-2
        bg-surface/90 backdrop-blur-md border border-line/10 shadow-lg"
    >
      <span className="text-[10px] font-mono font-semibold text-ok-300 tracking-widest
        border border-ok-500/30 rounded px-1.5 py-0.5 flex-shrink-0">
        REPORTS
      </span>
      <RecentReports />
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — PAGE
// ─────────────────────────────────────────────────────────────────────────────

function DashboardPageContent() {
  const router       = useRouter();
  const sosIsActive  = useSosIsActive();
  const mapCtx       = useOptionalMapContext();
  const searchParams = useSearchParams();

  const [sel, setSel] = useState<Selection | null>(null);
  const nonceRef = useRef(0);

  /** Select a point: show the pin + sheet at once, name it asynchronously. */
  const selectPoint = useCallback((lat: number, lng: number, knownName?: string) => {
    const nonce = ++nonceRef.current;
    setSel({ lat, lng, name: knownName || `${lat.toFixed(4)}, ${lng.toFixed(4)}`, nonce });
    if (!knownName) {
      void placeNameFor(lat, lng).then((name) => {
        if (name) setSel((prev) => (prev && prev.nonce === nonce ? { ...prev, name } : prev));
      });
    }
  }, []);

  const scoreQuery = useQuery({
    queryKey: ['point-score', sel?.lat.toFixed(6), sel?.lng.toFixed(6)],
    queryFn:  ({ signal }) => fetchPointScore((sel as Selection).lat, (sel as Selection).lng, signal),
    enabled:  sel !== null,
    staleTime: 5 * 60_000,
    retry:     false,
  });

  // Pin from /search: /dashboard?lat=…&lng=…&locationName=…
  useEffect(() => {
    const lat  = parseFloat(searchParams.get('lat') ?? '');
    const lng  = parseFloat(searchParams.get('lng') ?? '');
    const name = searchParams.get('locationName') ?? undefined;
    if (!isNaN(lat) && !isNaN(lng)) selectPoint(lat, lng, name);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleClose = useCallback(() => setSel(null), []);

  // The sheet covers MapCanvas's zoom / locate buttons: hide them while it is open.
  const setMapControlsHidden = useMapStore((s) => s.setMapControlsHidden);
  useEffect(() => {
    setMapControlsHidden(sel !== null);
  }, [sel, setMapControlsHidden]);
  useEffect(() => () => setMapControlsHidden(false), [setMapControlsHidden]);

  const pinToken = scoreQuery.data ? scoreToken(scoreQuery.data.color) : NEUTRAL;
  const pinText  = scoreQuery.data ? String(scoreQuery.data.score) : scoreQuery.isError ? '!' : '…';

  return (
    <>
      {/* Map overlays — only once the map exists */}
      {mapCtx && (
        <>
          <MapClickHandler onPick={selectPoint} />
          <ViewportScoreMarkers onSelect={selectPoint} />
          <EmergencyLayer />
          <UserLocationDot />
          {sel && <SelectedPinMarker sel={sel} token={pinToken} text={pinText} />}
        </>
      )}

      {/* Screen UI */}
      <div
        className="absolute inset-0 flex flex-col justify-between pointer-events-none"
        style={{ paddingBottom: 'var(--nav-h)' }}
      >
        <div className="p-3 flex flex-col gap-2.5">
          {sosIsActive && (
            <button
              onClick={() => router.push('/sos')}
              className="pointer-events-auto w-full flex items-center gap-3
                h-11 rounded-2xl bg-danger-500/10 border border-danger-500/30 px-4
                hover:bg-danger-500/15 transition-all backdrop-blur-md"
              aria-label="View active SOS"
            >
              <div className="w-2 h-2 rounded-full bg-danger-500 animate-pulse flex-shrink-0" aria-hidden="true"/>
              <span className="text-sm font-medium text-danger-400 flex-1 text-left">
                SOS alert is active — tap to view
              </span>
            </button>
          )}

          <TopBar onSearchTap={() => router.push('/search')} />

          <div className="pointer-events-auto">
            <LayerChips />
          </div>

          <TapHint dismissed={sel !== null} />
        </div>

        <div className="relative">
          {!sel && <ReportsTicker />}
          <BottomSheet
            sel={sel}
            score={scoreQuery.data}
            isLoading={scoreQuery.isFetching && !scoreQuery.data}
            error={scoreQuery.error}
            onRetry={() => void scoreQuery.refetch()}
            onClose={handleClose}
          />
        </div>
      </div>
    </>
  );
}

// useSearchParams() in DashboardPageContent requires a Suspense boundary for static prerendering (Next.js 14).
export default function DashboardPage() {
  return (
    <Suspense fallback={null}>
      <DashboardPageContent />
    </Suspense>
  );
}
