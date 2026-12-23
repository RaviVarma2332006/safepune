/**
 * SafePune — Scores controller (public, D4)
 *   GET /api/v1/scores?lat&lng[&hour] | ?location_id[&hour]
 *   GET /api/v1/scores/viewport?north&south&east&west[&hour]
 * X-Cache: HIT | MISS tells whether the score came from Redis.
 */

import type { Request, Response } from 'express';

import { parseOrThrow } from '@/lib/validate';
import { ScoreQuerySchema, ViewportQuerySchema } from '@/schemas/maps.schema';
import { scoresService } from '@/services/scores.service';

export async function getScore(req: Request, res: Response): Promise<void> {
  const q = parseOrThrow(ScoreQuerySchema, req.query);
  const result = q.location_id !== undefined
    ? await scoresService.scoreLocation(q.location_id, q.hour)
    // The schema guarantees lat and lng are both present when location_id is absent.
    : await scoresService.scorePoint(q.lat as number, q.lng as number, q.hour);

  res.setHeader('X-Cache', result.cache);
  res.status(200).json({ success: true, data: result.data });
}

export async function getViewportScores(req: Request, res: Response): Promise<void> {
  const q = parseOrThrow(ViewportQuerySchema, req.query);
  const data = await scoresService.scoreViewport(
    { north: q.north, south: q.south, east: q.east, west: q.west }, q.hour,
  );
  res.status(200).json({ success: true, data });
}
