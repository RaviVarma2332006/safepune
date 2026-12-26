/**
 * PHONE_OTP_MODE and missing SMTP settings — integration tests against the dev
 * Postgres + Redis (docker compose up -d). Set SKIP_DB_TESTS=1 to skip them.
 *
 *   demo:  seeded number + fixed code ok · wrong code · other numbers refused ·
 *          email and other numbers never accept the fixed code · same cooldown,
 *          hourly limit, lockout and per-IP limit as console mode
 *   sms:   NOT_IMPLEMENTED
 *   smtp:  EMAIL_NOT_CONFIGURED when settings are missing
 *
 * The mailer and the SMS sender are mocked. Signs in as the seeded demo users
 * +91 99000 00007 and 00008; the sessions and Redis keys this creates are
 * removed afterwards, the users stay.
 */

import request from 'supertest';

import { createApp } from '@/app';
import { db } from '@/lib/db';
import { DEMO_PHONES } from '@/lib/demo-login';
import { env } from '@/lib/env';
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
const EMAIL   = `demo-${Date.now().toString(36)}@qa.safepune.in`;
const AGENT   = `jest-demo-${Date.now()}`;

const keysFor = (id: string) => [`otp:${id}`, `otp:attempts:${id}`, `otp:requests:${id}`, `otp:cooldown:${id}`];
const emailId = `email:${UserModel.hashEmail(EMAIL)}`;
const emailKeys = [`otp:${emailId}`, `otp:attempts:${emailId}`, `otp:requests:${emailId}`, `otp:cooldown:${emailId}`];
const allKeys = [...[DEMO, LIMITED, OTHER].flatMap(keysFor), ...emailKeys];

const saved = { ...env };
const run = process.env.SKIP_DB_TESTS === '1' ? describe.skip : describe;

run('phone login modes (Postgres + Redis)', () => {
  beforeAll(async () => { await redis.checkConnection(); });

  beforeEach(async () => {
    Object.assign(env, saved, { PHONE_OTP_MODE: 'demo', DEMO_OTP: CODE });
    sendMail.mockReset().mockResolvedValue();
    sendSms.mockReset().mockResolvedValue();
    await redis.del(...allKeys);
  });

  afterAll(async () => {
    Object.assign(env, saved);
    await db.query(`DELETE FROM refresh_tokens WHERE device_info->>'userAgent' = $1`, [AGENT]);
    await db.query('DELETE FROM users WHERE email = $1 OR phone = $2', [EMAIL, OTHER]);
    await redis.del(...allKeys);
    await redis.closeConnection();
    await db.closePool();
  });

  test('the demo numbers are exactly the 8 seeded users', async () => {
    expect(DEMO_PHONES).toEqual(Array.from({ length: 8 }, (_, i) => `+91990000000${i + 1}`));
    const r = await db.query('SELECT COUNT(*)::int AS n FROM users WHERE phone = ANY($1::text[])', [DEMO_PHONES]);
    expect(r.rows[0].n).toBe(8);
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

  test('any other number → SMS_NOT_ENABLED on request and on verify, before any lookup', async () => {
    const lookup = jest.spyOn(userRepository, 'findByPhone');
    const refused = { code: 'SMS_NOT_ENABLED', status: 403, message: "SMS isn't enabled in this demo, use email instead." };
    for (const phone of [OTHER, '+919900000009', '+919900000100']) {
      await expect(authService.requestOtp(phone)).rejects.toMatchObject(refused);
      await expect(authService.verifyOtp(phone, CODE)).rejects.toMatchObject(refused);
    }
    expect(lookup).not.toHaveBeenCalled();
    lookup.mockRestore();
    expect(await userRepository.findByPhone(OTHER)).toBeNull();
    expect(await redis.get(`otp:${OTHER}`)).toBeNull();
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

  test('console mode ignores DEMO_OTP, also for a seeded number', async () => {
    env.PHONE_OTP_MODE = 'console';
    await authService.requestOtp(DEMO);
    const sent = /\b(\d{6})\b/.exec(sendSms.mock.calls[0][1])?.[1];
    if (sent !== CODE) await expect(authService.verifyOtp(DEMO, CODE)).rejects.toMatchObject({ code: 'INVALID_OTP' });
    expect(authService.getLoginOptions()).toEqual({ phoneOtpMode: 'console', demoOtp: null, demoPhones: [] });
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
    expect(options.body.data).toEqual({ phone_otp_mode: 'demo', demo_otp: CODE, demo_phones: DEMO_PHONES });

    const ask = () => request(app).post('/api/v1/auth/request-otp').send({ phone: OTHER });
    for (let i = 1; i <= 10; i++) {
      const res = await ask();
      expect([res.status, res.body.error.code]).toEqual([403, 'SMS_NOT_ENABLED']);
    }
    const blocked = await ask();
    expect([blocked.status, blocked.body.error.code]).toEqual([429, 'RATE_LIMITED']);
  });
});
