/**
 * Email login building blocks without Docker: address validation and
 * normalisation, the EMAIL_PROVIDER env rules, and both mailer providers
 * (smtp with a virtual nodemailer mock: nodemailer isn't installed).
 */

import { emailSchema, RequestEmailOtpSchema, UpdateUserSchema, VerifyEmailOtpSchema } from '@/schemas/user.schema';
import { envSchema } from '@/lib/env';

const createTransport = jest.fn();
const transportSend   = jest.fn();
jest.mock('nodemailer', () => ({ createTransport }), { virtual: true });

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
    expect(issues({ NODE_ENV: 'production', SMS_PROVIDER: 'sns', EMAIL_PROVIDER: 'console', SMTP_HOST: 'h', EMAIL_FROM: 'a@b.in' }))
      .toEqual([expect.stringContaining('EMAIL_PROVIDER: EMAIL_PROVIDER=console would print OTPs')]);
  });

  test('production defaults to smtp, which needs SMTP_HOST and EMAIL_FROM', () => {
    expect(issues({ NODE_ENV: 'production', SMS_PROVIDER: 'sns' })).toEqual([
      'SMTP_HOST: required when EMAIL_PROVIDER=smtp',
      'EMAIL_FROM: required when EMAIL_PROVIDER=smtp',
    ]);
    const r = envSchema.safeParse({ ...base, NODE_ENV: 'production', SMS_PROVIDER: 'sns', SMTP_HOST: 'smtp.x.in', EMAIL_FROM: 'SafePune <no-reply@x.in>' });
    expect(r.success && [r.data.EMAIL_PROVIDER, r.data.SMTP_PORT]).toEqual(['smtp', 587]);
  });

  test('SMTP_USER and SMTP_PASS go together', () => {
    expect(issues({ SMTP_USER: 'me' })).toEqual(['SMTP_PASS: SMTP_USER and SMTP_PASS must be set together']);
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

  test('smtp loads nodemailer lazily, once, and sends with EMAIL_FROM', async () => {
    createTransport.mockReturnValue({ sendMail: transportSend });
    transportSend.mockResolvedValue({ messageId: 'x' });
    const { smtpMailer } = await import('@/lib/mailer');
    expect(createTransport).not.toHaveBeenCalled();

    await smtpMailer.sendMail({ to: 'a@gmail.com', subject: 's', text: 't' });
    await smtpMailer.sendMail({ to: 'b@gmail.com', subject: 's', text: 't' });
    expect(createTransport).toHaveBeenCalledTimes(1);
    expect(createTransport.mock.calls[0][0]).toMatchObject({ port: 587, secure: false });
    expect(transportSend).toHaveBeenCalledTimes(2);
    expect(transportSend.mock.calls[1][0]).toMatchObject({ to: 'b@gmail.com', subject: 's', text: 't' });
  });

  test('smtp send failures reach the caller (auth.service turns them into EMAIL_FAILED)', async () => {
    transportSend.mockRejectedValueOnce(new Error('550 mailbox unavailable'));
    const { smtpMailer } = await import('@/lib/mailer');
    await expect(smtpMailer.sendMail({ to: 'a@gmail.com', subject: 's', text: 't' })).rejects.toThrow('550');
  });
});
