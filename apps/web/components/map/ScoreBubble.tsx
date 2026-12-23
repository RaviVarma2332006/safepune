/**
 * SafePune — ScoreBubble
 * =========================
 * FILE: apps/web/components/map/ScoreBubble.tsx
 *
 * A Google Maps Marker rendering a coloured safety-score bubble. Must be
 * rendered inside a <MapCanvas> tree — consumes the map instance via
 * useMapContext(). This is the standalone, reusable extraction of the
 * ScoreBubble logic originally written inline inside
 * app/(auth)/dashboard/page.tsx — same rendering and selection behaviour,
 * now importable from any page that needs to plot score markers
 * (dashboard, search results preview, route planner waypoints, etc).
 *
 * RENDERING:
 *   - At zoom ≥ 13: a translucent ring with the numeric score printed
 *     inside, coloured by safety category (teal/amber/red).
 *   - At zoom < 13: a small solid dot of the same colour, to avoid
 *     illegible overlapping text when many markers are visible at once.
 *   - Selected markers grow from 44px to 52px and get a thicker stroke +
 *     stronger drop shadow so the tapped marker is visually obvious.
 *
 * SELECTION MODEL:
 *   This component does NOT manage its own selected state — selection is
 *   driven by the parent via the `isSelected` prop and reported back via
 *   `onSelect(locationId)`. In the dashboard page this round-trips through
 *   map-store's `selectedLocationId` / `selectLocation()`, but the
 *   component itself has no dependency on that store, so it can be reused
 *   in contexts with different selection state (e.g. a multi-select
 *   comparison view) without modification.
 *
 * PERFORMANCE:
 *   The SVG data-URI icon is rebuilt only when score, selection state, or
 *   zoom-driven text visibility actually change (useCallback + targeted
 *   effect deps) — not on every parent re-render. `optimized: true` on the
 *   Marker uses Google's canvas-based rendering for better performance
 *   with many markers on screen simultaneously.
 *
 * USAGE:
 *   <MapCanvas>
 *     {scoreMarkers.map((m) => (
 *       <ScoreBubble
 *         key={m.locationId}
 *         marker={m}
 *         zoomLevel={zoomLevel}
 *         onSelect={(id) => selectLocation(id)}
 *       />
 *     ))}
 *   </MapCanvas>
 */

'use client';

import { useEffect, useRef, useCallback } from 'react';
import { useMapContext } from './MapCanvas';
import type { ScoreMarker } from '@/stores/map-store';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — DESIGN TOKENS
// ─────────────────────────────────────────────────────────────────────────────

function scoreToColor(score: number): string {
  if (score >= 81) return '#7ECBA1';
  if (score >= 61) return '#7ECBA1';
  if (score >= 31) return '#F4A642';
  return '#E05C5C';
}

function scoreToGlow(score: number): string {
  if (score >= 61) return 'rgba(126,203,161,0.25)';
  if (score >= 31) return 'rgba(244,166,66,0.25)';
  return 'rgba(224,92,92,0.25)';
}

const SIZE_NORMAL    = 44;
const SIZE_SELECTED  = 52;

/** Zoom level at or above which the numeric score is shown inside the bubble. */
const SHOW_TEXT_ZOOM_THRESHOLD = 13;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — PROPS
// ─────────────────────────────────────────────────────────────────────────────

interface ScoreBubbleProps {
  /** Score marker data — locationId, lat, lng, score, etc. */
  marker:      ScoreMarker;
  /**
   * Current map zoom level. Controls whether the numeric score is shown
   * inside the bubble (zoomed in) or collapsed to a plain dot (zoomed out,
   * where text would be illegible and markers may overlap).
   */
  zoomLevel:   number;
  /** Whether this marker is the currently selected one. Drives size + z-index. */
  isSelected?: boolean;
  /** Called when the marker is clicked, with the marker's locationId. */
  onSelect?:   (locationId: string) => void;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — SVG ICON BUILDER
// ─────────────────────────────────────────────────────────────────────────────

function buildBubbleIcon(
  score:      number,
  selected:   boolean,
  showText:   boolean,
  size:       number,
): string {
  const color = scoreToColor(score);
  const glow  = scoreToGlow(score);
  const strokeWidth = selected ? 2.5 : 1.8;

  const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
      <feDropShadow dx="0" dy="1" stdDeviation="${selected ? 4 : 2}"
        flood-color="${glow}" flood-opacity="1"/>
    </filter>
  </defs>

  <circle cx="${size / 2}" cy="${size / 2}" r="${size / 2 - 2}"
    fill="${color}18" stroke="${color}" stroke-width="${strokeWidth}"
    filter="url(#glow)"/>

  ${showText
    ? `<text x="${size / 2}" y="${size / 2 + 1}" text-anchor="middle"
        dominant-baseline="middle" font-family="JetBrains Mono,monospace"
        font-size="${Math.round(size * 0.28)}" font-weight="600"
        fill="${color}">${Math.round(score)}</text>`
    : `<circle cx="${size / 2}" cy="${size / 2}" r="${size * 0.18}" fill="${color}"/>`
  }
</svg>`.trim();

  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — COMPONENT
// ─────────────────────────────────────────────────────────────────────────────

export default function ScoreBubble({
  marker,
  zoomLevel,
  isSelected = false,
  onSelect,
}: ScoreBubbleProps) {
  const { map, google }  = useMapContext();
  const markerRef         = useRef<google.maps.Marker | null>(null);
  const clickListenerRef  = useRef<google.maps.MapsEventListener | null>(null);

  const showText = zoomLevel >= SHOW_TEXT_ZOOM_THRESHOLD;
  const size     = isSelected ? SIZE_SELECTED : SIZE_NORMAL;

  // ── Build icon (recomputed only when its real inputs change) ──────────────
  const buildIcon = useCallback((): google.maps.Icon => {
    const url = buildBubbleIcon(marker.score, isSelected, showText, size);

    return {
      url,
      size:       new google.maps.Size(size, size),
      scaledSize: new google.maps.Size(size, size),
      anchor:     new google.maps.Point(size / 2, size / 2),
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [google, marker.score, isSelected, showText, size]);

  // ── Create marker on mount ─────────────────────────────────────────────────
  useEffect(() => {
    const position = { lat: Number(marker.lat), lng: Number(marker.lng) };
    const m = new google.maps.Marker({
      position,
      map,
      icon:      buildIcon(),
      title:     `${marker.name} — ${Math.round(marker.score)}/100`,
      zIndex:    isSelected ? 20 : 10,
      optimized: true,
    });

    markerRef.current = m;

    clickListenerRef.current = google.maps.event.addListener(m, 'click', () => {
      onSelect?.(marker.locationId);
    });

    return () => {
      if (clickListenerRef.current) {
        google.maps.event.removeListener(clickListenerRef.current);
      }
      m.setMap(null);
      markerRef.current = null;
    };
    // Position and identity are stable for the lifetime of this marker
    // instance — only created once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Sync icon + z-index when score, selection, or zoom changes ────────────
  useEffect(() => {
    const m = markerRef.current;
    if (!m) return;

    m.setIcon(buildIcon());
    m.setZIndex(isSelected ? 20 : 10);
    m.setTitle(`${marker.name} — ${Math.round(marker.score)}/100`);
  }, [buildIcon, isSelected, marker.name, marker.score]);

  // ── Sync position if the marker's coordinates change (rare — e.g. a
  //    location's geocoded position was corrected server-side) ──────────────
  useEffect(() => {
    markerRef.current?.setPosition({ lat: Number(marker.lat), lng: Number(marker.lng) });
  }, [marker.lat, marker.lng]);

  // Renderless — all output is imperative via the Google Maps API
  return null;
}