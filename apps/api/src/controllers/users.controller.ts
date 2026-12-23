/**
 * SafePune — Users Controller
 * ============================
 * GET /api/v1/users/me — the authenticated user's profile.
 * Requires `authenticate` (Bearer header or access_token cookie).
 */

import { Request, Response } from 'express';

import { UserModel } from '@/models/user.model';
import { usersService } from '@/services/users.service';

export async function getMe(req: Request, res: Response): Promise<void> {
  // `authenticate` guarantees req.user; guard anyway so a mis-wired route fails closed.
  if (!req.user) {
    res.status(401).json({
      success: false,
      error: {
        code:          'UNAUTHORIZED',
        message:       'Authentication required',
        correlationId: req.correlationId,
      },
    });
    return;
  }

  const user = await usersService.getMe(req.user.sub);

  res.status(200).json({
    success: true,
    data:    { user: UserModel.toProfile(user) },
  });
}
