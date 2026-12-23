/**
 * SafePune — Users Service
 * =========================
 * Current-user operations: profile (GET/PATCH /users/me) and emergency
 * contacts (/users/me/contacts).
 *
 * Contacts:
 *   - At most MAX_CONTACTS per user (409 CONTACT_LIMIT_REACHED).
 *   - priority_order is server-managed, 1–5, unique per user in practice;
 *     priority 1 = the primary contact (at most one, enforced by the
 *     uq_ec_one_primary index from migration 011).
 *   - The first contact becomes primary; deleting the primary promotes the
 *     next one, so SOS always has someone to notify first.
 *   - Writes lock the user row (SELECT … FOR UPDATE) so the count check and
 *     the priority allocation can't race.
 */

import { ApiError } from '@/lib/errors';
import { UserModel } from '@/models/user.model';
import { contactsRepository } from '@/repositories/contacts.repository';
import { ProfilePatch, isEmailTaken, userRepository } from '@/repositories/user.repository';
import { AuthContext, InvalidOtpError, authService } from '@/services/auth.service';
import { db } from '@/lib/db';
import type { CreateContactBody, UpdateContactBody, UpdateUserBody } from '@/schemas/user.schema';
import { EmergencyContact, User } from '@/types/user.types';

export const MAX_CONTACTS = 5;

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

const contactNotFound = () => new ApiError(404, 'CONTACT_NOT_FOUND', 'Emergency contact not found');

/** Postgres unique_violation → the same 409 the pre-check gives (race safety net). */
function isUniqueViolation(err: unknown, constraint: string): boolean {
  const e = err as { code?: string; constraint?: string };
  return e?.code === '23505' && e.constraint === constraint;
}

// ── Profile ──────────────────────────────────────────────────────────────────

async function getMe(userId: string): Promise<User> {
  const user = await userRepository.findById(userId);
  if (!user) throw new UserNotFoundError();
  if (!user.isActive) throw new UserSuspendedError();
  return user;
}

/**
 * PATCH /users/me. Adding or changing the email needs the OTP that
 * POST /auth/request-email-otp sent to that address (checked and consumed
 * here, with the same attempt limit as email login), so only verified
 * addresses are ever stored. An address already verified on another
 * account is refused (409 EMAIL_IN_USE): accounts are never merged. The
 * email can't be removed when it is the account's only way to log in.
 */
async function updateMe(userId: string, body: UpdateUserBody, context: AuthContext = {}): Promise<User> {
  const me = await getMe(userId);

  const patch: ProfilePatch = {
    fullName:          body.full_name,
    preferredLanguage: body.preferred_language,
  };
  if (body.email === null) {
    if (!me.phone) {
      throw new ApiError(409, 'LOGIN_METHOD_REQUIRED', 'This email is how you sign in, so it cannot be removed');
    }
    patch.verifiedEmail = null;
  } else if (body.email !== undefined && body.email !== me.email) {
    // The schema requires email_otp whenever email is a string. A wrong code
    // is 400 here, not login's 401: a 401 on a session endpoint means
    // "session expired" to the web client (refresh + replay, then log out).
    try {
      await authService.consumeEmailOtp(body.email, body.email_otp ?? '', context);
    } catch (err) {
      if (err instanceof InvalidOtpError) throw new ApiError(400, 'INVALID_OTP', err.message);
      throw err;
    }
    patch.verifiedEmail = { email: body.email, emailHash: UserModel.hashEmail(body.email) };
  }

  try {
    const updated = await userRepository.updateProfile(userId, patch);
    if (!updated) throw new UserNotFoundError();
    return updated;
  } catch (err) {
    if (isEmailTaken(err)) {
      throw new ApiError(409, 'EMAIL_IN_USE', 'This email address is already used by another SafePune account');
    }
    throw err;
  }
}

// ── Contacts ─────────────────────────────────────────────────────────────────

/** Lowest priority in 2..5 not used by `contacts`, or null when all are taken. */
function freeSecondarySlot(contacts: EmergencyContact[]): number | null {
  const used = new Set(contacts.map((c) => c.priorityOrder));
  for (let p = 2; p <= MAX_CONTACTS; p++) if (!used.has(p)) return p;
  return null;
}

function assertPhoneAllowed(phone: string, owner: User, others: EmergencyContact[]): void {
  if (phone === owner.phone) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Request validation failed', {
      contact_phone: 'You cannot add your own number as an emergency contact',
    });
  }
  if (others.some((c) => c.contactPhone === phone)) {
    throw new ApiError(409, 'DUPLICATE_CONTACT', 'This number is already one of your emergency contacts');
  }
}

async function listContacts(userId: string): Promise<EmergencyContact[]> {
  await getMe(userId);
  return contactsRepository.listByUser(userId);
}

async function addContact(userId: string, body: CreateContactBody): Promise<EmergencyContact> {
  const owner = await getMe(userId);

  try {
    return await db.transaction(async (client) => {
      if (!(await contactsRepository.lockOwner(client, userId))) throw new UserNotFoundError();
      const existing = await contactsRepository.listByUserTx(client, userId);

      if (existing.length >= MAX_CONTACTS) {
        throw new ApiError(409, 'CONTACT_LIMIT_REACHED', `You can have at most ${MAX_CONTACTS} emergency contacts`);
      }
      assertPhoneAllowed(body.contact_phone, owner, existing);

      const currentPrimary = existing.find((c) => c.priorityOrder === 1);
      const secondary      = freeSecondarySlot(existing);
      const makePrimary    = body.is_primary || !currentPrimary || secondary === null;

      if (makePrimary && currentPrimary) {
        // existing.length ≤ 4 with one at priority 1 → a 2..5 slot is free.
        await contactsRepository.setPriority(client, userId, currentPrimary.id, secondary as number);
      }

      return contactsRepository.insert(client, userId, {
        contactName:   body.contact_name,
        contactPhone:  body.contact_phone,
        relationship:  body.relationship ?? null,
        notifyOnSos:   body.notify_on_sos,
        priorityOrder: makePrimary ? 1 : (secondary as number),
      });
    });
  } catch (err) {
    if (isUniqueViolation(err, 'ec_unique_phone_per_user')) {
      throw new ApiError(409, 'DUPLICATE_CONTACT', 'This number is already one of your emergency contacts');
    }
    throw err;
  }
}

async function updateContact(userId: string, contactId: string, body: UpdateContactBody): Promise<EmergencyContact> {
  const owner = await getMe(userId);

  try {
    return await db.transaction(async (client) => {
      if (!(await contactsRepository.lockOwner(client, userId))) throw new UserNotFoundError();
      const existing = await contactsRepository.listByUserTx(client, userId);
      const target   = existing.find((c) => c.id === contactId);
      if (!target) throw contactNotFound();

      if (body.contact_phone !== undefined && body.contact_phone !== target.contactPhone) {
        assertPhoneAllowed(body.contact_phone, owner, existing.filter((c) => c.id !== contactId));
      }

      const isPrimary = target.priorityOrder === 1;
      if (body.is_primary === true && !isPrimary) {
        // Swap: the old primary takes the target's slot, the target takes 1.
        const oldPrimary = existing.find((c) => c.priorityOrder === 1);
        if (oldPrimary) await contactsRepository.setPriority(client, userId, oldPrimary.id, target.priorityOrder);
        await contactsRepository.setPriority(client, userId, target.id, 1);
      } else if (body.is_primary === false && isPrimary) {
        const slot = freeSecondarySlot(existing);
        if (slot === null) {
          throw new ApiError(409, 'PRIMARY_REQUIRED', 'Make another contact primary instead (all priority slots are in use)');
        }
        await contactsRepository.setPriority(client, userId, target.id, slot);
      }

      const updated = await contactsRepository.updateFields(client, userId, contactId, {
        contactName:  body.contact_name,
        contactPhone: body.contact_phone,
        relationship: body.relationship,
        notifyOnSos:  body.notify_on_sos,
      });
      if (!updated) throw contactNotFound();
      return updated;
    });
  } catch (err) {
    if (isUniqueViolation(err, 'ec_unique_phone_per_user')) {
      throw new ApiError(409, 'DUPLICATE_CONTACT', 'This number is already one of your emergency contacts');
    }
    throw err;
  }
}

async function removeContact(userId: string, contactId: string): Promise<void> {
  await getMe(userId);

  await db.transaction(async (client) => {
    if (!(await contactsRepository.lockOwner(client, userId))) throw new UserNotFoundError();
    const existing = await contactsRepository.listByUserTx(client, userId);
    const target   = existing.find((c) => c.id === contactId);
    if (!target) throw contactNotFound();

    await contactsRepository.remove(client, userId, contactId);

    // Deleting the primary promotes the next contact in priority order.
    if (target.priorityOrder === 1) {
      const next = existing.find((c) => c.id !== contactId);
      if (next) await contactsRepository.setPriority(client, userId, next.id, 1);
    }
  });
}

export const usersService = {
  getMe,
  updateMe,
  listContacts,
  addContact,
  updateContact,
  removeContact,
} as const;
