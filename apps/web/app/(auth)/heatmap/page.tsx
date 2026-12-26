/**
 * SafePune — Crime heatmap
 * FILE: apps/web/app/(auth)/heatmap/page.tsx
 *
 * This page draws its own heat layer:
 *
 *   - A transparent <canvas> over the map's GL canvas, covering exactly the
 *     viewport at HALF resolution and scaled up with CSS. Redrawn inside the
 *     map's own 'move' event, so it stays glued to the map while panning.
 *   - Each point stamps a soft radial blob (~1.3 km radius, converted to
 *     pixels for the current zoom and latitude) with alpha ∝ weight /
 *     max_weight. Alpha accumulates; the accumulated alpha is then coloured
 *     through a 256-entry palette (HEAT_STOPS). Low density stays transparent.
 *
 * Data: GET /maps/heatmap?type=<chip>. The previous layer stays visible while
 * a new chip's data loads.
 */

'use client';

import { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';

import type { Map as MapLibreMap } from 'maplibre-gl';

import { useOptionalMapContext } from '@/components/map/MapCanvas';
import BackButton from '@/components/ui/BackButton';
import {
  describeMapsError,
  fetchHeatmap,
  type HeatmapPoint,
  type HeatmapType,
} from '@/lib/maps-api';
import { currentTheme, useTheme, type Theme } from '@/lib/theme';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — PALETTE (shared by the canvas and the legend)
// ─────────────────────────────────────────────────────────────────────────────

const HEAT_STOPS: readonly (readonly [number, string])[] = [
  [0.00, '#00E5FF'],  // cyan
  [0.20, '#00FF85'],  // green
  [0.40, '#EEFF00'],  // yellow
  [0.60, '#FF9100'],  // orange
  [0.80, '#FF1744'],  // red
  [1.00, '#FF2D95'],  // hot pink
];

const LEGEND_GRADIENT = `linear-gradient(90deg, ${HEAT_STOPS.map(([o, c]) => `${c} ${o * 100}%`).join(', ')})`;

/** 256 × RGBA lookup built from HEAT_STOPS. */
function buildPalette(): Uint8ClampedArray {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 1;
  const ctx = c.getContext('2d') as CanvasRenderingContext2D;
  const g = ctx.createLinearGradient(0, 0, 256, 0);
  for (const [o, col] of HEAT_STOPS) g.addColorStop(o, col);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 1);
  return ctx.getImageData(0, 0, 256, 1).data;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — RENDERING CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

const BLOB_RADIUS_M   = 1300;
const RESOLUTION      = 0.5;     // canvas pixels per CSS pixel
const MIN_RADIUS_PX   = 6;       // in canvas pixels
const MAX_RADIUS_PX   = 220;
const ALPHA_MIN       = 0.02;    // per-point alpha for the lightest point
const ALPHA_RANGE     = 0.11;    // added for the heaviest point
const TRANSPARENT_BELOW = 10;    // accumulated alpha (0–255) below this → invisible
/**
 * How the accumulated alpha becomes opacity. The cap keeps the map readable
 * under the hottest spots. On the light map the pale end of the ramp (cyan,
 * yellow) would wash out, so it starts stronger there. Same colours in both.
 */
const OPACITY: Record<Theme, { start: number; slope: number; max: number }> = {
  dark:  { start: 40, slope: 1.6, max: 215 },
  light: { start: 85, slope: 1.6, max: 190 },
};

/** Metres per CSS pixel in Web Mercator at a latitude and MapLibre zoom (512 px tiles). */
function metresPerPixel(lat: number, zoom: number): number {
  return (78271.51696 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;
}

interface HeatLayer {
  setData(points: HeatmapPoint[], maxWeight: number): void;
  redraw(): void;
  remove(): void;
}

function createHeatLayer(map: MapLibreMap): HeatLayer {
  const palette = buildPalette();
  let points: HeatmapPoint[] = [];
  let maxWeight = 1;
  let stamp: HTMLCanvasElement | null = null;
  let stampRadius = -1;

  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.dataset.layer = 'heat';
  map.getCanvasContainer().appendChild(canvas);

  /** Pre-rendered blob: radial gradient, alpha 1 at the centre → 0 at r. */
  function getStamp(r: number): HTMLCanvasElement {
    if (stamp && stampRadius === r) return stamp;
    const s = document.createElement('canvas');
    s.width = s.height = r * 2;
    const ctx = s.getContext('2d') as CanvasRenderingContext2D;
    const grad = ctx.createRadialGradient(r, r, 0, r, r, r);
    grad.addColorStop(0,   'rgba(0,0,0,1)');
    grad.addColorStop(0.4, 'rgba(0,0,0,0.6)');
    grad.addColorStop(1,   'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, r * 2, r * 2);
    stamp = s;
    stampRadius = r;
    return s;
  }

  function render(): void {
    const w = map.getContainer().clientWidth;
    const h = map.getContainer().clientHeight;
    if (w === 0 || h === 0) return;

    const cw = Math.max(1, Math.round(w * RESOLUTION));
    const ch = Math.max(1, Math.round(h * RESOLUTION));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
      canvas.style.width  = `${w}px`;
      canvas.style.height = `${h}px`;
    }

    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, cw, ch);
    if (points.length === 0) return;

    const r = Math.round(Math.min(MAX_RADIUS_PX, Math.max(MIN_RADIUS_PX,
      (BLOB_RADIUS_M / metresPerPixel(map.getCenter().lat, map.getZoom())) * RESOLUTION)));
    const blob = getStamp(r);

    // 1. Accumulate density as alpha.
    for (const p of points) {
      const px = map.project([p.lng, p.lat]);
      const x = px.x * RESOLUTION;
      const y = px.y * RESOLUTION;
      if (x < -r || y < -r || x > cw + r || y > ch + r) continue;
      ctx.globalAlpha = ALPHA_MIN + ALPHA_RANGE * Math.min(1, p.weight / maxWeight);
      ctx.drawImage(blob, x - r, y - r);
    }
    ctx.globalAlpha = 1;

    // 2. Colour accumulated alpha through the palette.
    const { start, slope, max } = OPACITY[currentTheme()];
    const img = ctx.getImageData(0, 0, cw, ch);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3];
      if (a < TRANSPARENT_BELOW) { d[i + 3] = 0; continue; }
      const o = a * 4;
      d[i]     = palette[o];
      d[i + 1] = palette[o + 1];
      d[i + 2] = palette[o + 2];
      // Fade in from the threshold so low density blends into the map.
      d[i + 3] = Math.min(max, (a - TRANSPARENT_BELOW) * slope + start);
    }
    ctx.putImageData(img, 0, 0);
  }

  map.on('move', render);
  map.on('resize', render);

  return {
    setData(next, max) {
      points = next;
      maxWeight = max > 0 ? max : 1;
      render();
    },
    redraw: render,
    remove() {
      map.off('move', render);
      map.off('resize', render);
      canvas.remove();
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — PAGE
// ─────────────────────────────────────────────────────────────────────────────

const CHIPS: { type: HeatmapType; label: string }[] = [
  { type: 'all',        label: 'All' },
  { type: 'harassment', label: 'Harassment' },
  { type: 'assault',    label: 'Assault' },
  { type: 'theft',      label: 'Theft' },
  { type: 'stalking',   label: 'Stalking' },
];

export default function HeatmapPage() {
  const mapCtx = useOptionalMapContext();
  const [type, setType] = useState<HeatmapType>('all');
  const layerRef = useRef<HeatLayer | null>(null);

  const q = useQuery({
    queryKey: ['heatmap', type],
    queryFn:  ({ signal }) => fetchHeatmap(type, signal),
    placeholderData: keepPreviousData,   // keep the previous layer while refetching
    staleTime: 10 * 60_000,
    retry:     1,
  });

  // Create the overlay once the map is ready; remove it on unmount.
  useEffect(() => {
    if (!mapCtx) return;
    const layer = createHeatLayer(mapCtx.map);
    layerRef.current = layer;
    return () => {
      layer.remove();
      layerRef.current = null;
    };
  }, [mapCtx]);

  // Push data into the overlay.
  useEffect(() => {
    if (q.data) layerRef.current?.setData(q.data.points, q.data.maxWeight);
  }, [q.data, mapCtx]);

  // The canvas is not part of the map style, so a theme change only needs a redraw.
  const { theme } = useTheme();
  useEffect(() => { layerRef.current?.redraw(); }, [theme]);

  const data         = q.data;
  const firstLoad    = q.isPending;
  const refetching   = q.isFetching && !q.isPending;

  return (
    <div className="absolute inset-0 pointer-events-none flex flex-col justify-between"
      style={{ paddingBottom: 'calc(var(--nav-h) + 24px)' }}>

      {/* ── Chips ─────────────────────────────────────────────────────── */}
      <div className="p-3">
        <div className="pointer-events-auto inline-flex flex-col gap-2 max-w-full">
          <div className="flex items-center gap-2">
            <BackButton variant="floating" />
            <h1 className="text-sm font-semibold text-ink-100 px-1">Crime heatmap</h1>
            {refetching && (
              <span className="w-3.5 h-3.5 rounded-full border-2 border-accent-500/30 border-t-accent-400 animate-spin"
                role="status" aria-label="Updating" />
            )}
          </div>
          <div className="flex items-center gap-2 overflow-x-auto pb-0.5" role="radiogroup" aria-label="Incident type">
            {CHIPS.map((c) => {
              const active = c.type === type;
              return (
                <button
                  key={c.type}
                  role="radio"
                  aria-checked={active}
                  onClick={() => setType(c.type)}
                  className={`h-8 px-3 rounded-full text-xs font-medium border backdrop-blur-md shadow-lg
                    transition-all flex-shrink-0
                    focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500
                    ${active
                      ? 'bg-surface/95 text-ink border-heat-pink/60'
                      : 'bg-surface/80 text-ink-400 border-line/10 hover:border-line/20'}`}
                >
                  {c.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* ── First-load spinner / error ───────────────────────────────── */}
      {firstLoad && (
        <div className="self-center flex items-center gap-2 bg-surface/90 backdrop-blur-md
          border border-line/10 rounded-full px-4 py-2" role="status">
          <span className="w-4 h-4 rounded-full border-2 border-accent-500/30 border-t-accent-400 animate-spin" />
          <span className="text-xs text-ink-400">Loading incident data…</span>
        </div>
      )}
      {q.isError && !data && (
        <div className="pointer-events-auto self-center max-w-xs text-center bg-surface/95 backdrop-blur-md
          border border-line/10 rounded-2xl px-4 py-3" role="alert">
          <p className="text-xs text-danger-300/90">{describeMapsError(q.error)}</p>
          <button onClick={() => void q.refetch()}
            className="mt-2 h-7 px-3 rounded-lg text-[11px] font-medium bg-overlay/[0.06] border border-line/10 text-ink-300">
            Try again
          </button>
        </div>
      )}

      {/* ── Legend ───────────────────────────────────────────────────── */}
      <div className="p-3">
        <div className="pointer-events-auto w-64 max-w-full rounded-2xl bg-surface
          border border-line/10 shadow-xl px-4 py-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-ink-200">Incident density</p>
            {data?.includesSampleData && (
              <span className="text-[10px] font-mono text-warn-400/90 bg-warn-400/[0.08]
                px-1.5 py-0.5 rounded border border-warn-400/25"
                title="Includes synthetic demo data">
                Sample data
              </span>
            )}
          </div>
          <div className="mt-2 h-2.5 rounded-full" style={{ background: LEGEND_GRADIENT }} aria-hidden="true" />
          <div className="mt-1 flex justify-between text-[10px] text-ink-500">
            <span>Lowest</span>
            <span>Highest concentration</span>
          </div>
          {data && (
            <p className="mt-2 text-[11px] text-ink-400">
              {data.count === 0
                ? 'No incidents recorded for this filter.'
                : <>{data.totalCases.toLocaleString('en-IN')} cases · {data.count} locations · last {data.windowMonths} months</>}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
