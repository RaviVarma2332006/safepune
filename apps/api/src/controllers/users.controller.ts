/**
 * SafePune — Users Controller
 * ============================
 * All routes require `authenticate` (Bearer header or access_token cookie).
 *
 *   GET    /api/v1/users/me                → { user }
 *   PATCH  /api/v1/users/me                → { user }          (full_name, preferred_language, email)
 *   GET    /api/v1/users/me/contacts       → { contacts, total, max }
 *   POST   /api/v1/users/me/contacts       → 201 { contact }
 *   PATCH  /api/v1/users/me/contacts/:id   → { contact }
 *   DELETE /api/v1/users/me/contacts/:id   → { deleted: true, id }
 *
 * Wire shapes are snake_case (UserModel.toWireProfile / toWireContact).
 */

import { Request, Response } from 'express';

import { ApiError } from '@/lib/errors';
import { parseOrThrow } from '@/lib/validate';
import { UserModel } from '@/models/user.model';
import {
  CreateContactSchema,
  IdParamSchema,
  UpdateContactSchema,
  UpdateUserSchema,
} from '@/schemas/user.schema';
import { MAX_CONTACTS, usersService } from '@/services/users.service';

/** `authenticate` guarantees req.user; fail closed if a route is mis-wired. */
function userId(req: Request): string {
  if (!req.user) throw new ApiError(401, 'UNAUTHORIZED', 'Authentication required');
  return req.user.sub;
}

export async function getMe(req: Request, res: Response): Promise<void> {
  const user = await usersService.getMe(userId(req));
  res.status(200).json({ success: true, data: { user: UserModel.toWireProfile(user) } });
}

export async function updateMe(req: Request, res: Response): Promise<void> {
  const body = parseOrThrow(UpdateUserSchema, req.body ?? {}, '(body)');
  const user = await usersService.updateMe(userId(req), body, { ip: req.ip });
  res.status(200).json({ success: true, data: { user: UserModel.toWireProfile(user) } });
}

export async function listContacts(req: Request, res: Response): Promise<void> {
  const contacts = await usersService.listContacts(userId(req));
  res.status(200).json({
    success: true,
    data: { contacts: contacts.map(UserModel.toWireContact), total: contacts.length, max: MAX_CONTACTS },
  });
}

export async function addContact(req: Request, res: Response): Promise<void> {
  const body = parseOrThrow(CreateContactSchema, req.body ?? {}, '(body)');
  const contact = await usersService.addContact(userId(req), body);
  res.status(201).json({ success: true, data: { contact: UserModel.toWireContact(contact) } });
}

export async function updateContact(req: Request, res: Response): Promise<void> {
  const { id } = parseOrThrow(IdParamSchema, req.params);
  const body = parseOrThrow(UpdateContactSchema, req.body ?? {}, '(body)');
  const contact = await usersService.updateContact(userId(req), id, body);
  res.status(200).json({ success: true, data: { contact: UserModel.toWireContact(contact) } });
}

export async function deleteContact(req: Request, res: Response): Promise<void> {
  const { id } = parseOrThrow(IdParamSchema, req.params);
  await usersService.removeContact(userId(req), id);
  res.status(200).json({ success: true, data: { deleted: true, id } });
}
