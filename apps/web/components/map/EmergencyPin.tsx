/**
 * SafePune — EmergencyPin
 * ========================
 * LOCATION: apps/web/components/map/EmergencyPin.tsx
 *
 * A map marker component for emergency services — police stations
 * and hospitals. Must be rendered inside a <MapCanvas> tree.
 *
 * RENDERS:
 *   - A custom SVG marker icon per service type:
 *       police   → dark navy circle with shield icon + optional HELPDESK badge
 *       hospital → dark navy circle with red cross + optional EMERGENCY badge
 *   - A popup that opens on click, containing:
 *       • Service name and type badge
 *       • Distance from the map centre
 *       • Phone number with a tap-to-call button
 *       • Relevant capability badges (women's helpdesk, 24hr, emergency ward)
 *       • "Get directions" deep link to Google Maps
 *
 * PERFORMANCE:
 *   Marker creation is deferred until the component mounts. The SVG icon
 *   is a data-URI computed once per instance, not on every render.
 *   The popup exists only while the pin is selected.
 *   Marker and popup are cleaned up on unmount.
 *
 * USAGE:
 *   Inside a MapCanvas, typically rendered by the EmergencyLayer component
 *   which fetches the list from /api/v1/maps/emergency-services and maps
 *   each result to an EmergencyPin:
 *
 *   <MapCanvas>
 *     {policeStations.map(ps => (
 *       <EmergencyPin key={ps.id} service={ps} />
 *     ))}
 *   </MapCanvas>
 */

'use client';

import { useEffect, useRef } from 'react';
import type { Map as MapLibreMap, Popup } from 'maplibre-gl';
import { useMapContext } from './MapCanvas';
import { addIconMarker, svgUrl, type IconMarker } from './map-overlays';
import { cssColor, hexColor, rgbaColor, useTheme, withAlpha } from '@/lib/theme';
import type { EmergencyMarker } from '@/stores/map-store';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — PROPS
// ─────────────────────────────────────────────────────────────────────────────

interface EmergencyPinProps {
  /** Emergency service data from the API / EmergencyMarker store shape. */
  service:       EmergencyMarker;
  /** Draw a small plain dot (for crowded views); full size while selected. */
  compact?:      boolean;
  /** Whether this pin is currently selected (popup open). */
  isSelected?:   boolean;
  /** Called when the pin is clicked. Parent manages selection state. */
  onSelect?:     (id: string) => void;
  /** Called when the popup is closed by the user. */
  onDeselect?:   () => void;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — DESIGN TOKENS
// ─────────────────────────────────────────────────────────────────────────────

/** Marker images: drawn again when the theme changes. */
const pinColors = (type: 'police' | 'hospital') => {
  const edge = type === 'police' ? 'police' : 'bad';
  return {
    stroke: hexColor(edge),
    fill:   rgbaColor(`${type}-pin`, 0.95),
    shadow: rgbaColor(edge, 0.4),
    badge:  hexColor(edge),
  };
};

// Marker dimensions
const MARKER_SIZE_NORMAL   = 38;
const MARKER_SIZE_SELECTED = 48;
const MARKER_SIZE_COMPACT  = 28;   // a 16 px dot plus a transparent tap margin

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — SVG ICON GENERATORS
// Returns a data-URI string for the marker image
// ─────────────────────────────────────────────────────────────────────────────

function buildPoliceIcon(size: number, hasBadge: boolean, selected: boolean): string {
  const c    = pinColors('police');
  const r    = size / 2 - 2;
  const cx   = size / 2;
  const sw   = selected ? 2.5 : 1.5;
  const fs   = Math.round(size * 0.38);

  const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <filter id="sh" x="-30%" y="-30%" width="160%" height="160%">
      <feDropShadow dx="0" dy="2" stdDeviation="${selected ? 4 : 2}"
        flood-color="${c.shadow}"/>
    </filter>
  </defs>

  <!-- Background circle -->
  <circle cx="${cx}" cy="${cx}" r="${r}"
    fill="${c.fill}" stroke="${c.stroke}" stroke-width="${sw}"
    filter="url(#sh)"/>

  <!-- Shield icon (Heroicons outline) scaled to fit -->
  <g transform="translate(${cx - fs * 0.5},${cx - fs * 0.5})">
    <svg width="${fs}" height="${fs}" viewBox="0 0 24 24"
      fill="none" stroke="${c.stroke}" stroke-width="${selected ? 2 : 1.8}"
      stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
    </svg>
  </g>

  ${hasBadge ? `
  <!-- Women's helpdesk badge -->
  <circle cx="${size - 7}" cy="7" r="6" fill="${c.badge}" stroke="${hexColor('canvas')}" stroke-width="1.5"/>
  <text x="${size - 7}" y="11" text-anchor="middle"
    font-size="7" font-family="system-ui" fill="white">♀</text>
  ` : ''}
</svg>`.trim();

  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

/** No filter, badge or glyph, so many stay cheap. */
const compactIcon = (color: string): string => svgUrl(`
<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28">
  <circle cx="14" cy="14" r="7" fill="${color}" stroke="${hexColor('pin-edge')}" stroke-width="1.5"/>
</svg>`);

function buildHospitalIcon(size: number, hasBadge: boolean, selected: boolean): string {
  const c  = pinColors('hospital');
  const r  = size / 2 - 2;
  const cx = size / 2;
  const sw = selected ? 2.5 : 1.5;
  const arm = Math.round(size * 0.18);
  const mid = cx;

  const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <filter id="sh" x="-30%" y="-30%" width="160%" height="160%">
      <feDropShadow dx="0" dy="2" stdDeviation="${selected ? 4 : 2}"
        flood-color="${c.shadow}"/>
    </filter>
  </defs>

  <!-- Background circle -->
  <circle cx="${cx}" cy="${cx}" r="${r}"
    fill="${c.fill}" stroke="${c.stroke}" stroke-width="${sw}"
    filter="url(#sh)"/>

  <!-- Red cross -->
  <rect x="${mid - arm * 0.4}" y="${mid - arm}" width="${arm * 0.8}" height="${arm * 2}"
    rx="2" fill="${c.stroke}"/>
  <rect x="${mid - arm}" y="${mid - arm * 0.4}" width="${arm * 2}" height="${arm * 0.8}"
    rx="2" fill="${c.stroke}"/>

  ${hasBadge ? `
  <!-- Emergency badge -->
  <circle cx="${size - 7}" cy="7" r="6" fill="${c.badge}" stroke="${hexColor('canvas')}" stroke-width="1.5"/>
  <text x="${size - 7}" y="11" text-anchor="middle"
    font-size="7" font-family="system-ui" fill="white">!</text>
  ` : ''}
</svg>`.trim();

  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — POPUP HTML
// Inline styles; the popup frame itself is styled by .sp-popup in globals.css.
// ─────────────────────────────────────────────────────────────────────────────

const IW_STYLES = {
  container:   'font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;background:rgb(var(--surface));border:1px solid rgb(var(--raised));border-radius:12px;padding:14px 16px;min-width:220px;max-width:280px;',
  header:      'display:flex;align-items:center;gap:10px;margin-bottom:10px;padding-right:18px;',
  icon:        'flex-shrink:0;width:32px;height:32px;border-radius:8px;display:flex;align-items:center;justify-content:center;',
  name:        'font-size:14px;font-weight:600;color:rgb(var(--body));line-height:1.3;',
  badge:       'display:inline-block;font-size:10px;font-weight:500;padding:2px 6px;border-radius:8px;margin-right:4px;margin-bottom:4px;',
  badgeRow:    'display:flex;flex-wrap:wrap;margin-bottom:10px;',
  row:         'display:flex;align-items:center;gap:8px;font-size:12px;color:rgb(var(--ink-400));margin-bottom:6px;',
  value:       'color:rgb(var(--ink-200));font-weight:500;',
  divider:     'border:none;border-top:1px solid rgb(var(--raised));margin:10px 0;',
  btnRow:      'display:flex;gap:8px;',
  btnCall:     'flex:1;display:flex;align-items:center;justify-content:center;gap:5px;padding:8px;border-radius:8px;background:rgb(var(--raised));border:1px solid rgb(var(--popup-edge));color:rgb(var(--ink-200));font-size:12px;font-weight:500;text-decoration:none;cursor:pointer;transition:background 0.15s;',
  btnDir:      'flex:1;display:flex;align-items:center;justify-content:center;gap:5px;padding:8px;border-radius:8px;background:rgb(var(--popup-cta));border:none;color:rgb(var(--on-accent));font-size:12px;font-weight:500;text-decoration:none;cursor:pointer;',
} as const;

function buildPopupHtml(service: EmergencyMarker, distanceStr: string): string {
  const isPolice    = service.type === 'police';
  const accentColor = cssColor(isPolice ? 'police' : 'bad');
  const bgAccent    = withAlpha(accentColor, 0.15);

  const typeBadge = isPolice
    ? `<span style="${IW_STYLES.badge}background:rgb(var(--police) / 0.15);color:rgb(var(--police))">Police Station</span>`
    : `<span style="${IW_STYLES.badge}background:rgb(var(--bad) / 0.15);color:rgb(var(--bad))">Hospital</span>`;

  const capabilityBadges = [
    isPolice && service.womensHelpdesk &&
      `<span style="${IW_STYLES.badge}background:rgb(var(--good) / 0.12);color:rgb(var(--good))">Women's Helpdesk</span>`,
    service.is24hr &&
      `<span style="${IW_STYLES.badge}background:rgb(var(--fair) / 0.12);color:rgb(var(--fair))">24 hr</span>`,
    !isPolice && service.hasEmergencyWard &&
      `<span style="${IW_STYLES.badge}background:rgb(var(--bad) / 0.12);color:rgb(var(--bad))">Emergency Ward</span>`,
  ].filter(Boolean).join('');

  const iconSvg = isPolice
    ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="${accentColor}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`
    : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="${accentColor}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 8v8M8 12h8"/></svg>`;

  const directionsHref = `https://www.google.com/maps/dir/?api=1&destination=${service.lat},${service.lng}`;
  const callHref       = service.phone ? `tel:${escapeHtml(service.phone)}` : '#';
  const phoneLabel     = service.phone ?? 'No number listed';

  return `
<div style="${IW_STYLES.container}">
  <div style="${IW_STYLES.header}">
    <div style="${IW_STYLES.icon}background:${bgAccent};">${iconSvg}</div>
    <div>
      <div style="${IW_STYLES.name}">${escapeHtml(service.name)}</div>
    </div>
  </div>

  <div style="${IW_STYLES.badgeRow}">
    ${typeBadge}
    ${capabilityBadges}
  </div>

  <div style="${IW_STYLES.row}">
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
    <span>Distance</span>
    <span style="${IW_STYLES.value}">${escapeHtml(distanceStr)}</span>
  </div>

  <div style="${IW_STYLES.row}">
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 12 19.79 19.79 0 0 1 1.62 3.33a2 2 0 0 1 2-1.72h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l.91-.91a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/></svg>
    <span>Phone</span>
    <span style="${IW_STYLES.value}">${escapeHtml(phoneLabel)}</span>
  </div>

  <hr style="${IW_STYLES.divider}"/>

  <div style="${IW_STYLES.btnRow}">
    <a href="${callHref}"
       style="${IW_STYLES.btnCall}${!service.phone ? 'opacity:0.4;pointer-events:none;' : ''}">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 12 19.79 19.79 0 0 1 1.62 3.33a2 2 0 0 1 2-1.72h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l.91-.91a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/></svg>
      Call
    </a>
    <a href="${directionsHref}" target="_blank" rel="noopener noreferrer"
       style="${IW_STYLES.btnDir}">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="3 11 22 2 13 21 11 13 3 11"/></svg>
      Directions
    </a>
  </div>
</div>`.trim();
}

/** Prevent XSS in popup HTML — service names could come from the database. */
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — DISTANCE FORMATTER
// ─────────────────────────────────────────────────────────────────────────────

function formatDistance(distanceKm: number): string {
  return distanceKm < 1
    ? `${Math.round(distanceKm * 1000)} m from map centre`
    : `${distanceKm.toFixed(1)} km from map centre`;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — EMERGENCY PIN COMPONENT
// ─────────────────────────────────────────────────────────────────────────────

/** Space taken by the search bar + chips above, and the bottom nav below. */
const POPUP_INSET = { top: 128, bottom: 76, side: 12 };

/** Pan just enough to bring the whole popup clear of the page's panels. */
function panPopupIntoView(map: MapLibreMap, popup: Popup): void {
  const box  = popup.getElement().getBoundingClientRect();
  const view = map.getContainer().getBoundingClientRect();
  const over = (low: number, high: number, min: number, max: number) =>
    low < min ? low - min : high > max ? high - max : 0;
  const dx = over(box.left, box.right, view.left + POPUP_INSET.side, view.right - POPUP_INSET.side);
  const dy = over(box.top, box.bottom, view.top + POPUP_INSET.top, view.bottom - POPUP_INSET.bottom);
  if (dx !== 0 || dy !== 0) map.panBy([dx, dy]);
}

export default function EmergencyPin({
  service,
  compact = false,
  isSelected = false,
  onSelect,
  onDeselect,
}: EmergencyPinProps) {
  const { map, gl } = useMapContext();
  useTheme();   // draw the pin again in the new colours
  const markerRef   = useRef<IconMarker | null>(null);
  const popupRef    = useRef<Popup | null>(null);

  const isPolice = service.type === 'police';
  const hasBadge = isPolice ? !!service.womensHelpdesk : !!service.hasEmergencyWard;

  const distanceStr = formatDistance(service.distanceKm);
  const html = buildPopupHtml(service, distanceStr);

  // Parents pass new closures on every render: read the latest ones.
  const latest = useRef({ onSelect, onDeselect, html });
  latest.current = { onSelect, onDeselect, html };

  const small = compact && !isSelected;
  const size  = isSelected ? MARKER_SIZE_SELECTED : small ? MARKER_SIZE_COMPACT : MARKER_SIZE_NORMAL;
  const url   = small
    ? compactIcon(pinColors(service.type).stroke)
    : (isPolice ? buildPoliceIcon : buildHospitalIcon)(size, hasBadge, isSelected);
  const zIndex = isSelected ? 20 : isPolice ? 10 : 9;
  const icon = useRef({ url, size, zIndex });
  icon.current = { url, size, zIndex };

  // ── Marker ───────────────────────────────────────────────────────────────
  useEffect(() => {
    const marker = addIconMarker(gl, map, {
      position: { lat: service.lat, lng: service.lng },
      url:      icon.current.url,
      width:    icon.current.size,
      height:   icon.current.size,
      title:    service.name,
      zIndex:   icon.current.zIndex,
      onClick:  () => latest.current.onSelect?.(service.id),
    });
    markerRef.current = marker;
    return () => { marker.remove(); markerRef.current = null; };
  }, [map, gl, service.id, service.lat, service.lng, service.name]);

  useEffect(() => {
    markerRef.current?.setIcon(url, size, size);
    markerRef.current?.setZIndex(zIndex);
  }, [url, size, zIndex]);

  // ── Popup, open while selected ───────────────────────────────────────────
  useEffect(() => {
    if (!isSelected) return;
    const popup = new gl.Popup({
      anchor: 'bottom', offset: MARKER_SIZE_SELECTED / 2 + 4, maxWidth: '300px',
      className: 'sp-popup', closeOnClick: false, focusAfterOpen: false,
    })
      .setLngLat([service.lng, service.lat])
      .setHTML(latest.current.html)
      .addTo(map);
    popupRef.current = popup;

    // 'close' also fires on remove(): only the user's own close deselects,
    // otherwise switching to another pin would clear the new selection.
    const onClose = () => latest.current.onDeselect?.();
    popup.on('close', onClose);
    panPopupIntoView(map, popup);

    return () => {
      popup.off('close', onClose);
      popup.remove();
      popupRef.current = null;
    };
  }, [isSelected, map, gl, service.lat, service.lng]);

  useEffect(() => { popupRef.current?.setHTML(html); }, [html]);

  return null;   // everything is drawn on the map
}
