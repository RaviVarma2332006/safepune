/**
 * SafePune — User Model
 * ======================
 * LOCATION: apps/api/src/models/user.model.ts
 *
 * The model layer sits between the repository (raw SQL rows) and the service
 * (typed domain objects). Its single job is mapping.
 *
 * WHY THIS LAYER EXISTS:
 *   PostgreSQL returns rows with snake_case column names (full_name, is_verified).
 *   TypeScript services expect camelCase (fullName, isVerified).
 *   Rather than repeating this conversion in every repository function,
 *   one model file owns all conversions for the User domain.
 *
 * WHAT THIS FILE DOES:
 *   fromRow()          — UserRow (pg raw)     → User (domain object)
 *   toProfile()        — User (domain)         → UserProfile (API response)
 *   fromContactRow()   — EmergencyContactRow   → EmergencyContact (domain)
 *   toSafeUser()       — User                  → User without sensitive fields
 *   buildInsertValues()— CreateUserInput        → SQL parameter array
 *   buildUpdateValues()— UpdateUserInput        → SQL SET clause + parameters
 *
 * LOCATION REASONING:
 *   models/ is separate from repositories/ because mapping is a different
 *   concern from querying. Repositories return raw rows; models convert them.
 *   Keeping them separate means you can change the DB schema (column renames)
 *   by only updating models/, without touching repositories/.
 */

import crypto from 'crypto';
import {
  User,
  UserProfile,
  UserRole,
  PreferredLanguage,
  ContactRelationship,
  EmergencyContact,
  CreateUserInput,
  UpdateUserInput,
  UserRow,
  EmergencyContactRow,
} from '@/types/user.types';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — USER MAPPING FUNCTIONS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Convert a raw PostgreSQL row into a typed User domain object.
 *
 * This is the primary mapping function. Every repository function that
 * returns a user calls this before returning to the service layer.
 *
 * What it does:
 *   - Converts snake_case → camelCase
 *   - Casts PostgreSQL ENUM strings → TypeScript enums
 *   - Ensures Date columns are actual Date objects (pg sometimes returns strings)
 *   - Strips password_hash — it NEVER appears in the domain User object
 *
 * @param row Raw row from pg query result
 * @returns   Typed User domain object (no password_hash)
 *
 * @example
 * const result = await db.query('SELECT * FROM users WHERE id = $1', [id]);
 * const user = UserModel.fromRow(result.rows[0]);
 * // user.fullName — camelCase ✓
 * // user.role     — UserRole enum ✓
 * // user.password_hash — doesn't exist ✓
 */
function fromRow(row: UserRow): User {
  return {
    id:                row.id,
    phone:             row.phone,
    email:             row.email ?? null,
    emailVerifiedAt:   row.email_verified_at ? toDate(row.email_verified_at) : null,
    emailHash:         row.email_hash,
    fullName:          row.full_name,
    // password_hash is intentionally OMITTED — never include in domain object
    role:              row.role as UserRole,
    preferredLanguage: row.preferred_language as PreferredLanguage,
    isVerified:        row.is_verified,
    isActive:          row.is_active,
    profilePhotoUrl:   row.profile_photo_url,
    fcmToken:          row.fcm_token,
    createdAt:         toDate(row.created_at),
    updatedAt:         toDate(row.updated_at),
    lastActiveAt:      row.last_active_at ? toDate(row.last_active_at) : null,
    deletedAt:         row.deleted_at    ? toDate(row.deleted_at)     : null,
  };
}

/**
 * Convert multiple raw rows into User domain objects.
 * Convenience wrapper around fromRow for list queries.
 *
 * @param rows Array of raw pg rows
 * @returns    Array of typed User objects
 */
function fromRows(rows: UserRow[]): User[] {
  return rows.map(fromRow);
}

/**
 * Convert a User domain object into the public UserProfile response shape.
 * Strips all internal fields (fcmToken, emailHash, deletedAt).
 * This is the shape returned by GET /api/v1/users/me.
 *
 * @param user Full User domain object
 * @returns    Public UserProfile safe for API response
 *
 * @example
 * const user = UserModel.fromRow(row);
 * const profile = UserModel.toProfile(user);
 * return res.json({ success: true, data: { user: profile } });
 */
function toProfile(user: User): UserProfile {
  return {
    id:                user.id,
    phone:             user.phone,
    email:             user.email,
    fullName:          user.fullName,
    role:              user.role,
    preferredLanguage: user.preferredLanguage,
    isVerified:        user.isVerified,
    profilePhotoUrl:   user.profilePhotoUrl,
    createdAt:         user.createdAt,
    lastActiveAt:      user.lastActiveAt,
  };
}

/**
 * Strip all fields that should never be sent to any external system.
 * More aggressive than toProfile — used when passing users to audit logs
 * or third-party integrations.
 *
 * @param user Full User domain object
 * @returns    User with fcmToken, emailHash, deletedAt removed
 */
function toSafeUser(user: User): Omit<User, 'fcmToken' | 'emailHash' | 'deletedAt'> {
  const { fcmToken, emailHash, deletedAt, ...safe } = user;
  return safe;
}


// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — SQL PARAMETER BUILDERS
// Build the VALUES array and SET clause for INSERT and UPDATE queries.
// This keeps SQL construction logic in one place rather than scattered
// across repository functions.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Result of buildInsertValues — ready to use with a parameterised INSERT.
 */
export interface InsertResult {
  /** Column names for the INSERT INTO (...) clause */
  columns:    string[];
  /** Placeholder string: $1, $2, $3, ... */
  placeholders: string;
  /** Values array matching the placeholders */
  values:     unknown[];
}

/**
 * Build parameters for INSERT INTO users.
 * Computes emailHash server-side from raw email if provided.
 *
 * @param input Validated CreateUserInput from the request body
 * @returns     columns, placeholders, and values arrays for a parameterised INSERT
 *
 * @example
 * const { columns, placeholders, values } = UserModel.buildInsertValues(input);
 * const sql = `
 *   INSERT INTO users (${columns.join(', ')})
 *   VALUES (${placeholders})
 *   RETURNING *
 * `;
 * const result = await db.query(sql, values);
 */
function buildInsertValues(input: CreateUserInput): InsertResult {
  const columns: string[]  = ['phone', 'full_name', 'role', 'preferred_language'];
  const values:  unknown[] = [
    input.phone ?? null,
    input.fullName,
    UserRole.User,                                                    // Default role
    input.preferredLanguage ?? PreferredLanguage.English,
  ];

  // A verified email (email OTP sign-up): the address, its hash (Google
  // sign-in lookup) and the verification time. NOW() is a literal, not input.
  if (input.email) {
    columns.push('email', 'email_hash', 'email_verified_at');
    values.push(input.email, hashEmail(input.email));
  }

  const placeholders = [
    ...values.map((_, i) => `$${i + 1}`),
    ...(input.email ? ['NOW()'] : []),
  ].join(', ');

  return { columns, placeholders, values };
}

/**
 * Result of buildUpdateValues — ready to use with a parameterised UPDATE.
 */
export interface UpdateResult {
  /** SQL SET clause: "full_name = $1, preferred_language = $2, ..." */
  setClause:  string;
  /** Values array for the SET clause parameters */
  values:     unknown[];
  /** Next parameter index after the SET values (for WHERE clause) */
  nextIndex:  number;
}

/**
 * Build SET clause and parameters for UPDATE users.
 * Only includes columns where the input provides a value.
 * Handles email → emailHash conversion transparently.
 *
 * @param input Validated UpdateUserInput (all fields optional)
 * @returns     setClause string, values array, and nextIndex for WHERE clause
 *
 * @example
 * const { setClause, values, nextIndex } = UserModel.buildUpdateValues(input);
 * const sql = `UPDATE users SET ${setClause} WHERE id = $${nextIndex} RETURNING *`;
 * const result = await db.query(sql, [...values, userId]);
 */
function buildUpdateValues(input: UpdateUserInput & { email?: string }): UpdateResult {
  const sets:   string[]  = [];
  const values: unknown[] = [];
  let   idx               = 1;

  // Map each UpdateUserInput field to its database column name
  const fieldMap: Array<[keyof typeof input, string]> = [
    ['fullName',          'full_name'],
    ['preferredLanguage', 'preferred_language'],
    ['profilePhotoUrl',   'profile_photo_url'],
    ['fcmToken',          'fcm_token'],
  ];

  for (const [inputKey, dbColumn] of fieldMap) {
    if (input[inputKey] !== undefined) {
      sets.push(`${dbColumn} = $${idx++}`);
      values.push(input[inputKey]);
    }
  }

  // Email gets hashed before storage
  if (input.email !== undefined) {
    sets.push(`email_hash = $${idx++}`);
    values.push(input.email ? hashEmail(input.email) : null);
  }

  // emailHash (pre-hashed) — used when the hash was computed elsewhere
  if (input.emailHash !== undefined) {
    sets.push(`email_hash = $${idx++}`);
    values.push(input.emailHash);
  }

  return {
    setClause: sets.join(', '),
    values,
    nextIndex: idx,   // Caller uses this for the WHERE id = $N parameter
  };
}


// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — EMERGENCY CONTACT MAPPING
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Convert a raw PostgreSQL emergency_contacts row into a typed domain object.
 *
 * @param row Raw EmergencyContactRow from pg
 * @returns   Typed EmergencyContact domain object
 */
function fromContactRow(row: EmergencyContactRow): EmergencyContact {
  return {
    id:                  row.id,
    userId:              row.user_id,
    contactName:         row.contact_name,
    contactPhone:        row.contact_phone,
    relationship:        row.relationship as ContactRelationship | null,
    notifyOnSos:         row.notify_on_sos,
    notifyOnCheckinMiss: row.notify_on_checkin_miss,
    contactUserId:       row.contact_user_id,
    priorityOrder:       row.priority_order,
    createdAt:           toDate(row.created_at),
  };
}

/**
 * Convert multiple emergency_contacts rows.
 *
 * @param rows Array of raw EmergencyContactRow
 * @returns    Array of typed EmergencyContact objects
 */
function fromContactRows(rows: EmergencyContactRow[]): EmergencyContact[] {
  return rows.map(fromContactRow);
}


// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — INTERNAL HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Hash an email address with SHA-256.
 * The lowercase email is hashed so that user@example.com and USER@EXAMPLE.COM
 * produce the same hash.
 *
 * @param email Raw email address (any case)
 * @returns     64-character hex SHA-256 hash
 */
function hashEmail(email: string): string {
  return crypto
    .createHash('sha256')
    .update(email.trim().toLowerCase())
    .digest('hex');
}

/**
 * Ensure a value is a proper Date object.
 * pg returns dates as Date objects in most cases, but can return ISO strings
 * when using certain result formats or connection pool settings.
 *
 * @param value Date or ISO string from pg
 * @returns     Guaranteed Date object
 */
function toDate(value: Date | string): Date {
  if (value instanceof Date) return value;
  return new Date(value);
}

/**
 * Generate an opaque cursor string for pagination.
 * Encodes the last item's id and created_at for stable cursor-based pagination.
 *
 * @param lastId        UUID of the last item in the current page
 * @param lastCreatedAt Creation timestamp of the last item
 * @returns             Base64-encoded cursor string
 */
function encodeCursor(lastId: string, lastCreatedAt: Date): string {
  const payload = JSON.stringify({ id: lastId, createdAt: lastCreatedAt.toISOString() });
  return Buffer.from(payload).toString('base64url');
}

/**
 * Decode a cursor string back into id and createdAt.
 * Returns null if the cursor is invalid or expired.
 *
 * @param cursor Base64-encoded cursor string from the client
 * @returns      Decoded { id, createdAt } or null if invalid
 */
function decodeCursor(cursor: string): { id: string; createdAt: Date } | null {
  try {
    const raw     = Buffer.from(cursor, 'base64url').toString('utf-8');
    const parsed  = JSON.parse(raw) as { id: string; createdAt: string };
    return { id: parsed.id, createdAt: new Date(parsed.createdAt) };
  } catch {
    return null; // Invalid cursor — caller should return empty page or 422
  }
}

/**
 * Check whether a user has a role at least as privileged as the required role.
 * Used by RBAC middleware and service-layer authorization checks.
 *
 * Role hierarchy (index = privilege level):
 *   user → verifier → ngo_partner → city_admin → moderator → super_admin
 *
 * @param userRole     The role of the authenticated user
 * @param requiredRole The minimum role required for the action
 * @returns            true if userRole >= requiredRole in the hierarchy
 *
 * @example
 * if (!UserModel.hasRole(req.user.role, UserRole.Moderator)) {
 *   return res.status(403).json({ error: 'Insufficient permissions' });
 * }
 */
const ROLE_HIERARCHY: UserRole[] = [
  UserRole.User,
  UserRole.Verifier,
  UserRole.NgoPartner,
  UserRole.CityAdmin,
  UserRole.Moderator,
  UserRole.SuperAdmin,
];

function hasRole(userRole: UserRole, requiredRole: UserRole): boolean {
  return ROLE_HIERARCHY.indexOf(userRole) >= ROLE_HIERARCHY.indexOf(requiredRole);
}

/**
 * Check if a user's soft-delete window has passed.
 * Accounts are hard-deleted 30 days after deleted_at is set.
 *
 * @param user User domain object
 * @returns    true if the account should be permanently deleted
 */
function isPastRetentionWindow(user: User): boolean {
  if (!user.deletedAt) return false;
  const RETENTION_DAYS    = 30;
  const retentionDeadline = new Date(user.deletedAt);
  retentionDeadline.setDate(retentionDeadline.getDate() + RETENTION_DAYS);
  return new Date() > retentionDeadline;
}


// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — WIRE SHAPES (snake_case, docs/api-contract.md section 6)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * GET/PATCH /users/me — the profile as sent on the wire (to the account
 * owner only). phone is null for email-only accounts; email is the verified
 * address or null. has_email is also true for an older, hash-only email.
 */
function toWireProfile(user: User) {
  return {
    id:                 user.id,
    phone:              user.phone,
    email:              user.email,
    full_name:          user.fullName,
    role:               user.role,
    preferred_language: user.preferredLanguage,
    is_verified:        user.isVerified,
    has_email:          user.emailHash !== null,
    profile_photo_url:  user.profilePhotoUrl,
    created_at:         user.createdAt,
    last_active_at:     user.lastActiveAt,
  };
}

/** /users/me/contacts — primary = priority_order 1 (notified first). */
function toWireContact(c: EmergencyContact) {
  return {
    id:             c.id,
    contact_name:   c.contactName,
    contact_phone:  c.contactPhone,
    relationship:   c.relationship,
    notify_on_sos:  c.notifyOnSos,
    is_primary:     c.priorityOrder === 1,
    priority_order: c.priorityOrder,
    created_at:     c.createdAt,
  };
}


// ── Named export object ───────────────────────────────────────────────────────

/**
 * The UserModel namespace.
 * Import this object wherever you need to map user rows or build SQL parameters.
 *
 * @example
 * import { UserModel } from '@/models/user.model';
 *
 * const user    = UserModel.fromRow(row);
 * const profile = UserModel.toProfile(user);
 * const { setClause, values, nextIndex } = UserModel.buildUpdateValues(input);
 */
export const UserModel = {
  // Row mapping
  fromRow,
  fromRows,
  fromContactRow,
  fromContactRows,

  // API response shaping
  toProfile,
  toSafeUser,
  toWireProfile,
  toWireContact,

  // SQL parameter building
  buildInsertValues,
  buildUpdateValues,

  // Cursor pagination
  encodeCursor,
  decodeCursor,

  // Utilities
  hashEmail,
  hasRole,
  isPastRetentionWindow,
  ROLE_HIERARCHY,
} as const;