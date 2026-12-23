/**
 * SafePune — Emergency Contacts Repository
 * =========================================
 * All SQL for `emergency_contacts` (migration 002, primary index in 011).
 * Functions that take a `client` run inside the caller's transaction
 * (db.transaction); the rest use the pool.
 *
 * Every query is scoped by user_id, so a contact id belonging to another
 * user behaves exactly like a missing one.
 */

import type { PoolClient } from 'pg';

import { db } from '@/lib/db';
import { UserModel } from '@/models/user.model';
import { ContactRelationship, EmergencyContact, EmergencyContactRow } from '@/types/user.types';

const COLUMNS = `id, user_id, contact_name, contact_phone, relationship, notify_on_sos,
                 notify_on_checkin_miss, contact_user_id, priority_order, created_at`;

export interface ContactInsert {
  contactName:   string;
  contactPhone:  string;
  relationship:  ContactRelationship | null;
  notifyOnSos:   boolean;
  priorityOrder: number;
}

export interface ContactFieldsPatch {
  contactName?:  string;
  contactPhone?: string;
  relationship?: ContactRelationship | null;
  notifyOnSos?:  boolean;
}

/** The user's contacts, primary first. */
async function listByUser(userId: string): Promise<EmergencyContact[]> {
  const result = await db.query<EmergencyContactRow>(
    `SELECT ${COLUMNS} FROM emergency_contacts
      WHERE user_id = $1
      ORDER BY priority_order ASC, created_at ASC`,
    [userId],
  );
  return UserModel.fromContactRows(result.rows);
}

/**
 * Lock the owning user row so concurrent contact writes for the same user
 * serialise (count check + priority allocation can't race).
 * Returns false when the user doesn't exist.
 */
async function lockOwner(client: PoolClient, userId: string): Promise<boolean> {
  const result = await client.query(
    `SELECT id FROM users WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
    [userId],
  );
  return (result.rowCount ?? 0) > 0;
}

/** Same as listByUser, inside a transaction (after lockOwner). */
async function listByUserTx(client: PoolClient, userId: string): Promise<EmergencyContact[]> {
  const result = await client.query<EmergencyContactRow>(
    `SELECT ${COLUMNS} FROM emergency_contacts
      WHERE user_id = $1
      ORDER BY priority_order ASC, created_at ASC`,
    [userId],
  );
  return UserModel.fromContactRows(result.rows);
}

async function insert(client: PoolClient, userId: string, c: ContactInsert): Promise<EmergencyContact> {
  const result = await client.query<EmergencyContactRow>(
    `INSERT INTO emergency_contacts
            (user_id, contact_name, contact_phone, relationship, notify_on_sos, priority_order)
     VALUES ($1, $2, $3, $4, $5, $6)
  RETURNING ${COLUMNS}`,
    [userId, c.contactName, c.contactPhone, c.relationship, c.notifyOnSos, c.priorityOrder],
  );
  return UserModel.fromContactRow(result.rows[0]);
}

async function setPriority(client: PoolClient, userId: string, id: string, priority: number): Promise<void> {
  await client.query(
    `UPDATE emergency_contacts SET priority_order = $3 WHERE id = $1 AND user_id = $2`,
    [id, userId, priority],
  );
}

/**
 * Update the given fields. Column names come from the fixed list below;
 * values are bound parameters. Returns null when the contact isn't the user's.
 */
async function updateFields(
  client: PoolClient,
  userId: string,
  id: string,
  patch: ContactFieldsPatch,
): Promise<EmergencyContact | null> {
  const columns: Array<[keyof ContactFieldsPatch, string]> = [
    ['contactName',  'contact_name'],
    ['contactPhone', 'contact_phone'],
    ['relationship', 'relationship'],
    ['notifyOnSos',  'notify_on_sos'],
  ];
  const sets: string[] = [];
  const values: unknown[] = [id, userId];
  for (const [key, column] of columns) {
    if (patch[key] !== undefined) {
      values.push(patch[key]);
      sets.push(`${column} = $${values.length}`);
    }
  }

  const result = sets.length > 0
    ? await client.query<EmergencyContactRow>(
        `UPDATE emergency_contacts SET ${sets.join(', ')}
          WHERE id = $1 AND user_id = $2
      RETURNING ${COLUMNS}`,
        values,
      )
    : await client.query<EmergencyContactRow>(
        `SELECT ${COLUMNS} FROM emergency_contacts WHERE id = $1 AND user_id = $2`,
        values,
      );
  return result.rows.length > 0 ? UserModel.fromContactRow(result.rows[0]) : null;
}

/** Delete one of the user's contacts. Returns false when it isn't theirs / doesn't exist. */
async function remove(client: PoolClient, userId: string, id: string): Promise<boolean> {
  const result = await client.query(
    `DELETE FROM emergency_contacts WHERE id = $1 AND user_id = $2`,
    [id, userId],
  );
  return (result.rowCount ?? 0) > 0;
}

export const contactsRepository = {
  listByUser,
  lockOwner,
  listByUserTx,
  insert,
  setPriority,
  updateFields,
  remove,
} as const;
