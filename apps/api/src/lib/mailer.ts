/**
 * SafePune — email sender
 * ========================
 * `mailer.sendMail({ to, subject, text })` resolves when the message is handed
 * to the provider and throws on failure (auth.service wraps it in
 * OtpSendFailedError).
 *
 * Provider is chosen by env EMAIL_PROVIDER (see lib/env.ts):
 *   console — prints the message in a boxed block in the API terminal, like
 *             the SMS console provider. Default outside production; refused
 *             in production by env.ts.
 *   smtp    — nodemailer over SMTP_HOST:SMTP_PORT (465 = implicit TLS, else
 *             STARTTLS), auth with SMTP_USER/SMTP_PASS when set, From
 *             EMAIL_FROM. nodemailer is loaded on the first send, so
 *             development and the tests never need it installed; install it
 *             where smtp is used: `npm i nodemailer -w safepune-api`.
 */

import { env } from '@/lib/env';

export interface MailMessage {
  to:      string;
  subject: string;
  text:    string;
}

export interface MailSender {
  sendMail(message: MailMessage): Promise<void>;
}

// ── console provider ─────────────────────────────────────────────────────────

function wrap(text: string, max: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let current = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      if (current && current.length + 1 + word.length > max) {
        lines.push(current);
        current = word;
      } else {
        current = current ? `${current} ${word}` : word;
      }
    }
    lines.push(current);
  }
  return lines;
}

export const consoleMailer: MailSender = {
  async sendMail({ to, subject, text }) {
    const lines = [
      'EMAIL (EMAIL_PROVIDER=console, not actually sent)',
      `To:      ${to}`,
      `Subject: ${subject}`,
      `Time:    ${new Date().toISOString()}`,
      '',
      ...wrap(text, 64),
    ];
    const width = Math.max(...lines.map((l) => l.length));
    const bar   = '═'.repeat(width + 2);
    const out   = [
      `╔${bar}╗`,
      ...lines.map((l) => `║ ${l.padEnd(width)} ║`),
      `╚${bar}╝`,
    ];
    // Plain stdout on purpose: the box must stay readable, not be JSON-encoded
    // by the structured logger.
    console.log(`\n${out.join('\n')}\n`);
  },
};

// ── smtp provider ────────────────────────────────────────────────────────────

/** The part of nodemailer this file uses. */
interface Transport {
  sendMail(message: { from: string; to: string; subject: string; text: string }): Promise<unknown>;
}
interface NodemailerLike {
  createTransport(options: {
    host:   string;
    port:   number;
    secure: boolean;
    auth?:  { user: string; pass: string };
  }): Transport;
}

function isNodemailer(mod: unknown): mod is NodemailerLike {
  return typeof (mod as { createTransport?: unknown } | null)?.createTransport === 'function';
}

// A variable, not a string literal: TypeScript must not need nodemailer's
// types to compile, and nothing loads it unless EMAIL_PROVIDER=smtp.
const NODEMAILER = 'nodemailer';
let transportPromise: Promise<Transport> | null = null;

async function loadTransport(): Promise<Transport> {
  let mod: unknown;
  try {
    mod = await import(NODEMAILER);
  } catch {
    throw new Error('EMAIL_PROVIDER=smtp needs nodemailer: run `npm i nodemailer -w safepune-api`');
  }
  // CommonJS interop: the API may sit on the namespace or on its default.
  const api = isNodemailer(mod) ? mod : (mod as { default?: unknown }).default;
  if (!isNodemailer(api)) throw new Error('nodemailer did not load as expected');

  return api.createTransport({
    host:   env.SMTP_HOST ?? '',
    port:   env.SMTP_PORT,
    secure: env.SMTP_PORT === 465,
    ...(env.SMTP_USER && env.SMTP_PASS ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASS } } : {}),
  });
}

export const smtpMailer: MailSender = {
  async sendMail({ to, subject, text }) {
    if (!transportPromise) {
      transportPromise = loadTransport();
      // A failed load is retried on the next send instead of being cached.
      transportPromise.catch(() => { transportPromise = null; });
    }
    const transport = await transportPromise;
    await transport.sendMail({ from: env.EMAIL_FROM ?? '', to, subject, text });
  },
};

// ── export ───────────────────────────────────────────────────────────────────

export const mailer: MailSender = env.EMAIL_PROVIDER === 'smtp' ? smtpMailer : consoleMailer;
