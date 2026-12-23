/**
 * SafePune — Users Service
 * =========================
 * Current-user operations. Thin today (GET /users/me only); profile updates
 * and emergency contacts land here later.
 */

import { userRepository } from '@/repositories/user.repository';
import { User } from '@/types/user.types';

/** The authenticated user's account no longer exists (or was soft-deleted). */
export class UserNotFoundError extends Error {
  public readonly status = 404;
  public readonly code   = 'USER_NOT_FOUND';

  constructor() {
    super('User account not found');
    this.name = 'UserNotFoundError';
  }
}

/** Suspended accounts keep a valid access token until it expires — refuse them here. */
export class UserSuspendedError extends Error {
  public readonly status = 403;
  public readonly code   = 'ACCOUNT_SUSPENDED';

  constructor() {
    super('This account has been suspended');
    this.name = 'UserSuspendedError';
  }
}

async function getMe(userId: string): Promise<User> {
  const user = await userRepository.findById(userId);
  if (!user) throw new UserNotFoundError();
  if (!user.isActive) throw new UserSuspendedError();
  return user;
}

export const usersService = { getMe } as const;
