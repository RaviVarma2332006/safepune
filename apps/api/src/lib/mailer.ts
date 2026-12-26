/**
 * SafePune — email sender
 * ========================
 * `mailer.sendMail({ to, subject, text })` resolves when the message is handed
 * to the provider and throws on failure (auth.service turns that into the
 * typed error EMAIL_FAILED).
 *
 * Provider is chosen by env EMAIL_PROVIDER (see lib/env.ts):
 *   console — prints the message in a boxed block in the API terminal, like
 *             the SMS console provider. Default outside production; refused
 *             in production by env.ts.
 *   smtp    — nodemailer over SMTP_HOST:SMTP_PORT (465 = implicit TLS, else
 *             STARTTLS), auth with SMTP_USER/SMTP_PASS when set, From
 *             SMTP_FROM. Nothing about the message is logged: no code, no
 *             address, no credentials.
 */

import nodemailer, { type Transporter } from 'nodemailer';

import { printConsoleBox } from '@/lib/console-box';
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

export const consoleMailer: MailSender = {
  async sendMail({ to, subject, text }) {
    printConsoleBox({
      title:  'EMAIL (EMAIL_PROVIDER=console, not actually sent)',
      fields: [`To:      ${to}`, `Subject: ${subject}`, `Time:    ${new Date().toISOString()}`],
      text,
    });
  },
};

// ── smtp provider ────────────────────────────────────────────────────────────

/** Below the web client's 15 s request timeout, so the user sees EMAIL_FAILED. */
const SMTP_TIMEOUT_MS = 8_000;

/**
 * An SMTP failure that is safe to log. The original message is dropped on
 * purpose: servers quote the recipient's address (and the login) in it.
 */
export class MailSendError extends Error {
  constructor(cause: unknown) {
    const e = (cause ?? {}) as { code?: unknown; responseCode?: unknown; command?: unknown };
    const parts = [
      typeof e.code === 'string'         ? `code ${e.code}` : null,
      typeof e.responseCode === 'number' ? `response ${e.responseCode}` : null,
      // First word only: the rest of the command can hold an address.
      typeof e.command === 'string'      ? `during ${e.command.split(/[\s:]/)[0]}` : null,
    ].filter(Boolean);
    super(`SMTP send failed (${parts.join(', ') || 'no details'})`);
    this.name = 'MailSendError';
  }
}

let transport: Transporter | null = null;

function getTransport(): Transporter {
  if (!transport) {
    const secure = env.SMTP_PORT === 465;
    const auth   = env.SMTP_USER && env.SMTP_PASS ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined;
    transport = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure,
      // Never send the password over a connection that failed to upgrade to TLS.
      requireTLS:        !secure && auth !== undefined,
      connectionTimeout: SMTP_TIMEOUT_MS,
      greetingTimeout:   SMTP_TIMEOUT_MS,
      socketTimeout:     SMTP_TIMEOUT_MS,
      ...(auth ? { auth } : {}),
    });
  }
  return transport;
}

export const smtpMailer: MailSender = {
  async sendMail({ to, subject, text }) {
    try {
      await getTransport().sendMail({ from: env.SMTP_FROM, to, subject, text });
    } catch (err) {
      throw new MailSendError(err);
    }
  },
};

// ── export ───────────────────────────────────────────────────────────────────

export const mailer: MailSender = env.EMAIL_PROVIDER === 'smtp' ? smtpMailer : consoleMailer;
