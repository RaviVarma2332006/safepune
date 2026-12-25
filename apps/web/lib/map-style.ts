/**
 * SafePune — Basemap style
 * FILE: apps/web/lib/map-style.ts
 *
 * A small dark MapLibre style over OpenFreeMap vector tiles (OpenStreetMap
 * data, OpenMapTiles schema; free, no key). It is bundled, not fetched: if the
 * tile server is down the map still opens on a dark background and every
 * marker, route and heat layer still works.
 *
 * Zoom levels everywhere in the web app are MapLibre's (512 px tiles): one
 * lower than Google's for the same scale.
 */

import type { ExpressionSpecification, StyleSpecification } from 'maplibre-gl';

export const BASEMAP_SOURCE = 'openmaptiles';
export const BASEMAP_URL    = 'https://tiles.openfreemap.org/planet';

/** First label layer: lines are inserted below it so street names stay readable. */
export const FIRST_LABEL_LAYER = 'road-label';

const BG = '#0E1117';
const LABEL_NAME: ExpressionSpecification =
  ['coalesce', ['get', 'name:en'], ['get', 'name:latin'], ['get', 'name']];

const width = (...stops: number[]): ExpressionSpecification =>
  ['interpolate', ['exponential', 1.5], ['zoom'], ...stops] as ExpressionSpecification;

const MAJOR: ExpressionSpecification = ['match', ['get', 'class'], ['primary', 'secondary', 'tertiary'], true, false];
const HIGHWAY: ExpressionSpecification = ['match', ['get', 'class'], ['motorway', 'trunk'], true, false];

export const DARK_STYLE: StyleSpecification = {
  version: 8,
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sources: { [BASEMAP_SOURCE]: { type: 'vector', url: BASEMAP_URL } },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': BG } },
    {
      id: 'residential', type: 'fill', source: BASEMAP_SOURCE, 'source-layer': 'landuse',
      filter: ['==', ['get', 'class'], 'residential'], paint: { 'fill-color': '#111827', 'fill-opacity': 0.7 },
    },
    {
      id: 'green', type: 'fill', source: BASEMAP_SOURCE, 'source-layer': 'landcover',
      filter: ['match', ['get', 'class'], ['wood', 'grass'], true, false], paint: { 'fill-color': '#0D1B14' },
    },
    {
      id: 'park', type: 'fill', source: BASEMAP_SOURCE, 'source-layer': 'park',
      paint: { 'fill-color': '#0D1B14' },
    },
    {
      id: 'water', type: 'fill', source: BASEMAP_SOURCE, 'source-layer': 'water',
      paint: { 'fill-color': '#0B1A2B' },
    },
    {
      id: 'waterway', type: 'line', source: BASEMAP_SOURCE, 'source-layer': 'waterway',
      paint: { 'line-color': '#0B1A2B', 'line-width': width(10, 0.5, 16, 4) },
    },
    {
      id: 'building', type: 'fill', source: BASEMAP_SOURCE, 'source-layer': 'building', minzoom: 14,
      paint: { 'fill-color': '#151B26' },
    },
    {
      id: 'rail', type: 'line', source: BASEMAP_SOURCE, 'source-layer': 'transportation',
      filter: ['match', ['get', 'class'], ['rail', 'transit'], true, false],
      paint: { 'line-color': '#1F2937', 'line-width': 1, 'line-dasharray': [4, 3] },
    },
    {
      id: 'road-path', type: 'line', source: BASEMAP_SOURCE, 'source-layer': 'transportation', minzoom: 14,
      filter: ['==', ['get', 'class'], 'path'],
      paint: { 'line-color': '#1B2230', 'line-width': 1, 'line-dasharray': [2, 2] },
    },
    {
      id: 'road-minor', type: 'line', source: BASEMAP_SOURCE, 'source-layer': 'transportation', minzoom: 12,
      filter: ['match', ['get', 'class'], ['minor', 'service', 'track'], true, false],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#1C2432', 'line-width': width(12, 0.5, 15, 3, 18, 16) },
    },
    {
      id: 'road-major', type: 'line', source: BASEMAP_SOURCE, 'source-layer': 'transportation',
      filter: MAJOR,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#263142', 'line-width': width(9, 0.5, 12, 1.8, 15, 6, 18, 22) },
    },
    {
      id: 'road-highway', type: 'line', source: BASEMAP_SOURCE, 'source-layer': 'transportation',
      filter: HIGHWAY,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#374151', 'line-width': width(8, 0.8, 12, 2.8, 15, 8, 18, 26) },
    },
    {
      id: FIRST_LABEL_LAYER, type: 'symbol', source: BASEMAP_SOURCE, 'source-layer': 'transportation_name', minzoom: 13,
      layout: {
        'symbol-placement': 'line', 'text-field': LABEL_NAME,
        'text-font': ['Noto Sans Regular'], 'text-size': ['interpolate', ['linear'], ['zoom'], 13, 10, 17, 13],
      },
      paint: { 'text-color': '#6B7280', 'text-halo-color': BG, 'text-halo-width': 1.2 },
    },
    {
      id: 'water-label', type: 'symbol', source: BASEMAP_SOURCE, 'source-layer': 'water_name',
      layout: { 'text-field': LABEL_NAME, 'text-font': ['Noto Sans Regular'], 'text-size': 11 },
      paint: { 'text-color': '#3B5270', 'text-halo-color': BG, 'text-halo-width': 1 },
    },
    {
      id: 'place-local', type: 'symbol', source: BASEMAP_SOURCE, 'source-layer': 'place', minzoom: 12.5,
      filter: ['match', ['get', 'class'], ['neighbourhood', 'quarter', 'hamlet'], true, false],
      layout: { 'text-field': LABEL_NAME, 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-max-width': 7 },
      paint: { 'text-color': '#6B7280', 'text-halo-color': BG, 'text-halo-width': 1.2 },
    },
    {
      id: 'place-area', type: 'symbol', source: BASEMAP_SOURCE, 'source-layer': 'place',
      filter: ['match', ['get', 'class'], ['suburb', 'village', 'town'], true, false],
      layout: { 'text-field': LABEL_NAME, 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'text-max-width': 7 },
      paint: { 'text-color': '#8B95A5', 'text-halo-color': BG, 'text-halo-width': 1.4 },
    },
    {
      id: 'place-city', type: 'symbol', source: BASEMAP_SOURCE, 'source-layer': 'place', maxzoom: 14,
      filter: ['==', ['get', 'class'], 'city'],
      layout: { 'text-field': LABEL_NAME, 'text-font': ['Noto Sans Regular'], 'text-size': 16 },
      paint: { 'text-color': '#B6BECB', 'text-halo-color': BG, 'text-halo-width': 1.6 },
    },
  ],
};
