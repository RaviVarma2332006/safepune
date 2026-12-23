/**
 * SafePune — Routes routes   (mounted at /api/v1/routes)
 * Wiring only. Public reads (D4); per-IP limit because each request fans
 * out to the routing provider and up to ~120 score lookups.
 */

import express from 'express';

import { ipRateLimit } from '@/lib/rate-limit';
import { listRouteModes, suggestRoutes } from '@/controllers/routes.controller';

const router = express.Router();

const suggestLimiter = ipRateLimit({ windowMs: 60_000, max: 20, message: 'Too many route requests. Please wait a minute.' });

router.get('/modes', listRouteModes);
router.post('/suggest', suggestLimiter, suggestRoutes);

export default router;
