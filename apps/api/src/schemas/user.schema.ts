/**
 * SafePune — User Validation Schemas
 * =====================================
 * LOCATION: apps/api/src/schemas/user.schema.ts
 *
 * Zod schemas that validate every piece of user-related data coming INTO
 * the API — request bodies, query parameters, and path parameters.
 *
 * HOW ZOD SCHEMAS WORK IN SAFEPUNE:
 *   1. A request arrives at an Express route
 *   2. validate.middleware.ts calls schema.safeParse(req.body)
 *   3. If validation fails → 422 response with per-field errors
 *   4. If validation passes → req.body is typed and clean for the controller
 *
 * LOCATION REASONING:
 *   schemas/ is separate from types/ because schemas have runtime code
 *   (Zod parses and validates at runtime), while types/ is purely compile-time.
 *   This also means schemas can be shared with the Next.js frontend for
 *   client-side form validation without importing any backend-only code.
 *
 * USAGE IN A ROUTE FILE:
 *   import { UpdateUserSchema } from '@/schemas/user.schema';
 *   import { validate } from '@/middleware/validate.middleware';
 *
 *   router.patch('/me', authMiddleware, validate(UpdateUserSchema), updateUser);
 *
 * USAGE IN A CONTROLLER (after middleware runs):
 *   import { UpdateUserInput } from '@/types/user.types';
 *   const input = req.body as UpdateUserInput;  // Already validated and typed
 */

import { z } from 'zod';
import { UserRole, PreferredLanguage, ContactRelationship } from '@/types/user.types';

// ── Reusable field validators ─────────────────────────────────────────────────

/**
 * Indian mobile number in E.164 format: +91 followed by exactly 10 digits.
 * The 10-digit number must start with 6, 7, 8, or 9 (valid Indian mobile prefixes).
 *
 * Valid:   +919876543210
 * Invalid: +1234567890, 9876543210, +91123456789
 */
const indianPhoneSchema = z
  .string()
  .trim()
  .regex(
    /^\+91[6-9]\d{9}$/,
    'Phone must be an Indian mobile number in E.164 format (+91 followed by 10 digits starting with 6-9)'
  );

/**
 * Email address — validated for format only. Storage is handled as SHA-256 hash.
 * Max 320 chars (RFC 5321 limit).
 */
const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('Must be a valid email address')
  .max(320, 'Email must be 320 characters or fewer')
  .optional();

/**
 * Display name — allows Marathi/Hindi Unicode characters, spaces, hyphens.
 * Rejects HTML, script tags, and SQL injection attempts via length limits and regex.
 */
const fullNameSchema = z
  .string()
  .trim()
  .min(2,   'Full name must be at least 2 characters')
  .max(100, 'Full name must be 100 characters or fewer')
  .regex(
    /^[\p{L}\p{M}\s'\-\.]+$/u,
    'Full name can only contain letters (including Devanagari), spaces, hyphens, apostrophes, and periods'
  );

/**
 * OTP — exactly 6 digits. No letters, no spaces.
 */
const otpSchema = z
  .string()
  .trim()
  .length(6, 'OTP must be exactly 6 digits')
  .regex(/^\d{6}$/, 'OTP must contain only digits');

/**
 * UUID v4 — used for path parameters like /users/me/contacts/:id
 */
const uuidSchema = z
  .string()
  .uuid('Must be a valid UUID');

/**
 * Preferred language — must be one of the supported values.
 */
const languageSchema = z
  .nativeEnum(PreferredLanguage, {
    errorMap: () => ({ message: `Language must be one of: ${Object.values(PreferredLanguage).join(', ')}` }),
  })
  .optional()
  .default(PreferredLanguage.English);

/**
 * Contact relationship — optional, must be a valid enum value if provided.
 */
const relationshipSchema = z
  .nativeEnum(ContactRelationship, {
    errorMap: () => ({ message: `Relationship must be one of: ${Object.values(ContactRelationship).join(', ')}` }),
  })
  .optional()
  .nullable();

/**
 * Contact priority order — integer between 1 and 5.
 */
const priorityOrderSchema = z
  .number()
  .int('Priority order must be a whole number')
  .min(1, 'Priority order must be at least 1')
  .max(5, 'Priority order cannot exceed 5 — maximum 5 contacts allowed')
  .optional()
  .default(1);

/**
 * S3 URL for profile photos.
 * Must point to the SafePune media bucket — prevents arbitrary URL injection.
 */
const profilePhotoUrlSchema = z
  .string()
  .url('Profile photo URL must be a valid URL')
  .regex(
    /^https:\/\/safepune-media[\w-]*\.s3\./,
    'Profile photo must be hosted on SafePune S3 storage'
  )
  .optional()
  .nullable();


// ── Request body schemas ──────────────────────────────────────────────────────

/**
 * POST /api/v1/auth/request-otp
 * Body: { phone }
 */
export const RequestOtpSchema = z.object({
  phone: indianPhoneSchema,
}).strict(); // .strict() rejects any extra fields not defined in the schema

/**
 * POST /api/v1/auth/verify-otp
 * Body: { phone, otp }
 */
export const VerifyOtpSchema = z.object({
  phone: indianPhoneSchema,
  otp:   otpSchema,
}).strict();

/**
 * POST /api/v1/auth/refresh
 * Body: { refresh_token }
 */
export const RefreshTokenSchema = z.object({
  refresh_token: z
    .string()
    .min(64,  'Refresh token is too short')
    .max(512, 'Refresh token is too long'),
}).strict();

/**
 * POST /api/v1/auth/logout
 * Body: { all_devices? }
 */
export const LogoutSchema = z.object({
  all_devices: z.boolean().optional().default(false),
}).strict();

/**
 * POST /api/v1/auth/google
 * Body: { id_token }
 */
export const GoogleAuthSchema = z.object({
  id_token: z
    .string()
    .min(100, 'Google ID token is invalid (too short)')
    .max(2048, 'Google ID token is invalid (too long)'),
}).strict();

/**
 * POST /api/v1/auth/register (used on first OTP verification if user is new)
 * Body: { phone, full_name, preferred_language? }
 */
export const CreateUserSchema = z.object({
  phone:              indianPhoneSchema,
  full_name:          fullNameSchema,
  preferred_language: languageSchema,
}).strict();

/**
 * PATCH /api/v1/users/me
 * Body: (any subset of updatable fields)
 */
export const UpdateUserSchema = z
  .object({
    full_name:          fullNameSchema.optional(),
    email:              emailSchema,
    preferred_language: languageSchema.optional(),
    profile_photo_url:  profilePhotoUrlSchema,
    fcm_token:          z.string().max(512).optional().nullable(),
  })
  .strict()
  .refine(
    // Require at least one field to be present — empty PATCH is a no-op
    (data) => Object.values(data).some((v) => v !== undefined),
    { message: 'At least one field must be provided for update' }
  );

/**
 * DELETE /api/v1/users/me
 * Body: { confirmation }
 * Requires the user to type the exact string to confirm deletion.
 */
export const DeleteAccountSchema = z.object({
  confirmation: z
    .literal('DELETE MY ACCOUNT', {
      errorMap: () => ({
        message: 'You must type exactly "DELETE MY ACCOUNT" to confirm account deletion',
      }),
    }),
}).strict();


// ── Emergency contact schemas ─────────────────────────────────────────────────

/**
 * POST /api/v1/users/me/contacts
 * Body: contact details
 */
export const CreateContactSchema = z.object({
  contact_name:           z
    .string()
    .trim()
    .min(2,   'Contact name must be at least 2 characters')
    .max(100, 'Contact name must be 100 characters or fewer'),

  contact_phone:          indianPhoneSchema,

  relationship:           relationshipSchema,

  notify_on_sos:          z.boolean().optional().default(true),

  notify_on_checkin_miss: z.boolean().optional().default(false),

  priority_order:         priorityOrderSchema,
}).strict();

/**
 * PATCH /api/v1/users/me/contacts/:id
 * Body: (any subset of updatable contact fields)
 */
export const UpdateContactSchema = z
  .object({
    contact_name:           z
      .string()
      .trim()
      .min(2)
      .max(100)
      .optional(),

    relationship:           relationshipSchema,

    notify_on_sos:          z.boolean().optional(),

    notify_on_checkin_miss: z.boolean().optional(),

    priority_order:         priorityOrderSchema.optional(),
  })
  .strict()
  .refine(
    (data) => Object.values(data).some((v) => v !== undefined),
    { message: 'At least one field must be provided' }
  );


// ── Query parameter schemas ───────────────────────────────────────────────────

/**
 * GET /api/v1/users (admin only)
 * Query parameters for filtering and pagination.
 */
export const FindUsersQuerySchema = z.object({
  role:        z.nativeEnum(UserRole).optional(),
  is_active:   z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  is_verified: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  search:      z.string().trim().min(1).max(100).optional(),
  cursor:      z.string().optional(),
  limit:       z
    .string()
    .optional()
    .transform((v) => (v ? parseInt(v, 10) : 20))
    .pipe(z.number().min(1).max(100)),
});

// ── Path parameter schemas ────────────────────────────────────────────────────

/**
 * For any route with :id path parameter referring to a user or contact.
 * Example: DELETE /api/v1/users/me/contacts/:id
 */
export const IdParamSchema = z.object({
  id: uuidSchema,
});


// ── Inferred types from schemas ───────────────────────────────────────────────
// These let TypeScript infer the exact validated shape so you get full type
// safety in controllers without having to maintain separate type declarations.

export type RequestOtpInput   = z.infer<typeof RequestOtpSchema>;
export type VerifyOtpInput    = z.infer<typeof VerifyOtpSchema>;
export type RefreshTokenInput = z.infer<typeof RefreshTokenSchema>;
export type GoogleAuthInput   = z.infer<typeof GoogleAuthSchema>;
export type CreateUserInput_  = z.infer<typeof CreateUserSchema>;
export type UpdateUserInput_  = z.infer<typeof UpdateUserSchema>;
export type DeleteAccountInput = z.infer<typeof DeleteAccountSchema>;
export type CreateContactInput_ = z.infer<typeof CreateContactSchema>;
export type UpdateContactInput_ = z.infer<typeof UpdateContactSchema>;
export type FindUsersQuery    = z.infer<typeof FindUsersQuerySchema>;