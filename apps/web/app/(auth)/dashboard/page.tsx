/**
 * SafePune — Dashboard Page (with click-to-select + mock scores)
 * FILE: apps/web/app/(auth)/dashboard/page.tsx
 *
 * Works fully without the backend:
 *   - Click anywhere on the map → drops a pin, generates a mock score
 *   - Bottom sheet slides up with the score detail
 *   - Layer chips toggle police / hospital markers (visual only)
 *   - Live ticker cycles through mock incidents
 */

'use client';

import React, {
  useState,
  useEffect,
  useRef,
  useCallback,
  type ReactNode,
  Suspense,
} from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery }  from '@tanstack/react-query';

import { useMapContext }    from '@/components/map/MapCanvas';
import { useMapStore }      from '@/stores/map-store';
import { useSosIsActive }   from '@/stores/sos-store';
import { useUser }          from '@/stores/auth-store';
import { apiGet }           from '@/lib/api-client';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — TYPES
// ─────────────────────────────────────────────────────────────────────────────

interface SelectedPin {
  lat:      number;
  lng:      number;
  name:     string;
  score:    number;
  category: string;
  color:    string;
  advice:   string;
  /** TRUE when the score came from GET /scores (FALSE = local estimate). */
  isLive?:  boolean;
  /** Nearest seeded area from the score response → link to /location/:id (D8). */
  area?:    { id: string; name: string; distanceM: number } | null;
  factors?: { label: string; normalisedValue: number }[];
}

/** GET /scores response, camelCased by the api-client interceptor. */
interface PointScoreResponse {
  score:    number;
  label:    string;
  advice:   string;
  location: { id: string; name: string; distanceM: number } | null;
  factors:  { name: string; label: string; normalisedValue: number; contribution: number }[];
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — DESIGN HELPERS
// ─────────────────────────────────────────────────────────────────────────────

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

function scoreToAdvice(score: number): string {
  if (score >= 81) return 'This area has excellent street lighting, regular police patrols, and a low crime history. A safe choice at any time of day.';
  if (score >= 61) return 'Generally safe area. Stay alert in quieter lanes after 10 PM and keep your phone charged.';
  if (score >= 31) return 'Exercise caution here, especially after dark. Prefer well-lit main roads and let someone know your location.';
  return 'This area has elevated risk. Avoid travelling alone at night. Stay on main roads and keep emergency contacts ready.';
}

/** Generate a deterministic-ish mock score from lat/lng */
function mockScoreFromCoords(lat: number, lng: number): number {
  const seed = Math.abs(Math.sin(lat * 127.3 + lng * 311.7) * 100);
  return Math.max(15, Math.min(95, Math.round(seed)));
}

/** Reverse geocode a lat/lng to a place name using Google Maps Geocoder */
async function reverseGeocode(lat: number, lng: number): Promise<string> {
  if (typeof window === 'undefined' || !window.google?.maps) {
    return `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
  }
  return new Promise((resolve) => {
    const geocoder = new window.google.maps.Geocoder();
    geocoder.geocode({ location: { lat, lng } }, (results, status) => {
      if (status === 'OK' && results && results.length > 0) {
        // Extract neighbourhood / sublocality from address components
        const r = results[0];
        const sublocality = r.address_components.find(
          (c) => c.types.includes('sublocality') || c.types.includes('neighborhood')
        );
        const locality = r.address_components.find(
          (c) => c.types.includes('locality')
        );
        const name = sublocality?.long_name ?? locality?.long_name ?? r.formatted_address.split(',')[0];
        resolve(name);
      } else {
        resolve(`${lat.toFixed(4)}, ${lng.toFixed(4)}`);
      }
    });
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — MAP CLICK HANDLER (renderless)
// Listens for clicks on the google.maps.Map instance and resolves the
// clicked location to a name + mock score.
// ─────────────────────────────────────────────────────────────────────────────

interface MapClickHandlerProps {
  onLocationSelected: (pin: SelectedPin) => void;
}

function MapClickHandler({ onLocationSelected }: MapClickHandlerProps) {
  const { map, google } = useMapContext();
  const listenerRef     = useRef<google.maps.MapsEventListener | null>(null);
  const markerRef       = useRef<google.maps.Marker | null>(null);

  useEffect(() => {
    listenerRef.current = google.maps.event.addListener(
      map,
      'click',
      async (e: google.maps.MapMouseEvent) => {
        if (!e.latLng) return;

        const lat = e.latLng.lat();
        const lng = e.latLng.lng();

        // Drop a pin immediately
        if (markerRef.current) markerRef.current.setMap(null);

        const score    = mockScoreFromCoords(lat, lng);
        const color    = scoreToColor(score);
        const category = scoreToCategory(score);

        // SVG pin marker
        const pinSvg = `
<svg xmlns="http://www.w3.org/2000/svg" width="36" height="48" viewBox="0 0 36 48">
  <path d="M18 0C8.06 0 0 8.06 0 18c0 13.5 18 30 18 30s18-16.5 18-30C36 8.06 27.94 0 18 0z"
    fill="${color}" opacity="0.95"/>
  <circle cx="18" cy="18" r="9" fill="white" opacity="0.9"/>
  <text x="18" y="22" text-anchor="middle"
    font-family="JetBrains Mono,monospace" font-size="9"
    font-weight="700" fill="${color}">${score}</text>
</svg>`.trim();

        markerRef.current = new google.maps.Marker({
          position:  { lat, lng },
          map,
          icon: {
            url:        `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(pinSvg)}`,
            size:       new google.maps.Size(36, 48),
            scaledSize: new google.maps.Size(36, 48),
            anchor:     new google.maps.Point(18, 48),
          },
          title:     'Selected location',
          zIndex:    50,
          optimized: true,
        });

        // Pan map to show pin with bottom sheet visible
        map.panTo({ lat: lat - 0.003, lng });

        // Try to get a real place name, fall back to coordinates
        let name = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
        try {
          name = await reverseGeocode(lat, lng);
        } catch {
          // Keep coordinate fallback
        }

        // Real score from the API; local estimate only if the API is unreachable
        // or the point is outside Pune (400 OUT_OF_BOUNDS).
        let live: PointScoreResponse | null = null;
        try {
          live = await apiGet<PointScoreResponse>('/scores', {
            lat: lat.toFixed(6),
            lng: lng.toFixed(6),
          });
        } catch {
          // Keep the estimate
        }
        const finalScore = typeof live?.score === 'number' ? live.score : score;

        onLocationSelected({
          lat,
          lng,
          name,
          score:    finalScore,
          category: live?.label  ?? scoreToCategory(finalScore),
          color:    scoreToColor(finalScore),
          advice:   live?.advice ?? scoreToAdvice(finalScore),
          isLive:   live !== null,
          area:     live?.location ?? null,
          factors:  live?.factors
            ? [...live.factors].sort((a, b) => b.contribution - a.contribution).slice(0, 4)
            : undefined,
        });
      },
    );

    return () => {
      if (listenerRef.current) google.maps.event.removeListener(listenerRef.current);
      if (markerRef.current)   markerRef.current.setMap(null);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — USER LOCATION DOT
// ─────────────────────────────────────────────────────────────────────────────

function UserLocationDot() {
  const { map, google } = useMapContext();
  const userPosition    = useMapStore((s) => s.userPosition);
  const markerRef       = useRef<google.maps.Marker | null>(null);

  useEffect(() => {
    if (!userPosition) return;

    const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20">
  <circle cx="10" cy="10" r="9" fill="rgba(124,92,252,0.15)"
    stroke="rgba(124,92,252,0.4)" stroke-width="1"/>
  <circle cx="10" cy="10" r="5" fill="#7C5CFC" stroke="white" stroke-width="1.5"/>
</svg>`.trim();

    const icon = {
      url:        `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`,
      size:       new google.maps.Size(20, 20),
      scaledSize: new google.maps.Size(20, 20),
      anchor:     new google.maps.Point(10, 10),
    };

    if (!markerRef.current) {
      markerRef.current = new google.maps.Marker({
        position: userPosition, map, icon, zIndex: 30,
        title: 'Your location', optimized: true,
      });
    } else {
      markerRef.current.setPosition(userPosition);
    }
  }, [userPosition, map, google]);

  useEffect(() => () => { markerRef.current?.setMap(null); }, []);
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — TOP BAR
// ─────────────────────────────────────────────────────────────────────────────

function TopBar({ onSearchTap }: { onSearchTap: () => void }) {
  const user = useUser();

  return (
    <div className="pointer-events-auto flex items-center gap-3">
      <button
        onClick={onSearchTap}
        aria-label="Search a location"
        className="flex-1 flex items-center gap-3 h-12 rounded-2xl
          bg-[#161B25]/95 backdrop-blur-md border border-white/10
          px-4 shadow-xl hover:border-white/20 transition-all
          focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="#6B7280" strokeWidth="2"
          strokeLinecap="round" strokeLinejoin="round"
          className="w-4 h-4 flex-shrink-0" aria-hidden="true">
          <circle cx="11" cy="11" r="8"/>
          <line x1="21" y1="21" x2="16.65" y2="16.65"/>
        </svg>
        <span className="text-sm text-gray-500 flex-1 text-left">
          Search any location…
        </span>
        <span className="text-[10px] font-mono text-gray-700 bg-white/[0.04]
          px-2 py-0.5 rounded-md border border-white/[0.06]">
          Pune
        </span>
      </button>

      <button
        onClick={() => window.location.href = '/profile'}
        aria-label="Go to profile"
        className="w-12 h-12 rounded-2xl bg-[#161B25]/95 backdrop-blur-md
          border border-white/10 flex items-center justify-center
          shadow-xl hover:border-white/20 transition-all shrink-0
          focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
      >
        <span className="text-base font-semibold text-violet-400">
          {user?.fullName?.charAt(0).toUpperCase() ?? '?'}
        </span>
      </button>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — LAYER CHIPS
// ─────────────────────────────────────────────────────────────────────────────

function LayerChip({
  label, active, color, icon, onToggle,
}: {
  label: string; active: boolean; color: string;
  icon: ReactNode; onToggle: () => void;
}) {
  return (
    <button
      onClick={onToggle}
      aria-pressed={active}
      className={`pointer-events-auto flex items-center gap-1.5 h-8 px-3
        rounded-full text-xs font-medium transition-all duration-200
        border backdrop-blur-md shadow-lg
        focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500
        ${active
          ? 'bg-[#161B25]/95 border-current text-current scale-105'
          : 'bg-[#161B25]/80 border-white/10 text-gray-500 hover:border-white/20'}`}
      style={active ? { color, borderColor: `${color}60` } : {}}
    >
      <span aria-hidden="true">{icon}</span>
      {label}
    </button>
  );
}

function LayerChips() {
  const router      = useRouter();
  const mapMode     = useMapStore((s) => s.mapMode);
  const setMapMode  = useMapStore((s) => s.setMapMode);
  const showPolice  = useMapStore((s) => s.showPoliceLayer);
  const showHospital = useMapStore((s) => s.showHospitalLayer);
  const togglePolice   = useMapStore((s) => s.togglePoliceLayer);
  const toggleHospital = useMapStore((s) => s.toggleHospitalLayer);

  return (
    <div className="flex items-center gap-2 overflow-x-auto pb-0.5 scrollbar-none">
      <LayerChip
        label="Heatmap" active={mapMode === 'heatmap'} color="#F4A642"
        onToggle={() => {
          if (mapMode === 'heatmap') setMapMode('normal');
          else router.push('/heatmap');
        }}
        icon={
          <svg viewBox="0 0 24 24" fill="currentColor"
            className="w-3.5 h-3.5" aria-hidden="true">
            <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10
              10-4.48 10-10S17.52 2 12 2zm-1 15v-4H7l5-8v4h4l-5 8z"/>
          </svg>
        }
      />
      <LayerChip
        label="Police" active={showPolice} color="#4A6FA5"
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
        label="Hospitals" active={showHospital} color="#E05C5C"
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
        label="Report" active={false} color="#7ECBA1"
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
// SECTION 7 — SCORE RING
// ─────────────────────────────────────────────────────────────────────────────

function ScoreRing({ score, size = 72 }: { score: number; size?: number }) {
  const [displayed, setDisplayed] = useState(0);
  const r     = (size - 8) / 2;
  const circ  = r * 2 * Math.PI;
  const color = scoreToColor(displayed);
  const offset = circ - (displayed / 100) * circ;

  useEffect(() => {
    const t = setTimeout(() => setDisplayed(score), 100);
    return () => clearTimeout(t);
  }, [score]);

  return (
    <div className="relative flex-shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}
        aria-hidden="true">
        <circle cx={size/2} cy={size/2} r={r} fill="none"
          stroke="rgba(255,255,255,0.06)" strokeWidth="7"/>
        <circle cx={size/2} cy={size/2} r={r} fill="none"
          stroke={color} strokeWidth="7" strokeLinecap="round"
          strokeDasharray={circ} strokeDashoffset={offset}
          style={{ transition: 'stroke-dashoffset 1.2s cubic-bezier(.4,0,.2,1), stroke .5s ease' }}/>
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-base font-bold font-mono leading-none"
          style={{ color }}>
          {Math.round(displayed)}
        </span>
        <span className="text-[9px] text-gray-600 mt-0.5">/ 100</span>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8 — BOTTOM SHEET
// ─────────────────────────────────────────────────────────────────────────────

type SheetSnap = 'hidden' | 'peek' | 'expanded';

function BottomSheet({
  pin,
  onClose,
}: {
  pin:     SelectedPin | null;
  onClose: () => void;
}) {
  const [snap, setSnap]     = useState<SheetSnap>('hidden');
  const dragStartY          = useRef<number | null>(null);
  const router              = useRouter();

  useEffect(() => {
    if (pin) setSnap('peek');
    else     setSnap('hidden');
  }, [pin?.lat, pin?.lng]);

  const HEIGHTS: Record<SheetSnap, string> = {
    hidden:   '0px',
    peek:     '220px',
    expanded: '68vh',
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    dragStartY.current = e.touches[0].clientY;
  };
  const handleTouchEnd = (e: React.TouchEvent) => {
    if (dragStartY.current === null) return;
    const dy = dragStartY.current - e.changedTouches[0].clientY;
    dragStartY.current = null;
    if (dy > 40)       setSnap('expanded');
    else if (dy < -40) {
      if (snap === 'expanded') setSnap('peek');
      else { setSnap('hidden'); onClose(); }
    }
  };

  const color = pin ? scoreToColor(pin.score) : '#6B7280';

  return (
    <div
      className="pointer-events-auto absolute left-0 right-0 bottom-0
        rounded-t-3xl border-t border-white/[0.08] shadow-2xl
        bg-[#0E1117]/98 backdrop-blur-xl overflow-hidden
        transition-[height] duration-300 ease-out"
      style={{ height: HEIGHTS[snap] }}
      role="region"
      aria-label="Location safety detail"
    >
      {/* Drag handle */}
      <div
        className="flex justify-center pt-3 pb-2 cursor-grab active:cursor-grabbing"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onClick={() => setSnap(snap === 'expanded' ? 'peek' : 'expanded')}
        role="button"
        tabIndex={0}
        aria-label={snap === 'expanded' ? 'Collapse' : 'Expand'}
        onKeyDown={(e) => e.key === 'Enter' && setSnap(snap === 'expanded' ? 'peek' : 'expanded')}
      >
        <div className={`rounded-full bg-white/10 transition-all ${
          snap === 'expanded' ? 'w-12 h-1' : 'w-10 h-1'
        }`} />
      </div>

      {pin && (
        <div className="flex flex-col h-full overflow-y-auto pb-4">
          {/* Header */}
          <div className="flex items-start gap-4 px-5 py-3
            border-b border-white/[0.06]">
            <ScoreRing score={pin.score} />
            <div className="flex-1 min-w-0">
              <h2 className="text-base font-semibold text-white truncate">
                {pin.name}
              </h2>
              <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                <span
                  className="text-xs font-semibold px-2.5 py-0.5 rounded-full border"
                  style={{
                    color,
                    borderColor: `${color}40`,
                    background:  `${color}12`,
                  }}
                >
                  {pin.category}
                </span>
                <span className="text-[10px] font-mono text-gray-700 bg-white/[0.04]
                  px-2 py-0.5 rounded-md border border-white/[0.06]">
                  {pin.isLive ? 'Live score' : 'Estimate'}
                </span>
              </div>
              <p className="text-xs text-gray-500 mt-2 leading-relaxed line-clamp-2">
                {pin.advice}
              </p>
            </div>

            {/* Close */}
            <button
              onClick={onClose}
              aria-label="Close"
              className="w-7 h-7 rounded-full bg-white/[0.05] flex items-center
                justify-center hover:bg-white/10 transition-colors flex-shrink-0
                focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="2" strokeLinecap="round"
                className="w-3.5 h-3.5 text-gray-500" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18"/>
                <line x1="6" y1="6" x2="18" y2="18"/>
              </svg>
            </button>
          </div>

          {/* Expanded content */}
          {snap === 'expanded' && (
            <div className="px-5 py-4 border-b border-white/[0.04]">
              <p className="text-[10px] font-medium text-gray-600
                uppercase tracking-widest mb-3">
                Safety factors
              </p>
              {(pin.factors
                ? pin.factors.map((f) => ({ label: f.label, value: Math.round(f.normalisedValue * 100) }))
                : [
                    { label: 'Street lighting',  value: Math.min(100, pin.score + 8)  },
                    { label: 'Police proximity', value: Math.min(100, pin.score + 3)  },
                    { label: 'Crime history',    value: Math.max(0,   pin.score - 12) },
                    { label: 'Community safety', value: Math.min(100, pin.score + 5)  },
                  ]
              ).map(({ label, value }) => (
                <div key={label} className="flex items-center gap-2 mb-2.5">
                  <span className="text-xs text-gray-600 w-28 flex-shrink-0">
                    {label}
                  </span>
                  <div className="flex-1 h-1.5 bg-white/[0.05] rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${value}%`, background: color,
                        transition: 'width 1s ease' }}
                    />
                  </div>
                  <span className="text-[10px] font-mono w-6 text-right"
                    style={{ color }}>
                    {value}
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* Area detail link (D8) */}
          {pin.area && (
            <button
              onClick={() => router.push(`/location/${pin.area!.id}`)}
              className="mx-5 mt-3 h-9 rounded-xl text-xs font-medium
                flex items-center justify-between px-3
                bg-white/[0.04] border border-white/10 text-gray-300
                hover:border-white/20 transition-all"
              aria-label={`View details for ${pin.area.name}`}
            >
              <span>Area details: {pin.area.name}</span>
              <span className="text-gray-600 font-mono">
                {pin.area.distanceM < 1000 ? `${pin.area.distanceM} m` : `${(pin.area.distanceM / 1000).toFixed(1)} km`} →
              </span>
            </button>
          )}

          {/* Action buttons */}
          <div className="px-5 py-4 flex gap-3 mt-auto">
            <a
              href={`https://maps.google.com/?q=${pin.lat},${pin.lng}`}
              target="_blank" rel="noopener noreferrer"
              className="flex-1 h-9 rounded-xl text-xs font-medium
                flex items-center justify-center gap-1.5
                bg-white/[0.04] border border-white/10 text-gray-400
                hover:border-white/20 hover:text-gray-300 transition-all"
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
                `/report?lat=${pin.lat}&lng=${pin.lng}&location=${encodeURIComponent(pin.name)}`
              )}
              className="flex-1 h-9 rounded-xl text-xs font-medium
                bg-violet-600/90 hover:bg-violet-500 transition-colors
                flex items-center justify-center gap-1.5 text-white"
              aria-label="Report an incident here"
            >
              Report incident
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 9 — LIVE TICKER
// ─────────────────────────────────────────────────────────────────────────────

const MOCK_INCIDENTS = [
  { type: 'Score update', area: 'Aundh → 84',    time: '9s ago',  color: '#7ECBA1' },
  { type: 'Harassment',   area: 'FC Road',        time: '4m ago',  color: '#F4A642' },
  { type: 'Theft',        area: 'Budhwar Peth',   time: '14m ago', color: '#E05C5C' },
  { type: 'Score update', area: 'Kothrud → 71',   time: '22m ago', color: '#7ECBA1' },
  { type: 'Stalking',     area: 'Koregaon Park',  time: '31m ago', color: '#F4A642' },
];

function LiveTicker() {
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setIdx((i) => (i + 1) % MOCK_INCIDENTS.length), 3500);
    return () => clearInterval(id);
  }, []);
  const inc = MOCK_INCIDENTS[idx];
  return (
    <div className="flex items-center gap-3 py-2">
      <div className="flex items-center gap-1.5 flex-shrink-0">
        <div className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse"
          aria-hidden="true" />
        <span className="text-[10px] font-mono font-semibold text-red-500
          tracking-widest">
          LIVE
        </span>
      </div>
      <div className="w-px h-4 bg-white/[0.06]" aria-hidden="true" />
      <p className="text-xs text-gray-500 truncate" aria-live="polite" aria-atomic="true">
        <span style={{ color: inc.color }}>{inc.type}</span>
        {' — '}{inc.area}
        <span className="text-gray-700 ml-2 font-mono text-[10px]">{inc.time}</span>
      </p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 10 — DASHBOARD PAGE
// ─────────────────────────────────────────────────────────────────────────────

function DashboardPageContent() {
  const router      = useRouter();
  const sosIsActive = useSosIsActive();

  const [selectedPin, setSelectedPin] = useState<SelectedPin | null>(null);
  const searchParams = useSearchParams();

  // Auto-drop a pin when navigated from search page with lat/lng params
  useEffect(() => {
    const lat  = parseFloat(searchParams.get('lat')  ?? '');
    const lng  = parseFloat(searchParams.get('lng')  ?? '');
    const name = searchParams.get('locationName') ?? '';

    if (!isNaN(lat) && !isNaN(lng)) {
      const score = mockScoreFromCoords(lat, lng);
      setSelectedPin({
        lat,
        lng,
        name:     name || `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
        score,
        category: scoreToCategory(score),
        color:    scoreToColor(score),
        advice:   scoreToAdvice(score),
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Try to access MapContext (available after MapCanvas is ready)
  let mapContextAvailable = false;
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useMapContext();
    mapContextAvailable = true;
  } catch {
    mapContextAvailable = false;
  }

  const handleClose = useCallback(() => setSelectedPin(null), []);

  return (
    <>
      {/* Map overlays — only when context is ready */}
      {mapContextAvailable && (
        <>
          <MapClickHandler onLocationSelected={setSelectedPin} />
          <UserLocationDot />
        </>
      )}

      {/* Screen UI */}
      <div
        className="absolute inset-0 flex flex-col justify-between pb-16 pointer-events-none"
        style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 64px)' }}
      >
        {/* Top area */}
        <div className="p-3 flex flex-col gap-2.5">
          {/* SOS active banner */}
          {sosIsActive && (
            <button
              onClick={() => router.push('/sos')}
              className="pointer-events-auto w-full flex items-center gap-3
                h-11 rounded-2xl bg-red-500/10 border border-red-500/30 px-4
                hover:bg-red-500/15 transition-all backdrop-blur-md"
              aria-label="View active SOS"
            >
              <div className="w-2 h-2 rounded-full bg-red-500 animate-pulse
                flex-shrink-0" aria-hidden="true"/>
              <span className="text-sm font-medium text-red-400 flex-1 text-left">
                SOS alert is active — tap to view
              </span>
            </button>
          )}

          {/* Search bar */}
          <TopBar onSearchTap={() => router.push('/search')} />

          {/* Layer chips */}
          <div className="pointer-events-auto">
            <LayerChips />
          </div>
        </div>

        {/* Tap hint — show only when no pin selected */}
        {!selectedPin && (
          <div className="flex flex-col items-center gap-2 pb-4 pointer-events-none">
            <div className="flex items-center gap-2 bg-[#161B25]/80 backdrop-blur-md
              border border-white/10 rounded-full px-4 py-2 shadow-lg">
              <svg viewBox="0 0 24 24" fill="none" stroke="#6B7280"
                strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                className="w-3.5 h-3.5" aria-hidden="true">
                <path d="M9 11l3 3L22 4"/>
                <path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5
                  a2 2 0 012-2h11"/>
              </svg>
              <span className="text-xs text-gray-500">
                Tap anywhere on the map to check safety
              </span>
            </div>
            <LiveTicker />
          </div>
        )}

        {/* Bottom sheet */}
        <div className="relative">
          <BottomSheet pin={selectedPin} onClose={handleClose} />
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
