/**
 * SafePune — imperative MapLibre helpers shared by the map pages.
 * FILE: apps/web/components/map/map-overlays.ts
 */

import type { FeatureCollection } from 'geojson';
import type {
  AddLayerObject,
  GeoJSONSource,
  Map as MapLibreMap,
  PositionAnchor,
} from 'maplibre-gl';
import type { MapLibre } from './MapCanvas';
import { FIRST_LABEL_LAYER } from '@/lib/map-style';

export const svgUrl = (svg: string): string =>
  `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg.trim())}`;

// ── Markers ─────────────────────────────────────────────────────────────────

interface IconMarkerOptions {
  position: { lat: number; lng: number };
  url:      string;
  width:    number;
  height:   number;
  title:    string;
  zIndex:   number;
  anchor?:  PositionAnchor;
  /** Without it the marker lets taps through to the map. */
  onClick?: () => void;
}

export interface IconMarker {
  setPosition(p: { lat: number; lng: number }): void;
  setIcon(url: string, width: number, height: number): void;
  setZIndex(z: number): void;
  remove(): void;
}

/** A finger may wobble this far and still count as a tap, not a map drag. */
const TAP_SLOP_PX = 6;

export function addIconMarker(gl: MapLibre, map: MapLibreMap, o: IconMarkerOptions): IconMarker {
  const el  = document.createElement('div');
  const img = document.createElement('img');
  img.alt = '';
  img.draggable = false;
  img.style.cssText = 'display:block;max-width:none;';
  el.appendChild(img);
  el.title = o.title;
  el.setAttribute('aria-label', o.title);
  el.style.zIndex = String(o.zIndex);

  const setIcon = (url: string, width: number, height: number) => {
    img.src = url;
    img.style.width  = `${width}px`;
    img.style.height = `${height}px`;
  };
  setIcon(o.url, o.width, o.height);

  const { onClick } = o;
  if (onClick) {
    el.style.cursor = 'pointer';
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    let down: { x: number; y: number } | null = null;
    el.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
    el.addEventListener('click', (e) => {
      // Markers sit inside the map's event container: don't also tap the map.
      e.stopPropagation();
      const dragged = down !== null && Math.hypot(e.clientX - down.x, e.clientY - down.y) > TAP_SLOP_PX;
      down = null;
      if (!dragged) onClick();
    });
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });
  } else {
    el.style.pointerEvents = 'none';
    el.setAttribute('role', 'img');
  }

  const marker = new gl.Marker({ element: el, anchor: o.anchor ?? 'center' })
    .setLngLat([o.position.lng, o.position.lat])
    .addTo(map);

  return {
    setPosition: (p) => { marker.setLngLat([p.lng, p.lat]); },
    setIcon,
    setZIndex:   (z) => { el.style.zIndex = String(z); },
    remove:      () => { marker.remove(); },
  };
}

// ── Lines ───────────────────────────────────────────────────────────────────

export interface LineSpec {
  path:   { lat: number; lng: number }[];
  /** Read by the layers with ['get', …]. */
  props?: Record<string, string | number>;
}

function toGeoJson(lines: LineSpec[]): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: lines
      .filter((l) => l.path.length > 1)   // a LineString needs two points
      .map((l) => ({
        type: 'Feature',
        properties: l.props ?? {},
        geometry: { type: 'LineString', coordinates: l.path.map((p) => [p.lng, p.lat]) },
      })),
  };
}

export interface LineOverlay {
  setLines(lines: LineSpec[]): void;
  remove(): void;
}

/** One GeoJSON source (`id`) plus its line layers, drawn under the street names. */
export function addLineOverlay(
  map: MapLibreMap,
  id: string,
  lines: LineSpec[],
  layers: AddLayerObject[],
): LineOverlay {
  // On page unload MapCanvas may destroy the map before its children clean up.
  let mapGone = false;
  const onRemove = () => { mapGone = true; };
  map.on('remove', onRemove);

  map.addSource(id, { type: 'geojson', data: toGeoJson(lines) });
  layers.forEach((l) => map.addLayer(l, FIRST_LABEL_LAYER));

  return {
    setLines: (next) => {
      if (!mapGone) map.getSource<GeoJSONSource>(id)?.setData(toGeoJson(next));
    },
    remove: () => {
      if (mapGone) return;
      map.off('remove', onRemove);
      layers.forEach((l) => { if (map.getLayer(l.id)) map.removeLayer(l.id); });
      if (map.getSource(id)) map.removeSource(id);
    },
  };
}
