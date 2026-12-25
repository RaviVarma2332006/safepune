/**
 * SafePune — Maps controller (public reads, D4)
 *   GET /api/v1/maps/emergency-services?lat&lng[&radius_m&type&limit] | north&south&east&west[&type&limit]
 *   GET /api/v1/maps/heatmap[?type&months&north&south&east&west]
 *   GET /api/v1/maps/alternatives?lat&lng | location_id [&radius_km&min_score&limit&hour]
 *   GET /api/v1/maps/search?q[&limit&lat&lng]       (server-side search, replaces Google Places)
 *   GET /api/v1/maps/reverse?lat&lng                (reverse geocoding, replaces Google Geocoder)
 */

import type { Request, Response } from 'express';

import { parseOrThrow } from '@/lib/validate';
import {
  AlternativesQuerySchema,
  EmergencyQuerySchema,
  HeatmapQuerySchema,
  ReverseQuerySchema,
  SearchQuerySchema,
} from '@/schemas/maps.schema';
import { mapsService } from '@/services/maps.service';
import { placesService } from '@/services/places.service';

export async function getEmergencyServices(req: Request, res: Response): Promise<void> {
  const q = parseOrThrow(EmergencyQuerySchema, req.query);
  if (q.mode === 'viewport') {
    const result = await mapsService.emergencyServicesInViewport(q.bounds, q.type, q.limit);
    res.setHeader('X-Cache', result.cache);
    res.status(200).json({ success: true, data: result.data });
    return;
  }
  const data = await mapsService.emergencyServices(q.lat, q.lng, q.radius_m, q.type, q.limit);
  res.status(200).json({ success: true, data });
}

export async function getHeatmap(req: Request, res: Response): Promise<void> {
  const q = parseOrThrow(HeatmapQuerySchema, req.query);
  const bounds = q.north !== undefined && q.south !== undefined && q.east !== undefined && q.west !== undefined
    ? { north: q.north, south: q.south, east: q.east, west: q.west }
    : null;
  const result = await mapsService.heatmap(q.type, q.months, bounds);
  res.setHeader('X-Cache', result.cache);
  res.status(200).json({ success: true, data: result.data });
}

export async function getAlternatives(req: Request, res: Response): Promise<void> {
  const q = parseOrThrow(AlternativesQuerySchema, req.query);
  const ref = q.location_id !== undefined
    ? { location_id: q.location_id }
    // The schema guarantees lat and lng are both present when location_id is absent.
    : { lat: q.lat as number, lng: q.lng as number };
  const data = await mapsService.alternatives(ref, q.radius_km, q.min_score, q.limit, q.hour);
  res.status(200).json({ success: true, data });
}

export async function searchPlaces(req: Request, res: Response): Promise<void> {
  const q = parseOrThrow(SearchQuerySchema, req.query);
  const bias = q.lat !== undefined && q.lng !== undefined ? { lat: q.lat, lng: q.lng } : undefined;
  const result = await placesService.search(q.q, q.limit, bias);
  res.setHeader('X-Cache', result.cache);
  res.status(200).json({ success: true, data: result.data });
}

export async function reverseGeocode(req: Request, res: Response): Promise<void> {
  const q = parseOrThrow(ReverseQuerySchema, req.query);
  const result = await placesService.reverse(q.lat, q.lng);
  res.setHeader('X-Cache', result.cache);
  res.status(200).json({ success: true, data: result.data });
}
