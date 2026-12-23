/**
 * SafePune — Google Maps Helper
 * FILE: apps/web/lib/googleMaps.js
 *
 * NOTE: Script loading is handled by MapCanvas.tsx directly.
 * This file only exports constants and helper functions.
 * It does NOT load the Google Maps script.
 */

'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — LOADER (delegates to MapCanvas's inline loader)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Wait for the Google Maps API to be available on window.google.
 * MapCanvas.tsx is responsible for loading the actual script.
 * This function just waits until it's ready.
 */
export function loadGoogleMaps() {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('SSR'));
  }

  // Already loaded — return immediately
  if (typeof window.google !== 'undefined' && window.google.maps) {
    return Promise.resolve(window.google);
  }

  // Wait for it to load (MapCanvas loads it)
  return new Promise((resolve, reject) => {
    let attempts = 0;
    const maxAttempts = 100; // 10 seconds max wait

    const check = setInterval(() => {
      attempts++;

      if (typeof window.google !== 'undefined' && window.google.maps) {
        clearInterval(check);
        resolve(window.google);
        return;
      }

      if (attempts >= maxAttempts) {
        clearInterval(check);
        reject(new Error(
          'Google Maps did not load within 10 seconds. ' +
          'Check that MapCanvas is mounted.'
        ));
      }
    }, 100);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

export const PUNE_CENTER = { lat: 18.5204, lng: 73.8567 };

export const PUNE_BOUNDS = {
  north: 18.63,
  south: 18.43,
  east:  73.99,
  west:  73.73,
};

export const DEFAULT_ZOOM = 13;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — MAP STYLE
// ─────────────────────────────────────────────────────────────────────────────

export const SAFEPUNE_MAP_STYLE = [
  { elementType: 'geometry',           stylers: [{ color: '#0E1117' }] },
  { elementType: 'labels.text.fill',   stylers: [{ color: '#4B5563' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#0E1117' }] },
  { featureType: 'road',               elementType: 'geometry',         stylers: [{ color: '#161B25' }] },
  { featureType: 'road',               elementType: 'geometry.stroke',  stylers: [{ color: '#1F2937' }] },
  { featureType: 'road',               elementType: 'labels.text.fill', stylers: [{ color: '#374151' }] },
  { featureType: 'road.highway',       elementType: 'geometry',         stylers: [{ color: '#1F2937' }] },
  { featureType: 'road.highway',       elementType: 'geometry.stroke',  stylers: [{ color: '#374151' }] },
  { featureType: 'road.highway',       elementType: 'labels.text.fill', stylers: [{ color: '#4B5563' }] },
  { featureType: 'water',              elementType: 'geometry',         stylers: [{ color: '#0A0D13' }] },
  { featureType: 'water',              elementType: 'labels.text.fill', stylers: [{ color: '#1F2937' }] },
  { featureType: 'landscape',          elementType: 'geometry',         stylers: [{ color: '#111827' }] },
  { featureType: 'poi.park',           elementType: 'geometry',         stylers: [{ color: '#0D1B14' }] },
  { featureType: 'poi.park',           elementType: 'labels.text.fill', stylers: [{ color: '#1A3A28' }] },
  { featureType: 'poi',                elementType: 'labels',           stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.business',       stylers:                         [{ visibility: 'off' }] },
  { featureType: 'transit',            elementType: 'geometry',         stylers: [{ color: '#161B25' }] },
  { featureType: 'transit.station',    elementType: 'labels.text.fill', stylers: [{ color: '#374151' }] },
];

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — COLOUR HELPERS
// ─────────────────────────────────────────────────────────────────────────────

export function scoreToColor(score) {
  if (score >= 61) return '#7ECBA1';
  if (score >= 31) return '#F4A642';
  return '#E05C5C';
}

export function scoreToCategory(score) {
  if (score >= 81) return 'Very Safe';
  if (score >= 61) return 'Safe';
  if (score >= 31) return 'Moderate Risk';
  return 'High Risk';
}

export function scoreToGlowColor(score) {
  if (score >= 61) return 'rgba(126,203,161,0.25)';
  if (score >= 31) return 'rgba(244,166,66,0.25)';
  return 'rgba(224,92,92,0.25)';
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — MARKER ICON BUILDERS
// ─────────────────────────────────────────────────────────────────────────────

export function createScoreMarkerIcon(score, selected, showText, size = 44) {
  const color = scoreToColor(score);
  const glow  = scoreToGlowColor(score);
  const sw    = selected ? 2.5 : 1.8;

  const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <filter id="g" x="-40%" y="-40%" width="180%" height="180%">
      <feDropShadow dx="0" dy="1" stdDeviation="${selected ? 4 : 2}"
        flood-color="${glow}" flood-opacity="1"/>
    </filter>
  </defs>
  <circle cx="${size/2}" cy="${size/2}" r="${size/2 - 2}"
    fill="${color}18" stroke="${color}" stroke-width="${sw}" filter="url(#g)"/>
  ${showText
    ? `<text x="${size/2}" y="${size/2 + 1}" text-anchor="middle"
        dominant-baseline="middle"
        font-family="JetBrains Mono,monospace"
        font-size="${Math.round(size * 0.28)}"
        font-weight="600" fill="${color}">${Math.round(score)}</text>`
    : `<circle cx="${size/2}" cy="${size/2}" r="${size * 0.18}" fill="${color}"/>`}
</svg>`.trim();

  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

export function createPoliceMarkerIcon(size = 38, hasBadge = false, selected = false) {
  const color  = '#4A6FA5';
  const fill   = 'rgba(26,32,53,0.95)';
  const shadow = 'rgba(74,111,165,0.4)';
  const sw     = selected ? 2.5 : 1.5;
  const fs     = Math.round(size * 0.38);

  const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <filter id="sh">
      <feDropShadow dx="0" dy="2" stdDeviation="${selected ? 4 : 2}" flood-color="${shadow}"/>
    </filter>
  </defs>
  <circle cx="${size/2}" cy="${size/2}" r="${size/2 - 2}"
    fill="${fill}" stroke="${color}" stroke-width="${sw}" filter="url(#sh)"/>
  <g transform="translate(${size/2 - fs*0.5},${size/2 - fs*0.5})">
    <svg width="${fs}" height="${fs}" viewBox="0 0 24 24" fill="none"
      stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
    </svg>
  </g>
  ${hasBadge
    ? `<circle cx="${size-7}" cy="7" r="6" fill="${color}" stroke="#0E1117" stroke-width="1.5"/>
       <text x="${size-7}" y="11" text-anchor="middle" font-size="7"
         font-family="system-ui" fill="white">♀</text>`
    : ''}
</svg>`.trim();

  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

export function createHospitalMarkerIcon(size = 38, hasBadge = false, selected = false) {
  const color  = '#E05C5C';
  const fill   = 'rgba(26,18,18,0.95)';
  const shadow = 'rgba(224,92,92,0.4)';
  const sw     = selected ? 2.5 : 1.5;
  const arm    = Math.round(size * 0.18);
  const mid    = size / 2;

  const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <filter id="sh">
      <feDropShadow dx="0" dy="2" stdDeviation="${selected ? 4 : 2}" flood-color="${shadow}"/>
    </filter>
  </defs>
  <circle cx="${mid}" cy="${mid}" r="${size/2 - 2}"
    fill="${fill}" stroke="${color}" stroke-width="${sw}" filter="url(#sh)"/>
  <rect x="${mid - arm*0.4}" y="${mid - arm}" width="${arm*0.8}" height="${arm*2}"
    rx="2" fill="${color}"/>
  <rect x="${mid - arm}" y="${mid - arm*0.4}" width="${arm*2}" height="${arm*0.8}"
    rx="2" fill="${color}"/>
  ${hasBadge
    ? `<circle cx="${size-7}" cy="7" r="6" fill="${color}" stroke="#0E1117" stroke-width="1.5"/>
       <text x="${size-7}" y="11" text-anchor="middle" font-size="7"
         font-family="system-ui" fill="white">!</text>`
    : ''}
</svg>`.trim();

  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — HEATMAP GRADIENT
// ─────────────────────────────────────────────────────────────────────────────

export const HEATMAP_GRADIENT = [
  'rgba(244,166,66,0)',
  'rgba(244,166,66,0.35)',
  'rgba(244,166,66,0.65)',
  'rgba(237,137,54,0.80)',
  'rgba(224,92,92,0.85)',
  'rgba(224,92,92,1)',
  'rgba(192,57,57,1)',
];