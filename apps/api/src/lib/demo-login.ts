/**
 * SafePune — demo phone login (PHONE_OTP_MODE=demo)
 * ===================================================
 * Who may use the fixed code DEMO_OTP is read from the database on every
 * request (userRepository.findDemoPhones): seeded, active accounts whose role
 * is plain "user". No list of numbers here, so an account that becomes an
 * admin loses the demo login at once.
 */

/**
 * The seeds give their users ids that start like this
 * (database/seeds/01_users.sql). Accounts created by the app get random
 * version 4 ids, which never can, so a real user's number is never a demo number.
 */
export const SEED_USER_ID_PREFIX = '00000000-0000-0000-0000-';

/** Ananya Nair: listed first on the login page. Order only, grants nothing. */
export const FIRST_DEMO_PHONE = '+919900000006';
