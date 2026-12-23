/**
 * SafePune — SOS Routes   (mounted at /api/v1/sos)
 * Wiring only: middleware → controller. Every route requires authentication.
 *
 * Rate limits: POST /sos is limited per IP here (a real user triggers rarely;
 * the one-open-alert rule returns 409 for repeats anyway). Pings get a
 * generous per-IP guard here and the real limit, 1 per second per alert, in
 * sos.service (Redis, shared with the socket sos:ping path).
 */

import express from 'express';

import { authenticate, requireRole } from '@/middleware/auth.middleware';
import { ipRateLimit } from '@/lib/rate-limit';
import { UserRole } from '@/types/user.types';
import {
  cancelSos,
  getMyActiveSos,
  getSos,
  listActiveSos,
  pingSos,
  resolveSos,
  triggerSos,
} from '@/controllers/sos.controller';

const router = express.Router();

const triggerLimiter = ipRateLimit({ windowMs: 60_000, max: 10, message: 'Too many SOS requests from this network. If you are in danger, call 112.' });
const pingLimiter    = ipRateLimit({ windowMs: 60_000, max: 240, message: 'Too many location pings.' });
const writeLimiter   = ipRateLimit({ windowMs: 60_000, max: 30, message: 'Too many requests. Please slow down.' });

router.use(authenticate);

router.post('/', triggerLimiter, triggerSos);
// Static paths before /:id.
router.get('/me/active', getMyActiveSos);
// city_admin and above in the role hierarchy = city_admin, moderator, super_admin.
router.get('/active', requireRole(UserRole.CityAdmin), listActiveSos);
router.get('/:id', getSos);
router.post('/:id/ping', pingLimiter, pingSos);
router.post('/:id/resolve', writeLimiter, resolveSos);
router.post('/:id/cancel', writeLimiter, cancelSos);

export default router;
