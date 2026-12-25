/**
 * SafePune — Safe Route Planner Page
 * =====================================
 * FILE: apps/web/app/(auth)/routes/page.tsx
 *
 * Enter origin + destination (server search, GET /maps/search), pick a
 * travel mode and get up to 3 routes from POST /routes/suggest, ranked by
 * average safety score. The selected route is drawn on the shared map
 * (useMapContext), each stretch coloured by its sampled score; the other
 * routes are drawn muted behind it.
 *
 * URL: /routes?from=lat,lng&to=lat,lng&mode=walking (+ optional from_name /
 * to_name for display) is shareable and is re-run on load. /routes?destination=lat,lng (from the location page)
 * pre-fills the destination only.
 */

'use client';

import { useState, useEffect, useCallback, useMemo, useRef, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import type { ExpressionSpecification, MapLayerMouseEvent } from 'maplibre-gl';

import LocationAutocomplete, { type ResolvedPlace } from '@/components/forms/LocationAutocomplete';
import { useMapContext, useOptionalMapContext } from '@/components/map/MapCanvas';
import { addIconMarker, addLineOverlay, svgUrl, type IconMarker, type LineSpec } from '@/components/map/map-overlays';
import { useHideMapControls } from '@/hooks/useHideMapControls';
import { generateCorrelationId, getApiErrorMessage } from '@/lib/api-client';
import { ROUTE_MODES, getRouteModes, getRouteQueueStatus, isRouteMode, suggestRoutes } from '@/lib/routes-api';
import { SCORE_TOKENS, cssColor, fillColor, fillToken, hexColor, scoreColor, useTheme, withAlpha } from '@/lib/theme';
import { useUserPosition } from '@/stores/map-store';
import type {
  RouteOption,
  RouteQueueStatus,
  RouteSuggestRequest,
  RouteSuggestResponse,
  RouteTag,
  TransportMode,
} from '@/types/api.types';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — HELPERS
// ─────────────────────────────────────────────────────────────────────────────

interface Pt { lat: number; lng: number }

const COORD_RE = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;

function parseCoords(v: string | null): Pt | null {
  const m = v ? COORD_RE.exec(v) : null;
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

const fmtPt   = (p: Pt) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
const showPt  = (p: Pt) => `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;
const minutes = (s: number) => Math.max(1, Math.round(s / 60));
const km      = (m: number) => (m / 1000).toFixed(1);


const TAG_STYLE: Record<RouteTag, { label: string; cls: string }> = {
  safest:   { label: 'Safest',   cls: 'bg-ok-500/10 border-ok-500/30 text-ok-400' },
  fastest:  { label: 'Fastest',  cls: 'bg-info-500/10 border-info-500/30 text-info-400' },
  balanced: { label: 'Balanced', cls: 'bg-accent-500/10 border-accent-500/30 text-accent-300' },
};

type ErrorKind = 'input' | 'down' | 'other';

/** After this long "Planning routes…" offers a Retry. */
const PLANNING_SLOW_MS = 20_000;

function planningText(q: RouteQueueStatus | null): string {
  if (q?.state === 'waiting' && q.position) {
    return q.position === 1 ? 'Waiting for the route planner: you are next.' : `Waiting for the route planner: ${q.position - 1} request${q.position === 2 ? '' : 's'} ahead of you.`;
  }
  return 'Finding routes and scoring each stretch…';
}

/** Turns an API error into the page's error states (outside Pune / provider down / other). */
function classifyError(error: unknown): { kind: ErrorKind; title: string; message: string } {
  const message = getApiErrorMessage(error);
  if (axios.isAxiosError(error)) {
    const status = error.response?.status;
    const code   = (error.response?.data as { error?: { code?: string } } | undefined)?.error?.code;
    if (code === 'OUT_OF_BOUNDS')    return { kind: 'input', title: 'Outside Pune', message };
    if (code === 'PLACE_NOT_FOUND')  return { kind: 'input', title: 'Place not found', message };
    if (code === 'SAME_PLACE' || code === 'VALIDATION_ERROR') return { kind: 'input', title: 'Check the places', message };
    if (code === 'NO_ROUTE')         return { kind: 'input', title: 'No route', message };
    if (error.code === 'ECONNABORTED') {
      return { kind: 'down', title: 'Planning took too long', message: 'The route planner did not answer in 30 seconds. Retry, or try again in a minute.' };
    }
    if (code === 'ROUTES_BUSY')         return { kind: 'down', title: 'Route planner is busy', message };
    if (code === 'SCORING_UNAVAILABLE') return { kind: 'down', title: 'Safety scores unavailable', message };
    if (code === 'ROUTING_UNAVAILABLE' || code === 'GEOCODER_UNAVAILABLE' || status === 503 || !error.response) {
      return { kind: 'down', title: 'Routing service is down', message };
    }
    if (code === 'ROUTING_PROVIDER_ERROR' || status === 502) {
      return { kind: 'down', title: 'Routing provider error', message };
    }
  }
  return { kind: 'other', title: 'Could not plan routes', message };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — MAP OVERLAY (polylines + markers on the shared MapCanvas)
// ─────────────────────────────────────────────────────────────────────────────

function pinUrl(token: string, letter: string): string {
  return svgUrl(`
<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28">
  <circle cx="14" cy="14" r="12" fill="${hexColor(token)}" stroke="${hexColor('canvas')}" stroke-width="3"/>
  <text x="14" y="18.5" text-anchor="middle" font-family="Arial" font-size="12" font-weight="700" fill="#fff">${letter}</text>
</svg>`);
}

/** Segments carry the API's score colour: draw it in the current theme's shade. */
function segmentColor(): ExpressionSpecification {
  const shades = Object.entries(SCORE_TOKENS).flatMap(([api, token]) => [api, hexColor(fillToken(token))]);
  return ['match', ['get', 'color'], ...shades, ['get', 'color']] as unknown as ExpressionSpecification;
}

interface Pad { top: number; bottom: number; left: number; right: number }

interface RouteOverlayProps {
  data:        RouteSuggestResponse;
  selectedIdx: number;
  onSelect:    (idx: number) => void;
  /** Pixels covered by the page's panels, so fitBounds keeps the route visible. */
  getPadding:  () => Pad;
}

function RouteOverlay({ data, selectedIdx, onSelect, getPadding }: RouteOverlayProps) {
  const { map, gl } = useMapContext();
  const { theme }   = useTheme();
  const pinsRef     = useRef<IconMarker[]>([]);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const paddingRef = useRef(getPadding);
  paddingRef.current = getPadding;

  useEffect(() => {
    let fitTimer: number | undefined;
    const toLatLng = (p: [number, number]) => ({ lat: p[0], lng: p[1] });
    const lines: LineSpec[] = [];

    // Unselected routes: muted, clickable.
    data.routes.forEach((r, i) => {
      if (i !== selectedIdx) lines.push({ path: r.polyline.map(toLatLng), props: { kind: 'muted', idx: i } });
    });

    // Selected route: dark casing, then one segment per score sample.
    const sel = data.routes[selectedIdx];
    if (sel) {
      const path = sel.polyline.map(toLatLng);
      lines.push({ path, props: { kind: 'casing' } });
      const samples = sel.samples;
      samples.forEach((s, k) => {
        const from = k === 0 ? 0 : s.polylineIndex;
        const to   = k + 1 < samples.length ? samples[k + 1].polylineIndex : path.length - 1;
        if (to > from) lines.push({ path: path.slice(from, to + 1), props: { kind: 'segment', color: s.color } });
      });
      if (samples.length === 0) lines.push({ path, props: { kind: 'segment', color: sel.color } });

      // Fit after the page's panels have settled (the form collapses in the same commit),
      // and keep the padding within the map so the route always fits.
      const bounds = new gl.LngLatBounds();
      path.forEach((p) => bounds.extend(p));
      fitTimer = window.setTimeout(() => {
        const pad = paddingRef.current();
        const room = map.getContainer().clientHeight - 160;
        const used = pad.top + pad.bottom;
        const k = used > room && used > 0 ? Math.max(room, 0) / used : 1;
        map.fitBounds(bounds, {
          padding: { ...pad, top: Math.round(pad.top * k), bottom: Math.round(pad.bottom * k) },
          maxZoom: 17,
        });
      }, 60);
    }

    const source = 'routes';
    const round  = { 'line-cap': 'round', 'line-join': 'round' } as const;
    const overlay = addLineOverlay(map, source, lines, () => [
      { id: 'routes-muted', type: 'line', source, layout: round, filter: ['==', ['get', 'kind'], 'muted'],
        paint: { 'line-color': hexColor('ink-500'), 'line-opacity': 0.6, 'line-width': 5 } },
      // Nearly invisible, wide: a finger-sized tap target for the muted routes.
      { id: 'routes-hit', type: 'line', source, layout: round, filter: ['==', ['get', 'kind'], 'muted'],
        paint: { 'line-color': hexColor('ink-500'), 'line-opacity': 0.01, 'line-width': 20 } },
      { id: 'routes-casing', type: 'line', source, layout: round, filter: ['==', ['get', 'kind'], 'casing'],
        paint: { 'line-color': hexColor('canvas'), 'line-opacity': 0.9, 'line-width': 10 } },
      { id: 'routes-segment', type: 'line', source, layout: round, filter: ['==', ['get', 'kind'], 'segment'],
        paint: { 'line-color': segmentColor(), 'line-width': 6 } },
    ]);

    const onRouteClick = (e: MapLayerMouseEvent) => {
      const idx: unknown = e.features?.[0]?.properties.idx;
      if (typeof idx === 'number') onSelectRef.current(idx);
    };
    const onEnter = () => { map.getCanvas().style.cursor = 'pointer'; };
    const onLeave = () => { map.getCanvas().style.cursor = ''; };
    map.on('click', 'routes-hit', onRouteClick);
    map.on('mouseenter', 'routes-hit', onEnter);
    map.on('mouseleave', 'routes-hit', onLeave);

    const pins = [
      addIconMarker(gl, map, {
        position: data.origin, url: pinUrl('score-safe', 'A'), width: 28, height: 28,
        title: `From: ${data.origin.name}`, zIndex: 10,
      }),
      addIconMarker(gl, map, {
        position: data.destination, url: pinUrl('score-high-risk', 'B'), width: 28, height: 28,
        title: `To: ${data.destination.name}`, zIndex: 10,
      }),
    ];

    pinsRef.current = pins;

    return () => {
      window.clearTimeout(fitTimer);
      map.off('click', 'routes-hit', onRouteClick);
      map.off('mouseenter', 'routes-hit', onEnter);
      map.off('mouseleave', 'routes-hit', onLeave);
      onLeave();
      pins.forEach((p) => p.remove());
      overlay.remove();
    };
  }, [data, selectedIdx, map, gl]);

  // New theme: the lines come back by themselves (addLineOverlay), the pin images need new colours.
  useEffect(() => {
    const [from, to] = pinsRef.current;
    from?.setIcon(pinUrl('score-safe', 'A'), 28, 28);
    to?.setIcon(pinUrl('score-high-risk', 'B'), 28, 28);
  }, [theme]);

  return null;
}

/** Mounts the overlay only once the map is ready (useMapContext throws before). */
function MaybeRouteOverlay(props: RouteOverlayProps) {
  const ctx = useOptionalMapContext();
  return ctx ? <RouteOverlay {...props} /> : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — ROUTE CARD
// ─────────────────────────────────────────────────────────────────────────────

interface RouteCardProps {
  route:    RouteOption;
  selected: boolean;
  onSelect: () => void;
}

function RouteCard({ route, selected, onSelect }: RouteCardProps) {
  const color = scoreColor(route.color);

  return (
    <button
      onClick={onSelect}
      aria-pressed={selected}
      data-testid="route-card"
      aria-label={`Route ${route.rank}: average safety ${route.avgScore}, minimum ${route.minScore}, ${km(route.distanceM)} km, ${minutes(route.durationS)} min`}
      className={`w-full text-left p-4 rounded-2xl border transition-all
        focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500
        ${selected
          ? 'bg-surface border-accent-500/50 shadow-lg shadow-accent-500/10'
          : 'bg-canvas/90 border-line/[0.07] hover:border-line/20'}`}
    >
      {/* Header row */}
      <div className="flex items-center justify-between mb-3 gap-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span
            className="text-[10px] font-bold font-mono px-2 py-0.5 rounded-full"
            style={{ color, background: withAlpha(color, 0.082), border: `1px solid ${withAlpha(color, 0.251)}` }}
            aria-hidden="true"
          >
            #{route.rank}
          </span>
          {route.tags.map((t) => (
            <span key={t} className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${TAG_STYLE[t].cls}`}>
              {TAG_STYLE[t].label}
            </span>
          ))}
          {route.variant && (
            <span className="text-[10px] font-medium px-2 py-0.5 rounded-full border
              bg-overlay/[0.04] border-line/10 text-ink-400"
              title="Generated by routing via a nearby detour point">
              Variant
            </span>
          )}
        </div>

        <div className="text-right flex-shrink-0">
          <span className="text-sm font-semibold text-ink">{minutes(route.durationS)} min</span>
          <span className="text-xs text-ink-600 ml-1.5">{km(route.distanceM)} km</span>
        </div>
      </div>

      {/* Safety score bar */}
      <div className="mb-2.5">
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-xs text-ink-500">
            Safety score · <span style={{ color }}>{route.label}</span>
          </span>
          <span className="text-xs font-mono font-bold" style={{ color }}>
            {route.avgScore} avg · {route.minScore} min
          </span>
        </div>
        <div className="h-2 bg-overlay/[0.05] rounded-full overflow-hidden">
          <div
            className="h-full rounded-full transition-all duration-700"
            style={{ width: `${route.avgScore}%`, background: fillColor(color) }}
          />
        </div>
      </div>

      {route.minScore < 31 && (
        <div className="flex items-center gap-1.5 text-[10px] text-danger-400 mb-2.5">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            className="w-3 h-3 flex-shrink-0" aria-hidden="true">
            <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/>
            <line x1="12" y1="9" x2="12" y2="13"/>
          </svg>
          Passes through a high-risk area (min {route.minScore})
        </div>
      )}

      <p className="text-xs text-ink-500 leading-relaxed">{route.summary}</p>
    </button>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — ROUTE PAGE
// ─────────────────────────────────────────────────────────────────────────────

const PIN_ICON = (
  <svg viewBox="0 0 24 24" fill="none" stroke={cssColor('bad')}
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
    <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0118 0z"/>
    <circle cx="12" cy="10" r="3"/>
  </svg>
);

const ORIGIN_ICON = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
    <circle cx="12" cy="12" r="3"/>
    <path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>
  </svg>
);

function RoutesPageContent() {
  const router       = useRouter();
  const searchParams = useSearchParams();
  const userPosition = useUserPosition();
  useHideMapControls();   // the zoom buttons would sit on top of the result cards

  const [originText, setOriginText] = useState('');
  const [destText,   setDestText]   = useState('');
  /** Set when a place was picked (or came from the URL / GPS); cleared on typing. */
  const [originPt,   setOriginPt]   = useState<Pt | null>(null);
  const [destPt,     setDestPt]     = useState<Pt | null>(null);
  const [mode,       setMode]       = useState<TransportMode>('walking');
  const [request,    setRequest]    = useState<RouteSuggestRequest | null>(null);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [formOpen,   setFormOpen]   = useState(true);
  const [locating,   setLocating]   = useState(false);
  const [geoError,   setGeoError]   = useState<string | null>(null);

  // Latest input text, read when results arrive without re-running that effect on typing.
  const originTextRef = useRef(originText);
  originTextRef.current = originText;
  const destTextRef = useRef(destText);
  destTextRef.current = destText;

  const topRef    = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  // ── Modes the backend supports (fallback: the static list) ────────────────
  const modesQuery = useQuery({ queryKey: ['route-modes'], queryFn: getRouteModes, staleTime: 60 * 60_000, retry: false });
  const modes = useMemo(() => {
    const supported = modesQuery.data?.modes;
    return supported ? ROUTE_MODES.filter((m) => supported.includes(m.id)) : ROUTE_MODES;
  }, [modesQuery.data]);

  // ── Initial state from the URL (runs once) ─────────────────────────────────
  useEffect(() => {
    const from = parseCoords(searchParams.get('from'));
    const to   = parseCoords(searchParams.get('to')) ?? parseCoords(searchParams.get('destination'));
    const m    = searchParams.get('mode');
    const initialMode = isRouteMode(m) ? m : 'walking';
    setMode(initialMode);

    const name = (k: string) => (searchParams.get(k) ?? '').trim().slice(0, 80);
    if (to) { setDestPt(to); setDestText(name('to_name') || showPt(to)); }
    if (from) {
      setOriginPt(from); setOriginText(name('from_name') || showPt(from));
    } else if (userPosition) {
      setOriginPt(userPosition); setOriginText('My location');
    }
    if (from && to) {
      setRequest({ origin: fmtPt(from), destination: fmtPt(to), mode: initialMode });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Route query (runs when `request` is set) ───────────────────────────────
  // Each attempt gets a fresh ticket so GET /routes/queue/:ticket can report its position.
  const ticketRef = useRef<string | null>(null);
  const queryClient = useQueryClient();
  const { data, isFetching, isError, error, refetch } = useQuery({
    queryKey: ['routes', request],
    queryFn:  ({ signal }) => {
      const ticket = generateCorrelationId();
      ticketRef.current = ticket;
      return suggestRoutes({ ...(request as RouteSuggestRequest), ticket }, signal);
    },
    enabled:  request !== null,
    retry:    false,            // the provider is rate-limited: no automatic retries
    staleTime: 5 * 60_000,
  });

  // While planning: poll the queue position and show a timeout notice after 20 s.
  const [queueInfo, setQueueInfo] = useState<RouteQueueStatus | null>(null);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!isFetching) { setQueueInfo(null); setSlow(false); return; }
    const ac = new AbortController();
    const poll = () => {
      const t = ticketRef.current;
      if (t) getRouteQueueStatus(t, ac.signal).then(setQueueInfo, () => undefined);
    };
    const first = setTimeout(poll, 600);
    const every = setInterval(poll, 1500);
    const slowTimer = setTimeout(() => setSlow(true), PLANNING_SLOW_MS);
    return () => { ac.abort(); clearTimeout(first); clearInterval(every); clearTimeout(slowTimer); };
  }, [isFetching]);

  // Cancels the pending request (the server drops it if it is still queued) and starts again.
  // Explicit cancel: refetch({ cancelRefetch }) only cancels when the query already has data.
  const retryPlanning = () => {
    void queryClient.cancelQueries({ queryKey: ['routes', request] }).then(() => refetch());
  };

  const routes = data?.routes ?? [];

  // New results: select the best route, show resolved names, update the URL.
  useEffect(() => {
    if (!data) return;
    setSelectedIdx(0);
    setFormOpen(false);
    setOriginPt({ lat: data.origin.lat, lng: data.origin.lng });
    setDestPt({ lat: data.destination.lat, lng: data.destination.lng });
    // A picked place is sent as coordinates: keep its name rather than the echoed "lat, lng".
    const keep = (t: string, src: string) => src === 'coordinates' && t.trim() !== '';
    const oName = keep(originTextRef.current, data.origin.source) ? originTextRef.current : data.origin.name;
    const dName = keep(destTextRef.current, data.destination.source) ? destTextRef.current : data.destination.name;
    setOriginText(oName);
    setDestText(dName);
    const qs = new URLSearchParams({
      from: `${data.origin.lat},${data.origin.lng}`,
      to:   `${data.destination.lat},${data.destination.lng}`,
      mode: data.mode,
    });
    if (!COORD_RE.test(oName)) qs.set('from_name', oName.slice(0, 80));
    if (!COORD_RE.test(dName)) qs.set('to_name', dName.slice(0, 80));
    router.replace(`/routes?${qs.toString()}`, { scroll: false });
  }, [data, router]);

  const originValue = originPt ? fmtPt(originPt) : originText.trim();
  const destValue   = destPt ? fmtPt(destPt) : destText.trim();
  const canSearch   = originValue.length >= 2 && destValue.length >= 2;

  const submit = useCallback((m: TransportMode = mode) => {
    if (!canSearch) return;
    setRequest({ origin: originValue, destination: destValue, mode: m });
  }, [canSearch, originValue, destValue, mode]);

  const changeMode = (m: TransportMode) => {
    setMode(m);
    if (request) submit(m);          // re-plan straight away once a search exists
  };

  const swap = () => {
    setOriginText(destText); setDestText(originText);
    setOriginPt(destPt);     setDestPt(originPt);
  };

  const handleUseMyLocation = () => {
    setGeoError(null);
    if (userPosition) { setOriginPt(userPosition); setOriginText('My location'); return; }
    if (typeof navigator === 'undefined' || !navigator.geolocation) { setGeoError('Location is not available in this browser.'); return; }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        setOriginPt({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setOriginText('My location');
      },
      (err) => {
        setLocating(false);
        setGeoError(err.code === err.PERMISSION_DENIED ? 'Location permission was denied.' : 'Could not get your location.');
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  };

  const getPadding = useCallback((): Pad => ({
    top:    (topRef.current?.offsetHeight ?? 160) + 24,
    bottom: (bottomRef.current?.offsetHeight ?? 280) + 104,   // + bottom nav
    left:   32,
    right:  32,
  }), []);

  const err = isError ? classifyError(error) : null;
  const selectedRoute = routes[selectedIdx];
  const modeLabel = ROUTE_MODES.find((m) => m.id === mode)?.label ?? mode;

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER — panels over the map; the gap between them passes clicks through
  // ─────────────────────────────────────────────────────────────────────────

  return (
    <div
      className="absolute inset-0 flex flex-col pointer-events-none"
      style={{ paddingBottom: 'calc(var(--nav-h) + 16px)' }}
    >
      {data && (
        <MaybeRouteOverlay data={data} selectedIdx={selectedIdx} onSelect={setSelectedIdx} getPadding={getPadding} />
      )}

      {/* ── Top panel: header + form ────────────────────────────────────── */}
      <div ref={topRef} className="pointer-events-auto bg-canvas/95 backdrop-blur-md
        border-b border-line/[0.06] shadow-xl">
        <div className="flex items-center gap-3 px-4 pt-4 pb-3">
          <button
            onClick={() => router.push('/dashboard')}
            aria-label="Back to map"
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
          <div className="min-w-0 flex-1">
            <h1 className="text-base font-semibold text-ink">Safe route planner</h1>
            {formOpen || !data ? (
              <p className="text-xs text-ink-500">Routes ranked by safety score</p>
            ) : (
              <p className="text-xs text-ink-400 truncate">
                {originText || data.origin.name} → {destText || data.destination.name} · {modeLabel}
              </p>
            )}
          </div>
          {!formOpen && data && (
            <button
              onClick={() => setFormOpen(true)}
              className="h-8 px-3 rounded-lg text-xs font-medium border border-line/10
                text-ink-300 hover:border-line/25 flex-shrink-0
                focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
            >
              Edit
            </button>
          )}
        </div>

        {(formOpen || !data) && (
          <div className="flex flex-col gap-3 px-4 pb-4">
            <div className="flex gap-2 items-stretch">
              <div className="flex-1 flex flex-col gap-2 min-w-0">
                <LocationAutocomplete
                  id="origin"
                  label="From"
                  placeholder="Your location or a Pune place…"
                  value={originText}
                  onChange={(v) => { setOriginText(v); setOriginPt(null); }}
                  onSelect={(p: ResolvedPlace) => setOriginPt({ lat: p.lat, lng: p.lng })}
                  icon={ORIGIN_ICON}
                />
                <LocationAutocomplete
                  id="destination"
                  label="To"
                  placeholder="Destination in Pune…"
                  value={destText}
                  onChange={(v) => { setDestText(v); setDestPt(null); }}
                  onSelect={(p: ResolvedPlace) => setDestPt({ lat: p.lat, lng: p.lng })}
                  icon={PIN_ICON}
                />
              </div>
              <div className="flex flex-col justify-center gap-2 pt-5">
                <button
                  type="button"
                  onClick={handleUseMyLocation}
                  disabled={locating}
                  aria-label="Use my location as the start"
                  title="Use my location"
                  className="w-9 h-9 rounded-xl bg-overlay/[0.05] border border-line/10
                    flex items-center justify-center text-accent-300
                    hover:border-accent-500/40 transition-all disabled:opacity-50
                    focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
                >
                  {locating ? (
                    <svg className="w-3.5 h-3.5 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3"
                        strokeDasharray="31.4" strokeDashoffset="10" strokeLinecap="round"/>
                    </svg>
                  ) : (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                      strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4" aria-hidden="true">
                      <polygon points="3 11 22 2 13 21 11 13 3 11"/>
                    </svg>
                  )}
                </button>
                <button
                  type="button"
                  onClick={swap}
                  aria-label="Swap origin and destination"
                  title="Swap"
                  className="w-9 h-9 rounded-xl bg-overlay/[0.05] border border-line/10
                    flex items-center justify-center text-ink-500
                    hover:text-ink hover:border-line/20 transition-all
                    focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
                    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                    className="w-3.5 h-3.5 rotate-90" aria-hidden="true">
                    <polyline points="17 1 21 5 17 9"/>
                    <path d="M3 11V9a4 4 0 014-4h14"/>
                    <polyline points="7 23 3 19 7 15"/>
                    <path d="M21 13v2a4 4 0 01-4 4H3"/>
                  </svg>
                </button>
              </div>
            </div>
            {geoError && <p className="text-xs text-warn-400" role="alert">{geoError}</p>}

            {/* Travel mode chips */}
            <div className="flex gap-2" role="group" aria-label="Travel mode">
              {modes.map((m) => (
                <button
                  key={m.id}
                  onClick={() => changeMode(m.id)}
                  aria-pressed={mode === m.id}
                  className={`flex-1 flex items-center justify-center gap-1.5
                    h-9 rounded-xl text-xs font-medium border transition-all
                    focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500
                    ${mode === m.id
                      ? 'bg-accent-600/15 border-accent-500/50 text-accent-300'
                      : 'bg-overlay/[0.03] border-line/[0.06] text-ink-500 hover:border-line/20'}`}
                >
                  <span aria-hidden="true">{m.icon}</span>
                  {m.label}
                </button>
              ))}
            </div>

            <button
              onClick={() => submit()}
              disabled={!canSearch || isFetching}
              aria-label="Find safe routes"
              className={`w-full h-11 rounded-2xl font-semibold text-sm
                flex items-center justify-center gap-2 transition-all
                focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500
                ${!canSearch || isFetching
                  ? 'bg-overlay/[0.05] border border-line/10 text-ink-600 dark:text-ink-700 cursor-not-allowed'
                  : 'bg-accent-600 hover:bg-accent-500 text-on-accent active:scale-[0.98]'}`}
            >
              {isFetching ? (
                <>
                  <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <circle cx="12" cy="12" r="10" stroke="currentColor"
                      strokeWidth="3" strokeDasharray="31.4"
                      strokeDashoffset="10" strokeLinecap="round"/>
                  </svg>
                  Planning routes…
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
          </div>
        )}
      </div>

      {/* ── Map shows through here ─────────────────────────────────────── */}
      <div className="flex-1 min-h-[96px]" aria-hidden="true" />

      {/* ── Bottom panel: states + result cards ─────────────────────────── */}
      <div ref={bottomRef} className="pointer-events-auto max-h-[40vh] overflow-y-auto
        px-4 md:px-24 pb-3 pt-2 flex flex-col gap-3">

        {isFetching && (
          <div className="flex flex-col gap-3" aria-live="polite" aria-busy="true">
            <div className="text-xs text-ink-300 bg-canvas/90 rounded-xl px-3 py-2 border border-line/[0.07]">
              <p className="font-semibold text-ink-200">Planning routes…</p>
              <p className="mt-0.5">{planningText(queueInfo)}</p>
              {slow && (
                <div className="mt-2 flex items-center gap-3" role="status">
                  <p className="text-warn-300">This is taking longer than usual (the routing service may be busy).</p>
                  <button
                    onClick={retryPlanning}
                    className="flex-shrink-0 h-8 px-3 rounded-lg text-xs font-medium border border-line/15
                      text-ink-200 hover:border-line/30
                      focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
                  >
                    Retry
                  </button>
                </div>
              )}
            </div>
            {[0, 1].map((i) => (
              <div key={i} className="h-28 rounded-2xl bg-canvas/90 border border-line/[0.07] animate-pulse" />
            ))}
          </div>
        )}

        {!isFetching && err && (
          <div
            role="alert"
            className={`flex items-start gap-3 p-4 rounded-2xl border bg-canvas/95
              ${err.kind === 'input' ? 'border-warn-500/30' : 'border-danger-500/30'}`}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke={cssColor(err.kind === 'input' ? 'fair' : 'bad')}
              strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
              className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true">
              <circle cx="12" cy="12" r="10"/>
              <line x1="12" y1="8" x2="12" y2="12"/>
              <line x1="12" y1="16" x2="12.01" y2="16"/>
            </svg>
            <div className="flex-1 min-w-0">
              <p className={`text-sm font-semibold ${err.kind === 'input' ? 'text-warn-300' : 'text-danger-300'}`}>{err.title}</p>
              <p className="text-xs text-ink-400 mt-0.5 break-words">{err.message}</p>
              {err.kind !== 'input' && (
                <button
                  onClick={() => void refetch()}
                  className="mt-2 h-8 px-3 rounded-lg text-xs font-medium border border-line/15
                    text-ink-200 hover:border-line/30
                    focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
                >
                  Retry
                </button>
              )}
              {err.kind === 'input' && !formOpen && (
                <button onClick={() => setFormOpen(true)} className="mt-2 text-xs underline text-ink-300">
                  Change places
                </button>
              )}
            </div>
          </div>
        )}

        {!isFetching && !err && data && routes.length === 0 && (
          <div className="p-4 rounded-2xl bg-canvas/95 border border-line/[0.07] text-sm text-ink-400">
            No routes were found between these places for {modeLabel.toLowerCase()}. Try another mode.
          </div>
        )}

        {!isFetching && !err && routes.length > 0 && (
          <>
            <div className="flex items-center justify-between bg-canvas/90 rounded-xl px-3 py-1.5
              border border-line/[0.07]">
              <p className="text-[10px] font-medium text-ink-400 uppercase tracking-widest">
                {routes.length} route{routes.length !== 1 ? 's' : ''} · by average safety
              </p>
              <p className="text-[10px] text-ink-600">tap a card or line</p>
            </div>
            {data?.partial && (
              <p className="text-[11px] text-warn-300/90 bg-canvas/90 rounded-xl px-3 py-1.5 border border-warn-500/20">
                Some stretches could not be checked just now, so these scores use fewer points than usual.
              </p>
            )}

            {routes.map((route, i) => (
              <RouteCard
                key={route.id}
                route={route}
                selected={selectedIdx === i}
                onSelect={() => setSelectedIdx(i)}
              />
            ))}

            {selectedRoute && data && (
              <a
                href={`https://www.google.com/maps/dir/?api=1&origin=${data.origin.lat},${data.origin.lng}&destination=${data.destination.lat},${data.destination.lng}&travelmode=${selectedRoute.mode === 'walking' ? 'walking' : 'driving'}`}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full h-11 rounded-2xl font-semibold text-sm
                  flex items-center justify-center gap-2 bg-canvas/95
                  border border-accent-500/30 text-accent-400
                  hover:bg-accent-600/10 transition-all"
                aria-label="Open these places in Google Maps"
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
          </>
        )}

        {!isFetching && !err && !data && (
          <div className="flex items-center gap-3 p-4 rounded-2xl bg-canvas/90 border border-line/[0.07]">
            <div className="w-10 h-10 rounded-xl bg-overlay/[0.04] border border-line/[0.08]
              flex items-center justify-center flex-shrink-0" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke={cssColor('ink-500')}
                strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="w-5 h-5">
                <circle cx="12" cy="12" r="10"/>
                <path d="M12 8v4l3 3"/>
              </svg>
            </div>
            <div>
              <p className="text-sm font-medium text-ink-300">Enter a start and a destination in Pune</p>
              <p className="text-xs text-ink-500 leading-relaxed">
                SafePune suggests up to 3 routes, scores every stretch and ranks them by average safety.
              </p>
            </div>
          </div>
        )}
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
