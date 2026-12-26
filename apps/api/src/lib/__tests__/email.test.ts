/**
 * Email login building blocks without Docker: address validation and
 * normalisation, the EMAIL_PROVIDER env rules, and both mailer providers
 * (smtp with nodemailer mocked: nothing is ever sent).
 */

import { readFileSync } from 'fs';
import { join } from 'path';

import { parse as parseDotenv } from 'dotenv';

import { emailSchema, RequestEmailOtpSchema, UpdateUserSchema, VerifyEmailOtpSchema } from '@/schemas/user.schema';
import { env, envSchema, missingSmtpVars } from '@/lib/env';

const mockCreateTransport = jest.fn();
const transportSend       = jest.fn();
jest.mock('nodemailer', () => ({
  __esModule: true,
  default: { createTransport: (options: unknown) => mockCreateTransport(options) },
}));

describe('emailSchema', () => {
  test('trims and lowercases', () => {
    expect(emailSchema.parse('  Priya.Sharma+Pune@GMail.COM ')).toBe('priya.sharma+pune@gmail.com');
  });

  test.each([
    ['not-an-email',                         'Enter a valid email address'],
    ['a@b',                                  'Enter a valid email address'],
    ['user@[127.0.0.1]',                     'Enter a valid email address'],
    ['user@192.168.1.1',                     'Enter a valid email address'],
    [`${'a'.repeat(65)}@gmail.com`,          'The part before @ is too long'],
    [`a@${'b'.repeat(250)}.com`,             'Email address is too long (254'],
    [`${'x'.repeat(400)}@gmail.com`,         'Email address is too long'],
    ['someone@mailinator.com',               'Use a permanent email address'],
    ['someone@eu.mailinator.com',            'Use a permanent email address'],
    ['someone@yopmail.com',                  'Use a permanent email address'],
    ['someone@example.com',                  'Use a permanent email address'],
    ['someone@mail.test',                    'Use a permanent email address'],
  ])('rejects %s', (input, message) => {
    const r = emailSchema.safeParse(input);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0].message).toContain(message);
  });

  test('accepts ordinary addresses', () => {
    for (const ok of ['ananya@gmail.com', 'a.b-c@mail.co.in', 'x_y@sub.domain-name.org']) {
      expect(emailSchema.safeParse(ok).success).toBe(true);
    }
  });

  test('request / verify bodies are strict and need a 6-digit otp', () => {
    expect(RequestEmailOtpSchema.safeParse({ email: 'a@gmail.com', phone: '+919900000006' }).success).toBe(false);
    expect(VerifyEmailOtpSchema.safeParse({ email: 'a@gmail.com', otp: '12345' }).success).toBe(false);
    expect(VerifyEmailOtpSchema.parse({ email: ' A@Gmail.com', otp: '123456' })).toEqual({ email: 'a@gmail.com', otp: '123456' });
  });

  test('PATCH /users/me: email needs email_otp; null removes it', () => {
    const r = UpdateUserSchema.safeParse({ email: 'a@gmail.com' });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0].path).toEqual(['email_otp']);
    expect(UpdateUserSchema.safeParse({ email: 'a@gmail.com', email_otp: '123456' }).success).toBe(true);
    expect(UpdateUserSchema.safeParse({ email: null }).success).toBe(true);
    expect(UpdateUserSchema.safeParse({ email_otp: '123456', full_name: 'Ananya' }).success).toBe(false);
  });
});

describe('EMAIL_PROVIDER env rules', () => {
  const base = {
    DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
    REDIS_URL:    'redis://localhost:6379',
    JWT_SECRET:   'x'.repeat(40),
  };
  const issues = (extra: Record<string, string>) => {
    const r = envSchema.safeParse({ ...base, ...extra });
    return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
  };

  test('defaults to console in development', () => {
    const r = envSchema.safeParse({ ...base, NODE_ENV: 'development' });
    expect(r.success && r.data.EMAIL_PROVIDER).toBe('console');
  });

  test('refuses console in production', () => {
    expect(issues({ NODE_ENV: 'production', SMS_PROVIDER: 'sns', EMAIL_PROVIDER: 'console', SMTP_HOST: 'h', SMTP_FROM: 'a@b.in' }))
      .toEqual([expect.stringContaining('EMAIL_PROVIDER: EMAIL_PROVIDER=console would print OTPs')]);
  });

  test('production defaults to smtp, which needs SMTP_HOST and SMTP_FROM', () => {
    expect(issues({ NODE_ENV: 'production', SMS_PROVIDER: 'sns' })).toEqual([
      'SMTP_HOST: required when EMAIL_PROVIDER=smtp',
      'SMTP_FROM: required when EMAIL_PROVIDER=smtp',
    ]);
    const r = envSchema.safeParse({ ...base, NODE_ENV: 'production', SMS_PROVIDER: 'sns', SMTP_HOST: 'smtp.x.in', SMTP_FROM: 'SafePune <no-reply@x.in>' });
    expect(r.success && [r.data.EMAIL_PROVIDER, r.data.SMTP_PORT]).toEqual(['smtp', 587]);
  });

  test('missing SMTP settings: production refuses to start, development starts and lists them', () => {
    expect(issues({ NODE_ENV: 'production', SMS_PROVIDER: 'sns', SMTP_HOST: 'h', SMTP_FROM: 'a@b.in', SMTP_USER: 'me' }))
      .toEqual(['SMTP_PASS: required when EMAIL_PROVIDER=smtp']);
    // Empty values, as in .env.example, count as missing.
    const r = envSchema.safeParse({ ...base, EMAIL_PROVIDER: 'smtp', SMTP_HOST: '', SMTP_PORT: '', SMTP_USER: 'me', SMTP_PASS: '', SMTP_FROM: '' });
    expect(r.success && missingSmtpVars(r.data)).toEqual(['SMTP_HOST', 'SMTP_PASS', 'SMTP_FROM']);
    expect(missingSmtpVars({ SMTP_HOST: 'h', SMTP_FROM: 'a@b.in' })).toEqual([]);
  });

  test('.env.example copied as it is passes validation; empty optional values count as unset', () => {
    const example = parseDotenv(readFileSync(join(__dirname, '../../../.env.example')));
    expect(example.ERSS_API_URL).toBe('');
    const r = envSchema.safeParse(example);
    expect(r.success ? [] : r.error.issues).toEqual([]);
    expect(r.success && r.data.ERSS_API_URL).toBeUndefined();
    // A value that is set is still checked.
    expect(issues({ ERSS_API_URL: 'not a url' })).toEqual([expect.stringContaining('ERSS_API_URL')]);
  });

  test('PHONE_OTP_MODE defaults to console; demo needs an explicit 6-digit DEMO_OTP', () => {
    const r = envSchema.safeParse(base);
    expect(r.success && r.data.PHONE_OTP_MODE).toBe('console');
    expect(issues({ PHONE_OTP_MODE: 'demo' })).toEqual([expect.stringContaining('DEMO_OTP: must be set explicitly')]);
    expect(issues({ PHONE_OTP_MODE: 'demo', DEMO_OTP: '' })).toEqual([expect.stringContaining('DEMO_OTP: must be set explicitly')]);
    expect(issues({ PHONE_OTP_MODE: 'demo', DEMO_OTP: '12345' })).toEqual([expect.stringContaining('exactly 6 digits')]);
    expect(issues({ PHONE_OTP_MODE: 'demo', DEMO_OTP: '123456' })).toEqual([]);
    expect(issues({ PHONE_OTP_MODE: 'whatsapp' })).toHaveLength(1);
  });
});

describe('mailer providers', () => {
  test('console prints a boxed message with the code', async () => {
    const { consoleMailer } = await import('@/lib/mailer');
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    await consoleMailer.sendMail({ to: 'a@gmail.com', subject: '123456 is your SafePune verification code', text: 'Your code is 123456.' });
    const out = String(log.mock.calls[0][0]);
    log.mockRestore();
    expect(out).toContain('EMAIL (EMAIL_PROVIDER=console, not actually sent)');
    expect(out).toContain('To:      a@gmail.com');
    expect(out).toMatch(/╔═+╗/);
    expect(out).toContain('Your code is 123456.');
  });

  describe('smtp (mocked transport)', () => {
    const saved = { ...env };
    const PASS  = 'app-password-secret';
    beforeEach(() => {
      jest.resetModules();
      mockCreateTransport.mockReset().mockReturnValue({ sendMail: transportSend });
      transportSend.mockReset().mockResolvedValue({ messageId: 'x' });
    });
    afterAll(() => { Object.assign(env, saved); });

    /** A fresh mailer with these settings (the transport is created once per process). */
    async function smtp(settings: Partial<typeof env>) {
      const fresh = await import('@/lib/env');
      Object.assign(fresh.env, { SMTP_HOST: 'smtp.gmail.com', SMTP_USER: 'demo@gmail.com', SMTP_PASS: PASS, SMTP_FROM: 'SafePune <demo@gmail.com>' }, settings);
      return (await import('@/lib/mailer')).smtpMailer;
    }

    test('587: one transport with STARTTLS required, sends with SMTP_FROM, logs nothing', async () => {
      const mailer = await smtp({ SMTP_PORT: 587 });
      const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      await mailer.sendMail({ to: 'a@gmail.com', subject: 's', text: 'Your SafePune code is 482913' });
      await mailer.sendMail({ to: 'b@gmail.com', subject: 's', text: 't' });
      expect(log).not.toHaveBeenCalled();
      log.mockRestore();
      expect(mockCreateTransport).toHaveBeenCalledTimes(1);
      expect(mockCreateTransport.mock.calls[0][0]).toMatchObject({
        host: 'smtp.gmail.com', port: 587, secure: false, requireTLS: true, auth: { user: 'demo@gmail.com', pass: PASS },
      });
      expect(transportSend).toHaveBeenCalledTimes(2);
      expect(transportSend.mock.calls[1][0]).toEqual({ from: 'SafePune <demo@gmail.com>', to: 'b@gmail.com', subject: 's', text: 't' });
    });

    test('465 uses implicit TLS', async () => {
      await (await smtp({ SMTP_PORT: 465 })).sendMail({ to: 'a@gmail.com', subject: 's', text: 't' });
      expect(mockCreateTransport.mock.calls[0][0]).toMatchObject({ port: 465, secure: true, requireTLS: false });
    });

    test('a failure throws without the address, the login or the code', async () => {
      const mailer = await smtp({ SMTP_PORT: 587 });
      transportSend.mockRejectedValueOnce(Object.assign(
        new Error(`535 bad login demo@gmail.com ${PASS} for <victim@gmail.com>`),
        { code: 'EAUTH', responseCode: 535, command: 'RCPT TO:<victim@gmail.com>' },
      ));
      const err = await mailer.sendMail({ to: 'victim@gmail.com', subject: '482913', text: '482913' }).catch((e: Error) => e) as Error;
      expect(err.message).toBe('SMTP send failed (code EAUTH, response 535, during RCPT)');
      expect(`${err.stack}`).not.toMatch(/gmail\.com|482913|app-password/);
    });
  });
});
