/**
 * SafePune — Reports Routes   (mounted at /api/v1/reports)
 * Wiring only: middleware → controller.
 *
 * The per-user quota on POST (5/hour, Redis) lives in reports.service so it
 * counts only valid submissions; the IP limiters here are coarse abuse guards.
 */

import express from 'express';

import { authenticate, requireRole } from '@/middleware/auth.middleware';
import { ipRateLimit } from '@/lib/rate-limit';
import { UserRole } from '@/types/user.types';
import { createReport, getRecentReports, listReports } from '@/controllers/reports.controller';

const router = express.Router();

const recentLimiter = ipRateLimit({ windowMs: 60_000, max: 60, message: 'Too many requests. Please slow down.' });
const createLimiter = ipRateLimit({ windowMs: 60_000, max: 20, message: 'Too many report submissions from this network.' });

router.get('/recent', recentLimiter, getRecentReports);
// city_admin and above in the role hierarchy = city_admin, moderator, super_admin.
router.get('/', authenticate, requireRole(UserRole.CityAdmin), listReports);
router.post('/', createLimiter, authenticate, createReport);

export default router;
