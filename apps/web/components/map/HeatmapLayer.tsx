/**
 * SafePune — HeatmapLayer
 * ==========================
 * FILE: apps/web/components/map/HeatmapLayer.tsx
 *
 * Wraps google.maps.visualization.HeatmapLayer to render crime-density
 * overlays on the persistent MapCanvas. Must be rendered inside a
 * <MapCanvas> tree — consumes the map instance via useMapContext().
 *
 * DATA FLOW:
 *   This component is RENDERLESS with respect to data fetching — it does
 *   not call the API itself. It receives `points` as a prop (GeoJSON-like
 *   weighted coordinates) from a parent that has already fetched them via
 *   React Query from GET /api/v1/maps/heatmap. This keeps the component
 *   reusable and testable without coupling it to a specific query key.
 *
 * USAGE (typically from app/(auth)/heatmap/page.tsx):
 *
 *   const { data } = useQuery({
 *     queryKey: ['heatmap', heatmapType, heatmapTimeRange],
 *     queryFn:  () => apiGet<HeatmapResponse>('/maps/heatmap', {
 *       type: heatmapType, days: heatmapTimeRange,
 *     }),
 *   });
 *
 *   <MapCanvas>
 *     {data && (
 *       <HeatmapLayer
 *         points={data.points}
 *         radius={28}
 *         opacity={0.75}
 *       />
 *     )}
 *   </MapCanvas>
 *
 * IMPORTANT — Google Maps "visualization" library:
 *   google.maps.visualization.HeatmapLayer is NOT part of the core Maps JS
 *   API — it ships in a separate library that must be requested when the
 *   script tag is loaded. If lib/googleMaps.js's loadGoogleMaps() does not
 *   already include `&libraries=visualization,places` in its script URL,
 *   this component will throw "google.maps.visualization is undefined".
 *   See the integration note at the end of this file for the exact fix.
 *
 * PERFORMANCE:
 *   The underlying HeatmapLayer is created once and its data/options are
 *   updated imperatively (setData / setOptions) rather than destroying and
 *   recreating the layer on every prop change — this avoids a visible
 *   flicker when the time-range or incident-type filter changes.
 */

'use client';

import { useEffect, useRef, useMemo } from 'react';
import { useMapContext } from './MapCanvas';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — TYPES
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A single weighted point for the heatmap.
 * `weight` is typically the severity_weight or case_count from
 * crime_records, already aggregated server-side per incident location.
 */
export interface HeatmapPoint {
  lat:    number;
  lng:    number;
  weight: number;
}

interface HeatmapLayerProps {
  /** The weighted points to render. Empty array hides the layer. */
  points:     HeatmapPoint[];
  /**
   * Radius of influence per point, in pixels. Larger = more blurred,
   * smoother-looking heat blobs. Default 24.
   */
  radius?:    number;
  /** Layer opacity, 0–1. Default 0.7. */
  opacity?:   number;
  /**
   * Custom colour gradient as an array of rgba() strings, low → high
   * intensity. Defaults to the SafePune teal → amber → red scale to match
   * the safety-score colour language used everywhere else in the app.
   */
  gradient?:  string[];
  /** Maximum intensity used to normalise the gradient. Auto-computed if omitted. */
  maxIntensity?: number;
  /** Hide the layer without unmounting (preserves the underlying instance). */
  visible?:   boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — DEFAULT GRADIENT
// Matches SafePune's safety-score colour language: teal (safe) is absent
// from a crime heatmap by design — heatmaps only show risk, so the scale
// runs from a dim amber (low density) to a saturated red (high density).
// ─────────────────────────────────────────────────────────────────────────────

const SAFEPUNE_HEATMAP_GRADIENT = [
  'rgba(244, 166, 66, 0)',     // transparent amber — no data
  'rgba(244, 166, 66, 0.35)',  // faint amber
  'rgba(244, 166, 66, 0.65)',  // amber
  'rgba(237, 137, 54, 0.8)',   // amber-orange transition
  'rgba(224, 92, 92, 0.85)',   // red
  'rgba(224, 92, 92, 1)',      // saturated red — high density
  'rgba(192, 57, 57, 1)',      // deep red — peak density
];

const DEFAULT_RADIUS  = 24;
const DEFAULT_OPACITY = 0.7;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — COMPONENT
// ─────────────────────────────────────────────────────────────────────────────

export default function HeatmapLayer({
  points,
  radius = DEFAULT_RADIUS,
  opacity = DEFAULT_OPACITY,
  gradient = SAFEPUNE_HEATMAP_GRADIENT,
  maxIntensity,
  visible = true,
}: HeatmapLayerProps) {
  const { map, google } = useMapContext();
  const layerRef         = useRef<google.maps.visualization.HeatmapLayer | null>(null);
  const supportsHeatmap  = !!google.maps.visualization?.HeatmapLayer;

  // ── Build the weighted LatLng data array ──────────────────────────────────
  // Memoised so we don't rebuild the array (and trigger a layer redraw) on
  // every render — only when the actual points data changes.
  const weightedData = useMemo(() => {
    if (!supportsHeatmap) return [];

    return points.map(
      (p) =>
        new google.maps.visualization.WeightedLocation({
          location: new google.maps.LatLng(p.lat, p.lng),
          weight:   p.weight,
        }),
    );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, supportsHeatmap]);

  // ── Auto-computed max intensity (if not explicitly provided) ──────────────
  // Without this, Google's default normalisation can make a heatmap with a
  // few high-weight points look like one giant red blob. Setting an
  // explicit maxIntensity based on the actual data spreads the gradient
  // more usefully across the visible weight range.
  const computedMaxIntensity = useMemo(() => {
    if (maxIntensity !== undefined) return maxIntensity;
    if (points.length === 0) return undefined;
    const max = Math.max(...points.map((p) => p.weight));
    // Floor of 1 prevents a degenerate 0-max-intensity heatmap when all
    // weights happen to be very small or zero.
    return Math.max(max, 1);
  }, [points, maxIntensity]);

  // ── Create the layer once on mount ─────────────────────────────────────────
  useEffect(() => {
    if (!supportsHeatmap) {
      console.error(
        '[HeatmapLayer] google.maps.visualization is not loaded. ' +
        'Add &libraries=visualization to the Maps JS API script URL ' +
        'in lib/googleMaps.js — see loadGoogleMaps().',
      );
      return;
    }

    layerRef.current = new google.maps.visualization.HeatmapLayer({
      data:    weightedData,
      map:     visible ? map : null,
      radius,
      opacity,
      gradient,
      ...(computedMaxIntensity !== undefined
        ? { maxIntensity: computedMaxIntensity }
        : {}),
      dissipating: true, // Radius shrinks as the user zooms in — feels more like a real heatmap
    });

    return () => {
      layerRef.current?.setMap(null);
      layerRef.current = null;
    };
    // Intentionally only runs on mount/unmount — subsequent prop changes
    // are applied imperatively below via setData/setOptions to avoid
    // destroying and recreating the layer (which causes a visible flash).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supportsHeatmap]);

  // ── Update data when points change ─────────────────────────────────────────
  useEffect(() => {
    if (!layerRef.current) return;
    layerRef.current.setData(weightedData);
  }, [weightedData]);

  // ── Update visual options when they change ─────────────────────────────────
  useEffect(() => {
    if (!layerRef.current) return;
    layerRef.current.setOptions({
      radius,
      opacity,
      gradient,
      ...(computedMaxIntensity !== undefined
        ? { maxIntensity: computedMaxIntensity }
        : {}),
    });
  }, [radius, opacity, gradient, computedMaxIntensity]);

  // ── Toggle visibility without destroying the layer ─────────────────────────
  useEffect(() => {
    if (!layerRef.current) return;
    layerRef.current.setMap(visible ? map : null);
  }, [visible, map]);

  // Renderless — all output is imperative via the Google Maps API
  return null;
}