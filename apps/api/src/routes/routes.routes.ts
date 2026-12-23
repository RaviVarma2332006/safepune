/**
 * SafePune — Routes routes   (mounted at /api/v1/routes)
 * Wiring only. Public reads (D4); per-IP limit because each request fans
 * out to the routing provider and up to ~120 score lookups.
 */

import express from 'express';

import { ipRateLimit } from '@/lib/rate-limit';
import { getQueueStatus, listRouteModes, suggestRoutes } from '@/controllers/routes.controller';

const router = express.Router();

const suggestLimiter = ipRateLimit({ windowMs: 60_000, max: 20, message: 'Too many route requests. Please wait a minute.' });
// The planner page polls about every 1.5 s while a request waits.
const queueLimiter = ipRateLimit({ windowMs: 60_000, max: 120, message: 'Too many queue checks. Please wait a minute.' });

router.get('/modes', listRouteModes);
router.post('/suggest', suggestLimiter, suggestRoutes);
router.get('/queue/:ticket', queueLimiter, getQueueStatus);

export default router;
