/**
 * Email OTP login — integration tests against the dev Postgres + Redis
 * (docker compose up -d). Set SKIP_DB_TESTS=1 to skip them.
 *
 *   request (code mailed, hashed key, TTL) · wrong code · lockout · expired ·
 *   cooldown · per-address hourly limit (fixed window) · concurrent verify ·
 *   new vs existing user · case-insensitive match · no account enumeration ·
 *   suspended account · adding an email to a phone account (PATCH /users/me)
 *
 * The mailer is mocked so the test can read the code. Every address is under
 * @qa.safepune.in; those users, their tokens and their Redis keys are removed
 * afterwards, as is the phone user +91 99000 00098.
 */

import { db } from '@/lib/db';
import { redis } from '@/lib/redis';
import { mailer } from '@/lib/mailer';
import { UserModel } from '@/models/user.model';
import { userRepository } from '@/repositories/user.repository';
import {
  AccountSuspendedError,
  InvalidOtpError,
  OtpCooldownError,
  OtpExpiredError,
  OtpRateLimitError,
  TooManyOtpAttemptsError,
  authService,
} from '@/services/auth.service';
import { usersService } from '@/services/users.service';

jest.mock('@/lib/mailer', () => ({ mailer: { sendMail: jest.fn() } }));
const sendMail = mailer.sendMail as jest.MockedFunction<typeof mailer.sendMail>;

const DOMAIN = 'qa.safepune.in';
const PHONE  = '+919900000098';
const run = process.env.SKIP_DB_TESTS === '1' ? describe.skip : describe;

/** A fresh address per test, so counters never leak between tests. */
let seq = 0;
const address = (tag: string) => `t${Date.now().toString(36)}${seq++}-${tag}@${DOMAIN}`;

const keysFor = (email: string) => {
  const h = UserModel.hashEmail(email);
  return [`otp:email:${h}`, `otp:attempts:email:${h}`, `otp:requests:email:${h}`, `otp:cooldown:email:${h}`];
};
const used: string[] = [];

/** Request a code and return it, read from the mocked email. */
async function requestCode(email: string): Promise<string> {
  used.push(email);
  sendMail.mockClear();
  await authService.requestEmailOtp(email);
  expect(sendMail).toHaveBeenCalledTimes(1);
  const code = /\b(\d{6})\b/.exec(sendMail.mock.calls[0][0].text)?.[1];
  expect(code).toMatch(/^\d{6}$/);
  return code as string;
}

const wrongCode = (code: string) => (code === '000000' ? '111111' : '000000');

run('email OTP login (Postgres + Redis)', () => {
  beforeAll(async () => {
    await redis.checkConnection();
    await db.query(`DELETE FROM users WHERE email LIKE $1 OR phone = $2`, [`%@${DOMAIN}`, PHONE]);
  });

  afterAll(async () => {
    const ids = (await db.query<{ id: string }>(
      `SELECT id FROM users WHERE email LIKE $1 OR phone = $2`, [`%@${DOMAIN}`, PHONE],
    )).rows.map((r) => r.id);
    await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [ids]);   // cascades to refresh_tokens
    await redis.del(...used.flatMap(keysFor), `otp:${PHONE}`, `otp:attempts:${PHONE}`,
      `otp:requests:${PHONE}`, `otp:cooldown:${PHONE}`);
    await redis.closeConnection();
    await db.closePool();
  });

  test('request: mails a 6-digit code, stores only its hash under a hashed key, valid 10 min', async () => {
    const email = address('request');
    const code  = await requestCode(email);
    expect(sendMail.mock.calls[0][0]).toMatchObject({
      to:      email,
      subject: expect.stringContaining(code),
      text:    `Your SafePune code is ${code}, valid for 10 minutes. This is a demo app.`,
    });

    const [otpKey] = keysFor(email);
    const stored = await redis.get<string>(otpKey);
    expect(stored).toMatch(/^[a-f0-9]{64}$/);
    expect(stored).not.toContain(code);
    const ttl = await redis.ttl(otpKey);
    expect(ttl).toBeGreaterThan(590);
    expect(ttl).toBeLessThanOrEqual(600);
    // No Redis key name contains the address itself.
    expect(await redis.client.keys(`*${email}*`)).toHaveLength(0);
  });

  test('new user: verify creates an email-only account (phone NULL, address verified)', async () => {
    const email = address('new');
    const code  = await requestCode(email);
    const res   = await authService.verifyEmailOtp(email, code, { ip: '127.0.0.1' });

    expect(res.isNewUser).toBe(true);
    expect(res.user).toMatchObject({ email, phone: null, isVerified: true });
    expect(res.user.emailVerifiedAt).toBeInstanceOf(Date);
    expect(res.user.emailHash).toBe(UserModel.hashEmail(email));
    expect(res.user.fullName).toMatch(/^New User [0-9a-f]{4}$/);
    expect(res.accessToken).toEqual(expect.any(String));
    const tokens = await db.query('SELECT 1 FROM refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL', [res.user.id]);
    expect(tokens.rowCount).toBe(1);
    // The code is single-use.
    await expect(authService.verifyEmailOtp(email, code)).rejects.toBeInstanceOf(OtpExpiredError);
  });

  test('existing user, case-insensitive: "  MiXeD@QA…  " finds the same account', async () => {
    const email = address('case');
    const first = await authService.verifyEmailOtp(email, await requestCode(email));
    expect(first.isNewUser).toBe(true);

    // The schema normalises (trim + lowercase) before the service sees it…
    const { emailSchema } = await import('@/schemas/user.schema');
    const normalised = emailSchema.parse(`  ${email.toUpperCase()}  `);
    expect(normalised).toBe(email);
    await redis.del(keysFor(email)[3]);                    // skip the 60 s cooldown
    const again = await authService.verifyEmailOtp(normalised, await requestCode(normalised));
    expect(again.isNewUser).toBe(false);
    expect(again.user.id).toBe(first.user.id);

    // …and the lookup itself is case-insensitive too (lower(email) index).
    expect((await userRepository.findByEmail(email.toUpperCase()))?.id).toBe(first.user.id);
    const n = await db.query('SELECT COUNT(*)::int AS n FROM users WHERE lower(email) = $1', [email]);
    expect(n.rows[0].n).toBe(1);
  });

  test('wrong code → INVALID_OTP; the 5th wrong code locks the address, even the right code is refused', async () => {
    const email = address('wrong');
    const code  = await requestCode(email);
    for (let i = 1; i <= 4; i++) {
      await expect(authService.verifyEmailOtp(email, wrongCode(code))).rejects.toBeInstanceOf(InvalidOtpError);
    }
    await expect(authService.verifyEmailOtp(email, wrongCode(code)))
      .rejects.toMatchObject({ code: 'TOO_MANY_ATTEMPTS', status: 429, message: expect.stringContaining('email address') });
    await expect(authService.verifyEmailOtp(email, code)).rejects.toBeInstanceOf(TooManyOtpAttemptsError);
    expect(await userRepository.findByEmail(email)).toBeNull();
  });

  test('expired (TTL elapsed) or never requested → OTP_EXPIRED', async () => {
    const email = address('expired');
    const code  = await requestCode(email);
    await redis.del(keysFor(email)[0]);                    // what the 10-minute TTL does
    await expect(authService.verifyEmailOtp(email, code)).rejects.toMatchObject({ code: 'OTP_EXPIRED', status: 410 });
    await expect(authService.verifyEmailOtp(address('never'), '123456')).rejects.toBeInstanceOf(OtpExpiredError);
  });

  test('cooldown: a second request within 60 s is refused and does not count', async () => {
    const email = address('cooldown');
    await requestCode(email);
    const err = await authService.requestEmailOtp(email).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OtpCooldownError);
    expect((err as OtpCooldownError).retryAfter).toBeGreaterThan(0);
    expect((err as OtpCooldownError).retryAfter).toBeLessThanOrEqual(60);
    expect(await redis.get(keysFor(email)[2])).toBe(1);
  });

  test('per-address hourly limit: the 6th send in the window is refused; the window does not slide', async () => {
    const email = address('hourly');
    used.push(email);
    const [, , requests, cooldown] = keysFor(email);
    for (let i = 1; i <= 5; i++) {
      await authService.requestEmailOtp(email);
      await redis.del(cooldown);
    }
    await redis.expire(requests, 1000);                    // pretend 43 min have passed
    await expect(authService.requestEmailOtp(email)).rejects.toBeInstanceOf(OtpRateLimitError);
    await redis.del(cooldown);
    await expect(authService.requestEmailOtp(email))
      .rejects.toMatchObject({ code: 'RATE_LIMITED', message: expect.stringContaining('email address') });
    expect(await redis.ttl(requests)).toBeLessThanOrEqual(1000);
  });

  test('concurrent verify with the same code: exactly one session, one account', async () => {
    const email = address('race');
    const code  = await requestCode(email);
    const results = await Promise.allSettled([
      authService.verifyEmailOtp(email, code),
      authService.verifyEmailOtp(email, code),
      authService.verifyEmailOtp(email, code),
    ]);
    const won  = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(2);
    for (const l of lost) expect(l.reason).toBeInstanceOf(OtpExpiredError);
    const n = await db.query('SELECT COUNT(*)::int AS n FROM users WHERE email = $1', [email]);
    expect(n.rows[0].n).toBe(1);
  });

  test('phone verify is atomic too: two concurrent verifies of one code → one session', async () => {
    await redis.del(`otp:${PHONE}`, `otp:attempts:${PHONE}`, `otp:requests:${PHONE}`, `otp:cooldown:${PHONE}`);
    const { sns } = await import('@/lib/sns');
    const spy = jest.spyOn(sns, 'sendSms').mockResolvedValue();
    await authService.requestOtp(PHONE);
    const code = /\b(\d{6})\b/.exec(spy.mock.calls[0][1])?.[1] as string;
    spy.mockRestore();
    const results = await Promise.allSettled([authService.verifyOtp(PHONE, code), authService.verifyOtp(PHONE, code)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  test('no account enumeration: request for a registered, a suspended and an unknown address look the same', async () => {
    const registered = address('known');
    await authService.verifyEmailOtp(registered, await requestCode(registered));
    const suspended = address('suspended');
    const s = await authService.verifyEmailOtp(suspended, await requestCode(suspended));
    await db.query('UPDATE users SET is_active = FALSE WHERE id = $1', [s.user.id]);
    for (const e of [registered, suspended]) await redis.del(keysFor(e)[3]);
    const unknown = address('unknown');
    used.push(unknown);

    const lookups = [
      jest.spyOn(userRepository, 'findByEmail'),
      jest.spyOn(userRepository, 'findByEmailHash'),
      jest.spyOn(userRepository, 'findByPhone'),
      jest.spyOn(userRepository, 'findById'),
    ];
    const answers = [];
    for (const e of [registered, suspended, unknown]) answers.push(await authService.requestEmailOtp(e));
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[1]).toEqual(answers[2]);
    for (const l of lookups) { expect(l).not.toHaveBeenCalled(); l.mockRestore(); }

    // Errors carry no account information either.
    const refusal = (e: string) => authService.requestEmailOtp(e).then(
      () => { throw new Error('expected a cooldown'); },
      (x: Error) => x,
    );
    const err  = await refusal(unknown);
    const err2 = await refusal(registered);
    expect(err.message.replace(/\d+ s/, 'N s')).toBe(err2.message.replace(/\d+ s/, 'N s'));
    expect(err.message).not.toMatch(/account|registered|exist/i);

    // Only after a correct code: the suspended account is refused.
    await redis.del(keysFor(suspended)[3]);
    await expect(authService.verifyEmailOtp(suspended, await requestCode(suspended)))
      .rejects.toBeInstanceOf(AccountSuspendedError);
  });

  test('a failed delivery rolls back the code and the cooldown (EMAIL_FAILED)', async () => {
    const email = address('fail');
    used.push(email);
    sendMail.mockRejectedValueOnce(new Error('smtp down'));
    await expect(authService.requestEmailOtp(email)).rejects.toMatchObject({ code: 'EMAIL_FAILED', status: 503 });
    expect(await redis.get(keysFor(email)[0])).toBeNull();
    expect(await redis.get(keysFor(email)[3])).toBeNull();
  });

  describe('adding an email to a phone account (PATCH /users/me)', () => {
    let phoneUserId = '';
    beforeAll(async () => {
      // The phone-verify test above may already have created this account.
      phoneUserId = (await userRepository.findByPhone(PHONE)
        ?? await userRepository.create({ phone: PHONE, fullName: 'Email Link Test' })).id;
    });

    test('needs the code sent to that address; a wrong code changes nothing', async () => {
      const email = address('link');
      const code  = await requestCode(email);
      // 400, not 401: a 401 here would make the web client refresh and log out.
      await expect(usersService.updateMe(phoneUserId, { email, email_otp: wrongCode(code) }))
        .rejects.toMatchObject({ status: 400, code: 'INVALID_OTP' });
      expect((await userRepository.findById(phoneUserId))?.email).toBeNull();

      const user = await usersService.updateMe(phoneUserId, { email, email_otp: code });
      expect(user).toMatchObject({ phone: PHONE, email, emailHash: UserModel.hashEmail(email) });
      expect(user.emailVerifiedAt).toBeInstanceOf(Date);
      // Now the same person can log in by email and gets the phone account.
      await redis.del(keysFor(email)[3]);
      const login = await authService.verifyEmailOtp(email, await requestCode(email));
      expect(login).toMatchObject({ isNewUser: false, user: { id: phoneUserId } });
    });

    test('an address verified on another account is refused, not merged (409 EMAIL_IN_USE)', async () => {
      const other = address('taken');
      await authService.verifyEmailOtp(other, await requestCode(other));
      await redis.del(keysFor(other)[3]);
      await expect(usersService.updateMe(phoneUserId, { email: other, email_otp: await requestCode(other) }))
        .rejects.toMatchObject({ status: 409, code: 'EMAIL_IN_USE' });
    });

    test('an email-only account cannot remove its only login method', async () => {
      const email = address('only');
      const { user } = await authService.verifyEmailOtp(email, await requestCode(email));
      await expect(usersService.updateMe(user.id, { email: null }))
        .rejects.toMatchObject({ status: 409, code: 'LOGIN_METHOD_REQUIRED' });
      // The database refuses it as well (users_has_login_method).
      await expect(db.query('UPDATE users SET email = NULL, email_verified_at = NULL WHERE id = $1', [user.id]))
        .rejects.toMatchObject({ code: '23514' });
    });
  });
});
