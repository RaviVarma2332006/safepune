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
  StyleSpecification,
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

// ── Layers that survive a style change ──────────────────────────────────────

/** Adds one page's sources and layers to the current style. */
type AddToStyle = () => void;

interface StyleOverlays {
  overlays: Set<AddToStyle>;
  /** False from setStyle() until the new style has loaded: nothing can be added then. */
  ready:    boolean;
}

const styleOverlays = new WeakMap<MapLibreMap, StyleOverlays>();

/**
 * Call once per map, as soon as it is created. setStyle() throws away every
 * source and layer, so pages register theirs here and get them back whenever
 * a style has loaded. (HTML markers and canvases are not part of the style.)
 */
export function keepOverlaysOnStyleChange(map: MapLibreMap): void {
  const reg: StyleOverlays = { overlays: new Set(), ready: false };
  styleOverlays.set(map, reg);
  map.on('style.load', () => {
    reg.ready = true;
    reg.overlays.forEach((add) => add());
  });
}

/** The only way to change the style of a running map. */
export function changeMapStyle(map: MapLibreMap, style: StyleSpecification): void {
  const reg = styleOverlays.get(map);
  if (reg) reg.ready = false;
  // diff: false — a diff would remove the overlays without a 'style.load' event.
  map.setStyle(style, { diff: false });
}

/** Adds now if the style is ready, and again after every style change. */
function registerOverlay(map: MapLibreMap, add: AddToStyle): () => void {
  const reg = styleOverlays.get(map);
  if (!reg) throw new Error('registerOverlay: this map was not created by MapCanvas');
  reg.overlays.add(add);
  if (reg.ready) add();
  return () => { reg.overlays.delete(add); };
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

/**
 * One GeoJSON source (`id`) plus its line layers, drawn under the street names.
 * `layers` is a function: it is called again after a theme change, so read
 * colours inside it with hexColor().
 */
export function addLineOverlay(
  map: MapLibreMap,
  id: string,
  lines: LineSpec[],
  layers: () => AddLayerObject[],
): LineOverlay {
  // On page unload MapCanvas may destroy the map before its children clean up.
  let mapGone = false;
  const onRemove = () => { mapGone = true; };
  map.on('remove', onRemove);

  let data = toGeoJson(lines);
  let layerIds: string[] = [];
  const unregister = registerOverlay(map, () => {
    if (map.getSource(id)) return;
    map.addSource(id, { type: 'geojson', data });
    const specs = layers();
    layerIds = specs.map((l) => l.id);
    specs.forEach((l) => map.addLayer(l, FIRST_LABEL_LAYER));
  });

  return {
    setLines: (next) => {
      data = toGeoJson(next);
      if (!mapGone) map.getSource<GeoJSONSource>(id)?.setData(data);
    },
    remove: () => {
      unregister();
      if (mapGone) return;
      map.off('remove', onRemove);
      layerIds.forEach((layerId) => { if (map.getLayer(layerId)) map.removeLayer(layerId); });
      if (map.getSource(id)) map.removeSource(id);
    },
  };
}
