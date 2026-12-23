/**
 * SafePune — Users Routes   (mounted at /api/v1/users)
 * Wiring only: middleware → controller.
 */

import express from 'express';

import { authenticate } from '@/middleware/auth.middleware';
import { getMe } from '@/controllers/users.controller';

const router = express.Router();

router.get('/me', authenticate, getMe);

export default router;
