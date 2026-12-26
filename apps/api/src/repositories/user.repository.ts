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
import { FIRST_DEMO_PHONE, SEED_USER_ID_PREFIX } from '@/lib/demo-login';
import { UserModel } from '@/models/user.model';
import { CreateUserInput, PreferredLanguage, User, UserRow } from '@/types/user.types';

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

/**
 * Find a (not soft-deleted) user by the SHA-256 hash of their email.
 * An account whose address is verified wins over an older hash-only one.
 */
async function findByEmailHash(emailHash: string): Promise<User | null> {
  const result = await db.query<UserRow>(
    `SELECT * FROM users WHERE email_hash = $1 AND deleted_at IS NULL
      ORDER BY (email_verified_at IS NULL), created_at LIMIT 1`,
    [emailHash],
  );
  return firstOrNull(result.rows);
}

/**
 * Find a (not soft-deleted) user by verified email, case-insensitively
 * (uses idx_users_email_active on lower(email)).
 */
async function findByEmail(email: string): Promise<User | null> {
  const result = await db.query<UserRow>(
    `SELECT * FROM users
      WHERE LOWER(email) = LOWER($1) AND email_verified_at IS NOT NULL AND deleted_at IS NULL
      LIMIT 1`,
    [email],
  );
  return firstOrNull(result.rows);
}

/** Postgres unique_violation on the one-account-per-email index. */
export function isEmailTaken(err: unknown): boolean {
  const e = err as { code?: string; constraint?: string };
  return e?.code === '23505' && e.constraint === 'idx_users_email_active';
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
 * Called on every successful OTP / Google login: marks the account verified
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

/**
 * Columns PATCH /users/me may change. `verifiedEmail` sets email, email_hash
 * and email_verified_at = NOW() together (the caller has checked an OTP);
 * null clears all three.
 */
export interface ProfilePatch {
  fullName?:          string;
  preferredLanguage?: PreferredLanguage;
  verifiedEmail?:     { email: string; emailHash: string } | null;
}

/**
 * Update the user's own profile fields. Column names come from the fixed
 * list below (never from input); every value is a bound parameter.
 * Returns null when the user doesn't exist (or is soft-deleted).
 */
async function updateProfile(id: string, patch: ProfilePatch): Promise<User | null> {
  const columns: Array<['fullName' | 'preferredLanguage', string]> = [
    ['fullName',          'full_name'],
    ['preferredLanguage', 'preferred_language'],
  ];
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [key, column] of columns) {
    if (patch[key] !== undefined) {
      values.push(patch[key]);
      sets.push(`${column} = $${values.length}`);
    }
  }
  if (patch.verifiedEmail === null) {
    sets.push('email = NULL', 'email_hash = NULL', 'email_verified_at = NULL');
  } else if (patch.verifiedEmail !== undefined) {
    values.push(patch.verifiedEmail.email);
    sets.push(`email = $${values.length}`);
    values.push(patch.verifiedEmail.emailHash);
    sets.push(`email_hash = $${values.length}`, 'email_verified_at = NOW()');
  }
  if (sets.length === 0) return findById(id);

  values.push(id);
  const result = await db.query<UserRow>(
    `UPDATE users SET ${sets.join(', ')}
      WHERE id = $${values.length} AND deleted_at IS NULL
  RETURNING *`,
    values,
  );
  return firstOrNull(result.rows);
}

/**
 * The numbers that may use the demo login right now: seeded, active accounts
 * with the plain "user" role (see lib/demo-login.ts), Ananya's first.
 */
async function findDemoPhones(): Promise<string[]> {
  const result = await db.query<{ phone: string }>(
    `SELECT phone FROM users
      WHERE id::text LIKE $1 AND role = 'user' AND phone IS NOT NULL
        AND is_active AND deleted_at IS NULL
      ORDER BY (phone = $2) DESC, phone`,
    [`${SEED_USER_ID_PREFIX}%`, FIRST_DEMO_PHONE],
  );
  return result.rows.map((r) => r.phone);
}

export const userRepository = {
  findByPhone,
  findById,
  findByEmailHash,
  findByEmail,
  create,
  recordLogin,
  updateProfile,
  findDemoPhones,
} as const;
