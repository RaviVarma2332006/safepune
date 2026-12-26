/**
 * PHONE_OTP_MODE and missing SMTP settings — integration tests against the dev
 * Postgres + Redis (docker compose up -d). Set SKIP_DB_TESTS=1 to skip them.
 *
 *   demo:  seeded plain user + fixed code ok · wrong code · admin, staff, real
 *          and unknown numbers refused alike · role checked at request time ·
 *          email never accepts the fixed code · same cooldown,
 *          hourly limit, lockout and per-IP limit as console mode
 *   sms:   NOT_IMPLEMENTED
 *   smtp:  EMAIL_NOT_CONFIGURED when settings are missing
 *
 * The mailer and the SMS sender are mocked. Signs in as the seeded demo users
 * +91 99000 00007 and 00008; the sessions and Redis keys this creates are
 * removed afterwards, the seeded users stay. Its own temporary users are deleted.
 */

import request from 'supertest';

import { createApp } from '@/app';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { jwt } from '@/lib/jwt';
import { mailer } from '@/lib/mailer';
import { redis } from '@/lib/redis';
import { sns } from '@/lib/sns';
import { UserModel } from '@/models/user.model';
import { userRepository } from '@/repositories/user.repository';
import { authService } from '@/services/auth.service';

jest.mock('@/lib/mailer', () => ({ mailer: { sendMail: jest.fn() } }));
jest.mock('@/lib/sns', () => ({ sns: { sendSms: jest.fn() } }));
const sendMail = mailer.sendMail as jest.MockedFunction<typeof mailer.sendMail>;
const sendSms  = sns.sendSms as jest.MockedFunction<typeof sns.sendSms>;

const CODE    = '123456';
const DEMO    = '+919900000007';
const LIMITED = '+919900000008';
const OTHER   = '+919900000097';   // not seeded
const REAL     = '+919900000096';  // signs up during the test
const TEMP     = '+919900000095';  // looks seeded (id), role changes during the test
const TEMP_ID  = '00000000-0000-0000-0000-0000000000f5';
const ADMIN_ID = '00000000-0000-0000-0000-0000000000f6';
const EMAIL   = `demo-${Date.now().toString(36)}@qa.safepune.in`;
const AGENT   = `jest-demo-${Date.now()}`;

const keysFor = (id: string) => [`otp:${id}`, `otp:attempts:${id}`, `otp:requests:${id}`, `otp:cooldown:${id}`];
const emailId = `email:${UserModel.hashEmail(EMAIL)}`;
const emailKeys = [`otp:${emailId}`, `otp:attempts:${emailId}`, `otp:requests:${emailId}`, `otp:cooldown:${emailId}`];
const allKeys = [...[DEMO, LIMITED, OTHER, REAL, TEMP].flatMap(keysFor), ...emailKeys];

const saved = { ...env };
const run = process.env.SKIP_DB_TESTS === '1' ? describe.skip : describe;

run('phone login modes (Postgres + Redis)', () => {
  const removeTestUsers = () => db.query(
    'DELETE FROM users WHERE email = $1 OR phone = ANY($2::text[]) OR id = ANY($3::uuid[])',
    [EMAIL, [OTHER, REAL, TEMP], [TEMP_ID, ADMIN_ID]],
  );

  beforeAll(async () => {
    await redis.checkConnection();
    await removeTestUsers();
  });

  afterEach(async () => { await removeTestUsers(); });


  beforeEach(async () => {
    Object.assign(env, saved, { PHONE_OTP_MODE: 'demo', DEMO_OTP: CODE });
    sendMail.mockReset().mockResolvedValue();
    sendSms.mockReset().mockResolvedValue();
    await redis.del(...allKeys);
  });

  afterAll(async () => {
    Object.assign(env, saved);
    await db.query(`DELETE FROM refresh_tokens WHERE device_info->>'userAgent' = $1`, [AGENT]);
    await redis.del(...allKeys);
    await redis.closeConnection();
    await db.closePool();
  });

  test('demo numbers: exactly the seeded accounts with the role "user", Ananya first', async () => {
    const phones = await userRepository.findDemoPhones();
    expect(phones).toEqual(['+919900000006', '+919900000007', '+919900000008']);
    const roles = await db.query<{ role: string }>('SELECT DISTINCT role::text AS role FROM users WHERE phone = ANY($1::text[])', [phones]);
    expect(roles.rows).toEqual([{ role: 'user' }]);
  });

  test('admin, staff, real-user and unknown numbers all get the identical refusal', async () => {
    env.PHONE_OTP_MODE = 'console';                        // a real account with a random id
    await authService.requestOtp(REAL);
    const code = /\b(\d{6})\b/.exec(sendSms.mock.calls[0][1])?.[1] as string;
    await authService.verifyOtp(REAL, code, { userAgent: AGENT });
    env.PHONE_OTP_MODE = 'demo';
    await redis.del(...keysFor(REAL));

    const lookup = jest.spyOn(userRepository, 'findByPhone');
    const answer = (p: Promise<unknown>) => p.then(() => 'signed in', (e: Error & { code: string; status: number }) => [e.code, e.status, e.message]);
    const refused = ['SMS_NOT_ENABLED', 403, "SMS isn't enabled in this demo, use email instead."];
    const staff = ['+919900000001', '+919900000002', '+919900000003', '+919900000004', '+919900000005'];
    for (const phone of [...staff, REAL, OTHER, '+919900000100']) {
      expect(await answer(authService.requestOtp(phone))).toEqual(refused);
      expect(await answer(authService.verifyOtp(phone, CODE))).toEqual(refused);
      expect(await redis.get(`otp:${phone}`)).toBeNull();
    }
    expect(lookup).not.toHaveBeenCalled();
    lookup.mockRestore();
    expect(await userRepository.findByPhone(OTHER)).toBeNull();
  });

  test('the role is checked at request time: a promoted account loses the demo login, also mid-login', async () => {
    const setRole = (role: string) => db.query('UPDATE users SET role = $2::user_role WHERE id = $1', [TEMP_ID, role]);
    await db.query(
      `INSERT INTO users (id, phone, full_name, role) VALUES ($1, $2, 'Demo Role Test', 'user')`, [TEMP_ID, TEMP],
    );
    await authService.requestOtp(TEMP);
    await setRole('city_admin');
    await expect(authService.verifyOtp(TEMP, CODE)).rejects.toMatchObject({ code: 'SMS_NOT_ENABLED' });
    expect(await userRepository.findDemoPhones()).not.toContain(TEMP);

    // Promoted between the check and the session: still no admin session.
    const check = jest.spyOn(userRepository, 'findDemoPhones').mockResolvedValue([TEMP]);
    await expect(authService.verifyOtp(TEMP, CODE)).rejects.toMatchObject({ code: 'SMS_NOT_ENABLED' });
    check.mockRestore();
    const tokens = await db.query('SELECT 1 FROM refresh_tokens WHERE user_id = $1', [TEMP_ID]);
    expect(tokens.rowCount).toBe(0);
  });

  test('seeded number: the fixed code signs in once, no SMS is sent', async () => {
    await authService.requestOtp(DEMO);
    const session = await authService.verifyOtp(DEMO, CODE, { userAgent: AGENT });
    expect(session).toMatchObject({ isNewUser: false, user: { phone: DEMO } });
    expect(sendSms).not.toHaveBeenCalled();
    await expect(authService.verifyOtp(DEMO, CODE)).rejects.toMatchObject({ code: 'OTP_EXPIRED' });
  });

  test('the fixed code needs a request first; wrong codes are refused and lock the number after 5', async () => {
    await expect(authService.verifyOtp(DEMO, CODE)).rejects.toMatchObject({ code: 'OTP_EXPIRED' });
    await authService.requestOtp(DEMO);
    for (let i = 1; i <= 4; i++) {
      await expect(authService.verifyOtp(DEMO, '654321')).rejects.toMatchObject({ code: 'INVALID_OTP', status: 401 });
    }
    await expect(authService.verifyOtp(DEMO, '654321')).rejects.toMatchObject({ code: 'TOO_MANY_ATTEMPTS' });
    await expect(authService.verifyOtp(DEMO, CODE)).rejects.toMatchObject({ code: 'TOO_MANY_ATTEMPTS' });
  });

  test('a code requested in console mode does not work for a non-seeded number in demo mode', async () => {
    env.PHONE_OTP_MODE = 'console';
    await authService.requestOtp(OTHER);
    const code = /\b(\d{6})\b/.exec(sendSms.mock.calls[0][1])?.[1] as string;
    env.PHONE_OTP_MODE = 'demo';
    await expect(authService.verifyOtp(OTHER, code)).rejects.toMatchObject({ code: 'SMS_NOT_ENABLED' });
  });

  test('email never accepts the fixed code, and never draws it', async () => {
    await expect(authService.verifyEmailOtp(EMAIL, CODE)).rejects.toMatchObject({ code: 'OTP_EXPIRED' });
    // Make the random generator offer the fixed code first: it must be skipped.
    const crypto = jest.requireActual<typeof import('crypto')>('crypto');
    const draws = [Number(CODE), Number(CODE), 482913];
    const spy = jest.spyOn(crypto, 'randomInt').mockImplementation((() => draws.shift()) as unknown as typeof crypto.randomInt);
    await authService.requestEmailOtp(EMAIL);
    spy.mockRestore();
    expect(sendMail.mock.calls[0][0].text).toBe('Your SafePune code is 482913, valid for 10 minutes. This is a demo app.');
    await expect(authService.verifyEmailOtp(EMAIL, CODE)).rejects.toMatchObject({ code: 'INVALID_OTP' });
    await expect(authService.consumeEmailOtp(EMAIL, CODE)).rejects.toMatchObject({ code: 'INVALID_OTP' });
    expect(await userRepository.findByEmail(EMAIL)).toBeNull();
  });

  test('an admin with a verified email: the demo code never opens the account, even if it was the stored code', async () => {
    const first = jest.spyOn(userRepository, 'findByEmail');
    await db.query(
      `INSERT INTO users (id, email, email_verified_at, full_name, role) VALUES ($1, $2, NOW(), 'Demo Admin Test', 'super_admin')`,
      [ADMIN_ID, EMAIL],
    );
    // What a random code drawn before demo mode was switched on would leave behind.
    await redis.set(`otp:${emailId}`, jwt.hashToken(CODE), 600);
    await expect(authService.verifyEmailOtp(EMAIL, CODE)).rejects.toMatchObject({ code: 'INVALID_OTP' });
    await expect(authService.consumeEmailOtp(EMAIL, CODE)).rejects.toMatchObject({ code: 'INVALID_OTP' });
    expect(first).not.toHaveBeenCalled();
    first.mockRestore();
    const tokens = await db.query('SELECT 1 FROM refresh_tokens WHERE user_id = $1', [ADMIN_ID]);
    expect(tokens.rowCount).toBe(0);
  });

  test('console mode ignores DEMO_OTP, also for a seeded number', async () => {
    env.PHONE_OTP_MODE = 'console';
    await authService.requestOtp(DEMO);
    const sent = /\b(\d{6})\b/.exec(sendSms.mock.calls[0][1])?.[1];
    if (sent !== CODE) await expect(authService.verifyOtp(DEMO, CODE)).rejects.toMatchObject({ code: 'INVALID_OTP' });
    expect(await authService.getLoginOptions()).toEqual({ phoneOtpMode: 'console', demoOtp: null, demoPhones: [] });
  });

  test('sms mode → NOT_IMPLEMENTED for every number', async () => {
    env.PHONE_OTP_MODE = 'sms';
    for (const phone of [DEMO, OTHER]) {
      await expect(authService.requestOtp(phone)).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED', status: 501 });
      await expect(authService.verifyOtp(phone, CODE)).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED', status: 501 });
    }
    expect(sendSms).not.toHaveBeenCalled();
  });

  test('demo mode keeps the 60 s cooldown and the 5-per-hour limit', async () => {
    await authService.requestOtp(LIMITED);
    await expect(authService.requestOtp(LIMITED)).rejects.toMatchObject({ code: 'OTP_COOLDOWN', status: 429 });
    for (let i = 2; i <= 5; i++) {
      await redis.del(`otp:cooldown:${LIMITED}`);
      await authService.requestOtp(LIMITED);
    }
    await redis.del(`otp:cooldown:${LIMITED}`);
    await expect(authService.requestOtp(LIMITED)).rejects.toMatchObject({ code: 'RATE_LIMITED', status: 429 });
  });

  test('smtp without its settings → EMAIL_NOT_CONFIGURED, and no attempt is used up', async () => {
    Object.assign(env, { EMAIL_PROVIDER: 'smtp', SMTP_HOST: 'smtp.gmail.com', SMTP_USER: 'x@gmail.com', SMTP_PASS: undefined, SMTP_FROM: undefined });
    await expect(authService.requestEmailOtp(EMAIL)).rejects.toMatchObject({ code: 'EMAIL_NOT_CONFIGURED', status: 503 });
    expect(sendMail).not.toHaveBeenCalled();
    expect(await redis.get(`otp:requests:${emailId}`)).toBeNull();
  });

  test('over HTTP: login options, error envelope, and the per-IP limit counts refused numbers too', async () => {
    const app = createApp();
    const options = await request(app).get('/api/v1/auth/login-options').expect(200);
    expect(options.body.data).toEqual({ phone_otp_mode: 'demo', demo_otp: CODE, demo_phones: ['+919900000006', DEMO, LIMITED] });

    const ask = (phone: string) => request(app).post('/api/v1/auth/request-otp').send({ phone });
    const numbers = ['+919900000001', OTHER];              // an admin's and an unknown one
    for (let i = 1; i <= 10; i++) {
      const { status, body } = await ask(numbers[i % 2]);
      expect([status, body.error.code, body.error.message])
        .toEqual([403, 'SMS_NOT_ENABLED', "SMS isn't enabled in this demo, use email instead."]);
    }
    const blocked = await ask(OTHER);
    expect([blocked.status, blocked.body.error.code]).toEqual([429, 'RATE_LIMITED']);
  });
});
