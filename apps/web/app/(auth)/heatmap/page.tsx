/**
 * SafePune — Crime heatmap
 * FILE: apps/web/app/(auth)/heatmap/page.tsx
 *
 * google.maps.visualization.HeatmapLayer was removed by Google (May 2026),
 * so this page draws its own heat layer:
 *
 *   - A transparent <canvas> in the map's overlay pane, owned by a
 *     google.maps.OverlayView subclass. The class is defined inside an
 *     effect, after the Maps API has loaded (it extends a runtime global).
 *   - The canvas covers exactly the map viewport at HALF resolution and is
 *     scaled up with CSS. Redrawn via requestAnimationFrame on
 *     bounds_changed / zoom_changed / draw().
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

import { useOptionalMapContext } from '@/components/map/MapCanvas';
import {
  describeMapsError,
  fetchHeatmap,
  type HeatmapPoint,
  type HeatmapType,
} from '@/lib/maps-api';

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
const MAX_OPACITY     = 215;     // cap so the map stays readable under the hottest spots

/** Metres per CSS pixel in Web Mercator at a latitude and zoom. */
function metresPerPixel(lat: number, zoom: number): number {
  return (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;
}

/** Interface of the overlay instance (the class itself only exists at runtime). */
interface HeatLayer {
  setMap(map: google.maps.Map | null): void;
  setData(points: HeatmapPoint[], maxWeight: number): void;
}

/**
 * Define and instantiate the overlay. Must run after the Maps API is loaded:
 * `google.maps.OverlayView` does not exist at module evaluation time.
 */
function createHeatLayer(g: typeof google, map: google.maps.Map): HeatLayer {
  const palette = buildPalette();

  class HeatOverlay extends g.maps.OverlayView implements HeatLayer {
    private canvas: HTMLCanvasElement | null = null;
    private points: HeatmapPoint[] = [];
    private maxWeight = 1;
    private frame: number | null = null;
    private listeners: google.maps.MapsEventListener[] = [];
    private stamp: HTMLCanvasElement | null = null;
    private stampRadius = -1;

    setData(points: HeatmapPoint[], maxWeight: number): void {
      this.points = points;
      this.maxWeight = maxWeight > 0 ? maxWeight : 1;
      this.schedule();
    }

    override onAdd(): void {
      const canvas = document.createElement('canvas');
      canvas.style.position = 'absolute';
      canvas.style.pointerEvents = 'none';
      canvas.setAttribute('aria-hidden', 'true');
      this.canvas = canvas;
      this.getPanes()?.overlayLayer.appendChild(canvas);

      const m = this.getMap() as google.maps.Map;
      this.listeners = [
        m.addListener('bounds_changed', () => this.schedule()),
        m.addListener('zoom_changed',   () => this.schedule()),
      ];
    }

    override draw(): void {
      this.schedule();
    }

    override onRemove(): void {
      this.listeners.forEach((l) => l.remove());
      this.listeners = [];
      if (this.frame !== null) cancelAnimationFrame(this.frame);
      this.frame = null;
      this.canvas?.remove();
      this.canvas = null;
    }

    private schedule(): void {
      if (this.frame !== null) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = null;
        this.render();
      });
    }

    /** Pre-rendered blob: radial gradient, alpha 1 at the centre → 0 at r. */
    private getStamp(r: number): HTMLCanvasElement {
      if (this.stamp && this.stampRadius === r) return this.stamp;
      const s = document.createElement('canvas');
      s.width = s.height = r * 2;
      const ctx = s.getContext('2d') as CanvasRenderingContext2D;
      const grad = ctx.createRadialGradient(r, r, 0, r, r, r);
      grad.addColorStop(0,   'rgba(0,0,0,1)');
      grad.addColorStop(0.4, 'rgba(0,0,0,0.6)');
      grad.addColorStop(1,   'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, r * 2, r * 2);
      this.stamp = s;
      this.stampRadius = r;
      return s;
    }

    private render(): void {
      const canvas = this.canvas;
      const proj   = this.getProjection();
      const m      = this.getMap() as google.maps.Map | null;
      const centre = m?.getCenter();
      if (!canvas || !proj || !m || !centre) return;

      // Cover exactly the viewport, positioned in overlay-pane (div) pixels.
      const div = m.getDiv();
      const w = div.clientWidth;
      const h = div.clientHeight;
      const c = proj.fromLatLngToDivPixel(centre);
      if (!c || w === 0 || h === 0) return;
      const left = c.x - w / 2;
      const top  = c.y - h / 2;

      const cw = Math.max(1, Math.round(w * RESOLUTION));
      const ch = Math.max(1, Math.round(h * RESOLUTION));
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      canvas.style.left   = `${left}px`;
      canvas.style.top    = `${top}px`;
      canvas.style.width  = `${w}px`;
      canvas.style.height = `${h}px`;

      const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
      ctx.clearRect(0, 0, cw, ch);
      if (this.points.length === 0) return;

      const zoom = m.getZoom() ?? 13;
      const r = Math.round(Math.min(MAX_RADIUS_PX, Math.max(MIN_RADIUS_PX,
        (BLOB_RADIUS_M / metresPerPixel(centre.lat(), zoom)) * RESOLUTION)));
      const stamp = this.getStamp(r);

      // 1. Accumulate density as alpha.
      for (const p of this.points) {
        const px = proj.fromLatLngToDivPixel(new g.maps.LatLng(p.lat, p.lng));
        if (!px) continue;
        const x = (px.x - left) * RESOLUTION;
        const y = (px.y - top)  * RESOLUTION;
        if (x < -r || y < -r || x > cw + r || y > ch + r) continue;
        ctx.globalAlpha = ALPHA_MIN + ALPHA_RANGE * Math.min(1, p.weight / this.maxWeight);
        ctx.drawImage(stamp, x - r, y - r);
      }
      ctx.globalAlpha = 1;

      // 2. Colour accumulated alpha through the palette.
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
        d[i + 3] = Math.min(MAX_OPACITY, (a - TRANSPARENT_BELOW) * 1.6 + 40);
      }
      ctx.putImageData(img, 0, 0);
    }
  }

  const overlay = new HeatOverlay();
  overlay.setMap(map);
  return overlay;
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
    const layer = createHeatLayer(mapCtx.google, mapCtx.map);
    layerRef.current = layer;
    return () => {
      layer.setMap(null);
      layerRef.current = null;
    };
  }, [mapCtx]);

  // Push data into the overlay.
  useEffect(() => {
    if (q.data) layerRef.current?.setData(q.data.points, q.data.maxWeight);
  }, [q.data, mapCtx]);

  const data         = q.data;
  const firstLoad    = q.isPending;
  const refetching   = q.isFetching && !q.isPending;

  return (
    <div className="absolute inset-0 pointer-events-none flex flex-col justify-between"
      style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 72px)' }}>

      {/* ── Chips ─────────────────────────────────────────────────────── */}
      <div className="p-3">
        <div className="pointer-events-auto inline-flex flex-col gap-2 max-w-full">
          <div className="flex items-center gap-2">
            <h1 className="text-sm font-semibold text-gray-100 px-1">Crime heatmap</h1>
            {refetching && (
              <span className="w-3.5 h-3.5 rounded-full border-2 border-violet-500/30 border-t-violet-400 animate-spin"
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
                    focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500
                    ${active
                      ? 'bg-[#161B25]/95 text-white border-[#FF2D95]/60'
                      : 'bg-[#161B25]/80 text-gray-400 border-white/10 hover:border-white/20'}`}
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
        <div className="self-center flex items-center gap-2 bg-[#161B25]/90 backdrop-blur-md
          border border-white/10 rounded-full px-4 py-2" role="status">
          <span className="w-4 h-4 rounded-full border-2 border-violet-500/30 border-t-violet-400 animate-spin" />
          <span className="text-xs text-gray-400">Loading incident data…</span>
        </div>
      )}
      {q.isError && !data && (
        <div className="pointer-events-auto self-center max-w-xs text-center bg-[#161B25]/95 backdrop-blur-md
          border border-white/10 rounded-2xl px-4 py-3" role="alert">
          <p className="text-xs text-red-300/90">{describeMapsError(q.error)}</p>
          <button onClick={() => void q.refetch()}
            className="mt-2 h-7 px-3 rounded-lg text-[11px] font-medium bg-white/[0.06] border border-white/10 text-gray-300">
            Try again
          </button>
        </div>
      )}

      {/* ── Legend ───────────────────────────────────────────────────── */}
      <div className="p-3">
        <div className="pointer-events-auto w-64 max-w-full rounded-2xl bg-[#161B25]
          border border-white/10 shadow-xl px-4 py-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-gray-200">Incident density</p>
            {data?.includesSampleData && (
              <span className="text-[10px] font-mono text-amber-400/90 bg-amber-400/[0.08]
                px-1.5 py-0.5 rounded border border-amber-400/25"
                title="Includes synthetic demo data">
                Sample data
              </span>
            )}
          </div>
          <div className="mt-2 h-2.5 rounded-full" style={{ background: LEGEND_GRADIENT }} aria-hidden="true" />
          <div className="mt-1 flex justify-between text-[10px] text-gray-500">
            <span>Lowest</span>
            <span>Highest concentration</span>
          </div>
          {data && (
            <p className="mt-2 text-[11px] text-gray-400">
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
