/**
 * SafePune — demo phone login (PHONE_OTP_MODE=demo)
 * ===================================================
 * The only numbers that may sign in with the fixed code DEMO_OTP: the 8 users
 * of database/seeds/01_users.sql. Some of them are admins, so demo mode must
 * never run on a deployment that holds real users' data.
 *
 * scripts/demo-reset.js has the same list: change both together.
 */

export const DEMO_PHONES: readonly string[] = [
  '+919900000001', '+919900000002', '+919900000003', '+919900000004',
  '+919900000005', '+919900000006', '+919900000007', '+919900000008',
];

/** Exact match on the E.164 number; anything else is not a demo number. */
export function isDemoPhone(phone: string): boolean {
  return DEMO_PHONES.includes(phone);
}
