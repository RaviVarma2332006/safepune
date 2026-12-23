/**
 * SafePune — User Repository
 * ===========================
 * All SQL for the `users` table (migration 002_create_users.sql).
 * Services call these functions; they never write SQL for users themselves.
 *
 * Rules:
 *   - Parameterised queries only ($1, $2, …) — no string-built values.
 *   - Rows are mapped to the camelCase `User` domain type via UserModel.fromRow,
 *     which also drops password_hash.
 *   - Soft-deleted users (deleted_at IS NOT NULL) are invisible to every lookup.
 */

import { db } from '@/lib/db';
import { UserModel } from '@/models/user.model';
import { CreateUserInput, User, UserRow } from '@/types/user.types';

/** Return the first row as a User, or null when there is none. */
function firstOrNull(rows: UserRow[]): User | null {
  return rows.length > 0 ? UserModel.fromRow(rows[0]) : null;
}

/** Find an active-or-suspended (not soft-deleted) user by E.164 phone. */
async function findByPhone(phone: string): Promise<User | null> {
  const result = await db.query<UserRow>(
    `SELECT * FROM users WHERE phone = $1 AND deleted_at IS NULL LIMIT 1`,
    [phone],
  );
  return firstOrNull(result.rows);
}

/** Find a (not soft-deleted) user by UUID. */
async function findById(id: string): Promise<User | null> {
  const result = await db.query<UserRow>(
    `SELECT * FROM users WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
    [id],
  );
  return firstOrNull(result.rows);
}

/** Find a (not soft-deleted) user by the SHA-256 hash of their email. */
async function findByEmailHash(emailHash: string): Promise<User | null> {
  const result = await db.query<UserRow>(
    `SELECT * FROM users WHERE email_hash = $1 AND deleted_at IS NULL LIMIT 1`,
    [emailHash],
  );
  return firstOrNull(result.rows);
}

/**
 * Insert a new user with role `user`.
 * Column names come from UserModel.buildInsertValues' fixed list (never from
 * input); every value is a bound parameter.
 */
async function create(input: CreateUserInput): Promise<User> {
  const { columns, placeholders, values } = UserModel.buildInsertValues(input);
  const result = await db.query<UserRow>(
    `INSERT INTO users (${columns.join(', ')}) VALUES (${placeholders}) RETURNING *`,
    values,
  );
  return UserModel.fromRow(result.rows[0]);
}

/**
 * Called on every successful OTP / Google login: marks the phone verified
 * and bumps last_active_at. Returns the fresh row.
 */
async function recordLogin(userId: string): Promise<User> {
  const result = await db.query<UserRow>(
    `UPDATE users
        SET is_verified = TRUE,
            last_active_at = NOW()
      WHERE id = $1 AND deleted_at IS NULL
  RETURNING *`,
    [userId],
  );
  if (result.rows.length === 0) {
    throw new Error(`recordLogin: user ${userId} not found`);
  }
  return UserModel.fromRow(result.rows[0]);
}

export const userRepository = {
  findByPhone,
  findById,
  findByEmailHash,
  create,
  recordLogin,
} as const;
