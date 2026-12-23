/**
 * SafePune — Users Routes   (mounted at /api/v1/users)
 * Wiring only: middleware → controller. Everything here requires a session.
 */

import express from 'express';

import { authenticate } from '@/middleware/auth.middleware';
import {
  addContact,
  deleteContact,
  getMe,
  listContacts,
  updateContact,
  updateMe,
} from '@/controllers/users.controller';

const router = express.Router();

router.use(authenticate);

router.get('/me',                 getMe);
router.patch('/me',               updateMe);
router.get('/me/contacts',        listContacts);
router.post('/me/contacts',       addContact);
router.patch('/me/contacts/:id',  updateContact);
router.delete('/me/contacts/:id', deleteContact);

export default router;
