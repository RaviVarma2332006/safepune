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
 * Throwaway-inbox providers and reserved example domains: an OTP sent there
 * proves nothing about the person. Subdomains match too. Not exhaustive on
 * purpose; it only stops the obvious ones.
 */
const BLOCKED_EMAIL_DOMAINS = [
  'mailinator.com', 'guerrillamail.com', 'guerrillamail.info', 'sharklasers.com', 'grr.la',
  '10minutemail.com', '10minutemail.net', 'tempmail.com', 'temp-mail.org', 'tempmail.net',
  'yopmail.com', 'trashmail.com', 'getnada.com', 'dispostable.com', 'maildrop.cc',
  'throwawaymail.com', 'fakeinbox.com', 'mailnesia.com', 'mintemail.com', 'emailondeck.com',
  'mohmal.com', 'moakt.com', 'tempr.email', 'discard.email', 'spamgourmet.com',
  'example.com', 'example.net', 'example.org',
];
/** RFC 2606 / 6761 names that can never receive mail. */
const BLOCKED_EMAIL_TLDS = ['test', 'example', 'invalid', 'localhost', 'local'];

function emailDomainBlocked(domain: string): boolean {
  const tld = domain.slice(domain.lastIndexOf('.') + 1);
  return BLOCKED_EMAIL_TLDS.includes(tld)
    || BLOCKED_EMAIL_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}

/**
 * Email address for OTP login: trimmed and lowercased first (so the same
 * inbox is always one account), then checked. Anything over 320 characters
 * is refused before any other work; the stored limit is 254 (RFC 5321).
 * The domain must look like a real host name (labels of letters, digits and
 * hyphens, a 2+ letter TLD; no IP literals), and disposable / example
 * domains are refused.
 */
export const emailSchema = z
  .string({ required_error: 'Email is required', invalid_type_error: 'Email must be a string' })
  .max(320, 'Email address is too long')
  .transform((v) => v.trim().toLowerCase())
  .pipe(
    z.string()
      .min(6,   'Enter a valid email address')
      .max(254, 'Email address is too long (254 characters at most)')
      .email('Enter a valid email address')
      .refine((v) => v.split('@')[0].length <= 64, 'The part before @ is too long (64 characters at most)')
      .refine(
        (v) => /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(v.slice(v.lastIndexOf('@') + 1)),
        'Enter a valid email address',
      )
      .refine(
        (v) => !emailDomainBlocked(v.slice(v.lastIndexOf('@') + 1)),
        'Use a permanent email address (disposable and example addresses are not accepted)',
      ),
  );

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
 * POST /api/v1/auth/request-email-otp
 * Body: { email }
 */
export const RequestEmailOtpSchema = z.object({
  email: emailSchema,
}).strict();

/**
 * POST /api/v1/auth/verify-email-otp
 * Body: { email, otp }
 */
export const VerifyEmailOtpSchema = z.object({
  email: emailSchema,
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

/** A field the client may not change through this endpoint. */
const immutable = (what: string) =>
  z.unknown().refine((v) => v === undefined, { message: `${what} cannot be changed here` });

/**
 * PATCH /api/v1/users/me
 * Body: any subset of { full_name, preferred_language, email }.
 * email: a string sets it and needs email_otp, the code sent to that
 * address by POST /auth/request-email-otp (an unverified address is never
 * stored); null removes it. role and phone are rejected with a per-field
 * message; other keys are rejected by .strict().
 */
export const UpdateUserSchema = z
  .object({
    full_name:          fullNameSchema.optional(),
    preferred_language: z.nativeEnum(PreferredLanguage, {
      errorMap: () => ({ message: `preferred_language must be one of: ${Object.values(PreferredLanguage).join(', ')}` }),
    }).optional(),
    email:              emailSchema.nullable().optional(),
    email_otp:          otpSchema.optional(),
    role:               immutable('role').optional(),
    phone:              immutable('phone').optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (typeof data.email === 'string' && data.email_otp === undefined) {
      ctx.addIssue({
        code:    z.ZodIssueCode.custom,
        path:    ['email_otp'],
        message: 'Enter the code sent to this email address (POST /auth/request-email-otp)',
      });
    }
    if (data.email_otp !== undefined && typeof data.email !== 'string') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['email_otp'], message: 'email_otp is only used with email' });
    }
  })
  .refine(
    (data) => data.full_name !== undefined || data.preferred_language !== undefined || data.email !== undefined,
    { message: 'Give at least one of full_name, preferred_language, email' },
  );
export type UpdateUserBody = z.infer<typeof UpdateUserSchema>;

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
// priority_order is managed by the server (1 = primary, notified first);
// clients set is_primary instead.

const contactNameSchema = z
  .string()
  .trim()
  .min(2,   'Contact name must be at least 2 characters')
  .max(100, 'Contact name must be 100 characters or fewer');

/**
 * POST /api/v1/users/me/contacts
 */
export const CreateContactSchema = z.object({
  contact_name:  contactNameSchema,
  contact_phone: indianPhoneSchema,
  relationship:  relationshipSchema,
  notify_on_sos: z.boolean().optional().default(true),
  is_primary:    z.boolean().optional().default(false),
}).strict();
export type CreateContactBody = z.infer<typeof CreateContactSchema>;

/**
 * PATCH /api/v1/users/me/contacts/:id
 * is_primary: true makes this the primary contact (the old one is demoted);
 * false on the primary leaves the user without one.
 */
export const UpdateContactSchema = z
  .object({
    contact_name:  contactNameSchema.optional(),
    contact_phone: indianPhoneSchema.optional(),
    relationship:  relationshipSchema,
    notify_on_sos: z.boolean().optional(),
    is_primary:    z.boolean().optional(),
  })
  .strict()
  .refine(
    (data) => Object.values(data).some((v) => v !== undefined),
    { message: 'At least one field must be provided' },
  );
export type UpdateContactBody = z.infer<typeof UpdateContactSchema>;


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