/**
 * SafePune — Users API (/users/me, /users/me/contacts)
 * Keys are camelCase here; the api-client converts to/from snake_case.
 */

import { apiDelete, apiGet, apiPatch, apiPost } from '@/lib/api-client';
import type { AuthUser, PreferredLanguage } from '@/stores/auth-store';

export const CONTACT_PHONE_RE = /^\+91[6-9]\d{9}$/;

export const RELATIONSHIPS = [
  'mother', 'father', 'sister', 'brother', 'friend', 'colleague', 'spouse', 'other',
] as const;
export type Relationship = (typeof RELATIONSHIPS)[number];

export interface EmergencyContact {
  id:            string;
  contactName:   string;
  contactPhone:  string;
  relationship:  Relationship | null;
  notifyOnSos:   boolean;
  isPrimary:     boolean;
  priorityOrder: number;
  createdAt:     string;
}

export interface ContactsResponse {
  contacts: EmergencyContact[];
  total:    number;
  max:      number;
}

export interface NewContactInput {
  contactName:  string;
  contactPhone: string;
  relationship: Relationship | null;
}

/**
 * Turn what people type ("98765 43210", "+91 98765-43210", "09876543210")
 * into +91XXXXXXXXXX. Returns the trimmed input unchanged if it doesn't fit,
 * so validation can explain the problem.
 */
export function normaliseIndianPhone(raw: string): string {
  const digits = raw.replace(/[^\d+]/g, '');
  if (/^\+91\d{10}$/.test(digits)) return digits;
  const bare = digits.replace(/^\+/, '');
  if (/^91\d{10}$/.test(bare)) return `+${bare}`;
  if (/^0\d{10}$/.test(bare)) return `+91${bare.slice(1)}`;
  if (/^\d{10}$/.test(bare)) return `+91${bare}`;
  return raw.trim();
}

/**
 * PATCH /users/me. Setting an email needs emailOtp, the code that
 * requestEmailCode() sent to it; email: null removes it.
 */
export function updateMe(input: {
  fullName?:          string;
  preferredLanguage?: PreferredLanguage;
  email?:             string | null;
  emailOtp?:          string;
}): Promise<{ user: AuthUser }> {
  return apiPatch<{ user: AuthUser }>('/users/me', input);
}

/** POST /auth/request-email-otp: mail a 6-digit code to an address (login, or adding it to the profile). */
export function requestEmailCode(email: string): Promise<{ message: string; expiresIn: number; retryAfter: number }> {
  return apiPost<{ message: string; expiresIn: number; retryAfter: number }>('/auth/request-email-otp', { email });
}

export function fetchContacts(signal?: AbortSignal): Promise<ContactsResponse> {
  return apiGet<ContactsResponse>('/users/me/contacts', undefined, { signal });
}

export function addContact(input: NewContactInput): Promise<{ contact: EmergencyContact }> {
  return apiPost<{ contact: EmergencyContact }>('/users/me/contacts', input);
}

export function setPrimaryContact(id: string): Promise<{ contact: EmergencyContact }> {
  return apiPatch<{ contact: EmergencyContact }>(`/users/me/contacts/${encodeURIComponent(id)}`, { isPrimary: true });
}

export function deleteContact(id: string): Promise<{ deleted: true; id: string }> {
  return apiDelete<{ deleted: true; id: string }>(`/users/me/contacts/${encodeURIComponent(id)}`);
}
