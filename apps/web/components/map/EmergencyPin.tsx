/**
 * SafePune — EmergencyPin
 * ========================
 * LOCATION: apps/web/components/map/EmergencyPin.tsx
 *
 * A Google Maps Marker component for emergency services — police stations
 * and hospitals. Must be rendered inside a <MapCanvas> tree.
 *
 * RENDERS:
 *   - A custom SVG marker icon per service type:
 *       police   → dark navy circle with shield icon + optional HELPDESK badge
 *       hospital → dark navy circle with red cross + optional EMERGENCY badge
 *   - A google.maps.InfoWindow that opens on click, containing:
 *       • Service name and type badge
 *       • Distance from the user's current position
 *       • Phone number with a tap-to-call button
 *       • Relevant capability badges (women's helpdesk, 24hr, emergency ward)
 *       • "Get directions" deep link to Google Maps
 *
 * PERFORMANCE:
 *   Marker creation is deferred until the component mounts. The SVG icon
 *   is a data-URI computed once per instance, not on every render.
 *   The InfoWindow is created lazily on first click.
 *   All google.maps objects are cleaned up on unmount.
 *
 * USAGE:
 *   Inside a MapCanvas, typically rendered by the EmergencyLayer component
 *   which fetches the list from /api/v1/maps/emergency-services and maps
 *   each result to an EmergencyPin:
 *
 *   <MapCanvas>
 *     {policeStations.map(ps => (
 *       <EmergencyPin key={ps.id} service={ps} userPosition={userPos} />
 *     ))}
 *   </MapCanvas>
 */

'use client';

import { useEffect, useRef, useCallback } from 'react';
import { useMapContext } from './MapCanvas';
import type { EmergencyMarker } from '@/stores/map-store';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — PROPS
// ─────────────────────────────────────────────────────────────────────────────

interface EmergencyPinProps {
  /** Emergency service data from the API / EmergencyMarker store shape. */
  service:       EmergencyMarker;
  /** User's current position — used to compute an accurate distance string. */
  userPosition?: { lat: number; lng: number } | null;
  /** Whether this pin is currently selected (InfoWindow open). */
  isSelected?:   boolean;
  /** Called when the pin is clicked. Parent manages selection state. */
  onSelect?:     (id: string) => void;
  /** Called when the InfoWindow is closed by the user. */
  onDeselect?:   () => void;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — DESIGN TOKENS
// ─────────────────────────────────────────────────────────────────────────────

const COLORS = {
  police: {
    stroke:  '#4A6FA5',
    fill:    'rgba(26,32,53,0.95)',
    shadow:  'rgba(74,111,165,0.4)',
    badge:   '#4A6FA5',
  },
  hospital: {
    stroke:  '#E05C5C',
    fill:    'rgba(26,18,18,0.95)',
    shadow:  'rgba(224,92,92,0.4)',
    badge:   '#E05C5C',
  },
} as const;

// Marker dimensions
const MARKER_SIZE_NORMAL   = 38;
const MARKER_SIZE_SELECTED = 48;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — SVG ICON GENERATORS
// Returns a data-URI string for use as google.maps.Marker icon.url
// ─────────────────────────────────────────────────────────────────────────────

function buildPoliceIcon(size: number, hasBadge: boolean, selected: boolean): string {
  const c    = COLORS.police;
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
  <circle cx="${size - 7}" cy="7" r="6" fill="${c.badge}" stroke="#0E1117" stroke-width="1.5"/>
  <text x="${size - 7}" y="11" text-anchor="middle"
    font-size="7" font-family="system-ui" fill="white">♀</text>
  ` : ''}
</svg>`.trim();

  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

function buildHospitalIcon(size: number, hasBadge: boolean, selected: boolean): string {
  const c  = COLORS.hospital;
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
  <circle cx="${size - 7}" cy="7" r="6" fill="${c.badge}" stroke="#0E1117" stroke-width="1.5"/>
  <text x="${size - 7}" y="11" text-anchor="middle"
    font-size="7" font-family="system-ui" fill="white">!</text>
  ` : ''}
</svg>`.trim();

  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — INFO WINDOW HTML
// Generates the HTML injected into the google.maps.InfoWindow.
// All styles are inline because Google Maps strips <style> tags and
// class names from InfoWindow content. Tailwind cannot be used here.
// ─────────────────────────────────────────────────────────────────────────────

const IW_STYLES = {
  container:   'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#161B25;border:1px solid #1F2937;border-radius:12px;padding:14px 16px;min-width:220px;max-width:280px;',
  header:      'display:flex;align-items:center;gap:10px;margin-bottom:10px;',
  icon:        'flex-shrink:0;width:32px;height:32px;border-radius:8px;display:flex;align-items:center;justify-content:center;',
  name:        'font-size:14px;font-weight:600;color:#F0F0F0;line-height:1.3;',
  badge:       'display:inline-block;font-size:10px;font-weight:500;padding:2px 6px;border-radius:8px;margin-right:4px;margin-bottom:4px;',
  badgeRow:    'display:flex;flex-wrap:wrap;margin-bottom:10px;',
  row:         'display:flex;align-items:center;gap:8px;font-size:12px;color:#9CA3AF;margin-bottom:6px;',
  value:       'color:#E5E7EB;font-weight:500;',
  divider:     'border:none;border-top:1px solid #1F2937;margin:10px 0;',
  btnRow:      'display:flex;gap:8px;',
  btnCall:     'flex:1;display:flex;align-items:center;justify-content:center;gap:5px;padding:8px;border-radius:8px;background:#1F2937;border:1px solid #374151;color:#E5E7EB;font-size:12px;font-weight:500;text-decoration:none;cursor:pointer;transition:background 0.15s;',
  btnDir:      'flex:1;display:flex;align-items:center;justify-content:center;gap:5px;padding:8px;border-radius:8px;background:#4C3FA0;border:none;color:#fff;font-size:12px;font-weight:500;text-decoration:none;cursor:pointer;',
} as const;

function buildInfoWindowContent(service: EmergencyMarker, distanceStr: string): string {
  const isPolice    = service.type === 'police';
  const accentColor = isPolice ? COLORS.police.stroke : COLORS.hospital.stroke;
  const bgAccent    = isPolice ? 'rgba(74,111,165,0.15)' : 'rgba(224,92,92,0.15)';

  const typeBadge = isPolice
    ? `<span style="${IW_STYLES.badge}background:rgba(74,111,165,0.15);color:#4A6FA5">Police Station</span>`
    : `<span style="${IW_STYLES.badge}background:rgba(224,92,92,0.15);color:#E05C5C">Hospital</span>`;

  const capabilityBadges = [
    isPolice && service.womensHelpdesk &&
      `<span style="${IW_STYLES.badge}background:rgba(126,203,161,0.12);color:#7ECBA1">Women's Helpdesk</span>`,
    service.is24hr &&
      `<span style="${IW_STYLES.badge}background:rgba(244,166,66,0.12);color:#F4A642">24 hr</span>`,
    !isPolice && service.hasEmergencyWard &&
      `<span style="${IW_STYLES.badge}background:rgba(224,92,92,0.12);color:#E05C5C">Emergency Ward</span>`,
  ].filter(Boolean).join('');

  const iconSvg = isPolice
    ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="${accentColor}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`
    : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="${accentColor}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 8v8M8 12h8"/></svg>`;

  const directionsHref = `https://www.google.com/maps/dir/?api=1&destination=${service.lat},${service.lng}`;
  const callHref       = service.phone ? `tel:${service.phone}` : '#';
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

/** Prevent XSS in InfoWindow HTML — service names could come from the database. */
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
  if (distanceKm < 1) {
    return `${Math.round(distanceKm * 1000)} m away`;
  }
  return `${distanceKm.toFixed(1)} km away`;
}

/**
 * Haversine distance in km — used to recalculate distance from the live user
 * position rather than relying on the stale API value.
 */
function haversineKm(
  lat1: number, lng1: number,
  lat2: number, lng2: number,
): number {
  const R  = 6371;
  const dL = ((lat2 - lat1) * Math.PI) / 180;
  const dN = ((lng2 - lng1) * Math.PI) / 180;
  const a  =
    Math.sin(dL / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
    Math.cos((lat2 * Math.PI) / 180) *
    Math.sin(dN / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — EMERGENCY PIN COMPONENT
// ─────────────────────────────────────────────────────────────────────────────

export default function EmergencyPin({
  service,
  userPosition,
  isSelected = false,
  onSelect,
  onDeselect,
}: EmergencyPinProps) {
  const { map, google }         = useMapContext();
  const markerRef               = useRef<google.maps.Marker | null>(null);
  const infoWindowRef           = useRef<google.maps.InfoWindow | null>(null);
  const clickListenerRef        = useRef<google.maps.MapsEventListener | null>(null);
  const iwCloseListenerRef      = useRef<google.maps.MapsEventListener | null>(null);

  const isPolice = service.type === 'police';

  // ── Derived distance string ──────────────────────────────────────────────
  const distanceStr = userPosition
    ? formatDistance(
        haversineKm(
          userPosition.lat, userPosition.lng,
          service.lat, service.lng,
        ),
      )
    : formatDistance(service.distanceKm);

  // ── Build icon (memoised by selected state) ──────────────────────────────
  const buildIcon = useCallback(
    (selected: boolean): google.maps.Icon => {
      const size = selected ? MARKER_SIZE_SELECTED : MARKER_SIZE_NORMAL;

      const url = isPolice
        ? buildPoliceIcon(size, !!service.womensHelpdesk, selected)
        : buildHospitalIcon(size, !!service.hasEmergencyWard, selected);

      return {
        url,
        size:       new google.maps.Size(size, size),
        scaledSize: new google.maps.Size(size, size),
        anchor:     new google.maps.Point(size / 2, size / 2),
      };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isPolice, service.womensHelpdesk, service.hasEmergencyWard],
  );

  // ── Open / close InfoWindow ──────────────────────────────────────────────
  const openInfoWindow = useCallback(() => {
    if (!markerRef.current) return;

    if (!infoWindowRef.current) {
      infoWindowRef.current = new google.maps.InfoWindow({
        maxWidth:    300,
        pixelOffset: new google.maps.Size(0, -8),
      });

      iwCloseListenerRef.current = google.maps.event.addListener(
        infoWindowRef.current,
        'closeclick',
        () => onDeselect?.(),
      );
    }

    infoWindowRef.current.setContent(
      buildInfoWindowContent(service, distanceStr),
    );
    infoWindowRef.current.open({ map, anchor: markerRef.current });
  }, [google, map, service, distanceStr, onDeselect]);

  const closeInfoWindow = useCallback(() => {
    infoWindowRef.current?.close();
  }, []);

  // ── Create marker on mount ───────────────────────────────────────────────
  useEffect(() => {
    const marker = new google.maps.Marker({
      position:  { lat: service.lat, lng: service.lng },
      map,
      icon:      buildIcon(false),
      title:     service.name,
      zIndex:    isPolice ? 10 : 9,
      optimized: true,
    });

    markerRef.current = marker;

    clickListenerRef.current = google.maps.event.addListener(marker, 'click', () => {
      onSelect?.(service.id);
    });

    return () => {
      if (clickListenerRef.current) {
        google.maps.event.removeListener(clickListenerRef.current);
      }
      if (iwCloseListenerRef.current) {
        google.maps.event.removeListener(iwCloseListenerRef.current);
      }
      infoWindowRef.current?.close();
      marker.setMap(null);

      markerRef.current      = null;
      infoWindowRef.current  = null;
    };
    // Run once on mount — service position should not change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Sync selected state → icon + InfoWindow ───────────────────────────────
  useEffect(() => {
    const marker = markerRef.current;
    if (!marker) return;

    marker.setIcon(buildIcon(isSelected));
    marker.setZIndex(isSelected ? 20 : (isPolice ? 10 : 9));

    if (isSelected) {
      openInfoWindow();
    } else {
      closeInfoWindow();
    }
  }, [isSelected, buildIcon, isPolice, openInfoWindow, closeInfoWindow]);

  // ── Update InfoWindow content when distance string changes ────────────────
  useEffect(() => {
    if (!isSelected || !infoWindowRef.current) return;
    infoWindowRef.current.setContent(
      buildInfoWindowContent(service, distanceStr),
    );
  }, [isSelected, service, distanceStr]);

  // This component renders nothing into the React tree — all output is
  // handled by the Google Maps Marker and InfoWindow imperatively.
  return null;
}