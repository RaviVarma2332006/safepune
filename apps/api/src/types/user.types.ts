/**
 * SafePune — User Type Definitions
 * ===================================
 * LOCATION: apps/api/src/types/user.types.ts
 *
 * Single source of truth for all TypeScript types related to the User domain.
 * Imported by services, repositories, controllers, and middleware.
 * Contains zero runtime code — pure type declarations only.
 *
 * DEPENDENCY RULE:
 *   types/ has no imports from the rest of the codebase.
 *   Everything else imports from types/, never the other way around.
 */

// ── Enums (mirror PostgreSQL ENUM types in 01_users.sql) ─────────────────────

/**
 * User roles for RBAC — ordered from least to most privileged.
 * Maps to: PostgreSQL ENUM user_role
 */
export enum UserRole {
  User        = 'user',         // Standard user: search, report, SOS
  Verifier    = 'verifier',     // Can upvote/downvote incident reports
  NgoPartner  = 'ngo_partner',  // Aggregated zone data + trafficking submission
  CityAdmin   = 'city_admin',   // Full data access, incident export
  Moderator   = 'moderator',    // Content moderation queue
  SuperAdmin  = 'super_admin',  // System configuration, all access
}

/**
 * UI language preference.
 * Maps to: PostgreSQL ENUM preferred_language
 */
export enum PreferredLanguage {
  English = 'en',
  Marathi = 'mr',
  Hindi   = 'hi',
}

/**
 * Emergency contact relationship labels.
 * Maps to: PostgreSQL ENUM contact_relationship
 */
export enum ContactRelationship {
  Mother    = 'mother',
  Father    = 'father',
  Sister    = 'sister',
  Brother   = 'brother',
  Friend    = 'friend',
  Colleague = 'colleague',
  Spouse    = 'spouse',
  Other     = 'other',
}

// ── Core User domain object ───────────────────────────────────────────────────

/**
 * A fully hydrated user record from the database.
 * password_hash is intentionally absent — it never leaves the auth service.
 * All column names are camelCase (converted from PostgreSQL snake_case in model layer).
 */
export interface User {
  id:                string;    // UUID primary key
  phone:             string | null;  // E.164 format: +919876543210. NULL for email-only accounts
  email:             string | null;  // Verified, lowercased address (email OTP login)
  emailVerifiedAt:   Date | null;
  emailHash:         string | null;  // SHA-256 of the lowercased email (Google sign-in lookup)
  fullName:          string;
  role:              UserRole;
  preferredLanguage: PreferredLanguage;
  isVerified:        boolean;   // TRUE after OTP verification
  isActive:          boolean;   // FALSE = account suspended
  profilePhotoUrl:   string | null;  // S3 URL
  fcmToken:          string | null;  // Firebase push notification token
  createdAt:         Date;
  updatedAt:         Date;
  lastActiveAt:      Date | null;
  deletedAt:         Date | null;    // NULL = active; Date = soft-deleted
}

/**
 * Public-facing user profile returned by GET /api/v1/users/me.
 * Strips internal fields (fcmToken, deletedAt, emailHash).
 */
export interface UserProfile {
  id:                string;
  phone:             string | null;
  email:             string | null;
  fullName:          string;
  role:              UserRole;
  preferredLanguage: PreferredLanguage;
  isVerified:        boolean;
  profilePhotoUrl:   string | null;
  createdAt:         Date;
  lastActiveAt:      Date | null;
}

/**
 * JWT access token payload — kept minimal so middleware never needs a DB lookup.
 */
export interface JwtPayload {
  sub:   string;           // User UUID
  role:  UserRole;         // For RBAC middleware
  type:  'access' | 'refresh';
  iat:   number;           // Issued at (Unix epoch)
  exp:   number;           // Expires at (Unix epoch)
  jti?:  string;           // Token ID (access-token denylist on logout)
}

/**
 * Express Request extended with authenticated user — set by auth.middleware.ts.
 */
export interface AuthenticatedRequest extends Express.Request {
  user:          JwtPayload;
  correlationId: string;
}

// ── Emergency Contact types ───────────────────────────────────────────────────

export interface EmergencyContact {
  id:                  string;
  userId:              string;
  contactName:         string;
  contactPhone:        string;       // E.164 format
  relationship:        ContactRelationship | null;
  notifyOnSos:         boolean;
  notifyOnCheckinMiss: boolean;
  contactUserId:       string | null; // If contact is also a SafePune user
  priorityOrder:       number;        // 1–5; 1 = first notified
  createdAt:           Date;
}

export interface SosContactSummary {
  contactName:   string;
  contactPhone:  string;
  relationship:  ContactRelationship | null;
  priorityOrder: number;
  notified:      boolean;
  notifiedAt:    Date | null;
}

// ── Input types (data coming INTO the API) ────────────────────────────────────

/** A new account needs a phone or a verified email (users_has_login_method). */
export interface CreateUserInput {
  phone?:             string;
  /** Verified, lowercased email: also sets email_hash and email_verified_at. */
  email?:             string;
  fullName:           string;
  preferredLanguage?: PreferredLanguage;
}

export interface UpdateUserInput {
  fullName?:          string;
  emailHash?:         string;
  preferredLanguage?: PreferredLanguage;
  profilePhotoUrl?:   string;
  fcmToken?:          string;
}

export interface CreateContactInput {
  contactName:          string;
  contactPhone:         string;
  relationship?:        ContactRelationship;
  notifyOnSos?:         boolean;
  notifyOnCheckinMiss?: boolean;
  priorityOrder?:       number;
}

export interface UpdateContactInput {
  contactName?:         string;
  relationship?:        ContactRelationship;
  notifyOnSos?:         boolean;
  notifyOnCheckinMiss?: boolean;
  priorityOrder?:       number;
}

// ── Pagination types ──────────────────────────────────────────────────────────

export interface PaginatedResult<T> {
  items:   T[];
  total:   number;
  cursor:  string | null;
  hasMore: boolean;
}

export interface PaginationOptions {
  cursor?: string;
  limit?:  number;
}

export interface FindAllUsersOptions extends PaginationOptions {
  role?:       UserRole;
  isActive?:   boolean;
  isVerified?: boolean;
  search?:     string;  // Trigram search on full_name
}

// ── Raw PostgreSQL row types (only used in models/ layer) ─────────────────────

/**
 * Raw pg row for the users table — snake_case column names.
 * Never use this type directly in services or controllers.
 * Always import the camelCase User interface instead.
 */
export interface UserRow {
  id:                 string;
  phone:              string | null;
  email:              string | null;
  email_verified_at:  Date | null;
  email_hash:         string | null;
  full_name:          string;
  password_hash:      string | null;   // Only accessed in auth service
  role:               string;
  preferred_language: string;
  is_verified:        boolean;
  is_active:          boolean;
  profile_photo_url:  string | null;
  fcm_token:          string | null;
  created_at:         Date;
  updated_at:         Date;
  last_active_at:     Date | null;
  deleted_at:         Date | null;
}

export interface EmergencyContactRow {
  id:                     string;
  user_id:                string;
  contact_name:           string;
  contact_phone:          string;
  relationship:           string | null;
  notify_on_sos:          boolean;
  notify_on_checkin_miss: boolean;
  contact_user_id:        string | null;
  priority_order:         number;
  created_at:             Date;
}